import { chatEndpoint, chatHeaders, envApiKey } from "../connection-drivers";
import { routeConnection } from "../connection-routing";
import { loadContextState } from "../context-store";
import { contextUsage } from "../context-usage";
import { settlePendingTools } from "../conversation-messages";
import { DEFAULT_HARNESS_SETTINGS, estimateTokens } from "../harness";
import { deleteRemoteLmfSession, lmfSessionTtlMs, routedModelLabel, storedLmfSession } from "../lmf";
import { presetEffortValue } from "../model-edits";
import { describeModelError, ModelServerError } from "../model-errors";
import { assertPlanAccess, recordTokenUsage, releasePlanAdmission, remainingPlanOutputTokens } from "../plans";
import { samplingRequestFields } from "../sampling-params";
import type { HarnessSettings } from "../types";
import { broadcast, finishViewers, persist, retireJob } from "./live";
import { loopLimit } from "./loop-watch";
import { modelSlot } from "./model-slot";
import { ReplyContext, type Room } from "./reply-context";
import { writeImageReply } from "./reply-image";
import { composePrompt, type ReplyPrompt } from "./reply-prompt";
import { chooseModel, describeRequest, type ReplyRequest } from "./reply-request";
import { writeTitle } from "./reply-title";
import { requestLanguage } from "./request";
import { streamTurn, type TurnResult } from "./stream";
import { readCalls, runToolCalls } from "./tool-round";
import { closeReasoningStep, pushStep, stampTotalDuration, trackPhase } from "./transcript";
import type { ChatJob, UpstreamMessage } from "./types";

/** When the reply began, and how long its model has been reasoning in all rounds so far. */
type Timing = { startedAt: number; reasoningSeconds: number };

/**
 * Writes one reply, from its request to its end. Never throws: whatever goes wrong becomes the reply's status and error.
 * The steps: reply-request (which model, where, how), reply-prompt (what it is told and which tools it has), then
 * rounds of an answer (stream) and its tool calls (tool-round), with reply-context keeping the input inside the window.
 */
export async function writeReply(job: ChatJob) {
  const timing: Timing = { startedAt: performance.now(), reasoningSeconds: 0 };
  let releaseRoute: (() => void) | undefined;
  try {
    const chosen = await chooseModel(job);
    const route = await routeConnection(chosen.configured, process.env.OPENAI_API_KEY || "");
    releaseRoute = route.release;
    const request = describeRequest(job, chosen, route);
    if (request.model.imageGeneration === true) await writeImageReply(job, request, timing.startedAt);
    else await writeTextReply(job, request, timing);
    endReply(job, "completed");
    await persist(job); broadcast(job, true); finishViewers(job);
  } catch (error) {
    await failReply(job, error, timing);
  } finally {
    settleReply(job);
    job.releaseSlot?.();
    releaseRoute?.();
    retireJob(job);
  }
}

async function writeTextReply(job: ChatJob, request: ReplyRequest, timing: Timing) {
  const { config, connection } = request, harness = config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
  const prompt = await composePrompt(job, request, harness);
  if (harness.titleTiming === "before") await writeTitle(job, harness, prompt.harnessContext);
  const context = new ReplyContext(job, request, harness, prompt);
  await context.prepare();
  const headers = chatHeaders(connection, envApiKey(connection.driver), job.input.conversationId);
  const slot = modelSlot(job, request, headers), loops = loopLimit(job, config.preferences.language);
  job.releaseSlot = slot.give;
  openLmfSession(job, request, headers);
  await slot.take();
  /** Asks for the same answer again after one that repeated itself; it is not part of the history. */
  let note: UpstreamMessage | undefined;
  // Only a round whose tools ran counts. An answer that is asked for again or taken up again stays in its round.
  for (let round = 0; round < config.toolSettings.maxToolRounds;) {
    const room = await context.makeRoom(round, slot);
    const maxTokens = outputLimit(job, request, harness, context.outputRoom(room));
    await slot.take();
    const before = job.message;
    job.turnStart = { content: before.content.length, reasoning: before.reasoning?.length || 0 };
    let result: TurnResult;
    try { result = await streamTurn(job, requestBody(request, context, maxTokens, note), headers, turnOptions(request, context, room)); }
    catch (error) { await context.recover(error, round, room, maxTokens, slot); continue; }
    timing.reasoningSeconds += result.reasoningDurationSeconds;
    await countUsage(job, request, result, headers);
    const measured = context.measuredInput(result);
    if (job.turnLoop) {
      // Only this answer is written again. The tools before it ran once, and their results stay in the history.
      const loop = job.turnLoop; job.turnLoop = undefined;
      loops.caught(loop);
      job.message = { ...job.message, content: before.content, reasoning: before.reasoning, steps: before.steps };
      job.repetitionCheck = { size: 0, at: 0 };
      note = { role: "user", content: "[Automatic note] Your last answer was cut off because it kept repeating the same text. Everything before it still stands, including the tools you ran. Go on from there without repeating yourself." };
      broadcast(job, true); continue;
    }
    note = undefined;
    if (result.compact) { await context.resume(result, room, slot); continue; }
    if (!result.calls.length) {
      closeReasoningStep(job, timing.reasoningSeconds);
      completeMessage(job, context, result, measured, timing);
      if (measured) calibrate(job, prompt, context, result, measured);
      slot.give();
      if (harness.titleTiming === "after") await writeTitle(job, harness, prompt.harnessContext);
      return;
    }
    const calls = readCalls(job, result.calls);
    context.addAnswer({ role: "assistant", content: result.content, ...(result.reasoning ? { reasoning_content: result.reasoning } : {}), tool_calls: calls.map(item => item.call) }, measured && measured + (result.usage.outputTokens || 0));
    closeReasoningStep(job, result.reasoningDurationSeconds);
    pushStep(job, { kind: "tools", ids: calls.map(({ call }) => call.id) });
    broadcast(job, true);
    await runToolCalls(job, calls, { tools: prompt.tools, slot, loops, finishReason: result.finishReason }, message => context.messages.push(message));
    // Tools whose full definitions were just read (MCP on demand) are offered with them from the next request on.
    context.tools = prompt.tools.definitions;
    round += 1;
  }
  throw new Error("The model repeated tool calls too many times.");
}

/** For LMFuseFramework connections: the session this chat continues. The first turn opens one. */
function openLmfSession(job: ChatJob, { connection, model, base }: ReplyRequest, headers: Record<string, string>) {
  job.lmf = undefined;
  if (connection.driver !== "lmf") return;
  const { conversationId } = job.input, stored = storedLmfSession(conversationId, connection.id, model.sourceModel);
  const sessionId = storedLmfSession(conversationId, connection.id, model.sourceModel, lmfSessionTtlMs(connection));
  // A session idle past the TTL is deleted on the server and replaced; the chat continues from its full history.
  if (stored && !sessionId) void deleteRemoteLmfSession(connection, headers, stored).catch(() => undefined);
  job.lmf = { connection, model: model.sourceModel, sessionId, names: base, router: base.routerModel === true };
}

/** The most this request may write: the harness setting, what fits into the window and what the plan has left. Undefined: no cap. */
function outputLimit(job: ChatJob, { model, chargeModelId }: ReplyRequest, harness: HarnessSettings, room: number) {
  const plan = remainingPlanOutputTokens(job.userId, chargeModelId, assertPlanAccess(job.userId, model.id, model.sourceModel));
  // 0 from the other two means "no cap"; only an exhausted plan allowance stops the request.
  if (plan !== undefined && plan <= 0) throw new Error("토큰 출력 한도에 도달했습니다.");
  const caps = [harness.maxOutputTokens, room].filter(cap => cap > 0);
  if (plan !== undefined) caps.push(plan);
  return caps.length ? Math.min(...caps) : undefined;
}

function requestBody({ connection, model, sampling, effort }: ReplyRequest, { messages, tools }: ReplyContext, maxTokens: number | undefined, note: UpstreamMessage | undefined): Record<string, unknown> {
  return {
    _endpoint: chatEndpoint(connection.driver, connection.baseUrl), _driver: connection.driver,
    model: model.sourceModel, messages: note ? [...messages, note] : messages,
    ...(maxTokens ? { max_tokens: maxTokens } : {}), stream: true, stream_options: { include_usage: true },
    ...samplingRequestFields(sampling, connection.driver), ...(effort ? { reasoning_effort: effort } : {}),
    ...(tools.length ? { tools, tool_choice: "auto" } : {}),
  };
}

function turnOptions({ connection, model, preset, sampling, chargeModelId }: ReplyRequest, context: ReplyContext, room: Room) {
  const native = connection.driver === "lmstudio" ? { baseUrl: connection.baseUrl, effort: presetEffortValue(model, preset), sampling } : undefined;
  return { native, threshold: context.cutAt(room), baseInput: room.projected, chargeModelId };
}

/** Charges one answer to the account, the address that gave it and the reply's totals. */
async function countUsage(job: ChatJob, { base, route, chargeModelId }: ReplyRequest, { usage, chargedUsage }: TurnResult, headers: Record<string, string>) {
  recordTokenUsage(job.userId, chargeModelId, chargedUsage.inputTokens, chargedUsage.outputTokens);
  job.usageTotals = { input: (job.usageTotals?.input || 0) + (usage.inputTokens || 0), output: (job.usageTotals?.output || 0) + (usage.outputTokens || 0) };
  // A routing model names the provider and model that actually answered this turn.
  if (job.lmf?.sessionId && base.routerModel) {
    const routed = await routedModelLabel(job.lmf.connection, headers, job.lmf.sessionId, base).catch(() => undefined);
    if (routed) { job.message = { ...job.message, routedModel: routed }; broadcast(job, true); }
  }
  route.record(chargedUsage.inputTokens, chargedUsage.outputTokens);
}

/** The counters under the finished reply. `measured` is its last input as the server counted it. */
function completeMessage(job: ChatJob, context: ReplyContext, { usage, content, finishReason, visibleDurationSeconds }: TurnResult, measured: number | undefined, { startedAt, reasoningSeconds }: Timing) {
  const toolEvents = job.message.toolEvents?.map(event => event.result && typeof event.result === "object" && Number.isFinite(Number((event.result as Record<string, unknown>).contextTokens))
    ? { ...event, result: { ...(event.result as Record<string, unknown>), contextTokensConsumed: true } } : event);
  job.message = {
    ...job.message, ...(toolEvents ? { toolEvents } : {}), ...usage,
    contextTokens: (measured ?? estimateTokens(context.messages)) + (usage.outputTokens ?? estimateTokens(content)),
    reasoningDurationSeconds: job.message.reasoning ? Math.max(1, reasoningSeconds) : undefined,
    completionDurationSeconds: visibleDurationSeconds,
    ...(finishReason === "length" || finishReason === "content_filter" ? { finishReason } : {}),
    timeToFirstTokenSeconds: Math.max(0, (performance.now() - startedAt - (visibleDurationSeconds || 0) * 1000) / 1000),
  };
}

/** The donut calibrates its estimate with this reply's real context (see StoredMessage.contextCalibration). */
function calibrate(job: ChatJob, prompt: ReplyPrompt, { tools }: ReplyContext, { usage }: TurnResult, measured: number) {
  try {
    const { branchId, sendReasoning } = job.input;
    const reasoningDropped = sendReasoning ? 0 : usage.reasoningTokens || 0;
    const real = measured + Math.max(0, (usage.outputTokens || 0) - reasoningDropped);
    const earlier = job.conversation.branches.find(branch => branch.id === branchId)?.messages || [];
    const history = [...earlier.filter(message => message.id !== job.message.id), job.message];
    const estimate = contextUsage(history, sendReasoning === true, "", prompt.systemPrompt, 0, loadContextState(branchId), { definitions: tools.length ? estimateTokens(tools) : 0 }, false);
    const counted = estimate.response + estimate.reasoning;
    if (estimate.total > counted) job.message = { ...job.message, contextCalibration: { real, estimated: estimate.total - counted, counted } };
  } catch (error) { console.warn("Context calibration skipped:", error); }
}

function endReply(job: ChatJob, status: "completed" | "stopped" | "error") {
  trackPhase(job); stampTotalDuration(job);
  job.waitPhase = undefined; job.waitProgress = undefined; job.status = status;
}

/** The reply was stopped or went wrong: what was written is kept, with the calls that never finished marked as such. */
async function failReply(job: ChatJob, error: unknown, { reasoningSeconds }: Timing) {
  const stopped = (error as Error).name === "AbortError" || job.controller.signal.aborted;
  job.message = settlePendingTools([job.message])[0];
  endReply(job, stopped ? "stopped" : "error");
  if (!stopped && error instanceof ModelServerError) console.warn(`The model server refused a request of ${job.input.conversationId} (HTTP ${error.status}): ${error.detail.slice(0, 4000)}`);
  job.error = stopped ? undefined : describeModelError(error, { admin: job.userRole !== "user", language: requestLanguage(job.input.clientContext) });
  if (job.message.reasoning) job.message.reasoningDurationSeconds ||= Math.max(1, reasoningSeconds);
  await persist(job).catch(() => undefined); broadcast(job, true); finishViewers(job);
}

/** Frees the account's slot and tells whoever started the reply how it ended. */
function settleReply(job: ChatJob) {
  const { status, error, message } = job, result = { status, content: message.content, error };
  if (!job.agent && !job.scheduled) releasePlanAdmission(job.userId);
  try { job.scheduled?.onSettled?.({ ...result, messageId: message.id }); }
  catch (error) { console.error("Scheduled task settle handler failed", error); }
  try { job.agent?.onSettled?.({ ...result, looped: Boolean(job.agentLoop), loop: job.agentLoop ?? job.turnLoop, usage: job.usageTotals, modelName: message.routedModel || message.modelName }); }
  catch (error) { console.error("Agent settle handler failed", error); }
}
