import { discardReply, saveReply } from "../conversations";
import type { ChatJob, ChatJobSnapshot } from "./types";

declare global {
  var neuralChatJobs: Map<string, ChatJob> | undefined;
}

export const jobs = globalThis.neuralChatJobs ?? new Map<string, ChatJob>();
globalThis.neuralChatJobs = jobs;
const encoder = new TextEncoder();

export function snapshot(job: ChatJob): ChatJobSnapshot {
  return { conversationId: job.input.conversationId, branchId: job.input.branchId, status: job.status, message: job.message, waitPhase: job.waitPhase, waitProgress: job.waitProgress, ...(job.repetition ? { repetition: job.repetition } : {}), ...(job.unavailableTools?.length ? { unavailableTools: job.unavailableTools } : {}), ...(job.waitPhase && job.waitPhaseStartedAt ? { waitPhaseStartedAt: job.waitPhaseStartedAt } : {}), serverTime: Date.now(), ...(job.error ? { error: job.error } : {}), ...(job.error && job.lmf?.router && job.message.providerFailures?.length ? { errorInCard: true } : {}) };
}

export const frameOf = (value: ChatJobSnapshot | "done") => encoder.encode(`data: ${value === "done" ? "[DONE]" : JSON.stringify(value)}\n\n`);
export const inProgress = (job: ChatJob) => job.status === "running" || job.status === "waiting";

const FRAME_MS = 80, MAX_FRAME_MS = 2_000, MAX_URGENT_FRAME_MS = 500;
/** Every frame is the whole reply, so a long one is sent less often: about this much per second to each viewer. */
const FRAME_BYTES_PER_SECOND = 300_000, SMALL_FRAME_BYTES = 20_000;
/** Connections that watch one reply, and how long one may leave a frame unread before it is closed (it can connect again). */
export const MAX_VIEWERS = 32, STALLED_VIEWER_MS = 60_000;

/** When the next frame is due. Urgent ones (a phase, a tool, a card) do not wait unless the reply is large. */
function frameDue(job: ChatJob, urgent: boolean, now = Date.now()) {
  const { size, at } = job.lastFrame, pace = size / FRAME_BYTES_PER_SECOND * 1000;
  if (urgent) return size < SMALL_FRAME_BYTES ? now : Math.max(now, at + Math.min(MAX_URGENT_FRAME_MS, pace));
  return Math.max(now + FRAME_MS, at + Math.min(MAX_FRAME_MS, pace));
}

export function broadcast(job: ChatJob, immediate = false) {
  if (job.discarded) return;
  if (inProgress(job)) {
    schedulePersist(job);
    const now = Date.now(), due = frameDue(job, immediate, now);
    if (due > now) {
      if (job.broadcastTimer && job.broadcastDue! <= due) return;
      if (job.broadcastTimer) clearTimeout(job.broadcastTimer);
      job.broadcastDue = due;
      job.broadcastTimer = setTimeout(() => { job.broadcastTimer = undefined; publish(job); }, due - now);
      return;
    }
  }
  if (job.broadcastTimer) { clearTimeout(job.broadcastTimer); job.broadcastTimer = undefined; }
  publish(job);
}

/** The frame for the reply as it is now; every viewer gets the same bytes. */
export function currentFrame(job: ChatJob) {
  const frame = frameOf(snapshot(job));
  job.lastFrame = { size: frame.length, at: Date.now() };
  return frame;
}

/**
 * Sends the reply to everyone who reads along. A viewer that has not read its last frame is passed over, so that nothing
 * piles up for it: it gets the newest state once it reads again (see subscribeToChatJob), and is closed if it never does.
 */
function publish(job: ChatJob) {
  if (job.discarded || !job.viewers.size) return;
  const frame = currentFrame(job), now = Date.now();
  for (const viewer of [...job.viewers]) {
    try {
      if ((viewer.controller.desiredSize ?? 0) > 0) { viewer.controller.enqueue(frame); viewer.stalledAt = undefined; }
      else if (now - (viewer.stalledAt ??= now) > STALLED_VIEWER_MS) { job.viewers.delete(viewer); viewer.controller.error(new Error("The viewer stopped reading.")); }
    } catch { job.viewers.delete(viewer); }
  }
}

export async function persist(job: ChatJob) {
  if (job.persistTimer) { clearTimeout(job.persistTimer); job.persistTimer = undefined; }
  const { conversationId, branchId } = job.input, current = () => !job.discarded && jobs.get(conversationId) === job;
  // A looping reply is written again from the start, so nothing of it stays.
  if (job.agentLoop) discardReply(job.userId, conversationId, job.message.id, current);
  else saveReply(job.userId, conversationId, branchId, job.message, current);
}

function schedulePersist(job: ChatJob) {
  if (job.persistTimer) return;
  job.persistTimer = setTimeout(() => { job.persistTimer = undefined; void persist(job).catch(() => undefined); }, 350);
}

export function finishViewers(job: ChatJob) {
  for (const { controller, stalledAt } of job.viewers) {
    try {
      // The last state is for everyone, also for one that is still behind.
      if (stalledAt !== undefined && !job.discarded) controller.enqueue(currentFrame(job));
      controller.enqueue(frameOf("done")); controller.close();
    } catch { /* disconnected browser */ }
  }
  job.viewers.clear();
}

export function discardJob(job: ChatJob) {
  job.discarded = true; job.controller.abort();
  if (job.persistTimer) clearTimeout(job.persistTimer);
  if (job.broadcastTimer) clearTimeout(job.broadcastTimer);
  if (job.expiryTimer) clearTimeout(job.expiryTimer);
  finishViewers(job); job.waiting.clear(); job.unregister?.();
  if (jobs.get(job.input.conversationId) === job) jobs.delete(job.input.conversationId);
}

/** How long a finished reply can still be read from memory, and how many of them are kept at most. */
const FINISHED_MS = 60_000, MAX_FINISHED = 64;

/** A reply that ended: lets go of the chat's history and keeps the rest for pages that are about to ask for it. */
export function retireJob(job: ChatJob) {
  job.waiting.clear();
  job.input = { ...job.input, messages: [] };
  job.conversation = { ...job.conversation, branches: [] };
  if (job.discarded || jobs.get(job.input.conversationId) !== job) return;
  job.expiryTimer = setTimeout(() => discardJob(job), FINISHED_MS);
  job.expiryTimer.unref();
  const finished = [...jobs.values()].filter(item => item.expiryTimer);
  for (const stale of finished.slice(0, Math.max(0, finished.length - MAX_FINISHED))) discardJob(stale);
}
