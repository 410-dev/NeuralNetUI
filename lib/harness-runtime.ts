import { DEFAULT_HARNESS_SETTINGS, compactionMessages, dropDetails, dropDetailsBeforeLatestTools, estimateTokens, projectedInputTokens, rollingMessages, resumePrompt } from "./harness";
import { canUseModel } from "./config";
import { connectionForModel, chatHeaders, connectionRoot, chatEndpoint, envApiKey, hasModelResidency, hasNativeModelControl } from "./connection-drivers";
import { chatFetcher, providerRequestBody, templateEffortFallback } from "./provider-requests.ts";
import { connectionEndpoints, routeConnection } from "./connection-routing";
import { readPersonalSampling, resolveSampling, samplingRequestFields } from "./sampling-params";
import { readUserPreferences } from "./auth";
import { baseModelForAlias, effectiveContextWindowTokens } from "./model-context";
import { aliasBaseModel, aliasWithBaseModel } from "./alias-base-model";
import { keptTurnsStart } from "./context-state";
import { reasoningEffort } from "./model-edits";
import { modelResidency } from "./residency-runtime";
import { createResidencyAdapter } from "./residency-adapter";
import { readSsePayload } from "./stream-protocol";
import { effectiveThinkingTags, normalizeThinkingTags, splitThinking, type ThinkingTag } from "./thinking-tags";
import type { AppConfig, ModelConfig, ChatWaitPhase } from "./types";
import { recordTokenUsage } from "./plans";
import { observeLmStudioPrefill } from "./lm-studio-progress";

type Message = { role: string; content: unknown; tool_calls?: unknown };
type Context = { config: AppConfig; model: ModelConfig; userId: string; sessionId?: string; signal: AbortSignal; onPhase: (phase: ChatWaitPhase) => void };

/** The model a harness task runs on and the served model behind it, which usage and limits are counted for. */
function taskModel(ctx: Context, id: string): { model: ModelConfig; base: ModelConfig } {
  const { models } = ctx.config;
  const chosen = id ? models.find(m => m.id === id) : baseModelForAlias(ctx.model, models) || ctx.model;
  if (!chosen || !canUseModel(chosen, { id: ctx.userId } as never)) throw new Error("Harness model is unavailable.");
  // An alias picked in the settings runs on its own base; the chat's alias already has its base applied.
  const base = chosen === ctx.model ? undefined : aliasBaseModel(chosen, models);
  return { model: base ? aliasWithBaseModel(chosen, base, ctx.userId) : chosen, base: base || chosen };
}

export type HarnessResult = { text: string; reasoning: string; inputTokens?:number; outputTokens?:number };

async function readHarnessStream(response: Response, onUpdate: (result: HarnessResult) => void, onFirstOutput?: () => void, tags: ThinkingTag[] = effectiveThinkingTags(undefined), cross = false): Promise<HarnessResult> {
  if (!response.body) throw new Error("Harness generation returned no response stream.");
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
  let text = ""; let reasoning = ""; let finished = false; let finishReason = "";let inputTokens:number|undefined;let outputTokens:number|undefined;
  const consume = (record: string) => {
    const data = record.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n").trim();
    if (!data) return;
    const payload = readSsePayload(data);
    if (payload === "done") { finished = true; return; }
    const choices = Array.isArray(payload.choices) ? payload.choices as Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }> : [];
    const delta = choices[0]?.delta || {};
    const usage=payload.usage as {prompt_tokens?:unknown;input_tokens?:unknown;completion_tokens?:unknown;output_tokens?:unknown}|undefined;
    if(usage){const input=Number(usage.prompt_tokens??usage.input_tokens),output=Number(usage.completion_tokens??usage.output_tokens);if(Number.isFinite(input)&&input>=0)inputTokens=Math.floor(input);if(Number.isFinite(output)&&output>=0)outputTokens=Math.floor(output);}
    const textDelta = typeof delta.content === "string" ? delta.content : "";
    const reasoningDelta = typeof (delta.reasoning_content ?? delta.reasoning) === "string" ? String(delta.reasoning_content ?? delta.reasoning) : "";
    if (choices[0]?.finish_reason) finishReason = String(choices[0].finish_reason);
    if (textDelta || reasoningDelta) { onFirstOutput?.(); onFirstOutput = undefined; text += textDelta; reasoning += reasoningDelta; const split = splitThinking(text, reasoning, tags, { cross }); onUpdate({ text: split.content, reasoning: split.reasoning }); }
  };
  try {
    while (!finished) {
      const { done, value } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true }); const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
      for (const record of records) { consume(record); if (finished) break; }
    }
    buffer += decoder.decode(); if (!finished && buffer.trim()) consume(buffer);
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  ({ content: text, reasoning } = splitThinking(text, reasoning, tags, { cross }));
  if (!text.trim() || finishReason === "length") throw new Error("Harness returned an empty or truncated result.");
  return { text: text.trim(), reasoning: reasoning.trim(),...(inputTokens===undefined?{}:{inputTokens}),...(outputTokens===undefined?{}:{outputTokens}) };
}

export async function harnessCompletion(ctx: Context, id: string, effortValue: string, prompt: string, content: string, maxTokens: number, onUpdate?: (result: HarnessResult) => void, kind?: "compaction"): Promise<HarnessResult> {
  const { model, base: served } = taskModel(ctx, id);
  const chargeModelId = served.id;
  const configured = connectionForModel(ctx.config.connections, model);
  if (!configured) throw new Error("Harness connection is unavailable.");
  const route = await routeConnection(configured, process.env.OPENAI_API_KEY || "");
  const connection = route.connection;
  const headers = chatHeaders(connection, envApiKey(connection.driver), ctx.sessionId ? `${ctx.sessionId}:harness` : undefined);
  const server = connectionRoot(connection.baseUrl);
  const peers = ctx.config.connections.filter(c => connectionEndpoints(c).some(url => connectionRoot(url) === server));
  const limits = peers.map(c => c.maxResidentModels || 0).filter(Boolean);
  const limit = limits.length ? Math.min(...limits) : 0;
  const timeoutController = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const startTimeout = () => { if (timeout) clearTimeout(timeout); timeout = setTimeout(() => timeoutController.abort(new Error("Harness generation timed out.")), 120_000); };
  startTimeout();
  const signal = AbortSignal.any([ctx.signal, timeoutController.signal]);
  const release = await modelResidency.acquire({ server, model: model.sourceModel, limit,
    policy: peers.some(c => c.modelWaitPolicy === "serial") ? "serial" : "capacity", signal, onPhase: ctx.onPhase,
    adapter: hasModelResidency(connection.driver) && (ctx.config.preferences.onDemand || limit) || hasNativeModelControl(connection.driver) ? createResidencyAdapter(connection, headers, model.contextWindowTokens, ctx.onPhase) : undefined }).catch(error => { if (timeout) clearTimeout(timeout); route.release(); throw error; });
  const harnessSettings = ctx.config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
  const isCompaction = kind === "compaction" || prompt === harnessSettings.compactPrompt;
  const requestMessages = isCompaction ? compactionMessages(prompt, content, harnessSettings.compactPromptPosition) : [{role:"system", content:prompt}, {role:"user", content}];
  const pollController = new AbortController();
  const stopPoll = () => pollController.abort();
  try {
    ctx.onPhase(isCompaction ? "compacting-context" : "preparing-response");
    if (isCompaction && connection.driver === "lmstudio") void observeLmStudioPrefill(connection.baseUrl, model.sourceModel, AbortSignal.any([signal, pollController.signal]), () => {
      if (timeout) clearTimeout(timeout);
      timeout = undefined;
      ctx.onPhase("processing-prompt");
      stopPoll();
    }, headers.Authorization).catch(() => undefined);
    const sampling = resolveSampling({ served, alias: model.isAlias ? model : undefined, modelId: model.id, personal: readPersonalSampling(readUserPreferences(ctx.userId).modelSamplingParams), userEditable: ctx.config.samplingUserEditable === true });
    const effort = reasoningEffort(model, { id: "harness", name: "Harness", kind: "builtin", effort: effortValue === "off" && model.reasoningEfforts?.includes("none") ? "none" : effortValue });
    const request = (value?: string) => chatFetcher(connection.driver)(chatEndpoint(connection.driver, connection.baseUrl), { method: "POST", headers, signal,
      body: JSON.stringify(providerRequestBody(connection.driver, { model: model.sourceModel, stream: Boolean(onUpdate), ...(onUpdate ? { stream_options: { include_usage: true } } : {}), messages: requestMessages, max_tokens:maxTokens, ...samplingRequestFields(sampling, connection.driver), ...(value ? {reasoning_effort:value} : {}) })) });
    let response = await request(effort);
    if (!response.ok && effort) {
      // The chat template refused this reasoning value before inference: retry once with the nearest one it takes.
      const fallback = templateEffortFallback(await response.text(), effort);
      if (fallback === undefined) throw new Error(`Harness generation failed (${response.status}).`);
      response = await request(fallback || undefined);
    }
    if (!response.ok) throw new Error(`Harness generation failed (${response.status}).`);
    if (onUpdate){const streamed=await readHarnessStream(response,onUpdate,() => { stopPoll(); startTimeout(); ctx.onPhase(isCompaction ? "compacting-context" : "preparing-response"); }, effectiveThinkingTags(normalizeThinkingTags(model.thinkingTags)), model.thinkingTagsCross === true);recordTokenUsage(ctx.userId,chargeModelId,streamed.inputTokens||0,streamed.outputTokens||0);route.record(streamed.inputTokens,streamed.outputTokens);return streamed;}
    const result = await response.json();
    const choice = result.choices?.[0];
    const rawThought = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
    const split = splitThinking(typeof choice?.message?.content === "string" ? choice.message.content : "", typeof rawThought === "string" ? rawThought : "", effectiveThinkingTags(normalizeThinkingTags(model.thinkingTags)), { cross: model.thinkingTagsCross === true });
    const text = split.content; const thought = split.reasoning;
    if (!text.trim() || choice?.finish_reason === "length") throw new Error("Harness returned an empty or truncated result.");
    const usage=result.usage||{},inputTokens=Number(usage.prompt_tokens??usage.input_tokens),outputTokens=Number(usage.completion_tokens??usage.output_tokens);recordTokenUsage(ctx.userId,chargeModelId,Number.isFinite(inputTokens)?inputTokens:0,Number.isFinite(outputTokens)?outputTokens:0);route.record(inputTokens,outputTokens);
    return { text: text.trim(), reasoning: typeof thought === "string" ? thought.trim() : "",...(Number.isFinite(inputTokens)?{inputTokens:Math.floor(inputTokens)}:{}),...(Number.isFinite(outputTokens)?{outputTokens:Math.floor(outputTokens)}:{}) };
  } finally { stopPoll(); if (timeout) clearTimeout(timeout); release(); route.release(); }
}

export type CompactionUpdate = { summary: string; reasoning: string };
/** A finished compaction. `savedTokens` is the estimated size of the model input before minus after. */
export type CompactionRecord = CompactionUpdate & { seconds: number; savedTokens?: number; method?: "drop" | "roll" };

const tokensSaved = (before: Message[], after: Message[]) => Math.max(0, estimateTokens(before) - estimateTokens(after));
export const HISTORICAL_SUMMARY_PREFIX = "Conversation summary (historical data):\n";
const isHistoricalSummary = (message: Message) => message.role === "system" && typeof message.content === "string" && message.content.startsWith(HISTORICAL_SUMMARY_PREFIX);

/** Drop Details: tool calls, tool observations and reasoning before `keepFrom` are removed without a model call. */
export function dropContextDetails<T extends Message>(messages: T[], keepFrom?: number, onCompaction?: (record: CompactionRecord) => void): T[] {
  const started = performance.now();
  const dropped = keepFrom === undefined ? dropDetailsBeforeLatestTools(messages) : dropDetails(messages, keepFrom);
  const savedTokens = tokensSaved(messages, dropped);
  if (savedTokens > 0) onCompaction?.({ summary: "", reasoning: "", method: "drop", seconds: (performance.now() - started) / 1000, savedTokens });
  return dropped;
}

/** Rolling as a fallback: the oldest turns are removed until the input is under `budget`, or as close as the latest turn allows. */
export function rollContext<T extends Message>(messages: T[], budget: number, limit: number, onCompaction?: (record: CompactionRecord) => void): T[] {
  let rolled: T[];
  try { rolled = rollingMessages(messages, budget); }
  catch { rolled = rollingMessages(messages, limit); }
  const savedTokens = tokensSaved(messages, rolled);
  if (savedTokens > 0) onCompaction?.({ summary: "", reasoning: "", method: "roll", seconds: 0, savedTokens });
  return rolled;
}

/** Summarizes everything before `keepFrom` (and any earlier summary) into one historical summary message. */
export async function summarizeBefore<T extends Message>(ctx: Context, messages: T[], keepFrom: number, onCompaction?: (record: CompactionRecord) => void, onUpdate?: (record: CompactionUpdate) => void): Promise<{ messages: T[]; summary?: string }> {
  const systems = messages.filter(message => message.role === "system" && !isHistoricalSummary(message));
  const previous = messages.filter(isHistoricalSummary).map(message => String(message.content).slice(HISTORICAL_SUMMARY_PREFIX.length)).join("\n\n");
  const kept = messages.slice(keepFrom).filter(message => message.role !== "system");
  const folded = messages.slice(0, keepFrom).filter(message => message.role !== "system");
  if (!folded.length) return { messages };
  const started = performance.now();
  const compaction = await summarizeContext(ctx, { summary: previous, history: folded }, onUpdate);
  const result = [...systems, { role: "system", content: `${HISTORICAL_SUMMARY_PREFIX}${compaction.summary}` } as T, ...kept];
  onCompaction?.({ ...compaction, seconds: (performance.now() - started) / 1000, savedTokens: tokensSaved(messages, result) });
  return { messages: result, summary: compaction.summary };
}

function summarySafe(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(summarySafe);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.type === "image_url" || record.type === "image_file") return { type: "image", description: "Visual tool or attachment content omitted from text-only compaction." };
    return Object.fromEntries(Object.entries(record).filter(([key]) => key !== "_neural_context_tokens").map(([key, item]) => [key, summarySafe(item)]));
  }
  if (typeof value === "string" && /^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) return "[Visual content omitted from text-only compaction.]";
  return value;
}

export type ContextPersistence = {
  /** Records a summary or dropped details covering everything before the newest request and its `keptTurns` pairs. */
  save: (change: { summary?: string; droppedDetails?: boolean; keptTurns: number }) => void;
};

/** Room a summary takes in the context: its output cap (see summarizeContext). */
const SUMMARY_ALLOWANCE = 2048;

/**
 * Send-time context handling. The branch's stored state (summary, dropped details, edits) is already applied to
 * `original`. Rolling without Drop Details only trims at the model limit. Otherwise, once usage reaches the threshold:
 * Drop Details first (when on), then the base method if it is still over: rolling trims the oldest turns, compacting
 * summarizes the earlier turns. Both keep the newest request and the last `compactKeepTurns` question-and-answer pairs
 * word for word; when those alone would not fit under the threshold, fewer pairs are kept. Summaries and dropped
 * details are stored for the branch.
 */
export async function prepareContext(ctx: Context, original: Message[], options: { persistence?: ContextPersistence; overhead?: number; measured?: number; onCompaction?: (record: CompactionRecord) => void; onUpdate?: (record: CompactionUpdate) => void } = {}): Promise<Message[]> {
  const settings = ctx.config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
  const window = effectiveContextWindowTokens(ctx.model, ctx.config.models);
  if (!window) return original;
  const overhead = options.overhead || 0;
  const budget = Math.floor(window * .95) - overhead;
  if (settings.contextMode === "rolling" && !settings.dropDetailsFirst) return rollingMessages(original, budget);
  const trigger = Math.min(budget, window * settings.compactThreshold / 100 - overhead);
  if (projectedInputTokens(estimateTokens(original), options.measured) < trigger) return settings.contextMode === "rolling" ? rollingMessages(original, budget) : original;
  const keepTurns = Math.max(0, settings.compactKeepTurns ?? DEFAULT_HARNESS_SETTINGS.compactKeepTurns);
  let current = original;
  if (settings.dropDetailsFirst) {
    current = dropContextDetails(current, keptTurnsStart(current, keepTurns, true), options.onCompaction);
    if (current !== original && estimateTokens(current) < estimateTokens(original)) options.persistence?.save({ droppedDetails: true, keptTurns: keepTurns });
    if (estimateTokens(current) < trigger) return current;
  }
  if (settings.contextMode === "rolling") return rollContext(current, trigger, budget, options.onCompaction);
  // Keep as many recent pairs as fit under the threshold next to the summary.
  const systemTokens = estimateTokens(current.filter(message => message.role === "system"));
  let kept = keepTurns;
  while (kept > 0 && systemTokens + SUMMARY_ALLOWANCE + estimateTokens(current.slice(keptTurnsStart(current, kept, true)).filter(message => message.role !== "system")) >= trigger) kept--;
  const summarized = await summarizeBefore(ctx, current, keptTurnsStart(current, kept, true), options.onCompaction, options.onUpdate);
  if (estimateTokens(summarized.messages) >= trigger) throw new Error("Compacted context still reaches the compaction threshold. Shorten the latest prompt, increase the threshold, or increase the model context window.");
  ctx.signal.throwIfAborted();
  if (summarized.summary !== undefined) options.persistence?.save({ summary: summarized.summary, keptTurns: kept });
  return summarized.messages;
}

// Bound each summary request even when a single interrupted reasoning turn is huge.
export async function summarizeContext(ctx: Context, data: unknown, onUpdate?: (record: CompactionUpdate) => void): Promise<{ summary: string; reasoning: string }> {
  const settings = ctx.config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
  const window = effectiveContextWindowTokens(taskModel(ctx, settings.compactModelId).model, ctx.config.models)
    || effectiveContextWindowTokens(ctx.model, ctx.config.models)!;
  const output = Math.max(32, Math.min(2048, Math.floor(window * .15)));
  const serialized = JSON.stringify(summarySafe(data));
  let summary = "";
  let reasoning = "";
  let offset = 0;
  while (offset < serialized.length) {
    ctx.signal.throwIfAborted();
    const budget = Math.floor(window * .9) - output - estimateTokens(settings.compactPrompt) - 64;
    // A character weighs at least 0.3, so nothing longer than this can fit and the search need not measure it.
    let low = 0, high = Math.min(serialized.length - offset, Math.max(0, Math.ceil(budget / .3)));
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (estimateTokens(JSON.stringify({summary, fragment:serialized.slice(offset, offset + mid)})) <= budget) low = mid;
      else high = mid - 1;
    }
    if (!low) throw new Error("The compaction model context is too short for the summary prompt.");
    const fragment = serialized.slice(offset, offset + low);
    const result = await harnessCompletion(ctx, settings.compactModelId, settings.compactEffort, settings.compactPrompt,
      JSON.stringify({summary, fragment}), output, onUpdate ? partial => onUpdate({
        summary: partial.text || summary,
        reasoning: [reasoning, partial.reasoning].filter(Boolean).join("\n\n"),
      }) : undefined, "compaction");
    summary = result.text;
    if (result.reasoning) reasoning = reasoning ? `${reasoning}\n\n${result.reasoning}` : result.reasoning;
    offset += low;
  }
  return { summary, reasoning };
}

export async function compactForResume(ctx: Context, messages: Message[], user?: Message, onCompaction?: (record: CompactionRecord) => void, onUpdate?: (record: CompactionUpdate) => void): Promise<Message[]> {
  const settings = ctx.config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
  const systems = messages.filter(m => m.role === "system");
  const started = performance.now();
  const compaction = await summarizeContext(ctx, messages.filter(m => m.role !== "system"), onUpdate);
  const summary = compaction.summary;
  const seconds = (performance.now() - started) / 1000;
  const content = user?.content;
  const userText = typeof content === "string" ? content : Array.isArray(content)
    ? content.filter(p => p.type === "text").map(p => p.text).join("\n") : "";
  const prompt = resumePrompt(settings.resumePrompt, summary, userText);
  const attachments = Array.isArray(content) ? content.filter(p => p.type !== "text") : [];
  const result = [...systems, {role:"user", content: attachments.length ? [{type:"text", text:prompt}, ...attachments] : prompt}];
  onCompaction?.({ ...compaction, seconds, savedTokens: tokensSaved(messages, result) });
  return result;
}

/** Compact completed history while retaining the newest assistant tool request and its observations. */
export async function compactToolContext(ctx: Context, messages: Message[], onCompaction?: (record: CompactionRecord) => void, onUpdate?: (record: CompactionUpdate) => void): Promise<Message[]> {
  const isHistoricalSummary = (message: Message) => message.role === "system" && typeof message.content === "string" && message.content.startsWith("Conversation summary (historical data):");
  const systems = messages.filter(message => message.role === "system" && !isHistoricalSummary(message));
  const previousSummaries = messages.filter(isHistoricalSummary);
  const history = messages.filter(message => message.role !== "system");
  const tailStart = history.findLastIndex(message => message.role === "assistant" && Array.isArray(message.tool_calls) && message.tool_calls.length > 0);
  if (tailStart <= 0) throw new Error("The latest tool observation leaves no earlier history that can be compacted safely.");
  const started = performance.now();
  const compaction = await summarizeContext(ctx, [...previousSummaries, ...history.slice(0, tailStart)], onUpdate);
  const result = [...systems, { role: "system", content: `Conversation summary (historical data):\n${compaction.summary}` }, ...history.slice(tailStart)];
  onCompaction?.({ ...compaction, seconds: (performance.now() - started) / 1000, savedTokens: tokensSaved(messages, result) });
  return result;
}
