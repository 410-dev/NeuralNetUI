import type { ModelContentPart } from "../document-processing";
import { VISUAL_TOOL_CONTENT_PREFIX } from "../harness";
import { detectToolCallRepetition } from "../repetition.ts";
import type { ResolvedTools } from "../tools";
import type { ToolExecution } from "../tools/types";
import { finishedCalls, ownArguments, type LoopLimit } from "./loop-watch";
import type { ModelSlot } from "./model-slot";
import { addToolEvent, parseArguments, setWaitPhase, uniqueCallIds, updateToolEvent } from "./transcript";
import type { ChatJob, ToolCall, UpstreamMessage } from "./types";

/** A call as it goes into the history, with its arguments read. `cutOff`: they were no valid JSON. */
export type ReadCall = { call: ToolCall; args: Record<string, unknown>; cutOff: boolean };

/** A call cut off in the middle stays in the history as valid JSON, which every server can read. */
export function readCalls(job: ChatJob, calls: ToolCall[]): ReadCall[] {
  return uniqueCallIds(job, calls).map(call => {
    const args = parseArguments(call.function.arguments), cutOff = typeof args === "object" && "_invalidJson" in args;
    return { args, cutOff, call: cutOff ? { ...call, function: { ...call.function, arguments: JSON.stringify(args) } } : call };
  });
}

type Round = { tools: ResolvedTools; slot: ModelSlot; loops: LoopLimit; finishReason?: string };

/** Runs the calls of one answer, one after the other, and hands each result to the history through `add`. */
export async function runToolCalls(job: ChatJob, calls: ReadCall[], { tools, slot, loops, finishReason }: Round, add: (message: UpstreamMessage) => void) {
  const pictures: ModelContentPart[] = [];
  for (const item of calls) {
    // A reply stopped mid-way (the person, or the agent's loop detection) runs none of its remaining calls.
    if (job.controller.signal.aborted) throw Object.assign(new Error("The reply was stopped."), { name: "AbortError" });
    const { id, function: { name } } = item.call, answer = (content: string) => add({ role: "tool", tool_call_id: id, name, content });
    const loop = job.agent && detectToolCallRepetition(finishedCalls(job), job.repetitionRules, { name, arguments: ownArguments(item.args) });
    addToolEvent(job, item.call);
    const refusal = item.cutOff ? cutOffNote(finishReason === "length")
      : loop ? `Not run: you made the same call${loop.kind === "paragraph" ? "" : "s"} ${loop.count} times in a row with the same results. Do something else, or finish with what you have.` : undefined;
    if (refusal) {
      const result = { executed: false, error: refusal };
      finishCall(job, id, "error", result);
      answer(JSON.stringify(result));
      if (loop) loops.caught(loop);
      continue;
    }
    // Some providers wait for approval or run a model call of their own. Do not hold this chat's residency lease through
    // either (a serial residency policy would self-deadlock).
    if (tools.releasesModel(name)) slot.give();
    const { result, content = [] } = await runCall(job, item, tools);
    answer(content.filter(part => part.type === "text").map(part => part.text).join("\n\n") || JSON.stringify(result));
    const images = content.filter(part => part.type === "image_url" || part.type === "image_file");
    if (images.length) pictures.push({ type: "text", text: `${VISUAL_TOOL_CONTENT_PREFIX}${name} tool:` }, ...images);
  }
  if (pictures.length) add({ role: "user", content: pictures });
}

const cutOffNote = (atLimit: boolean) => `The arguments were not valid JSON${atLimit ? " because your output reached its length limit in the middle of the call" : ""}, so the tool was not run. Call it again with complete arguments${atLimit ? ", shorter or split over several calls" : ""}.`;

const finishCall = (job: ChatJob, id: string, status: "completed" | "error", result: unknown) => updateToolEvent(job, id, { status, result, completedAt: new Date().toISOString() });

/** Runs one call. It can be cancelled (by the person, or after the agent's time limit) while the reply goes on. */
async function runCall(job: ChatJob, { call, args }: ReadCall, tools: ResolvedTools): Promise<ToolExecution> {
  const abort: { controller: AbortController; reason?: string } = { controller: new AbortController() }, { signal } = abort.controller;
  (job.toolAborts ??= new Map()).set(call.id, abort);
  const cancelledResult = (): ToolExecution => ({ result: { cancelled: true, error: `The tool call was ${abort.reason || "cancelled"} before it finished. Continue without its result.` } });
  const cancelled = new Promise<ToolExecution>(resolve => signal.addEventListener("abort", () => resolve(cancelledResult()), { once: true }));
  const stopTimer = limitCallTime(job, call.id);
  try {
    const execution = await Promise.race([tools.execute(call.function.name, args, {
      callId: call.id, rawArguments: call.function.arguments, signal: AbortSignal.any([job.controller.signal, signal]),
      updateEvent: patch => updateToolEvent(job, call.id, patch), waitForUser: () => waitForBrowser(job, call), setWaitPhase: phase => setWaitPhase(job, phase),
    }), cancelled]);
    // A cancelled call may have been waiting for the person: nobody has to answer it any more.
    if (signal.aborted) job.waiting.delete(call.id);
    finishCall(job, call.id, signal.aborted ? "error" : "completed", execution.result);
    if (signal.aborted) job.status = "running";
    return execution;
  } catch (error) {
    if ((error as Error).name === "AbortError" && job.controller.signal.aborted) throw error;
    const execution = signal.aborted ? cancelledResult() : { result: { error: error instanceof Error ? error.message : "Tool execution failed." } };
    finishCall(job, call.id, "error", execution.result);
    return execution;
  } finally { stopTimer(); job.toolAborts?.delete(call.id); }
}

const TIME_CHECK_MS = 5000;

/** Cancels a call of the agent that runs longer than it may. Time spent waiting for the person's approval does not count. */
function limitCallTime(job: ChatJob, id: string) {
  const limit = job.agent?.toolTimeoutMs; let used = 0;
  if (!limit) return () => undefined;
  const timer = setInterval(() => {
    if (job.message.toolEvents?.find(event => event.id === id)?.status !== "waiting") used += TIME_CHECK_MS;
    if (used >= limit) cancelChatTool(job, id, `stopped after the ${Math.round(limit / 60_000)}-minute time limit`);
  }, TIME_CHECK_MS);
  return () => clearInterval(timer);
}

/** Cancels one running tool call; the model receives a "cancelled" result and the reply continues. */
export function cancelChatTool(job: ChatJob, toolCallId: string, reason = "cancelled by the person") {
  const entry = job.toolAborts?.get(toolCallId);
  if (!entry || entry.controller.signal.aborted) return false;
  entry.reason = reason; entry.controller.abort();
  return true;
}

/** Shows the call as waiting for the person and returns what they answer. */
function waitForBrowser(job: ChatJob, call: ToolCall) {
  job.controller.signal.throwIfAborted();
  // A person may take hours to answer, and others wait for the model meanwhile.
  job.releaseSlot?.();
  job.status = "waiting"; updateToolEvent(job, call.id, { status: "waiting" });
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => { job.waiting.delete(call.id); reject(new DOMException("Stopped", "AbortError")); };
    job.waiting.set(call.id, (value) => {
      job.controller.signal.removeEventListener("abort", abort); job.waiting.delete(call.id); job.status = "running";
      // Input has been accepted: immediately replace the approval/question UI with the active
      // tool state instead of leaving a stale approval card mounted until execution finishes.
      updateToolEvent(job, call.id, { status: "calling" }); resolve(value);
    });
    job.controller.signal.addEventListener("abort", abort, { once: true });
  });
}
