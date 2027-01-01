import { randomUUID } from "node:crypto";
import { readHiddenModelIds } from "../hidden-models";
import { readUserPreferences } from "../auth";
import { readConfig } from "../config";
import { db } from "../database";
import { readConversation, writeConversation } from "../conversations";
import { getChatJob, startChatJob, stopChatJob, type AgentJobOptions } from "../chat-runtime";
import { connectionForModel } from "../connection-drivers";
import { planAgentAccess } from "../plans";
import { requestApproval } from "../tools/approval";
import { describeMcpApproval } from "../mcp-approval";
import type { ToolGate } from "../tools/types";
import type { ToolState } from "../tools/state";
import type { Conversation, ModelConfig, StoredMessage, UserRole } from "../types";
import { AGENT_PROVIDER_ID, decideAgentCall, isReadOnlyCall } from "./policy";
import { agentToolSource } from "./tools";
import { agentClockLine, applySubagentTemplate, defaultAgentInstructions, defaultAgentMainPrompt } from "./defaults";
import { isViewingAgent } from "./presence";
import {
  advanceAgentSchedule, agentRunLoad, AGENT_RUN_LIMITS, createAgentProfile, createAgentRun, failInterruptedAgentRuns, getAgentRun, listAgentItems,
  listAgentProfiles, queuedAgentRuns, readAgentProfile, registerAgentConversation, runningAgentRunCount, saveAgentSettings, setAgentHeartbeat,
  claimAgentRun, updateAgentRun, addAgentRunStep, DEFAULT_AGENT_SETTINGS, type AgentRunQuestion, getAgentSchedule, endAgentSchedule, recordScheduleOutcome, type AgentSchedule, keptSeriesConversation, scheduleConversationsWithSessions, type AgentProfile, type AgentRun, type AgentSettings,
} from "./store";
import { keepsSeriesSession, reusesSeriesSession } from "./series";
import { scheduleToolState } from "./overrides";
import { setStorageFolder } from "../tools/state";
import { accountLevels, missingTools } from "../toolbox";
import { effectiveRules, type ToolLevels } from "../tools/levels";
import { listMcpConnections } from "../mcp";
import { mcpProviderId } from "../tools/catalog";
import { BROWSER_FUNCTIONS } from "../tools/mcp-source";
import { BUILTIN_TOOL_PROVIDERS } from "../tools/catalog";
import { agentModelAllowed } from "./models";
import { runChatSchedule } from "../schedules/runtime";
import { scheduleConditionLines, takeScheduleControl } from "../schedules/control";
import { SCHEDULED_TASKS_PROVIDER_ID } from "../schedules/tool";

type Pending = { messages: StoredMessage[]; trigger: boolean; autonomous: boolean };
type RuntimeState = { pending: Map<string, Pending>; locks: Map<string, Promise<unknown>>; changed: Map<string, number>; timer?: ReturnType<typeof setInterval>; started: boolean; ticking?: Promise<void>; pumping?: Promise<void>; pumpAgain?: boolean };
declare global { var neuralAgentRuntime: RuntimeState | undefined; }
const state: RuntimeState = globalThis.neuralAgentRuntime ??= { pending: new Map(), locks: new Map(), changed: new Map(), started: false };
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

/** The account's agent, created with its main chat the first time. */
export async function ensureAgent(userId: string, language?: "ko" | "en"): Promise<AgentProfile> {
  const existing = readAgentProfile(userId);
  if (existing) return existing;
  return serialized(`create:${userId}`, async () => {
    const again = readAgentProfile(userId);
    if (again) return again;
    const stamp = nowIso(), conversationId = id("agent"), branchId = id("branch");
    const conversation: Conversation = { id: conversationId, title: language === "en" ? "Agent" : "에이전트", modelId: "agent", activeBranchId: branchId, createdAt: stamp, updatedAt: stamp, branches: [{ id: branchId, name: "Main", messages: [], createdAt: stamp, updatedAt: stamp }] };
    await writeConversation(conversation, userId);
    return createAgentProfile(userId, conversationId, { ...DEFAULT_AGENT_SETTINGS, instructions: defaultAgentInstructions(language ?? "ko"), ...(language ? { language } : {}) });
  });
}

export function updateAgentSettings(userId: string, patch: Partial<AgentSettings>) {
  const profile = readAgentProfile(userId);
  if (!profile) throw Object.assign(new Error("The agent has not been set up."), { status: 404 });
  // Fields a caller leaves out (undefined) keep their saved values.
  const settings = { ...profile.settings, ...Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) };
  saveAgentSettings(userId, settings);
  // A shorter interval takes effect now rather than after the old one.
  if ((patch.heartbeatMinutes !== undefined && patch.heartbeatMinutes !== profile.settings.heartbeatMinutes) || (patch.enabled !== undefined && patch.enabled !== profile.settings.enabled)) setAgentHeartbeat(userId, null);
  markAgentChanged(userId);
  return readAgentProfile(userId)!;
}

// ------------------------------------------------------------------ models and prompts

/** The model a session uses: the saved choice if the account may still use it, else the account's default, else the first one it may use. */
async function agentModel(userId: string, preferred: string | undefined, aliasBaseModelId?: string): Promise<{ model: ModelConfig; aliasBaseModelId?: string }> {
  const config = await readConfig();
  const { assertPlanAccess } = await import("../plans");
  // A model the person hid for themselves is never used for them, by the chat or by the agent.
  const hidden = readHiddenModelIds(readUserPreferences(userId));
  const usable = (model: ModelConfig | undefined) => {
    if (!model || model.visible === false || model.imageGeneration || !agentModelAllowed(model, config.models) || hidden.includes(model.id)) return false;
    if (model.isAlias && model.ownerId && model.ownerId !== userId && model.isPublic !== true) return false;
    const base = model.isAlias ? config.models.find(item => !item.isAlias && (item.id === model.sourceModel || item.sourceModel === model.sourceModel)) : model;
    try { assertPlanAccess(userId, model.id, model.sourceModel); return Boolean(base && connectionForModel(config.connections, base)); } catch { return false; }
  };
  const prefs = (db.prepare("SELECT preferences FROM users WHERE id = ?").get(userId) as { preferences?: string } | undefined)?.preferences;
  let defaultId: string | undefined; try { defaultId = JSON.parse(prefs || "{}").defaultModelId; } catch { /* none */ }
  const model = [preferred, defaultId].map(value => config.models.find(item => item.id === value)).find(usable) ?? config.models.find(usable);
  if (!model) throw new Error(hidden.length ? "No model is available to the agent: every model it may use is hidden for this account (Settings > Models > Hide model), or an administrator has not switched on \"Usable by the agent\" for one on this plan." : "No model is available to the agent: an administrator has to switch on \"Usable by the agent\" for a model on this plan.");
  return { model, aliasBaseModelId: model.id === preferred ? aliasBaseModelId : undefined };
}

function clock(settings: AgentSettings) {
  const zone = settings.timeZone || "UTC";
  try { return `${new Date().toLocaleString(ko(settings) ? "ko-KR" : "en-US", { timeZone: zone, dateStyle: "full", timeStyle: "short" })} (${zone})`; }
  catch { return `${nowIso()} (UTC)`; }
}

function mainPrompt(settings: AgentSettings) {
  return settings.mainPrompt?.trim() || defaultAgentMainPrompt(ko(settings) ? "ko" : "en");
}

/** The model-only time line for a main-chat message, in the agent's time zone and language. */
function clockLine(settings: AgentSettings, kind: "sent" | "returned") {
  return agentClockLine(kind, new Date(), { timeZone: settings.timeZone, language: ko(settings) ? "ko" : "en" });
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
    "- Record durable findings on the workboard (memories, events, to-dos) and keep recurring work up to date with update_wakeup, e.g. what was last seen, so the next run can compare.",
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

function gateFor(userId: string, settings: AgentSettings, autonomous: boolean, onAsk: (tool: string) => void, taskLevels: ToolLevels = {}): ToolGate {
  const rules = effectiveRules(settings.toolRules, accountLevels(userId), taskLevels);
  return async ({ providerId, name, sourceName, readOnlyHint, args, ctx }) => {
    if (providerId === AGENT_PROVIDER_ID) return "run";
    if (!autonomous) return "provider";
    const readOnly = isReadOnlyCall(providerId, name, args, readOnlyHint);
    if (decideAgentCall(rules, providerId, sourceName, readOnly) === "allow") return "run";
    onAsk(sourceName);
    const approval = await requestApproval(ctx, `agent:${providerId}:${sourceName}`, "always_ask", () => ctx.updateEvent({ arguments: { ...args, _mcpApproval: {
      connectionName: providerId.startsWith("mcp:") ? "MCP" : providerId, toolName: sourceName, policy: "always_ask",
      explanation: describeMcpApproval(sourceName, undefined, args, ctx.locale),
    } } }));
    return approval.approved ? "run" : { result: { executed: false, rejected: true, tool: sourceName } };
  };
}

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
  return Boolean(job && (job.status === "running" || job.status === "waiting"));
}

/**
 * Adds to the main chat: a notice the person sees, or a context message only the model reads (which also starts a
 * turn so the agent can respond). While a reply is being written, additions wait and follow it.
 */
export async function postToMain(userId: string, input: { content: string; kind: "notice" | "context" | "user"; attachments?: StoredMessage["attachments"]; prefix?: string; runId?: string; urgent?: boolean }) {
  if (!input.content.trim() && !input.attachments?.length) return;
  const message: StoredMessage = { id: id("msg"), role: input.kind === "notice" ? "assistant" : "user", content: input.content, createdAt: nowIso(), ...(input.prefix ? { contextPrefix: input.prefix } : {}), ...(input.runId ? { agentRunId: input.runId } : {}), ...(input.kind === "user" ? {} : { agentKind: input.kind }), ...(input.attachments?.length ? { attachments: input.attachments } : {}) };
  const pending = state.pending.get(userId) ?? { messages: [], trigger: false, autonomous: true };
  pending.messages.push(message);
  if (input.kind !== "notice") pending.trigger = true;
  if (input.kind === "user") pending.autonomous = false;
  state.pending.set(userId, pending);
  if (input.kind === "notice") void notifyDevices(userId, input.content, input.urgent);
  await flushMain(userId);
}

export function flushMain(userId: string): Promise<void> {
  return serialized(userId, async () => {
    const pending = state.pending.get(userId);
    const profile = readAgentProfile(userId);
    if (!pending || !profile || mainBusy(profile)) return;
    state.pending.delete(userId);
    const conversation = await readConversation(profile.conversationId, userId);
    if (!conversation) return;
    const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) ?? conversation.branches[0];
    branch.messages = [...branch.messages, ...pending.messages];
    branch.updatedAt = conversation.updatedAt = nowIso();
    const saved = await writeConversation(conversation, userId);
    markAgentChanged(userId);
    if (pending.trigger) await startMainTurn(profile, saved, pending.autonomous).catch(error => {
      console.error("Agent turn failed to start", error);
      // Not awaited: posting goes through this same queue, which is still busy with this step (awaiting it deadlocked).
      void postToMain(userId, { content: `${ko(profile.settings) ? "에이전트가 응답을 시작하지 못했습니다" : "The agent could not start a reply"}: ${error instanceof Error ? error.message : String(error)}`, kind: "notice" });
    });
  });
}

async function startMainTurn(profile: AgentProfile, conversation: Conversation, autonomous: boolean, attempt = 0) {
  const { settings, userId } = profile;
  const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) ?? conversation.branches[0];
  const { model, aliasBaseModelId } = await agentModel(userId, settings.modelId, settings.aliasBaseModelId);
  const options: AgentJobOptions = {
    mode: "main", autonomous, systemPrompt: mainPrompt(settings), compactPercent: settings.compactPercent, toolState: settings.toolState, sources: [toolSource], toolTimeoutMs: toolTimeout(settings),
    gate: gateFor(userId, settings, autonomous, tool => void postToMain(userId, { content: ko(settings) ? `도구 사용 승인이 필요합니다: ${tool}. 에이전트 채팅에서 승인해 주세요.` : `Approval needed for ${tool}. Approve it in the agent chat.`, kind: "notice", urgent: true })),
    onSettled: result => {
      markAgentChanged(userId);
      if (result.looped) {
        // The repeating reply was discarded; write it again, and give up with a notice after the last retry.
        if (attempt < LOOP_RETRIES) { void serialized(userId, async () => { const latest = readAgentProfile(userId) ?? profile; const fresh = await readConversation(latest.conversationId, userId); if (fresh) await startMainTurn(latest, fresh, autonomous, attempt + 1); }).catch(error => console.error("Agent retry failed", error)); return; }
        void postToMain(userId, { content: ko(settings) ? `에이전트의 응답이 같은 내용을 계속 반복해서 ${LOOP_RETRIES}번 다시 생성했지만 해결되지 않았습니다. 요청을 바꾸거나 다른 모델로 다시 시도해 주세요.` : `The agent's reply kept repeating itself; it was regenerated ${LOOP_RETRIES} times without success. Rephrase the request or try another model.`, kind: "notice" });
        return;
      }
      if (result.status === "completed" && result.content.trim()) void notifyDevices(userId, result.content);
      setTimeout(() => void flushMain(userId), 50);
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
  if (input.settings) updateAgentSettings(userId, input.settings);
  const busy = mainBusy(profile);
  // The model reads when the person wrote; the chat shows only what they typed.
  await postToMain(userId, { content: input.content, kind: "user", attachments: input.attachments, prefix: [clockLine(readAgentProfile(userId)?.settings ?? profile.settings, "sent"), input.contextPrefix].filter(Boolean).join("\n") });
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

async function startRun(run: AgentRun) {
  if (!claimAgentRun(run.id)) return;
  const profile = readAgentProfile(run.userId);
  if (!profile) throw new Error("No agent profile.");
  const { settings, userId } = profile;
  // A task whose own tool list names a tool that is gone cannot do its work: say so at once instead of spending a run.
  const missing = run.kind === "schedule" && run.scheduleId ? missingTools(userId, getAgentSchedule(userId, run.scheduleId)?.tools) : [];
  if (missing.length) {
    const reason = ko(settings) ? `이 작업에 필요한 도구가 삭제되어 실행하지 않았습니다: ${missing.join(", ")}. 설정 > 도구함에서 새 도구로 대체하거나 작업의 도구 목록을 고쳐 주세요.` : `Not run: a tool this task needs was removed (${missing.join(", ")}). Replace it in Settings > Toolbox, or change the task's tools.`;
    updateAgentRun(run.id, { startedAt: nowIso() });
    await finishRun(run, { status: "error", content: "", error: reason });
    // finishRun posts the outcome itself for work that always reports.
    if (run.report !== "always") await postToMain(userId, { content: `**${run.title}** · ${ko(settings) ? "실행 안 함" : "not run"}\n\n${reason}`, kind: "notice", runId: run.id });
    return;
  }
  // Fails the run before anything is written when no model is usable by the agent.
  await agentModel(userId, settings.subagentModelId || settings.modelId);
  const stamp = nowIso();
  const instructions = run.kind === "heartbeat" ? heartbeatInstructions(userId, settings) : run.instructions;
  // The time goes with the request, not the system prompt: a changing system prompt would restart the LMF session.
  // The settings' task template wraps the instructions ({task}); by default it tells the subagent to report a task its
  // tools cannot do as failed instead of working around it.
  const first: StoredMessage = { id: id("msg"), role: "user", content: `[${clock(settings)}]\n${applySubagentTemplate(settings.subagentTemplate, instructions, ko(settings) ? "ko" : "en")}`, createdAt: stamp };
  const interval = seriesIntervalMinutes(run);
  const reused = interval !== undefined ? await reusableSeriesConversation(run, interval).catch(() => undefined) : undefined;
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
  await startRunJob(run, profile, conversationId, branchId, history, 0);
}

/** One attempt at a run's reply; a reply discarded for repeating itself is attempted again. */
async function startRunJob(started: AgentRun, profile: AgentProfile, conversationId: string, branchId: string, history: StoredMessage[], attempt: number) {
  const run: AgentRun = { ...started, conversationId };
  const { settings, userId } = profile;
  // A scheduled run uses its schedule's model, reasoning preset and tools where the person set them.
  const schedule = run.kind === "schedule" && run.scheduleId ? getAgentSchedule(userId, run.scheduleId) : undefined;
  const preferredModel = schedule?.modelId || settings.subagentModelId || settings.modelId;
  const { model, aliasBaseModelId } = await agentModel(userId, preferredModel, schedule?.modelId || settings.subagentModelId ? undefined : settings.aliasBaseModelId);
  const connections = listMcpConnections(userId), computer = connections.find(item => item.kind === "vm" && item.enabled);
  // A hand-picked list means exactly those tools: everything else the account has is switched off by name.
  const baseToolState = scheduleToolState(settings.toolState, schedule?.tools, [...BUILTIN_TOOL_PROVIDERS.map(item => item.id), ...connections.map(item => mcpProviderId(item.id))]);
  const taskLevels: ToolLevels = { ...schedule?.toolLevels };
  // With a computer connected the browser runs there. A task that lists only the browser gets the computer's browser
  // functions (not its shell or desktop), under the rules the person gave the browser.
  if (computer && schedule?.tools?.includes("browser") && !schedule.tools.includes(mcpProviderId(computer.id)) && baseToolState) {
    const id = mcpProviderId(computer.id), browser = effectiveRules(settings.toolRules, accountLevels(userId), taskLevels).browser;
    baseToolState.providers[id] = { enabled: true, functions: [BROWSER_FUNCTIONS] };
    taskLevels[id] = browser?.read === "ask" ? "ask" : browser?.write === "allow" ? "allow" : "ask_writes";
  }
  // A scheduled run can always skip, finish or leave a note for the next run, whatever the tool switches say.
  const limited = schedule?.storageFolder ? setStorageFolder(baseToolState ?? { version: 2, providers: {} }, schedule.storageFolder) : baseToolState;
  const toolState: ToolState | undefined = schedule ? { version: 2, providers: { ...(limited?.providers ?? {}), [SCHEDULED_TASKS_PROVIDER_ID]: { enabled: true } } } : baseToolState;
  const reasoningPresetId = schedule?.reasoningPresetId && model.reasoningPresets?.some(preset => preset.id === schedule.reasoningPresetId) ? schedule.reasoningPresetId : undefined;
  const options: AgentJobOptions = {
    mode: "sub", runId: run.id, autonomous: true, ...(schedule ? { scheduledRun: { scheduleId: schedule.id, runId: run.id } } : {}), systemPrompt: subPrompt(settings, run), compactPercent: settings.compactPercent, toolState, sources: [toolSource], toolTimeoutMs: toolTimeout(settings),
    gate: gateFor(userId, settings, true, tool => {
      updateAgentRun(run.id, { status: "waiting" }); markAgentChanged(userId);
      void postToMain(userId, { content: `**${run.title}** · ${ko(settings) ? "승인 필요" : "needs approval"}\n\n${ko(settings) ? `도구 사용 승인을 기다립니다: ${tool}. 작업 스레드에서 승인하거나 거절해 주세요.` : `Waiting for approval to use ${tool}. Approve or reject it in the task's thread.`}`, kind: "notice", runId: run.id, urgent: true });
    }, taskLevels),
    onSettled: result => {
      if (result.looped && attempt < LOOP_RETRIES) { markAgentChanged(userId); void startRunJob(run, readAgentProfile(userId) ?? profile, conversationId, branchId, history, attempt + 1).catch(error => void finishRun(run, { status: "error", content: "", error: error instanceof Error ? error.message : String(error) })); return; }
      const where = result.loop ? ` (${result.loop.segment}/${result.loop.kind} ×${result.loop.count}: “${result.loop.sample}”)` : "";
      void finishRun(run, result.looped ? { status: "error", content: "", error: ko(settings) ? `출력이 같은 내용을 계속 반복해서 ${LOOP_RETRIES}번 다시 생성했지만 해결되지 않았습니다${where}.` : `The reply kept repeating itself; ${LOOP_RETRIES} regenerations did not help${where}.` } : result);
    },
  };
  // A decision on a waiting call resumes the run.
  const original = options.gate!;
  options.gate = async call => { const decision = await original(call); if (getAgentRun(userId, run.id)?.status === "waiting") { updateAgentRun(run.id, { status: "running" }); markAgentChanged(userId); } return decision; };
  await startChatJob({
    conversationId, branchId, assistantMessageId: id("msg"), modelId: model.id, aliasBaseModelId, reasoningPresetId, tools: toolState, messages: messagesForJob(history),
    clientContext: { timeZone: settings.timeZone, locale: settings.locale, language: settings.language },
  }, userId, userRole(userId), { agent: options });
}

async function finishRun(run: AgentRun, result: { status: string; content: string; error?: string; usage?: { input: number; output: number }; modelName?: string }) {
  // A subagent that called report_failure ends failed with its reason, however its reply ended.
  const reported = reportedFailures.get(run.id); reportedFailures.delete(run.id);
  const question = requestedInputs.get(run.id); requestedInputs.delete(run.id);
  if (reported && result.status !== "stopped") result = { ...result, status: "error", error: `${ko(readAgentProfile(run.userId)?.settings ?? DEFAULT_AGENT_SETTINGS) ? "서브에이전트가 작업 실패를 보고했습니다" : "The subagent reported the task as failed"}: ${reported}` };
  // A run that asked the person something pauses for their answer instead of ending.
  const asking = Boolean(question && result.status === "completed" && !reported);
  // A scheduled run may have skipped itself (its condition did not hold), ended its task or left a note for the next run.
  const control = run.kind === "schedule" ? takeScheduleControl(run.id) : {};
  if (run.kind === "schedule" && run.scheduleId) {
    const task = getAgentSchedule(run.userId, run.scheduleId);
    if (task) {
      recordScheduleOutcome(task.id, { status: result.status === "completed" ? (control.skip ? "skipped" : "completed") : result.status === "stopped" ? "stopped" : "failed", error: result.status === "completed" ? null : result.error ?? null, ...(control.note !== undefined ? { memo: control.note } : {}) });
      if (control.finish && task.enabled) endAgentSchedule(run.userId, task.id, "condition");
    }
  }
  const status = asking ? "needs_input" : result.status === "completed" ? "completed" : result.status === "stopped" ? "cancelled" : "failed";
  // Earlier rounds' usage adds up when the person's replies resumed the run.
  const before = getAgentRun(run.userId, run.id);
  const usage = result.usage ? { inputTokens: result.usage.input + (before?.inputTokens ?? 0), outputTokens: result.usage.output + (before?.outputTokens ?? 0) } : {};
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
  // failure. The result goes into the agent chat as a short notice in the person's language without starting a main
  // turn (which would read the whole main chat again just to restate it); the main agent reads it with the next message.
  if (profile && (run.report === "always" || reported) && status !== "cancelled") {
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
  const run = getAgentRun(userId, runId);
  if (!run) throw Object.assign(new Error("Run not found."), { status: 404 });
  if (["queued", "running", "waiting"].includes(run.status)) throw Object.assign(new Error(ko(readAgentProfile(userId)?.settings ?? DEFAULT_AGENT_SETTINGS) ? "작업이 아직 진행 중입니다. 끝나거나 멈춘 뒤에 답장해 주세요." : "The task is still working. Reply once it stops."), { status: 409 });
  if (!run.conversationId) throw Object.assign(new Error("This task never started, so it has no session to continue."), { status: 409 });
  const profile = readAgentProfile(userId);
  if (!profile) throw Object.assign(new Error("No agent profile."), { status: 404 });
  const job = getChatJob(run.conversationId, userId);
  if (job && (job.status === "running" || job.status === "waiting")) throw Object.assign(new Error("The task's session is busy."), { status: 409 });
  const conversation = await readConversation(run.conversationId, userId);
  if (!conversation) throw Object.assign(new Error("The task's session is gone."), { status: 410 });
  const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) ?? conversation.branches[0];
  const stamp = nowIso();
  const message: StoredMessage = { id: id("msg"), role: "user", content: input.content, createdAt: stamp, contextPrefix: [`[${clock(profile.settings)}]`, input.contextPrefix].filter(Boolean).join("\n"), ...(input.attachments?.length ? { attachments: input.attachments } : {}) };
  branch.messages = [...branch.messages, message];
  branch.updatedAt = conversation.updatedAt = stamp;
  await writeConversation(conversation, userId);
  // The person is in the conversation now, so the result is posted however the run was started.
  updateAgentRun(run.id, { status: "running", finishedAt: null, question: null, acknowledgedAt: null, error: null, report: "always" });
  markAgentChanged(userId);
  const fresh = getAgentRun(userId, run.id)!;
  await startRunJob(fresh, profile, conversation.id, branch.id, branch.messages, 0).catch(error => finishRun(fresh, { status: "error", content: "", error: error instanceof Error ? error.message : String(error) }));
  return fresh;
}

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
  if (run.status === "queued" || run.status === "needs_input") { updateAgentRun(run.id, { status: "cancelled", finishedAt: nowIso(), question: null, acknowledgedAt: nowIso() }); markAgentChanged(userId); return; }
  const job = run.conversationId ? getChatJob(run.conversationId, userId) : undefined;
  if (job) stopChatJob(job);
}

async function concurrencyLimit(userId: string) {
  const profile = readAgentProfile(userId);
  if (!profile) return 1;
  try {
    const config = await readConfig();
    const { model } = await agentModel(userId, profile.settings.subagentModelId || profile.settings.modelId);
    const base = model.isAlias ? config.models.find(item => !item.isAlias && (item.id === model.sourceModel || item.sourceModel === model.sourceModel)) : model;
    const limit = base ? connectionForModel(config.connections, base)?.maxConcurrentRequests ?? 1 : 1;
    return limit === 0 ? Infinity : Math.max(1, limit);
  } catch { return 1; }
}

/** Starts queued runs while each account's subagent server has room: in parallel only up to its concurrent request limit. */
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
  const byUser = new Map<string, AgentRun[]>();
  for (const run of queuedAgentRuns()) byUser.set(run.userId, [...(byUser.get(run.userId) ?? []), run]);
  for (const [userId, runs] of byUser) {
    if (!planAgentAccess(userId).enabled) continue;
    let room = (await concurrencyLimit(userId)) - runningAgentRunCount(userId);
    for (const run of runs) {
      if (room <= 0) break;
      room--;
      await startRun(run).catch(error => {
        const reason = error instanceof Error ? error.message : String(error);
        updateAgentRun(run.id, { status: "failed", error: reason, finishedAt: nowIso() });
        if (run.scheduleId) recordScheduleOutcome(run.scheduleId, { status: "failed", error: reason });
        markAgentChanged(userId);
      });
    }
  }
}

// ------------------------------------------------------------------ scheduler

async function tick() {
  const at = Date.now();
  for (const profile of listAgentProfiles()) {
    const access = planAgentAccess(profile.userId);
    if (!access.enabled || !profile.settings.enabled) continue;
    const interval = Math.max(profile.settings.heartbeatMinutes, access.minIntervalMinutes) * 60_000;
    if (!profile.nextHeartbeatAt) { setAgentHeartbeat(profile.userId, new Date(at + interval).toISOString()); markAgentChanged(profile.userId); continue; }
    if (Date.parse(profile.nextHeartbeatAt) <= at) {
      // Without a model the agent may use, the check is skipped instead of failing every interval.
      if (!await agentModel(profile.userId, profile.settings.subagentModelId || profile.settings.modelId).then(() => true, () => false)) { setAgentHeartbeat(profile.userId, new Date(at + interval).toISOString()); markAgentChanged(profile.userId); continue; }
      createAgentRun(profile.userId, { kind: "heartbeat", title: ko(profile.settings) ? "주기 점검" : "Periodic check", instructions: "(periodic check)" });
      setAgentHeartbeat(profile.userId, new Date(at + interval).toISOString(), new Date(at).toISOString());
      markAgentChanged(profile.userId);
    }
  }
  // Scheduled tasks run on their own clock (lib/schedules/clock.ts), whatever the automatic-run switch says.
  await pumpRuns();
  for (const userId of state.pending.keys()) await flushMain(userId);
}

/**
 * A due agent task, from the scheduled-task clock: it queues a subagent run whether or not the agent's automatic runs
 * (its periodic check) are on, since the person scheduled it themselves. The agent is set up if it never was.
 */
export async function startScheduledAgentRun(due: AgentSchedule & { userId: string }, at = Date.now()) {
  if (!advanceAgentSchedule(due.id, at, due.nextRunAt)) return;
  if (!planAgentAccess(due.userId).enabled) { recordScheduleOutcome(due.id, { status: "failed", error: "The plan does not include the agent." }); return; }
  const language = readUserPreferences(due.userId).language === "en" ? "en" : "ko";
  await ensureAgent(due.userId, language);
  if (agentRunLoad(due.userId).recent >= AGENT_RUN_LIMITS.perHour) { recordScheduleOutcome(due.id, { status: "failed", error: `More than ${AGENT_RUN_LIMITS.perHour} agent runs this hour.` }); return; }
  createAgentRun(due.userId, { kind: "schedule", title: due.title, instructions: scheduleInstructions(due), scheduleId: due.id });
  recordScheduleOutcome(due.id, { status: "running", error: null });
  markAgentChanged(due.userId);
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
    if (!result.started) throw Object.assign(new Error(result.reason === "busy" ? "The chat is busy. Try again when its reply ends." : task.lastError || "The run could not start."), { status: 409 });
    return result;
  }
  const load = agentRunLoad(userId);
  if (load.open >= AGENT_RUN_LIMITS.open || load.recent >= AGENT_RUN_LIMITS.perHour) throw Object.assign(new Error("Too many agent runs right now."), { status: 429 });
  const run = createAgentRun(userId, { kind: "schedule", title: task.title, instructions: scheduleInstructions(task), scheduleId: task.id });
  markAgentChanged(userId); void pumpRuns();
  return { started: true, runId: run.id };
}

/** Starts the agent clock once per server process; runs interrupted by a restart are marked failed. */
export function ensureAgentScheduler() {
  if (state.started) return;
  state.started = true;
  try { failInterruptedAgentRuns("The server restarted while this run was in progress."); } catch (error) { console.error("Agent startup cleanup failed", error); }
  const run = () => { state.ticking ??= tick().catch(error => console.error("Agent tick failed", error)).finally(() => { state.ticking = undefined; }); };
  state.timer = setInterval(run, TICK_MS); state.timer.unref?.();
  setTimeout(run, 2_000).unref?.();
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
