import { randomUUID } from "node:crypto";
import { readUserPreferences } from "../auth";
import { db } from "../database";
import { permanentlyDeleteConversation, readConversation, writeConversation } from "../conversations";
import { getChatJob, startChatJob, stopChatJob, type AgentJobOptions } from "../chat-runtime";
import { compactionRunning } from "../context-store";
import { planAgentAccess } from "../plans";
import { requestApproval } from "../tools/approval";
import { describeMcpApproval } from "../mcp-approval";
import type { ToolGate } from "../tools/types";
import { setStorageFolder, type ToolState } from "../tools/state";
import type { Conversation, StoredMessage, UserRole } from "../types";
import { addressesIn, openedAddresses, unknownAddress } from "./addresses";
import { AGENT_PROVIDER_ID, allowsEverything, decideAgentCall, isReadOnlyCall } from "./policy";
import { agentToolSource } from "./tools";
import { agentClockLine, applySubagentTemplate, defaultAgentInstructions, defaultAgentMainPrompt } from "./defaults";
import { isViewingAgent } from "./presence";
import {
  addAgentRunStep, addToInbox, advanceAgentSchedule, agentRunLoad, AGENT_RUN_LIMITS, claimAgentRun, claimRunForReply, clearableTranscripts, clearInbox, createAgentProfile, createAgentRun,
  DEFAULT_AGENT_SETTINGS, deferAgentSchedule, endAgentSchedule, failInterruptedAgentRuns, forgetTranscript, getAgentRun, getAgentSchedule, inboxAccounts, keptSeriesConversation, limitsOfRun,
  listAgentItems, listAgentProfiles, queuedAgentRuns, readAgentProfile, readInbox, recordScheduleOutcome, registerAgentConversation, runningAgentRunIds, runsWaitingSince, saveAgentSettings,
  scheduleConversationsWithSessions, scheduleLimits, seriesRunOpen, setAgentHeartbeat, setAgentMainConversation, skipAgentSlot, updateAgentRun,
  type AgentProfile, type AgentRun, type AgentRunLimits, type AgentRunQuestion, type AgentSchedule, type AgentSettings,
} from "./store";
import { keepsSeriesSession, reusesSeriesSession } from "./series";
import { scheduleToolState } from "./overrides";
import { accountLevels, missingTools } from "../toolbox";
import { effectiveRules, type ToolLevels } from "../tools/levels";
import { listMcpConnections, toolPolicies } from "../mcp";
import { BUILTIN_TOOL_PROVIDERS, mcpProviderId } from "../tools/catalog";
import { BROWSER_FUNCTIONS } from "../tools/mcp-source";
import { runChatSchedule } from "../schedules/runtime";
import { APPROVAL_WAIT_LIMIT_MS, pickModel, prepareRun } from "../schedules/start";
import { scheduleConditionLines, takeScheduleControl } from "../schedules/control";
import { SCHEDULED_TASKS_PROVIDER_ID } from "../schedules/tool";

type RuntimeState = {
  locks: Map<string, Promise<unknown>>; changed: Map<string, number>; started: boolean; timer?: ReturnType<typeof setInterval>;
  ticking?: Promise<void>; pumping?: Promise<void>; pumpAgain?: boolean;
  /** Which server each working run uses, to keep to what that server takes at once. */
  connections: Map<string, string>;
  /** Runs stopped by the clock rather than by the person, with what to say about it. */
  expired: Map<string, string>;
  tidyAfter: number;
};
declare global { var neuralAgentRuntime: RuntimeState | undefined; }
const state: RuntimeState = globalThis.neuralAgentRuntime ??= { locks: new Map(), changed: new Map(), started: false, connections: new Map(), expired: new Map(), tidyAfter: 0 };
/** Runs a subagent declared failed (report_failure), with the reason; read when the run ends. */
const reportedFailures: Map<string, string> = (globalThis as { neuralAgentFailures?: Map<string, string> }).neuralAgentFailures ??= new Map();
/** Questions subagents asked with request_input in the reply being written; the run pauses for them when it ends. */
const requestedInputs: Map<string, AgentRunQuestion> = (globalThis as { neuralAgentInputs?: Map<string, AgentRunQuestion> }).neuralAgentInputs ??= new Map();

const TICK_MS = 20_000;
/** A reply that keeps repeating itself is regenerated this many times before it is reported as an error. */
export const LOOP_RETRIES = 3;
const toolTimeout = (settings: AgentSettings) => settings.toolTimeoutMinutes > 0 ? settings.toolTimeoutMinutes * 60_000 : undefined;
const id = (prefix: string) => `${prefix}-${randomUUID()}`;
const nowIso = () => new Date().toISOString();
const ko = (settings: AgentSettings) => settings.language !== "en";

/** Runs one change per account at a time, so the agent and its main chat's replies never overwrite each other. */
function serialized<T>(userId: string, task: () => Promise<T>): Promise<T> {
  const previous = state.locks.get(userId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(task);
  state.locks.set(userId, next);
  void next.finally(() => { if (state.locks.get(userId) === next) state.locks.delete(userId); }).catch(() => undefined);
  return next;
}

/** A counter the agent screen polls; it changes whenever the main chat, runs or schedules change. */
export function markAgentChanged(userId: string) { state.changed.set(userId, (state.changed.get(userId) ?? 0) + 1); }
export function agentRevision(userId: string) { return state.changed.get(userId) ?? 0; }

function userRole(userId: string): UserRole {
  return ((db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role?: UserRole } | undefined)?.role) ?? "user";
}

export function agentAccess(userId: string) { return planAgentAccess(userId); }

const chatExists = (userId: string, conversationId: string) => Boolean(db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(conversationId, userId));

/**
 * The account's agent, created with its main chat the first time. The chat is made again when it is gone: a restored
 * backup from before the agent replaces every chat of the account.
 */
export async function ensureAgent(userId: string, language?: "ko" | "en"): Promise<AgentProfile> {
  const existing = readAgentProfile(userId);
  if (existing && chatExists(userId, existing.conversationId)) return existing;
  return serialized(`create:${userId}`, async () => {
    const again = readAgentProfile(userId), spoken = language ?? again?.settings.language;
    if (again && chatExists(userId, again.conversationId)) return again;
    const stamp = nowIso(), conversationId = id("agent"), branchId = id("branch");
    const conversation: Conversation = { id: conversationId, title: spoken === "en" ? "Agent" : "에이전트", modelId: "agent", activeBranchId: branchId, createdAt: stamp, updatedAt: stamp, branches: [{ id: branchId, name: "Main", messages: [], createdAt: stamp, updatedAt: stamp }] };
    await writeConversation(conversation, userId);
    if (again) { setAgentMainConversation(userId, conversationId); markAgentChanged(userId); return readAgentProfile(userId)!; }
    return createAgentProfile(userId, conversationId, { ...DEFAULT_AGENT_SETTINGS, instructions: defaultAgentInstructions(language ?? "ko"), ...(language ? { language } : {}) });
  });
}

/** Saves the fields the patch names, and only those; one named as undefined goes back to its default. */
export function updateAgentSettings(userId: string, patch: Partial<AgentSettings>) {
  const profile = readAgentProfile(userId);
  if (!profile) throw Object.assign(new Error("The agent has not been set up."), { status: 404 });
  const settings = { ...profile.settings, ...patch };
  saveAgentSettings(userId, settings);
  // A shorter interval takes effect now rather than after the old one.
  if (settings.heartbeatMinutes !== profile.settings.heartbeatMinutes || settings.enabled !== profile.settings.enabled) setAgentHeartbeat(userId, null);
  markAgentChanged(userId);
  return readAgentProfile(userId)!;
}

// ------------------------------------------------------------------ models and prompts

/** The main chat's model: the saved choice while it can be used, else the account's default, else the first one the agent may use. */
const mainModel = (userId: string, settings: AgentSettings) => pickModel(userId, { agent: true, wishes: modelWishes(settings, "main") });
/** A run's model: the one its task is pinned to, or nothing; without a pin the subagent model, then the main chat's. */
const runModel = (userId: string, settings: AgentSettings, limits?: AgentRunLimits) => pickModel(userId, { agent: true, pinned: limits?.modelId, wishes: modelWishes(settings, "sub") });
function modelWishes(settings: AgentSettings, mode: "main" | "sub") {
  return [...(mode === "sub" ? [{ modelId: settings.subagentModelId }] : []), { modelId: settings.modelId, aliasBaseModelId: settings.aliasBaseModelId }];
}

function clock(settings: AgentSettings) {
  const zone = settings.timeZone || "UTC";
  try { return `${new Date().toLocaleString(ko(settings) ? "ko-KR" : "en-US", { timeZone: zone, dateStyle: "full", timeStyle: "short" })} (${zone})`; }
  catch { return `${nowIso()} (UTC)`; }
}

function mainPrompt(settings: AgentSettings) {
  return settings.mainPrompt?.trim() || defaultAgentMainPrompt(ko(settings) ? "ko" : "en");
}

/** The model-only time line for the person's message, in the agent's time zone and language. */
function clockLine(settings: AgentSettings) {
  return agentClockLine(new Date(), { timeZone: settings.timeZone, language: ko(settings) ? "ko" : "en" });
}

function subPrompt(settings: AgentSettings, run: AgentRun) {
  return [
    "# Subagent",
    `You are a subagent of the person's personal agent, working alone on one ${run.kind === "heartbeat" ? "periodic check" : run.kind === "schedule" ? "scheduled task" : "task"}: "${run.title}". The person is not watching.`,
    `Write anything meant for the person in ${ko(settings) ? "Korean" : "English"}. The current time is given with each request.`,
    "- Do the work with the tools you have. Some tools may need the person's approval; if a call is refused, work around it or say what is blocked.",
    "- The person follows this task on a task board. Call set_progress when you start each stage of the work (a short phrase), with a one-line summary of where the task stands when it changes.",
    "- When something only the person can decide or provide is needed (a choice, a missing detail, a confirmation before acting for them), call request_input with the question and suggested answers instead of guessing; the task pauses and their reply comes back here. Messages after your result are the person replying in the task's thread: continue the same task.",
    "- Use notify_user only when the person should know something now (a reminder they asked for, an important message, a conflict, a change they track). Do not notify about routine checks that found nothing.",
    "- Record durable findings on the workboard (memories, events, to-dos), e.g. what was last seen, so the next run can compare. You may change or cancel only the scheduled task that started this run, no other one.",
    run.report === "always"
      ? `- End with the result for the person in a few short lines, in ${ko(settings) ? "Korean" : "English"}. It is posted to the agent chat as written, so state what was found or done; leave out how you worked.`
      : "- End with a short plain summary of what you did and found.",
    ...(run.kind === "task" ? [] : ["- This chat may hold earlier runs of the same work; use them to compare, but act on the latest request."]),
  ].join("\n");
}

function heartbeatInstructions(userId: string, settings: AgentSettings) {
  const soon = Date.now() + 48 * 3600_000;
  const todos = listAgentItems(userId, "todo").filter(item => item.status !== "done").slice(0, 30).map(item => `- ${item.title}${item.startsAt ? ` (${item.startsAt})` : ""}`);
  const events = listAgentItems(userId, "event").filter(item => item.startsAt && Date.parse(item.startsAt) >= Date.now() - 3600_000 && Date.parse(item.startsAt) <= soon).slice(0, 30).map(item => `- ${item.startsAt}: ${item.title}`);
  return [
    "[Periodic check]",
    settings.instructions.trim() ? `Standing instructions from the person:\n${settings.instructions.trim()}` : "No standing instructions. Review the workboard: due or overdue to-dos and events in the next 48 hours, and notify the person only if something needs attention.",
    `Open to-dos:\n${todos.join("\n") || "(none)"}`,
    `Events in the next 48 hours:\n${events.join("\n") || "(none)"}`,
  ].join("\n\n");
}

// ------------------------------------------------------------------ tool rules

/** In the main chat the person is there: each tool's own approval applies. */
const mainGate: ToolGate = async ({ providerId }) => providerId === AGENT_PROVIDER_ID ? "run" : "provider";

/**
 * The rules of a run nobody watches. `given`: the addresses the person named for it. What the person decided most
 * specifically wins: a function's own rule in the agent settings, then "everything without asking" for the tool, then
 * "always ask" on a connected tool's function, then the tool's read and write rules.
 */
function runGate(userId: string, settings: AgentSettings, taskLevels: ToolLevels, given: string[], onAsk: (tool: string) => void): ToolGate {
  const rules = effectiveRules(settings.toolRules, accountLevels(userId), taskLevels);
  return async ({ providerId, name, sourceName, readOnlyHint, args, ctx }) => {
    if (providerId === AGENT_PROVIDER_ID) return "run";
    const readOnly = isReadOnlyCall(providerId, name, args, readOnlyHint), everything = allowsEverything(rules, providerId, sourceName);
    const address = everything ? undefined : unknownAddress(openedAddresses(providerId, sourceName, args), ctx.history(), given);
    const alwaysAsk = !everything && providerId.startsWith("mcp:") && toolPolicies(providerId.slice("mcp:".length)).get(sourceName) === "always_ask";
    if (!address && !alwaysAsk && decideAgentCall(rules, providerId, sourceName, readOnly) === "allow") return "run";
    onAsk(address ? `${sourceName} (${hostOf(address)})` : sourceName);
    const approval = await requestApproval(ctx, `agent:${providerId}:${sourceName}`, "always_ask", () => ctx.updateEvent({ arguments: { ...args, _mcpApproval: {
      connectionName: providerId.startsWith("mcp:") ? "MCP" : providerId, toolName: sourceName, policy: "always_ask",
      explanation: describeMcpApproval(sourceName, undefined, args, ctx.locale),
    } } }));
    return approval.approved ? "run" : { result: { executed: false, rejected: true, tool: sourceName } };
  };
}
const hostOf = (address: string) => { try { return new URL(address).host; } catch { return address.slice(0, 80); } };

const toolSource = agentToolSource({
  minIntervalMinutes: userId => planAgentAccess(userId).minIntervalMinutes,
  releaseSchedule: (userId, scheduleId) => void releaseScheduleSessions(userId, scheduleId).catch(error => console.warn("Unable to release a schedule's session", error instanceof Error ? error.message : error)),
  spawnSubagent: async (userId, input) => {
    const load = agentRunLoad(userId);
    if (load.open >= AGENT_RUN_LIMITS.open) throw new Error(`${load.open} subagents are already queued or running; wait for some to finish.`);
    if (load.recent >= AGENT_RUN_LIMITS.perHour) throw new Error(`The limit of ${AGENT_RUN_LIMITS.perHour} subagents per hour is reached.`);
    const run = createAgentRun(userId, { kind: "task", title: input.title, instructions: input.instructions, report: "always" });
    markAgentChanged(userId); void pumpRuns();
    return { id: run.id, status: run.status };
  },
  reportFailure: (_userId, input) => { reportedFailures.set(input.runId, input.reason); },
  setProgress: (userId, input) => { addAgentRunStep(input.runId, input.step, input.summary); markAgentChanged(userId); },
  requestInput: (userId, input) => { requestedInputs.set(input.runId, { text: input.question, ...(input.options ? { options: input.options } : {}) }); markAgentChanged(userId); },
  notifyUser: async (userId, input) => { await postToMain(userId, { content: input.message.trim().slice(0, 20_000), kind: "notice", runId: input.runId, urgent: input.urgent }); },
});

// ------------------------------------------------------------------ the main chat

function messagesForJob(messages: StoredMessage[]) {
  return messages.map(message => ({ id: message.id, role: message.role, content: message.content, ...(message.contextPrefix ? { contextPrefix: message.contextPrefix } : {}), reasoning_content: message.reasoning, toolEvents: message.toolEvents, attachments: message.attachments?.map(({ id: attachmentId }) => ({ id: attachmentId })) }));
}

function mainBusy(profile: AgentProfile) {
  const job = getChatJob(profile.conversationId, profile.userId);
  return Boolean(job && (job.status === "running" || job.status === "waiting")) || compactionRunning(profile.conversationId);
}

/**
 * Adds to the main chat: a notice the person sees, or the person's own message, which the agent answers. It is stored
 * before this returns; while a reply is being written it waits and follows it.
 */
export async function postToMain(userId: string, input: { content: string; kind: "notice" | "user"; attachments?: StoredMessage["attachments"]; prefix?: string; runId?: string; urgent?: boolean }) {
  if (!input.content.trim() && !input.attachments?.length) return;
  const notice = input.kind === "notice";
  addToInbox(userId, {
    id: id("msg"), role: notice ? "assistant" : "user", content: input.content, createdAt: nowIso(), ...(notice ? { agentKind: "notice" as const } : {}),
    ...(input.prefix ? { contextPrefix: input.prefix } : {}), ...(input.runId ? { agentRunId: input.runId } : {}), ...(input.attachments?.length ? { attachments: input.attachments } : {}),
  });
  if (notice) void notifyDevices(userId, input.content, input.urgent);
  // It is stored, so a failure here only delays it: the clock tries again.
  await flushMain(userId).catch(error => console.error("The agent's inbox could not be delivered yet", error));
}

/** Moves what waits in the inbox into the main chat, and answers the person if they wrote. */
export function flushMain(userId: string): Promise<void> {
  return serialized(userId, async () => {
    const profile = readAgentProfile(userId);
    if (!profile || mainBusy(profile) || !readInbox(userId).length) return;
    const { conversationId } = await ensureAgent(userId);
    const conversation = await readConversation(conversationId, userId);
    const waiting = readInbox(userId);
    if (!conversation || !waiting.length) return;
    // A file the person deleted meanwhile must not hold up everything behind it.
    const kept = (message: StoredMessage) => message.attachments ? { ...message, attachments: message.attachments.filter(file => db.prepare("SELECT 1 FROM uploads WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(file.id, userId)) } : message;
    const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) ?? conversation.branches[0];
    branch.messages = [...branch.messages, ...waiting.map(entry => kept(entry.message))];
    branch.updatedAt = conversation.updatedAt = nowIso();
    // The guard runs inside the transaction that writes the chat: the messages are in exactly one of the two places.
    const saved = await writeConversation(conversation, userId, () => { clearInbox(userId, waiting[waiting.length - 1].seq); return true; });
    markAgentChanged(userId);
    if (waiting.some(entry => entry.message.role === "user")) await startMainTurn({ ...profile, conversationId }, saved).catch(error => {
      console.error("Agent turn failed to start", error);
      // Not awaited: posting goes through this same queue, which is still busy with this step (awaiting it deadlocked).
      void postToMain(userId, { content: `${ko(profile.settings) ? "에이전트가 응답을 시작하지 못했습니다" : "The agent could not start a reply"}: ${error instanceof Error ? error.message : String(error)}`, kind: "notice" });
    });
  });
}

async function startMainTurn(profile: AgentProfile, conversation: Conversation, attempt = 0) {
  const { settings, userId } = profile;
  const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) ?? conversation.branches[0];
  const { model, aliasBaseModelId } = await mainModel(userId, settings);
  const options: AgentJobOptions = {
    mode: "main", autonomous: false, systemPrompt: mainPrompt(settings), compactPercent: settings.compactPercent, toolState: settings.toolState, sources: [toolSource], toolTimeoutMs: toolTimeout(settings), gate: mainGate,
    onSettled: result => {
      markAgentChanged(userId);
      if (result.looped) {
        // The repeating reply was discarded; write it again, and give up with a notice after the last retry.
        if (attempt < LOOP_RETRIES) { void serialized(userId, async () => { const latest = readAgentProfile(userId) ?? profile; const fresh = await readConversation(latest.conversationId, userId); if (fresh) await startMainTurn(latest, fresh, attempt + 1); }).catch(error => console.error("Agent retry failed", error)); return; }
        void postToMain(userId, { content: ko(settings) ? `에이전트의 응답이 같은 내용을 계속 반복해서 ${LOOP_RETRIES}번 다시 생성했지만 해결되지 않았습니다. 요청을 바꾸거나 다른 모델로 다시 시도해 주세요.` : `The agent's reply kept repeating itself; it was regenerated ${LOOP_RETRIES} times without success. Rephrase the request or try another model.`, kind: "notice" });
        return;
      }
      // Its tools had already run, so the reply was kept as it is instead of being written again.
      if (result.loop && result.status === "error") void postToMain(userId, { content: ko(settings) ? "에이전트가 같은 내용을 계속 반복해서 멈췄습니다. 그때까지 한 작업은 위에 남아 있습니다. 이어서 하려면 메시지를 보내 주세요." : "The agent stopped because it kept repeating itself. What it did until then is kept above; send a message to go on.", kind: "notice" });
      if (result.status === "completed" && result.content.trim()) void notifyDevices(userId, result.content);
      setTimeout(() => void flushMain(userId).catch(error => console.error("The agent's inbox could not be delivered yet", error)), 50);
    },
  };
  await startChatJob({
    conversationId: conversation.id, branchId: branch.id, assistantMessageId: id("msg"), modelId: model.id, aliasBaseModelId,
    reasoningPresetId: settings.reasoningPresetId, tools: settings.toolState, messages: messagesForJob(branch.messages),
    clientContext: { timeZone: settings.timeZone, locale: settings.locale, language: settings.language },
  }, userId, userRole(userId), { agent: options });
  markAgentChanged(userId);
}

/** What the agent's main chat sends besides the conversation, for the context donut's estimate. */
export function agentRequestShape(userId: string) {
  const profile = readAgentProfile(userId);
  if (!profile) return undefined;
  return { conversationId: profile.conversationId, systemPrompt: mainPrompt(profile.settings), toolState: profile.settings.toolState, sources: [toolSource] };
}

/** The person's message from the agent screen; it is answered as soon as the agent is free. */
export async function sendAgentMessage(userId: string, input: { content: string; contextPrefix?: string; attachments?: StoredMessage["attachments"]; settings?: Partial<AgentSettings> }) {
  const access = planAgentAccess(userId);
  if (!access.enabled) throw Object.assign(new Error("The agent is not available on this plan."), { status: 403 });
  const profile = await ensureAgent(userId, input.settings?.language);
  // What the screen did not send (undefined) stays as it is.
  if (input.settings) updateAgentSettings(userId, Object.fromEntries(Object.entries(input.settings).filter(([, value]) => value !== undefined)));
  const busy = mainBusy(profile);
  // The model reads when the person wrote; the chat shows only what they typed.
  await postToMain(userId, { content: input.content, kind: "user", attachments: input.attachments, prefix: [clockLine(readAgentProfile(userId)?.settings ?? profile.settings), input.contextPrefix].filter(Boolean).join("\n") });
  return { conversationId: profile.conversationId, queued: busy };
}

export function stopAgentMain(userId: string) {
  const profile = readAgentProfile(userId);
  const job = profile && getChatJob(profile.conversationId, userId);
  if (job) stopChatJob(job);
}

// ------------------------------------------------------------------ subagent runs

/** How often a periodic run repeats: the periodic check's interval or an enabled recurring schedule's; none for one-off work. */
function seriesIntervalMinutes(run: AgentRun): number | undefined {
  if (run.kind === "heartbeat") {
    const profile = readAgentProfile(run.userId);
    return profile?.settings.enabled ? Math.max(profile.settings.heartbeatMinutes, planAgentAccess(run.userId).minIntervalMinutes) : undefined;
  }
  if (run.kind === "schedule" && run.scheduleId) {
    const schedule = getAgentSchedule(run.userId, run.scheduleId);
    return schedule?.enabled && schedule.kind === "recurring" && schedule.intervalMinutes ? schedule.intervalMinutes : undefined;
  }
  return undefined;
}

/** The previous run's chat, if its LMFuseFramework session was kept and its cache is still warm; a stale one is closed. */
async function reusableSeriesConversation(run: AgentRun, intervalMinutes: number): Promise<Conversation | undefined> {
  const previous = keptSeriesConversation(run.userId, run);
  if (!previous) return undefined;
  const job = getChatJob(previous, run.userId);
  if (job && (job.status === "running" || job.status === "waiting")) return undefined;
  const { lmfCacheOfConversation, closeLmfSessionsOf } = await import("../lmf-maintenance");
  const cache = await lmfCacheOfConversation(previous).catch(() => undefined);
  if (reusesSeriesSession(intervalMinutes, cache)) {
    const conversation = await readConversation(previous, run.userId);
    if (conversation) return conversation;
  }
  await closeLmfSessionsOf(previous).catch(() => undefined);
  return undefined;
}

/**
 * After a periodic run: its LMFuseFramework session stays open for the next run when the interval fits in the
 * provider's prompt-cache lifetime, and is closed otherwise. One-off runs are left to the regular idle sweep.
 */
async function settleRunSession(run: AgentRun) {
  if (!run.conversationId) return;
  const interval = seriesIntervalMinutes(run);
  if (interval === undefined) return;
  const { lmfCacheOfConversation, closeLmfSessionsOf } = await import("../lmf-maintenance");
  const cache = await lmfCacheOfConversation(run.conversationId).catch(() => undefined);
  if (keepsSeriesSession(interval, cache?.totalSeconds)) return;
  await closeLmfSessionsOf(run.conversationId);
}

/** A recurring schedule was removed, turned off or slowed down: close the session its runs kept, if any. */
export async function releaseScheduleSessions(userId: string, scheduleId: string) {
  const schedule = getAgentSchedule(userId, scheduleId);
  const conversations = scheduleConversationsWithSessions(userId, scheduleId);
  if (!conversations.length) return;
  const { lmfCacheOfConversation, closeLmfSessionsOf } = await import("../lmf-maintenance");
  for (const conversationId of conversations) {
    const job = getChatJob(conversationId, userId);
    if (job && (job.status === "running" || job.status === "waiting")) continue;
    if (schedule?.enabled && schedule.kind === "recurring" && schedule.intervalMinutes) {
      const cache = await lmfCacheOfConversation(conversationId).catch(() => undefined);
      if (keepsSeriesSession(schedule.intervalMinutes, cache?.totalSeconds)) continue;
    }
    await closeLmfSessionsOf(conversationId).catch(() => undefined);
  }
}

/** Prepares a claimed run: its chat (a new one, or its series' kept one) and its first message. Throws when it cannot start. */
async function startRun(run: AgentRun) {
  const profile = readAgentProfile(run.userId);
  if (!profile) throw new Error("No agent profile.");
  const { settings, userId } = profile, korean = ko(settings), limits = limitsOfRun(run);
  if (!limits) throw new Error(korean ? "이 실행의 예약 작업이 삭제되어 무엇을 써도 되는지 알 수 없으므로 실행하지 않았습니다." : "Not run: its scheduled task was deleted, so what it may use is not known.");
  // A task whose own tool list names a tool that is gone cannot do its work: say so at once instead of spending a run.
  const missing = missingTools(userId, limits.tools);
  if (missing.length) throw new Error(korean ? `이 작업에 필요한 도구가 삭제되어 실행하지 않았습니다: ${missing.join(", ")}. 설정 > 도구함에서 새 도구로 대체하거나 작업의 도구 목록을 고쳐 주세요.` : `Not run: a tool this task needs was removed (${missing.join(", ")}). Replace it in Settings > Toolbox, or change the task's tools.`);
  // Fails the run before anything is written when no model is usable by the agent.
  await runModel(userId, settings, limits);
  const stamp = nowIso();
  const instructions = run.kind === "heartbeat" ? heartbeatInstructions(userId, settings) : run.instructions;
  // The time goes with the request, not the system prompt: a changing system prompt would restart the LMF session.
  // The settings' task template wraps the instructions ({task}); by default it tells the subagent to report a task its
  // tools cannot do as failed instead of working around it.
  const first: StoredMessage = { id: id("msg"), role: "user", content: `[${clock(settings)}]\n${applySubagentTemplate(settings.subagentTemplate, instructions, korean ? "ko" : "en")}`, createdAt: stamp };
  const interval = seriesIntervalMinutes(run);
  const reused = interval !== undefined ? await reusableSeriesConversation(run, interval).catch(() => undefined) : undefined;
  if (!stillWorking(run)) return;
  let conversationId: string, branchId: string, history: StoredMessage[];
  if (reused) {
    const branch = reused.branches.find(item => item.id === reused.activeBranchId) ?? reused.branches[0];
    branch.messages = [...branch.messages, first];
    branch.updatedAt = reused.updatedAt = stamp;
    await writeConversation(reused, userId);
    ({ id: conversationId } = reused); branchId = branch.id; history = branch.messages;
  } else {
    conversationId = id("agent-run"); branchId = id("branch"); history = [first];
    await writeConversation({ id: conversationId, title: run.title, modelId: "agent", activeBranchId: branchId, createdAt: stamp, updatedAt: stamp, branches: [{ id: branchId, name: "Main", messages: [first], createdAt: stamp, updatedAt: stamp }] }, userId);
  }
  registerAgentConversation(userId, conversationId, "sub", run.id);
  updateAgentRun(run.id, { startedAt: stamp, conversationId });
  markAgentChanged(userId);
  await startRunJob(run, limits, profile, conversationId, branchId, history, 0);
}

/** False once the person stopped the run while it was still being prepared (there is no reply to stop then). */
const stillWorking = (run: AgentRun) => getAgentRun(run.userId, run.id)?.status === "running";

/** The addresses the person gave this run: in its task (or the standing instructions) and in their replies to it. */
function givenAddresses(run: AgentRun, limits: AgentRunLimits, settings: AgentSettings, history: StoredMessage[]) {
  const own = run.kind === "heartbeat" ? addressesIn(settings.instructions) : limits.addresses ?? addressesIn(run.instructions);
  // Their replies carry the time in contextPrefix; the first message of a run has it in the text.
  return [...own, ...history.filter(message => message.role === "user" && message.contextPrefix).flatMap(message => addressesIn(message.content))];
}

/** One attempt at a run's reply; a reply discarded for repeating itself is attempted again. */
async function startRunJob(started: AgentRun, limits: AgentRunLimits, profile: AgentProfile, conversationId: string, branchId: string, history: StoredMessage[], attempt: number) {
  const run: AgentRun = { ...started, conversationId };
  const { settings, userId } = profile;
  const { model, connection, aliasBaseModelId } = await runModel(userId, settings, limits);
  state.connections.set(run.id, connection.id);
  const connections = listMcpConnections(userId), computer = connections.find(item => item.kind === "vm" && item.enabled);
  // A hand-picked list means exactly those tools: everything else the account has is switched off by name.
  const baseToolState = scheduleToolState(settings.toolState, limits.tools, [...BUILTIN_TOOL_PROVIDERS.map(item => item.id), ...connections.map(item => mcpProviderId(item.id))]);
  const taskLevels: ToolLevels = { ...limits.toolLevels };
  // With a computer connected the browser runs there. A task that lists only the browser gets the computer's browser
  // functions (not its shell or desktop), under the rules the person gave the browser.
  if (computer && limits.tools?.includes("browser") && !limits.tools.includes(mcpProviderId(computer.id)) && baseToolState) {
    const id = mcpProviderId(computer.id), browser = effectiveRules(settings.toolRules, accountLevels(userId), taskLevels).browser;
    baseToolState.providers[id] = { enabled: true, functions: [BROWSER_FUNCTIONS] };
    taskLevels[id] = browser?.read === "ask" ? "ask" : browser?.write === "allow" ? "allow" : "ask_writes";
  }
  // A scheduled run can always skip, finish or leave a note for the next run, whatever the tool switches say.
  const limited = limits.storageFolder ? setStorageFolder(baseToolState ?? { version: 2, providers: {} }, limits.storageFolder) : baseToolState;
  const scheduled = run.kind === "schedule" && run.scheduleId ? { scheduleId: run.scheduleId, runId: run.id } : undefined;
  const toolState: ToolState | undefined = scheduled ? { version: 2, providers: { ...(limited?.providers ?? {}), [SCHEDULED_TASKS_PROVIDER_ID]: { enabled: true } } } : limited;
  const reasoningPresetId = model.reasoningPresets?.some(preset => preset.id === limits.reasoningPresetId) ? limits.reasoningPresetId : undefined;
  const gate = runGate(userId, settings, taskLevels, givenAddresses(run, limits, settings, history), tool => {
    updateAgentRun(run.id, { status: "waiting" }); markAgentChanged(userId);
    void postToMain(userId, { content: `**${run.title}** · ${ko(settings) ? "승인 필요" : "needs approval"}\n\n${ko(settings) ? `도구 사용 승인을 기다립니다: ${tool}. 작업 스레드에서 승인하거나 거절해 주세요.` : `Waiting for approval to use ${tool}. Approve or reject it in the task's thread.`}`, kind: "notice", runId: run.id, urgent: true });
    // A waiting run asks nothing of its server, so another one can use it.
    void pumpRuns();
  });
  const options: AgentJobOptions = {
    mode: "sub", runId: run.id, autonomous: true, ...(scheduled ? { scheduledRun: scheduled } : {}), systemPrompt: subPrompt(settings, run), compactPercent: settings.compactPercent, toolState, sources: [toolSource], toolTimeoutMs: toolTimeout(settings),
    // A decision on a waiting call resumes the run.
    gate: async call => { const decision = await gate(call); if (getAgentRun(userId, run.id)?.status === "waiting") { updateAgentRun(run.id, { status: "running" }); markAgentChanged(userId); } return decision; },
    onSettled: result => {
      if (result.looped && attempt < LOOP_RETRIES) { markAgentChanged(userId); void startRunJob(run, limits, readAgentProfile(userId) ?? profile, conversationId, branchId, history, attempt + 1).catch(error => void finishRun(run, { status: "error", content: "", error: error instanceof Error ? error.message : String(error) })); return; }
      const where = result.loop ? ` (${result.loop.segment}/${result.loop.kind} ×${result.loop.count}: “${result.loop.sample}”)` : "";
      void finishRun(run, result.looped ? { status: "error", content: "", error: ko(settings) ? `출력이 같은 내용을 계속 반복해서 ${LOOP_RETRIES}번 다시 생성했지만 해결되지 않았습니다${where}.` : `The reply kept repeating itself; ${LOOP_RETRIES} regenerations did not help${where}.` } : result);
    },
  };
  if (!stillWorking(run)) return;
  await startChatJob({
    conversationId, branchId, assistantMessageId: id("msg"), modelId: model.id, aliasBaseModelId, reasoningPresetId, tools: toolState, messages: messagesForJob(history),
    clientContext: { timeZone: settings.timeZone, locale: settings.locale, language: settings.language },
  }, userId, userRole(userId), { agent: options });
  // Stopped in the moment before there was a reply to stop.
  const job = getChatJob(conversationId, userId);
  if (job && !stillWorking(run) && getAgentRun(userId, run.id)?.status === "cancelled") stopChatJob(job);
}

async function finishRun(run: AgentRun, result: { status: string; content: string; error?: string; usage?: { input: number; output: number }; modelName?: string }) {
  // A subagent that called report_failure ends failed with its reason, however its reply ended.
  const reported = reportedFailures.get(run.id); reportedFailures.delete(run.id);
  const question = requestedInputs.get(run.id); requestedInputs.delete(run.id);
  const expired = state.expired.get(run.id); state.expired.delete(run.id);
  state.connections.delete(run.id);
  // A run ends once: what the person already stopped (or whose account is gone) stays as it is.
  const before = getAgentRun(run.userId, run.id);
  if (!before || !["running", "waiting"].includes(before.status)) { void pumpRuns(); return; }
  if (expired && result.status === "stopped") result = { ...result, status: "error", error: expired };
  if (reported && result.status !== "stopped") result = { ...result, status: "error", error: `${ko(readAgentProfile(run.userId)?.settings ?? DEFAULT_AGENT_SETTINGS) ? "서브에이전트가 작업 실패를 보고했습니다" : "The subagent reported the task as failed"}: ${reported}` };
  // A run that asked the person something pauses for their answer instead of ending.
  const asking = Boolean(question && result.status === "completed" && !reported);
  // A scheduled run may have skipped itself (its condition did not hold), ended its task or left a note for the next run.
  const control = run.kind === "schedule" ? takeScheduleControl(run.id) : {};
  const task = run.kind === "schedule" && run.scheduleId ? getAgentSchedule(run.userId, run.scheduleId) : undefined;
  if (task) {
    recordScheduleOutcome(task.id, { status: result.status === "completed" ? (control.skip ? "skipped" : "completed") : result.status === "stopped" ? "stopped" : "failed", error: result.status === "completed" ? null : result.error ?? null, ...(control.note !== undefined ? { memo: control.note } : {}) });
    if (control.finish && task.enabled) endAgentSchedule(run.userId, task.id, "condition");
  }
  const status = asking ? "needs_input" : result.status === "completed" ? "completed" : result.status === "stopped" ? "cancelled" : "failed";
  // Earlier rounds' usage adds up when the person's replies resumed the run.
  const usage = result.usage ? { inputTokens: result.usage.input + (before.inputTokens ?? 0), outputTokens: result.usage.output + (before.outputTokens ?? 0) } : {};
  updateAgentRun(run.id, { status, result: result.content.slice(0, 40_000) || null, error: result.error ?? null, finishedAt: asking ? null : nowIso(), question: asking ? question : null,
    // The person has nothing to review from work that ended quietly, or that they stopped.
    acknowledgedAt: status === "cancelled" || (status === "completed" && run.report !== "always") ? nowIso() : null,
    ...(result.modelName ? { modelName: result.modelName } : {}), ...usage });
  markAgentChanged(run.userId);
  const profile = readAgentProfile(run.userId);
  if (asking && profile) {
    const body = [result.content.trim().slice(0, 3_000), result.content.includes(question!.text) ? "" : question!.text].filter(Boolean).join("\n\n");
    await postToMain(run.userId, { content: `**${run.title}** · ${ko(profile.settings) ? "입력 필요" : "needs input"}\n\n${body}`, kind: "notice", runId: run.id, urgent: true });
    void pumpRuns();
    return;
  }
  // The chat this reply was written in, not whatever the record names by now.
  void settleRunSession(run).catch(error => console.warn("Unable to settle a subagent session", error instanceof Error ? error.message : error));
  // Work the person asked for always posts its result; automatic runs speak through notify_user, except a reported
  // failure and a scheduled task that failed while its notifications are on. The result goes into the agent chat as a
  // short notice in the person's language without starting a main turn (which would read the whole main chat again just
  // to restate it); the main agent reads it with the next message.
  const failedTask = status === "failed" && task !== undefined && task.notify !== false;
  if (profile && (run.report === "always" || reported || failedTask) && status !== "cancelled") {
    const label = ko(profile.settings) ? (status === "completed" ? "완료" : "실패") : (status === "completed" ? "done" : "failed");
    const body = (status === "completed" ? result.content : result.error || result.content || "").trim().slice(0, 4_000);
    await postToMain(run.userId, { content: `**${run.title}** · ${label}${body ? `\n\n${body}` : ""}`, kind: "notice", runId: run.id });
  }
  void pumpRuns();
}

/**
 * The person's reply in a task's thread: it goes into the run's own session and the run works again from there. A
 * finished task reopens; a task that asked for input continues with the answer.
 */
export async function replyToAgentRun(userId: string, runId: string, input: { content: string; contextPrefix?: string; attachments?: StoredMessage["attachments"] }) {
  const run = getAgentRun(userId, runId), profile = readAgentProfile(userId);
  const fail = (korean: string, english: string, status: number) => Object.assign(new Error(ko(profile?.settings ?? DEFAULT_AGENT_SETTINGS) ? korean : english), { status });
  const working = () => fail("작업이 아직 진행 중입니다. 끝나거나 멈춘 뒤에 답장해 주세요.", "The task is still working. Reply once it stops.", 409);
  if (!planAgentAccess(userId).enabled) throw fail("현재 플랜에서는 에이전트를 사용할 수 없습니다.", "The agent is not available on this plan.", 403);
  if (!run) throw Object.assign(new Error("Run not found."), { status: 404 });
  if (!profile) throw Object.assign(new Error("No agent profile."), { status: 404 });
  if (["queued", "running", "waiting"].includes(run.status)) throw working();
  if (!run.conversationId) throw fail("이어 갈 대화 기록이 없습니다. 작업이 시작되지 않았거나 오래되어 정리되었습니다. 에이전트 채팅에서 새로 요청해 주세요.", "There is no transcript to continue: the task never started, or it was cleared because of its age. Ask again in the agent chat.", 409);
  const limits = limitsOfRun(run);
  if (!limits) throw fail("예약 작업이 삭제되어 이 대화를 이어 갈 수 없습니다. 에이전트 채팅에서 새로 요청해 주세요.", "The scheduled task was deleted, so this thread cannot continue. Ask again in the agent chat.", 409);
  const job = getChatJob(run.conversationId, userId);
  if (job && (job.status === "running" || job.status === "waiting")) throw Object.assign(new Error("The task's session is busy."), { status: 409 });
  // From here on the run is this reply's: a second one sent at the same moment is refused before it writes anything.
  if (!claimRunForReply(run.id)) throw working();
  try {
    const conversation = await readConversation(run.conversationId, userId);
    if (!conversation) throw Object.assign(new Error("The task's session is gone."), { status: 410 });
    const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) ?? conversation.branches[0];
    const stamp = nowIso();
    const message: StoredMessage = { id: id("msg"), role: "user", content: input.content, createdAt: stamp, contextPrefix: [`[${clock(profile.settings)}]`, input.contextPrefix].filter(Boolean).join("\n"), ...(input.attachments?.length ? { attachments: input.attachments } : {}) };
    branch.messages = [...branch.messages, message];
    branch.updatedAt = conversation.updatedAt = stamp;
    await writeConversation(conversation, userId);
    // The person is in the conversation now, so the result is posted however the run was started.
    updateAgentRun(run.id, { finishedAt: null, question: null, acknowledgedAt: null, error: null, report: "always" });
    markAgentChanged(userId);
    const fresh = getAgentRun(userId, run.id)!;
    await startRunJob(fresh, limits, profile, conversation.id, branch.id, branch.messages, 0).catch(error => finishRun(fresh, { status: "error", content: "", error: errorText(error) }));
    return fresh;
  } catch (error) { if (stillWorking(run)) updateAgentRun(run.id, { status: run.status }); throw error; }
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/** The person marks a finished task as reviewed (done), or takes that back. */
export function acknowledgeAgentRun(userId: string, runId: string, done = true) {
  const run = getAgentRun(userId, runId);
  if (!run) throw Object.assign(new Error("Run not found."), { status: 404 });
  updateAgentRun(run.id, { acknowledgedAt: done ? nowIso() : null });
  markAgentChanged(userId);
  return getAgentRun(userId, runId)!;
}

export function cancelAgentRun(userId: string, runId: string) {
  const run = getAgentRun(userId, runId);
  if (!run) throw Object.assign(new Error("Run not found."), { status: 404 });
  const job = run.conversationId ? getChatJob(run.conversationId, userId) : undefined;
  if (job && (job.status === "running" || job.status === "waiting") && run.status !== "needs_input") { stopChatJob(job); return; }
  if (!["queued", "running", "waiting", "needs_input"].includes(run.status)) return;
  // Nothing is being written yet (queued, still being prepared, or between two attempts): the run ends right here, and
  // what is preparing it sees that before it asks the model.
  updateAgentRun(run.id, { status: "cancelled", finishedAt: nowIso(), question: null, acknowledgedAt: nowIso() });
  if (run.scheduleId && run.status !== "needs_input") recordScheduleOutcome(run.scheduleId, { status: "stopped", error: null });
  state.connections.delete(run.id);
  markAgentChanged(userId); void pumpRuns();
}

/** Starts queued runs while the server of each one's model has room: in parallel only up to its concurrent request limit. */
export function pumpRuns(): Promise<void> {
  // One pass at a time, so two passes never both count the same free room; a call during a pass asks for another one,
  // since the running pass may have read the queue already.
  state.pumpAgain = true;
  return state.pumping ??= (async () => {
    // Cleared in the same step as the last look at pumpAgain, so no call falls between two passes.
    try { while (state.pumpAgain) { state.pumpAgain = false; await startQueuedRuns(); } }
    finally { state.pumping = undefined; }
  })();
}

async function startQueuedRuns() {
  const access = new Map<string, boolean>();
  const queued = queuedAgentRuns().filter(run => {
    if (!access.has(run.userId)) access.set(run.userId, planAgentAccess(run.userId).enabled);
    if (access.get(run.userId)) return true;
    // The account lost the agent: its queue must not wait for ever, nor come back months later.
    const error = "The plan does not include the agent.";
    updateAgentRun(run.id, { status: "cancelled", error, finishedAt: nowIso(), acknowledgedAt: nowIso() });
    if (run.scheduleId) recordScheduleOutcome(run.scheduleId, { status: "failed", error });
    markAgentChanged(run.userId);
    return false;
  });
  // The server each run would use; undefined when it has no model, which starting it reports.
  const servers = new Map<string, Promise<{ id: string; limit: number } | undefined>>();
  const serverOf = (run: AgentRun) => {
    const limits = limitsOfRun(run), key = `${run.userId}:${limits?.modelId ?? ""}`, settings = readAgentProfile(run.userId)?.settings;
    if (!servers.has(key)) servers.set(key, settings ? runModel(run.userId, settings, limits).then(({ connection }) => connection.maxConcurrentRequests === undefined ? { id: `${connection.id} ${run.userId}`, limit: 1 } : { id: connection.id, limit: connection.maxConcurrentRequests }, () => undefined) : Promise.resolve(undefined));
    return servers.get(key)!;
  };
  const resolved = await Promise.all(queued.map(serverOf));
  // A limit set for the server counts across every account; without one, each account runs one at a time. Waiting runs ask nothing of it.
  const busy = new Map<string, number>();
  for (const runId of runningAgentRunIds()) { const server = state.connections.get(runId); if (server) busy.set(server, (busy.get(server) ?? 0) + 1); }
  for (const [index, run] of queued.entries()) {
    const server = resolved[index];
    if (server && server.limit !== 0 && (busy.get(server.id) ?? 0) >= server.limit) continue;
    if (!claimAgentRun(run.id)) continue;
    if (server) { state.connections.set(run.id, server.id); busy.set(server.id, (busy.get(server.id) ?? 0) + 1); }
    // Not awaited: preparing a run can wait half a minute for a server that does not answer, and nobody else should.
    void startRun(run).catch(error => finishRun(run, { status: "error", content: "", error: errorText(error) })).catch(error => console.error("Agent run could not be ended", error));
  }
}

// ------------------------------------------------------------------ scheduler

/** One look at the clock: periodic checks, waits that went on too long, the queue, the inbox and old transcripts. */
export async function agentTick() {
  const at = Date.now();
  for (const profile of listAgentProfiles()) {
    const access = planAgentAccess(profile.userId);
    if (!access.enabled || !profile.settings.enabled) continue;
    const interval = Math.max(profile.settings.heartbeatMinutes, access.minIntervalMinutes) * 60_000;
    if (!profile.nextHeartbeatAt) { setAgentHeartbeat(profile.userId, new Date(at + interval).toISOString()); markAgentChanged(profile.userId); continue; }
    if (Date.parse(profile.nextHeartbeatAt) <= at) {
      // The check is skipped while the last one is not done (it may be waiting for an approval), and without a model the
      // agent may use, instead of piling up or failing every interval.
      const ready = !seriesRunOpen(profile.userId, { kind: "heartbeat" }) && await runModel(profile.userId, profile.settings).then(() => true, () => false);
      if (ready) createAgentRun(profile.userId, { kind: "heartbeat", title: ko(profile.settings) ? "주기 점검" : "Periodic check", instructions: "(periodic check)" });
      setAgentHeartbeat(profile.userId, new Date(at + interval).toISOString(), ready ? new Date(at).toISOString() : undefined);
      markAgentChanged(profile.userId);
    }
  }
  expireWaitingRuns(at);
  // Scheduled tasks run on their own clock (lib/schedules/clock.ts), whatever the automatic-run switch says.
  await pumpRuns();
  for (const userId of inboxAccounts()) await flushMain(userId).catch(error => console.error("The agent's inbox could not be delivered yet", error));
  if (at >= state.tidyAfter) await clearOldTranscripts(at);
}

/** Runs that waited too long for an approval end as failed, so they do not hold their place for ever. */
function expireWaitingRuns(at: number) {
  for (const run of runsWaitingSince(new Date(at - APPROVAL_WAIT_LIMIT_MS).toISOString())) {
    const hours = APPROVAL_WAIT_LIMIT_MS / 3600_000, korean = ko(readAgentProfile(run.userId)?.settings ?? DEFAULT_AGENT_SETTINGS);
    const reason = korean ? `도구 사용 승인을 ${hours}시간 동안 받지 못해 끝냈습니다.` : `Ended after waiting ${hours} hours for a tool approval.`;
    const job = run.conversationId ? getChatJob(run.conversationId, run.userId) : undefined;
    if (job?.status === "waiting" || job?.status === "running") { state.expired.set(run.id, reason); stopChatJob(job); }
    else void finishRun(run, { status: "error", content: "", error: reason }).catch(error => console.error("Agent run could not be ended", error));
  }
}

/** Deletes the transcripts of long-finished runs, a few per tick; once none are left it looks again in an hour. */
async function clearOldTranscripts(at: number) {
  const old = clearableTranscripts(20, at);
  for (const { userId, conversationId } of old) {
    try { await permanentlyDeleteConversation(conversationId, userId, true); }
    catch (error) { if ((error as { code?: string }).code !== "ENOENT") { console.warn("An old agent transcript could not be cleared", error instanceof Error ? error.message : error); state.tidyAfter = at + 3600_000; return; } }
    forgetTranscript(conversationId);
  }
  if (!old.length) state.tidyAfter = at + 3600_000;
}

/**
 * A due agent task, from the scheduled-task clock: it queues a subagent run whether or not the agent's automatic runs
 * (its periodic check) are on, since the person scheduled it themselves. The agent is set up if it never was.
 */
export async function startScheduledAgentRun(due: AgentSchedule & { userId: string }, at = Date.now()) {
  const { userId } = due;
  // The task's last run is still queued, working or waiting for an approval: no second one behind it.
  if (seriesRunOpen(userId, { kind: "schedule", scheduleId: due.id })) { if (due.kind === "once") deferAgentSchedule(due.id, 60_000); else skipAgentSlot(due.id, at, due.nextRunAt); return; }
  const settings = planAgentAccess(userId).enabled ? (await ensureAgent(userId, readUserPreferences(userId).language === "en" ? "en" : "ko")).settings : DEFAULT_AGENT_SETTINGS;
  const prepared = await prepareRun(due, { wishes: modelWishes(settings, "sub"), tell: (outcome, text) => {
    const label = ko(settings) ? (outcome === "failed" ? "실패" : "지연") : outcome;
    if (readAgentProfile(userId)) void postToMain(userId, { content: `**${due.title}** · ${label}\n\n${text}`, kind: "notice" });
  } });
  if (prepared.refused) { markAgentChanged(userId); return; }
  if (!advanceAgentSchedule(due.id, at, due.nextRunAt)) return;
  createAgentRun(userId, { kind: "schedule", title: due.title, instructions: scheduleInstructions(due), scheduleId: due.id, limits: scheduleLimits(due) });
  recordScheduleOutcome(due.id, { status: "running", error: null });
  markAgentChanged(userId);
  // The clock starts queued runs once every due task is in the queue.
}

/** A scheduled subagent's instructions, with the task's conditions and the note its previous run left. */
function scheduleInstructions(task: AgentSchedule) {
  const lines = scheduleConditionLines(task);
  return task.runCondition || task.stopCondition || task.memo ? `${task.instructions}\n\n---\n${lines}` : task.instructions;
}

/**
 * "Run now" from the scheduled task screen: a chat task writes into its chat at once, an agent task queues a subagent.
 * Neither moves the task's timing or counts as one of its runs.
 */
export async function runScheduleNow(userId: string, scheduleId: string) {
  const task = getAgentSchedule(userId, scheduleId);
  if (!task) throw Object.assign(new Error("Schedule not found."), { status: 404 });
  if (task.target === "chat") {
    const result = await runChatSchedule({ ...task, userId }, { manual: true });
    if (!result.started) throw Object.assign(new Error(result.reason === "busy" ? "The chat is busy. Try again when its reply ends." : result.error || "The run could not start."), { status: 409 });
    return result;
  }
  const load = agentRunLoad(userId);
  if (load.open >= AGENT_RUN_LIMITS.open || load.recent >= AGENT_RUN_LIMITS.perHour) throw Object.assign(new Error("Too many agent runs right now."), { status: 429 });
  if (seriesRunOpen(userId, { kind: "schedule", scheduleId: task.id })) throw Object.assign(new Error(readUserPreferences(userId).language === "en" ? "This task is already running or waiting for your approval." : "이 작업이 이미 실행 중이거나 승인을 기다리고 있습니다."), { status: 409 });
  await ensureAgent(userId, readUserPreferences(userId).language === "en" ? "en" : "ko");
  const run = createAgentRun(userId, { kind: "schedule", title: task.title, instructions: scheduleInstructions(task), scheduleId: task.id, limits: scheduleLimits(task) });
  markAgentChanged(userId); void pumpRuns();
  return { started: true, runId: run.id };
}

/** Starts the agent clock once per server process; runs interrupted by a restart are marked failed, and the person told. */
export function ensureAgentScheduler() {
  if (state.started) return;
  state.started = true;
  try { reportInterruptedRuns(); } catch (error) { console.error("Agent startup cleanup failed", error); }
  const run = () => { state.ticking ??= agentTick().catch(error => console.error("Agent tick failed", error)).finally(() => { state.ticking = undefined; }); };
  state.timer = setInterval(run, TICK_MS); state.timer.unref?.();
  setTimeout(run, 2_000).unref?.();
}

export function reportInterruptedRuns() {
  for (const run of failInterruptedAgentRuns("The server restarted while this run was in progress.")) {
    const profile = readAgentProfile(run.userId), task = run.scheduleId ? getAgentSchedule(run.userId, run.scheduleId) : undefined;
    // Work that posts its result, or a scheduled task whose notifications are on: nobody should wait for it any longer.
    if (!profile || !(run.report === "always" || (task && task.notify !== false))) continue;
    const text = ko(profile.settings) ? "서버가 다시 시작되어 작업이 중단되었습니다. 필요하면 다시 요청해 주세요." : "The server restarted while this was in progress. Ask again if you still need it.";
    void postToMain(run.userId, { content: `**${run.title}** · ${ko(profile.settings) ? "실패" : "failed"}\n\n${text}`, kind: "notice", runId: run.id });
  }
}

// ------------------------------------------------------------------ notifications

/** Sends a push notification to every registered device, unless the person is looking at the agent somewhere. */
async function notifyDevices(userId: string, text: string, urgent = false) {
  if (isViewingAgent(userId)) return;
  const settings = readAgentProfile(userId)?.settings;
  const korean = settings ? ko(settings) : true;
  const title = korean ? (urgent ? "에이전트 · 긴급" : "에이전트") : (urgent ? "Agent · urgent" : "Agent");
  try { const { markPushPending, pushToUser } = await import("./push"); markPushPending(userId); await pushToUser(userId, { title, body: text.replace(/\s+/g, " ").trim().slice(0, 600), urgent }); }
  catch (error) { console.warn("Agent push failed", error instanceof Error ? error.message : error); }
}
