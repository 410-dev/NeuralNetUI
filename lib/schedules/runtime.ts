import { randomUUID } from "node:crypto";
import { db } from "../database";
import { readConfig } from "../config";
import { readUserPreferences } from "../auth";
import { readConversation, renameConversation, writeConversation } from "../conversations";
import { chatReplying, getChatJob, runtimeModel, startChatJob, stopChatJob } from "../chat-runtime";
import { connectionForModel } from "../connection-drivers";
import { planAgentAccess } from "../plans";
import { agentConversation, advanceAgentSchedule, deferAgentSchedule, endAgentSchedule, failInterruptedSchedules, getAgentSchedule, recordScheduleOutcome, type AgentSchedule } from "../agent/store";
import { agentClock } from "../agent/defaults";
import { requestToolState } from "../tools/state";
import type { Conversation, StoredMessage, UserRole } from "../types";
import { scheduleConditionLines, takeScheduleControl } from "./control";
import { createScheduleRun, failInterruptedScheduleRuns, finishScheduleRun, getScheduleRun, recentScheduleRunCount } from "./store";
import { SCHEDULED_TASKS_PROVIDER_ID } from "./tool";

/** Chat runs one account may start in an hour, across all its tasks. */
export const SCHEDULE_RUNS_PER_HOUR = 60;
/** A due run whose chat is busy waits a minute at a time, this many times, before it counts as failed. */
const MAX_DEFERS = 30;
/** A run still waiting for a tool approval after this long is stopped. */
const APPROVAL_WAIT_LIMIT_MS = 6 * 3600_000;
const nowIso = () => new Date().toISOString();
const id = (prefix: string) => `${prefix}-${randomUUID()}`;

type Active = { userId: string; scheduleId: string; conversationId: string; title: string; startedAt: number; missingSince?: number; waitingSince?: number; notifiedWaiting?: boolean };
type State = { active: Map<string, Active>; viewing: Map<string, number>; starting: Set<string> };
declare global { var neuralScheduleRuntime: State | undefined; }
const state: State = globalThis.neuralScheduleRuntime ??= { active: new Map(), viewing: new Map(), starting: new Set() };

/** The browser reports that this chat is open, so a result there needs no push notification. */
export function markChatViewed(userId: string, conversationId: string) { state.viewing.set(`${userId}:${conversationId}`, Date.now()); }
const viewing = (userId: string, conversationId: string) => Date.now() - (state.viewing.get(`${userId}:${conversationId}`) ?? 0) < 45_000;

/** Whether a scheduled run is writing into this chat right now, or about to. */
export function scheduledRunIn(conversationId: string) {
  if (state.starting.has(conversationId)) return true;
  for (const run of state.active.values()) if (run.conversationId === conversationId) return true;
  return false;
}

function userRole(userId: string): UserRole {
  return ((db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role?: UserRole } | undefined)?.role) ?? "user";
}

const korean = (userId: string) => readUserPreferences(userId).language !== "en";

async function push(userId: string, payload: { title: string; body: string; url: string; tag: string; urgent?: boolean }) {
  try { const { pushToUser } = await import("../agent/push"); await pushToUser(userId, payload); }
  catch (error) { console.warn("Scheduled task push failed", error instanceof Error ? error.message : error); }
}

/** The model a run uses: the task's own, else the chat's, else the account default, else the first one it may use. */
async function modelFor(userId: string, preferred: Array<string | undefined>, pinned?: string) {
  const config = await readConfig();
  const prefs = readUserPreferences(userId) as { defaultModelId?: string; aliasBaseModelIds?: Record<string, string> };
  // A pinned model is used or the run fails: it never falls back to another one.
  const candidates = pinned ? [pinned] : [...preferred, prefs.defaultModelId, ...config.models.filter(model => model.visible !== false && !model.imageGeneration).map(model => model.id)];
  for (const modelId of [...new Set(candidates.filter((value): value is string => Boolean(value)))]) {
    try {
      const aliasBaseModelId = prefs.aliasBaseModelIds?.[modelId];
      const { selected, base } = runtimeModel(config, { modelId, aliasBaseModelId }, userId);
      if (selected.imageGeneration || !connectionForModel(config.connections, base)) continue;
      return { model: selected, aliasBaseModelId: selected.isAlias ? aliasBaseModelId : undefined };
    } catch { /* not usable for this account: try the next */ }
  }
  if (pinned) { const name = config.models.find(model => model.id === pinned)?.name || pinned; throw new Error(korean(userId) ? `고정한 모델(${name})을 지금 쓸 수 없습니다. 모델이 연결되어 있는지 확인하거나 작업의 모델 고정을 바꿔 주세요.` : `The pinned model (${name}) is not available now. Check its connection or change the task's pinned model.`); }
  throw new Error(korean(userId) ? "이 계정이 쓸 수 있는 모델이 없습니다." : "No model is available to this account.");
}

function plain(text: string) {
  return text.replace(/```[\s\S]*?```/g, " ").replace(/[#>*_`~|]/g, "").replace(/\[(.*?)\]\(.*?\)/g, "$1").replace(/\s+/g, " ").trim();
}

/** The model-only line in front of a run's message: what started it, which run, the time, its conditions. */
function runPrefix(task: AgentSchedule, runNumber: number, inNewChat: boolean) {
  const lines = [
    `[Scheduled task "${task.title}" · run ${runNumber}${task.maxRuns ? ` of at most ${task.maxRuns}` : ""} · ${agentClock(new Date(), task.timeZone)}]`,
    task.mode === "wake"
      ? "This is a wake-up scheduled earlier in this chat. Pick the work back up from where the conversation left off; the message says why the wake-up was set. The person did not type it and may not be watching: write what they should read when they come back."
      : `This message was sent automatically by a scheduled task the person set up${inNewChat ? "" : " in this chat"}. They did not type it now and may not be watching: answer it as written so they can read the result later.`,
    scheduleConditionLines(task),
  ];
  return lines.filter(Boolean).join("\n");
}

/** Records a run that could not start and moves the task on (or ends it when the cause is permanent). */
function failStart(task: AgentSchedule & { userId: string }, error: string, options: { advance: boolean; end?: "chat_deleted" | "failed" }) {
  createScheduleRun(task.userId, { scheduleId: task.id, conversationId: task.conversationId, status: "failed", error });
  recordScheduleOutcome(task.id, { status: "failed", error });
  if (options.end) endAgentSchedule(task.userId, task.id, options.end);
  else if (options.advance) advanceAgentSchedule(task.id);
  if (task.notify !== false) void push(task.userId, { title: `${korean(task.userId) ? "예약 작업 실패" : "Scheduled task failed"} · ${task.title}`, body: error.slice(0, 300), url: task.conversationId ? `/chat/${task.conversationId}` : "/?schedules=1", tag: `schedule-${task.id}` });
}

/** After this long without its reply job a run is given up; a reply that was only cut off settles long before. */
const MISSING_JOB_LIMIT_MS = 60_000;

/**
 * Runs a due chat task: its message goes into its chat (or a new chat) and the chat's model answers there, with the
 * chat's tools minus those only a watching browser can answer. `manual` runs (Run now) leave the timing alone. The chat
 * is reserved from the busy check until the reply runs, so the clock and Run now never start two runs in it.
 */
export async function runChatSchedule(task: AgentSchedule & { userId: string }, options: { manual?: boolean } = {}): Promise<ChatScheduleStart> {
  const reserved = task.conversationId && !scheduledRunIn(task.conversationId) ? task.conversationId : undefined;
  if (reserved) state.starting.add(reserved);
  try { return await startChatSchedule(task, options, Boolean(task.conversationId && !reserved)); }
  finally { if (reserved) state.starting.delete(reserved); }
}

type ChatScheduleStart = { started: boolean; conversationId?: string; reason?: string };

async function startChatSchedule(task: AgentSchedule & { userId: string }, options: { manual?: boolean }, taken: boolean): Promise<ChatScheduleStart> {
  const { userId } = task;
  const ko = korean(userId);
  if (!planAgentAccess(userId).enabled) { if (!options.manual) failStart(task, ko ? "현재 플랜에서는 예약 작업을 실행할 수 없습니다." : "The plan does not allow scheduled tasks.", { advance: true }); return { started: false, reason: "plan" }; }
  if (recentScheduleRunCount(userId) >= SCHEDULE_RUNS_PER_HOUR) { failStart(task, ko ? `한 시간에 ${SCHEDULE_RUNS_PER_HOUR}번까지만 실행할 수 있습니다.` : `At most ${SCHEDULE_RUNS_PER_HOUR} runs an hour.`, { advance: !options.manual }); return { started: false, reason: "rate" }; }
  let conversation: Conversation | null = null;
  if (task.conversationId) {
    conversation = await readConversation(task.conversationId, userId);
    if (!conversation || agentConversation(task.conversationId)) { failStart(task, ko ? "작업을 실행할 채팅이 삭제되어 작업을 끝냈습니다." : "The task's chat was deleted, so the task ended.", { advance: false, end: "chat_deleted" }); return { started: false, reason: "deleted" }; }
  }
  let resolved: Awaited<ReturnType<typeof modelFor>>;
  try { resolved = await modelFor(userId, [conversation?.modelId], task.modelId); }
  catch (error) { failStart(task, error instanceof Error ? error.message : String(error), { advance: !options.manual }); return { started: false, reason: "model" }; }
  if (task.conversationId) {
    // Read again after the wait above: what the person wrote meanwhile stays, and nothing waits between the busy check
    // and the slot being taken.
    conversation = await readConversation(task.conversationId, userId);
    if (!conversation) return { started: false, reason: "deleted" }; // just now: the next tick ends the task
    if (taken || chatReplying(task.conversationId)) {
      if (options.manual) return { started: false, reason: "busy" };
      if ((task.deferCount ?? 0) < MAX_DEFERS) { deferAgentSchedule(task.id, 60_000); recordScheduleOutcome(task.id, { status: "deferred", error: null }); return { started: false, reason: "busy" }; }
      failStart(task, ko ? "채팅이 30분 동안 계속 응답 중이어서 이번 실행을 건너뛰었습니다." : "The chat stayed busy for 30 minutes, so this run was skipped.", { advance: true });
      return { started: false, reason: "busy" };
    }
  }
  // The slot is used up before the reply starts, so the next tick does not run it again.
  const runNumber = (task.runCount ?? 0) + 1;
  if (!options.manual && !advanceAgentSchedule(task.id, Date.now(), task.nextRunAt)) return { started: false, reason: "moved" };
  const stamp = nowIso();
  const prefs = readUserPreferences(userId) as { defaultReasoningPresetId?: string; enabledTools?: unknown; language?: "ko" | "en" };
  if (!conversation) {
    const branchId = id("branch");
    conversation = await writeConversation({ id: id("chat"), title: task.title.slice(0, 200), modelId: resolved.model.id, activeBranchId: branchId, createdAt: stamp, updatedAt: stamp, branches: [{ id: branchId, name: "Main", messages: [], createdAt: stamp, updatedAt: stamp }] }, userId);
    renameConversation(conversation.id, userId, task.title.slice(0, 200));
  }
  const branch = conversation.branches.find(item => item.id === conversation!.activeBranchId) ?? conversation.branches[0];
  const run = createScheduleRun(userId, { scheduleId: task.id, conversationId: conversation.id });
  const mark = { id: task.id, title: task.title, runId: run.id, mode: task.mode ?? "prompt" } as const;
  const message: StoredMessage = { id: id("user"), role: "user", content: task.instructions, createdAt: stamp, contextPrefix: runPrefix(task, runNumber, !task.conversationId), scheduledTask: mark };
  const assistantMessageId = id("assistant");
  branch.messages = [...branch.messages, message];
  branch.updatedAt = conversation.updatedAt = stamp;
  try { await writeConversation(conversation, userId); }
  catch (error) { finishScheduleRun(run.id, { status: "failed", error: String(error) }); recordScheduleOutcome(task.id, { status: "failed", error: String(error) }); return { started: false, reason: "write" }; }
  db.prepare("UPDATE schedule_runs SET user_message_id = ?, assistant_message_id = ? WHERE id = ?").run(message.id, assistantMessageId, run.id);
  recordScheduleOutcome(task.id, { status: "running", error: null });
  // The tools of the chat the task was made in; else the account's default tool switches; else each tool's default.
  const tools = requestToolState(task.toolState ?? prefs.enabledTools ?? { version: 2, providers: {} });
  // The control function has to be there for the run's conditions, whatever the chat's tool menu says.
  tools.providers[SCHEDULED_TASKS_PROVIDER_ID] = { ...tools.providers[SCHEDULED_TASKS_PROVIDER_ID], enabled: true };
  const presets = resolved.model.reasoningPresets || [];
  const preset = [task.reasoningPresetId, conversation.reasoningPresetId, prefs.defaultReasoningPresetId].find(value => value && presets.some(item => item.id === value));
  const conversationId = conversation.id;
  const active: Active = { userId, scheduleId: task.id, conversationId, title: task.title, startedAt: Date.now() };
  state.active.set(run.id, active);
  try {
    await startChatJob({
      conversationId, branchId: branch.id, assistantMessageId, modelId: resolved.model.id, aliasBaseModelId: resolved.aliasBaseModelId, reasoningPresetId: preset, tools,
      messages: branch.messages.map(item => ({ id: item.id, role: item.role, content: item.content, ...(item.contextPrefix ? { contextPrefix: item.contextPrefix } : {}), reasoning_content: item.reasoning, toolEvents: item.toolEvents, attachments: item.attachments?.map(({ id: attachmentId }) => ({ id: attachmentId })) })),
      clientContext: { timeZone: task.timeZone, language: prefs.language === "en" ? "en" : "ko", locale: prefs.language === "en" ? "en-US" : "ko-KR" },
    }, userId, userRole(userId), { scheduled: { scheduleId: task.id, runId: run.id, mark, onSettled: result => void settleChatRun(run.id, active, result).catch(error => console.error("Scheduled run could not be settled", error)) } });
  } catch (error) {
    state.active.delete(run.id);
    const reason = error instanceof Error ? error.message : String(error);
    // The message stays so the person sees what was due; the reply that never started is recorded as the error.
    finishScheduleRun(run.id, { status: "failed", error: reason });
    recordScheduleOutcome(task.id, { status: "failed", error: reason });
    if (task.notify !== false) void push(userId, { title: `${ko ? "예약 작업 실패" : "Scheduled task failed"} · ${task.title}`, body: reason.slice(0, 300), url: `/chat/${conversationId}`, tag: `schedule-${task.id}` });
    return { started: false, conversationId, reason: "start" };
  }
  return { started: true, conversationId };
}

/** Removes a skipped run's prompt and reply from its chat. */
async function eraseRun(userId: string, conversationId: string, messageIds: string[]) {
  const conversation = await readConversation(conversationId, userId);
  if (!conversation) return;
  const remove = new Set(messageIds);
  const changed = conversation.branches.some(branch => branch.messages.some(message => remove.has(message.id)));
  if (!changed) return;
  conversation.branches = conversation.branches.map(branch => ({ ...branch, messages: branch.messages.filter(message => !remove.has(message.id)) }));
  await writeConversation(conversation, userId, () => { const job = getChatJob(conversationId, userId); return !job || !(job.status === "running" || job.status === "waiting"); });
}

async function settleChatRun(runId: string, active: Active, result: { status: string; content: string; error?: string; messageId: string }) {
  const run = getScheduleRun(runId);
  if (!run) { state.active.delete(runId); return; }
  const { userId, scheduleId, conversationId, title } = active;
  const control = takeScheduleControl(runId);
  const task = getAgentSchedule(userId, scheduleId);
  const ko = korean(userId);
  const status = result.status === "completed" ? (control.skip ? "skipped" : "completed") : result.status === "stopped" ? "stopped" : "failed";
  try {
    if (status === "skipped") await eraseRun(userId, conversationId, [run.userMessageId, run.assistantMessageId].filter((value): value is string => Boolean(value)));
  } catch (error) { console.warn("Unable to remove a skipped scheduled run", error instanceof Error ? error.message : error); }
  // Only now may the next run write into the chat: removing a skipped one rewrites it.
  state.active.delete(runId);
  if (!finishScheduleRun(runId, { status, note: control.note ?? null, error: status === "failed" ? result.error || "The reply failed." : null })) return;
  if (task) {
    recordScheduleOutcome(scheduleId, { status, error: status === "failed" ? result.error || null : null, ...(control.note !== undefined ? { memo: control.note } : {}) });
    if (control.finish && task.enabled) endAgentSchedule(userId, scheduleId, "condition");
  }
  if (status === "skipped" || status === "stopped" || task?.notify === false || viewing(userId, conversationId)) return;
  const body = status === "completed" ? plain(result.content).slice(0, 300) || (ko ? "응답을 완료했습니다." : "The reply is ready.") : (result.error || (ko ? "응답이 실패했습니다." : "The reply failed.")).slice(0, 300);
  void push(userId, { title: `${status === "failed" ? (ko ? "예약 작업 실패" : "Scheduled task failed") : (ko ? "예약 작업" : "Scheduled task")} · ${title}${control.finish ? (ko ? " (종료)" : " (ended)") : ""}`, body, url: `/chat/${conversationId}`, tag: `schedule-${scheduleId}` });
}

/** At server start, before the clock starts any run: what was running when the server stopped cannot resume. */
export function failInterruptedScheduledWork() {
  const message = "The server restarted while this run was in progress.";
  try { failInterruptedScheduleRuns(message); failInterruptedSchedules(message); } catch (error) { console.error("Scheduled run cleanup failed", error); }
}

/**
 * Called from the scheduled-task clock: runs waiting for a tool approval tell the person once, and are stopped
 * after a long wait so the chat is free for the next run.
 */
export function watchScheduledRuns() {
  const now = Date.now();
  for (const [runId, active] of state.active) {
    const job = getChatJob(active.conversationId, active.userId);
    if (!job) {
      // Starting, or cut off (its chat was deleted) and about to settle: only one that never does is ended here.
      active.missingSince ??= now;
      if (now - active.missingSince < MISSING_JOB_LIMIT_MS) continue;
      state.active.delete(runId);
      if (finishScheduleRun(runId, { status: "failed", error: "The reply ended without a result." })) recordScheduleOutcome(active.scheduleId, { status: "failed", error: "The reply ended without a result." });
      continue;
    }
    active.missingSince = undefined;
    if (job.status !== "waiting") { active.waitingSince = undefined; continue; }
    active.waitingSince ??= now;
    if (!active.notifiedWaiting && now - active.waitingSince > 20_000) {
      active.notifiedWaiting = true;
      if (!viewing(active.userId, active.conversationId)) void push(active.userId, { title: `${korean(active.userId) ? "승인 필요" : "Approval needed"} · ${active.title}`, body: korean(active.userId) ? "예약 작업이 도구 사용 승인을 기다립니다. 채팅을 열어 승인하거나 거절해 주세요." : "A scheduled task is waiting for a tool approval. Open the chat to approve or reject it.", url: `/chat/${active.conversationId}`, tag: `schedule-${active.scheduleId}`, urgent: true });
    }
    if (now - active.waitingSince > APPROVAL_WAIT_LIMIT_MS) stopChatJob(job);
  }
}
