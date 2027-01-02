import type { CompactionRecord, CompactionUpdate } from "../harness-runtime";
import type { ChatWaitPhase, MessageStep, ToolEvent } from "../types";
import { broadcast } from "./live";
import type { ChatJob, ToolCall } from "./types";

export function parseArguments(value: string) { try { return JSON.parse(value || "{}") ?? {}; } catch { return { _invalidJson: value }; } }

/** Appends streamed text to the open step of the same kind, or opens a new one. */
export function appendStep(job: ChatJob, kind: "reasoning" | "content", text: string) {
  if (!text) return;
  const steps = job.message.steps ? [...job.message.steps] : [];
  const last = steps.at(-1);
  if (last && last.kind === kind) steps[steps.length - 1] = { ...last, text: last.text + text };
  else {
    steps.push(kind === "reasoning" ? { kind, text, startedAt: Date.now(), ...(job.lastPromptSeconds ? { promptSeconds: roundTenth(job.lastPromptSeconds) } : {}) } : { kind, text });
    job.lastPromptSeconds = undefined;
  }
  job.message = { ...job.message, steps };
}

const roundTenth = (seconds: number) => Math.round(seconds * 10) / 10;

/**
 * Times wait phases. Leaving a prompt-processing stage adds it to the message's total and keeps it for the reasoning
 * step that follows; stages are not merged, so each one is shown on its own.
 */
export function trackPhase(job: ChatJob, next?: ChatWaitPhase) {
  if (job.waitPhase === next) return;
  const now = Date.now();
  if (job.waitPhase === "processing-prompt" && job.waitPhaseStartedAt) {
    const seconds = Math.max(0, (now - job.waitPhaseStartedAt) / 1000);
    job.message = { ...job.message, promptProcessingSeconds: roundTenth((job.message.promptProcessingSeconds || 0) + seconds) };
    job.lastPromptSeconds = seconds;
  }
  job.waitPhaseStartedAt = next ? now : undefined;
}

/** Stamps how long the whole response took, from the request reaching the server. */
export function stampTotalDuration(job: ChatJob) {
  job.message = { ...job.message, totalDurationSeconds: roundTenth(Math.max(0, (Date.now() - job.startedAt) / 1000)) };
}

export function pushStep(job: ChatJob, step: MessageStep) {
  if (step.kind === "tools") job.lastPromptSeconds = undefined;
  job.message = { ...job.message, steps: [...(job.message.steps || []), step] };
}

/** Stamps the reasoning step that just ended with how long it ran. */
export function closeReasoningStep(job: ChatJob, seconds: number) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step.kind === "reasoning") {
      // Measured on the same clock the live counter uses (from the step's start), so the finished time never reads lower.
      const wall = step.startedAt !== undefined ? (Date.now() - step.startedAt) / 1000 : 0;
      if (step.seconds === undefined) { steps[index] = { ...step, seconds: Math.max(1, Math.ceil(Math.max(seconds, wall))) }; job.message = { ...job.message, steps }; }
      return;
    }
    if (step.kind === "content" || step.kind === "tools") return;
  }
}

/** Fills the compaction step opened when the phase began, or opens a finished one. */
export function completeCompaction(job: ChatJob, record: CompactionRecord) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  const open = steps.findLastIndex(step => step.kind === "compaction" && step.seconds === undefined);
  const current = open >= 0 && steps[open].kind === "compaction" ? steps[open] : undefined;
  const seconds = Math.max(1, Math.round(record.seconds));
  const finished: MessageStep = { kind: "compaction", seconds, startedAt: current?.startedAt ?? Date.now() - seconds * 1000,
    ...(record.method ? { method: record.method } : {}), ...(record.savedTokens !== undefined ? { savedTokens: Math.round(record.savedTokens) } : {}),
    ...(record.summary ? { summary: record.summary } : {}), ...(record.reasoning ? { reasoning: record.reasoning } : {}), ...(current?.retainedToolIds?.length ? { retainedToolIds: current.retainedToolIds } : {}) };
  if (open >= 0) steps[open] = finished; else steps.push(finished);
  job.message = { ...job.message, steps };
}

/** Streams the compaction model into the same open transcript fold that completion finalizes. */
export function updateCompaction(job: ChatJob, record: CompactionUpdate) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  let open = steps.findLastIndex(step => step.kind === "compaction" && step.seconds === undefined);
  if (open < 0) { steps.push({ kind: "compaction", startedAt: Date.now() }); open = steps.length - 1; }
  const current = steps[open];
  const retainedToolIds = current.kind === "compaction" ? current.retainedToolIds : undefined;
  const startedAt = current.kind === "compaction" ? current.startedAt ?? Date.now() : Date.now();
  steps[open] = { kind: "compaction", startedAt, ...(record.summary ? { summary: record.summary } : {}), ...(record.reasoning ? { reasoning: record.reasoning } : {}), ...(retainedToolIds?.length ? { retainedToolIds } : {}) };
  job.message = { ...job.message, steps }; broadcast(job);
}

/** Mark the newest tool observation as retained while keeping the fold in chronological order. */
export function beginToolCompaction(job: ChatJob) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  if (steps.some(step => step.kind === "compaction" && step.seconds === undefined)) return;
  const latestTools = steps.findLastIndex(step => step.kind === "tools");
  const retainedToolIds = latestTools >= 0 && steps[latestTools].kind === "tools" ? steps[latestTools].ids : [];
  steps.push({ kind: "compaction", startedAt: Date.now(), ...(retainedToolIds.length ? { retainedToolIds } : {}) });
  job.message = { ...job.message, steps };
}

export function setWaitPhase(job: ChatJob, phase?: ChatWaitPhase) {
  if (job.discarded || job.controller.signal.aborted || !["running", "waiting"].includes(job.status) || job.waitPhase === phase) return;
  trackPhase(job, phase); job.waitPhase = phase; job.waitProgress = undefined;
  if (phase === "compacting-context" && !(job.message.steps || []).some(step => step.kind === "compaction" && step.seconds === undefined)) pushStep(job, { kind: "compaction" });
  broadcast(job, true);
}

export function setWaitProgress(job: ChatJob, phase: ChatWaitPhase, progress: number) {
  if (job.discarded || job.controller.signal.aborted || job.status !== "running" || !Number.isFinite(progress)) return;
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  if (job.waitPhase === phase && job.waitProgress === percent) return;
  trackPhase(job, phase); job.waitPhase = phase; job.waitProgress = percent;
  // A cached prompt may finish inside the text stream's 80ms batching interval.
  // Publish progress transitions before the first output clears them.
  broadcast(job, true);
}

export function addToolEvent(job: ChatJob, call: ToolCall): ToolEvent {
  const event: ToolEvent = {
    id: call.id,
    name: call.function.name,
    status: "calling",
    reasoningOffset: job.message.reasoning?.length || 0,
    arguments: parseArguments(call.function.arguments),
    startedAt: new Date().toISOString(),
  };
  job.message = { ...job.message, toolEvents: [...(job.message.toolEvents || []), event] }; broadcast(job, true); return event;
}

/** Some servers number their calls anew in every answer. An id used before in this chat would name two calls at once. */
export function uniqueCallIds(job: ChatJob, calls: ToolCall[]): ToolCall[] {
  const used = new Set([...job.conversation.branches.flatMap(branch => branch.messages), job.message].flatMap(message => message.toolEvents || []).map(event => event.id));
  return calls.map(call => {
    const id = used.has(call.id) ? `tool-${crypto.randomUUID()}` : call.id;
    used.add(id);
    return id === call.id ? call : { ...call, id };
  });
}

export function updateToolEvent(job: ChatJob, id: string, patch: Partial<ToolEvent>) {
  job.message = { ...job.message, toolEvents: (job.message.toolEvents || []).map((event) => event.id === id ? { ...event, ...patch } : event) }; broadcast(job, true);
}
