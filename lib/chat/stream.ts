import { SERVER_RESPONSE_TIMEOUT_MS, progressFetch, withSlowProgress } from "../chat-progress";
import { contextOverflowDetails, estimateTokens, measuredContextInput, projectedInputTokens, textWeight, weightTokens } from "../harness";
import { progressEvent } from "../inference-progress";
import { nativeChatResponse, observeLmStudioPrefill } from "../lm-studio-progress";
import { LMF_SESSION_HEADER, forgetLmfSession, isLmfSessionGone, lmfChargedInput, lmfErrorFailures, lmfPayloadFailures, lmfSessionFrom, saveLmfSession } from "../lmf";
import type { LmfFailure } from "../lmf";
import { ModelServerError } from "../model-errors";
import { clearLiveTokenUsage, recordTokenUsage, setLiveTokenUsage } from "../plans";
import { chatFetcher, providerRequestBody, templateEffortFallback } from "../provider-requests.ts";
import type { SamplingParams } from "../sampling-params";
import { createStreamStats, describeStreamFailure, noteChunk, noteRecord } from "../stream-diagnostics";
import { readSsePayload } from "../stream-protocol";
import { createThinkingSplitter, effectiveThinkingTags } from "../thinking-tags";
import { streamingPhaseFor } from "../tools/catalog";
import type { ChatWaitPhase, ConnectionDriver } from "../types";
import { broadcast } from "./live";
import { inspectRepetition } from "./loop-watch";
import { appendStep, closeReasoningStep, setWaitPhase, setWaitProgress } from "./transcript";
import type { ChatJob, ToolCall, UpstreamMessage } from "./types";
import { materializeImageFiles } from "./upstream";

function token(value: unknown) { return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined; }
function usageFrom(payload: Record<string, unknown>) {
  const value = payload.usage as Record<string, unknown> | undefined; if (!value) return {};
  const details = (value.completion_tokens_details || value.output_tokens_details) as Record<string, unknown> | undefined;
  return {
    inputTokens: token(value.prompt_tokens ?? value.input_tokens), outputTokens: token(value.completion_tokens ?? value.output_tokens),
    reasoningTokens: token(details?.reasoning_tokens), totalTokens: token(value.total_tokens),
    cachedTokens: token((value.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens),
    // LMFuseFramework (0.3.8+): the conversation's size as the last model call saw it. prompt_tokens adds up every
    // call the CLI made for this request, so it can be several times the context.
    contextInputTokens: token(value.context_tokens),
  };
}

/** Keeps the session id LMFuseFramework named for this chat, for the next turn and the next request. */
function rememberLmfSession(job: ChatJob, sessionId: string | undefined) {
  // Saving on every turn also marks the session as used now, which restarts its TTL.
  if (!job.lmf || !sessionId) return;
  job.lmf.sessionId = sessionId;
  try { saveLmfSession(job.input.conversationId, job.lmf.connection.id, job.lmf.model, sessionId); }
  catch (error) { console.error("Unable to store the LMFuseFramework session", error); }
}

/** Adds the accounts LMFuseFramework reports as failed to the reply (each one once, across the reply's requests). */
function noteProviderFailures(job: ChatJob, failures: LmfFailure[] | undefined) {
  if (!failures?.length) return;
  const known = job.message.providerFailures || [];
  const added = failures.filter(item => !known.some(other => other.provider === item.provider && other.model === item.model && other.error === item.error));
  if (!added.length) return;
  job.message = { ...job.message, providerFailures: [...known, ...added].slice(-12) };
  broadcast(job, true);
}

/**
 * The error for a model server's refusal. For LMFuseFramework the body's failed accounts are kept on the reply
 * and the readable `error.message` becomes the error text instead of the raw JSON body.
 */
function upstreamError(job: ChatJob, detail: string, status: number) {
  if (job.lmf) {
    noteProviderFailures(job, lmfErrorFailures(detail, job.lmf.names));
    try {
      const message = (JSON.parse(detail) as { error?: { message?: unknown } })?.error?.message;
      if (typeof message === "string" && message.trim()) return new Error(message.trim());
    } catch { /* not JSON: the body as it is */ }
  }
  return new ModelServerError(detail || `Model server responded with ${status}`, status, detail);
}

const EMPTY_CALL_TOKENS = estimateTokens({ id: "", type: "function", function: { name: "", arguments: "" } });

export type TurnOptions = {
  /** LM Studio's own API: used for the request where it can be, and the source of load and prompt progress. */
  native?: { baseUrl: string; effort?: string; sampling?: SamplingParams };
  /** The answer is cut once input and output together reach this many tokens. */
  threshold?: number;
  /** What the input is taken to be at least, as the server counted it before. */
  baseInput?: number;
  /** The served model the tokens are charged to. */
  chargeModelId: string;
};

export type TurnResult = Awaited<ReturnType<typeof streamTurn>>;

/** Sends one request and streams its answer into the reply. */
export async function streamTurn(job: ChatJob, body: Record<string, unknown>, headers: Record<string, string>, { native, threshold, baseInput, chargeModelId }: TurnOptions) {
  const turnController = new AbortController();
  const signal = AbortSignal.any([job.controller.signal, turnController.signal]);
  const prefillTimerController = new AbortController();
  let prefillSeen = false; let outputStarted = false; let statusPollStarted = false;
  setWaitPhase(job, "preparing-response");
  const statusPollController = new AbortController();
  const stopStatusPoll = () => statusPollController.abort();
  const startStatusPoll = () => {
    if (!native || statusPollStarted || signal.aborted) return;
    statusPollStarted = true;
    void observeLmStudioPrefill(native.baseUrl, String(body.model), AbortSignal.any([signal, statusPollController.signal]), () => {
      if (outputStarted || prefillSeen) return;
      prefillSeen = true;
      prefillTimerController.abort();
      setWaitPhase(job, "processing-prompt");
      stopStatusPoll();
    }, headers.Authorization).catch(() => undefined);
  };
  const setResponsePhase = (phase: ChatWaitPhase) => {
    if (prefillSeen && !outputStarted && (phase === "preparing-response" || phase === "waiting-server")) return;
    setWaitPhase(job, phase);
  };
  let response: Response;
  const stats = createStreamStats();
  try {
    const nativeResponse = native ? await nativeChatResponse({ baseUrl: native.baseUrl, authorization: headers.Authorization, model: String(body.model), messages: body.messages as UpstreamMessage[], effort: native.effort, sampling: native.sampling, maxTokens: body.max_tokens as number | undefined, tools: body.tools as Parameters<typeof nativeChatResponse>[0]["tools"], signal, onInferenceStart: startStatusPoll }) : undefined;
    const httpBody: Record<string, unknown> = nativeResponse ? body : await materializeImageFiles(body);
    if (!nativeResponse) startStatusPoll();
    const driver = (typeof body._driver === "string" ? body._driver : "openai") as ConnectionDriver;
    const send = () => progressFetch(String(body._endpoint), {
      method: "POST", signal,
      // An LMFuseFramework chat continues its session; the first turn asks the server to open one.
      headers: job.lmf ? { ...headers, [LMF_SESSION_HEADER]: job.lmf.sessionId || "new" } : headers,
      body: JSON.stringify(providerRequestBody(driver, Object.fromEntries(Object.entries(httpBody).filter(([key]) => key !== "_endpoint" && key !== "_driver"))), (key, value) => key === "_neural_context_tokens" ? undefined : value),
    }, setResponsePhase, "preparing-response", chatFetcher(driver), SERVER_RESPONSE_TIMEOUT_MS, prefillTimerController.signal);
    response = nativeResponse || await send();
    if (!response.ok && !nativeResponse && typeof httpBody.reasoning_effort === "string") {
      // The chat template refused this reasoning value before inference: retry once with the nearest one it takes.
      const detail = await response.text();
      const fallback = templateEffortFallback(detail, httpBody.reasoning_effort);
      if (fallback === undefined) throw upstreamError(job, detail, response.status);
      console.warn(`[chat] ${String(body.model)}: chat template refused reasoning_effort "${httpBody.reasoning_effort}"; retrying with ${fallback ? `"${fallback}"` : "no value"}`);
      if (fallback) httpBody.reasoning_effort = fallback; else delete httpBody.reasoning_effort;
      response = await send();
    }
    if (!response.ok && job.lmf?.sessionId) {
      const detail = await response.text();
      // The stored session was closed or expired on the server: start a new one from the full history this request carries.
      if (!isLmfSessionGone(response.status, detail)) throw upstreamError(job, detail, response.status);
      forgetLmfSession(job.input.conversationId, job.lmf.connection.id, job.lmf.model); job.lmf.sessionId = undefined;
      response = await send();
    }
    if (!response.ok) throw upstreamError(job, await response.text(), response.status);
    rememberLmfSession(job, lmfSessionFrom(response.headers));
    if (!response.body) throw new Error("The model server returned no response stream.");
  } catch (error) { stopStatusPoll(); throw error; }
  stats.headersAt = Date.now();
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
  const calls = new Map<number, ToolCall>(); let content = ""; let reasoning = ""; let usage: Record<string, number | undefined> = {};
  let visibleStarted: number | undefined; let visibleEnded: number | undefined; let reasoningStarted: number | undefined; let reasoningEnded: number | undefined;
  let compact = false;
  const inputEstimate = projectedInputTokens(estimateTokens(body.messages) + estimateTokens(body.tools || []), baseInput);
  let terminated = false; let sawPayload = false; let finishReason: string | undefined;
  // Running weights of what was written: counting the whole text again for every token made long replies slow.
  let writtenWeight = 0; let callWeight = 0;
  // Servers that omit usage are charged the local estimate; a live copy feeds manual usage refreshes.
  let chargedUsage = { inputTokens: 0, outputTokens: 0 };
  const thinking = createThinkingSplitter(job.thinkingTags ?? effectiveThinkingTags(undefined), { cross: job.thinkingTagsCross });
  const emitText = (contentDelta: string, reasoningDelta: string) => {
    const now = performance.now();
    if (contentDelta || reasoningDelta) { visibleStarted ??= now; visibleEnded = now; }
    if (reasoningDelta) { reasoningStarted ??= now; reasoningEnded = now; }
    content += contentDelta; reasoning += reasoningDelta; writtenWeight += textWeight(contentDelta) + textWeight(reasoningDelta);
    if (contentDelta || reasoningDelta) {
      outputStarted = true; stopStatusPoll();
      setWaitPhase(job, undefined);
      job.message = { ...job.message, content: job.message.content + contentDelta, reasoning: (job.message.reasoning || "") + reasoningDelta };
      appendStep(job, "reasoning", reasoningDelta);
      if (contentDelta) { closeReasoningStep(job, (reasoningEnded ?? now) - (reasoningStarted ?? now) > 0 ? ((reasoningEnded ?? now) - (reasoningStarted ?? now)) / 1000 : 1); appendStep(job, "content", contentDelta); }
      broadcast(job);
    }
  };
  const readPayload = (payload: Record<string, unknown>) => {
    sawPayload = true;
    if (job.lmf) {
      rememberLmfSession(job, lmfSessionFrom(undefined, payload));
      // LMF names the accounts that failed before the one answering, in a chunk without choices.
      const failures = lmfPayloadFailures(payload, job.lmf.names);
      if (failures) { noteProviderFailures(job, failures); if (!Array.isArray(payload.choices) || !payload.choices.length) return; }
    }
    const progress = native ? progressEvent(payload) : undefined;
    if (progress && !content && !reasoning && !calls.size) {
      if (progress.phase === "processing-prompt") { prefillSeen = true; prefillTimerController.abort(); stopStatusPoll(); }
      setWaitProgress(job, progress.phase, progress.progress); return;
    }
    if (payload.type === "tool_call.name") {
      outputStarted = true; stopStatusPoll();
      setWaitPhase(job, streamingPhaseFor(String(payload.name || ""))); return;
    }
    // LMF writes an emulated tool call whole at the end; meanwhile it names the tool being written.
    const lmfToolCall = (payload.lmf as { tool_call?: { name?: unknown } } | undefined)?.tool_call;
    if (lmfToolCall && typeof lmfToolCall.name === "string") {
      outputStarted = true; stopStatusPoll();
      setWaitPhase(job, streamingPhaseFor(lmfToolCall.name)); return;
    }
    if (!prefillSeen && !outputStarted) setWaitPhase(job, "preparing-response");
    usage = { ...usage, ...usageFrom(payload) };
    const choices = Array.isArray(payload.choices) ? payload.choices as Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }> : [];
    if (choices[0]?.finish_reason) finishReason = String(choices[0].finish_reason);
    const delta = choices[0]?.delta || {};
    const rawContent = typeof delta.content === "string" ? delta.content : "";
    const rawReasoning = typeof (delta.reasoning_content ?? delta.reasoning) === "string" ? String(delta.reasoning_content ?? delta.reasoning) : "";
    // Tags the server left in the text, or a reply it put wholly into reasoning, are sorted here.
    for (const piece of [...thinking.push("reasoning", rawReasoning), ...thinking.push("content", rawContent)]) emitText(piece.kind === "content" ? piece.text : "", piece.kind === "reasoning" ? piece.text : "");
    if (Array.isArray(delta.tool_calls)) for (const part of delta.tool_calls as Array<Record<string, unknown>>) {

      outputStarted = true; stopStatusPoll();
      const index = typeof part.index === "number" ? part.index : calls.size;
      const fn = part.function as Record<string, unknown> | undefined;
      const previous = calls.get(index) || { id: "", type: "function" as const, function: { name: "", arguments: "" } };
      const id = typeof part.id === "string" ? part.id : "", name = typeof fn?.name === "string" ? fn.name : "", args = typeof fn?.arguments === "string" ? fn.arguments : "";
      callWeight += textWeight(id) + textWeight(name) + textWeight(args);
      calls.set(index, { id: `${previous.id}${id}` || `tool-${crypto.randomUUID()}`, type: "function", function: { name: `${previous.function.name}${name}`, arguments: `${previous.function.arguments}${args}` } });
      // One phase per delta: clearing and re-setting it would broadcast twice for every argument token.
      setWaitPhase(job, streamingPhaseFor(calls.get(index)?.function.name || ""));
    }
    if ((rawContent || rawReasoning || Array.isArray(delta.tool_calls)) && inspectRepetition(job, calls.values())) { terminated = true; turnController.abort(); }
    const outputEstimate = weightTokens(writtenWeight) + weightTokens(0) + Math.ceil(callWeight) + calls.size * EMPTY_CALL_TOKENS;
    const used = Math.max(inputEstimate, measuredContextInput(usage, inputEstimate, !!job.lmf) ?? 0) + Math.max(outputEstimate, usage.outputTokens ?? 0, usage.reasoningTokens ?? 0);
    chargedUsage = { inputTokens: job.lmf ? lmfChargedInput(job.lmf.connection, usage.inputTokens ?? inputEstimate, usage.cachedTokens) : usage.inputTokens ?? inputEstimate, outputTokens: usage.outputTokens ?? outputEstimate };
    setLiveTokenUsage(job.userId, job.message.id, chargeModelId, chargedUsage.inputTokens, chargedUsage.outputTokens);
    job.message.contextTokens = used;
    if (threshold && used >= threshold) { compact = true; terminated = true; turnController.abort(); }
  };
  const consume = (record: string) => {
    noteRecord(stats, record);
    const data = record.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n").trim();
    if (!data) return;
    let payload: ReturnType<typeof readSsePayload>;
    try { payload = readSsePayload(data); }
    catch (error) {
      // An error event of an LMF stream names the accounts that failed.
      if (job.lmf) noteProviderFailures(job, lmfErrorFailures(data, job.lmf.names));
      throw error;
    }
    if (payload === "done") terminated = true;
    else readPayload(payload);
  };
  try {
    while (!terminated) {
      const { done, value } = await withSlowProgress(() => reader.read(), () => setResponsePhase("waiting-server"), SERVER_RESPONSE_TIMEOUT_MS, outputStarted ? undefined : prefillTimerController.signal); if (done) break;
      noteChunk(stats, value.byteLength);
      buffer += decoder.decode(value, { stream: true }); const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
      for (const record of records) { consume(record); if (terminated) break; }
    }
    buffer += decoder.decode();
    if (!terminated && buffer.trim()) consume(buffer);
    for (const piece of thinking.flush()) emitText(piece.kind === "content" ? piece.text : "", piece.kind === "reasoning" ? piece.text : "");
    if (!sawPayload || !terminated && !finishReason) throw new Error("The model response stream ended before completion.");
  } catch (error) {
    if (error instanceof Error && contextOverflowDetails(error) && Boolean(content || reasoning || calls.size))
      Object.assign(error, { neuralPartialOutput: true });
    // A user stop or a context-threshold cut is expected; anything else is logged with the stream's timing.
    if (!signal.aborted) console.warn(describeStreamFailure(stats, error, {
      conversation: job.input.conversationId, model: String(body.model), lmfSession: job.lmf?.sessionId,
      host: (() => { try { return new URL(String(body._endpoint)).host; } catch { return undefined; } })(),
      sawPayload, outputStarted,
    }));
    // A stopped or failed stream still consumed the tokens the server already produced.
    if (sawPayload) recordTokenUsage(job.userId, chargeModelId, chargedUsage.inputTokens, chargedUsage.outputTokens);
    throw error;
  } finally {
    stopStatusPoll();
    clearLiveTokenUsage(job.userId, job.message.id);
    setWaitPhase(job, undefined);
    await reader.cancel().catch(() => undefined); reader.releaseLock();
  }
  return {
    content, reasoning, calls: [...calls.values()], usage, chargedUsage, compact, finishReason,
    visibleDurationSeconds: visibleStarted === undefined ? undefined : Math.max(.001, ((visibleEnded || performance.now()) - visibleStarted) / 1000),
    reasoningDurationSeconds: reasoningStarted === undefined ? 0 : Math.max(.001, ((reasoningEnded || performance.now()) - reasoningStarted) / 1000),
  };
}
