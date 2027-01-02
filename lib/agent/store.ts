import { randomUUID } from "node:crypto";
import { forgetMemorySnapshots } from "../memory-snapshots.ts";
import { db } from "../database.ts";
import { normalizeToolState, type StorageFolder, type ToolState } from "../tools/state.ts";
import { normalizeLevels, type ToolLevels } from "../tools/levels.ts";
import { addressesIn } from "./addresses.ts";
import type { AgentToolRules } from "./policy.ts";
import type { StoredMessage } from "../types.ts";
import { nextOccurrence, normalizeRule, shortestGapMinutes, upcomingOccurrences, validTimeZone, type ScheduleRule } from "../schedules/rules.ts";

/** Everything the person sets in the agent's own settings dialog, plus what the agent screen last used. */
export type AgentSettings = {
  /** Automatic runs (the periodic check and scheduled work) are on. Chatting works either way. */
  enabled: boolean;
  /** The main chat's model, from the agent screen's model picker. */
  modelId?: string;
  aliasBaseModelId?: string;
  reasoningPresetId?: string;
  /** Model for subagents and automatic runs; missing means the main chat's model. */
  subagentModelId?: string;
  /** Minutes between periodic checks. Never shorter than the plan allows. */
  heartbeatMinutes: number;
  /** Standing instructions every periodic check follows. */
  instructions: string;
  /** The main chat's system prompt; missing means the default for the agent's language (defaultAgentMainPrompt). */
  mainPrompt?: string;
  /** The message every subagent starts from, with {task} for its instructions; missing means the default. */
  subagentTemplate?: string;
  /** The main chat and every subagent are compacted past this share of the model's context window. */
  compactPercent: number;
  /** A tool call running longer than this is cancelled (approval waits excluded); 0 means no limit. */
  toolTimeoutMinutes: number;
  /** Tools the agent may use, as switched on in the agent screen's tool menu. */
  toolState?: ToolState;
  /** What automatic runs may do without asking, per tool provider. */
  toolRules: AgentToolRules;
  timeZone?: string;
  locale?: string;
  language?: "ko" | "en";
};

// Automatic runs start off: a new agent does nothing on its own until the person switches them on.
export const DEFAULT_AGENT_SETTINGS: AgentSettings = { enabled: false, heartbeatMinutes: 60, instructions: "", compactPercent: 50, toolTimeoutMinutes: 10, toolRules: {} };

export type AgentProfile = { userId: string; conversationId: string; settings: AgentSettings; nextHeartbeatAt?: string; lastHeartbeatAt?: string };
export type AgentItemKind = "todo" | "event" | "memory";
export type AgentItem = { id: string; kind: AgentItemKind; title: string; body?: string; status?: string; startsAt?: string; endsAt?: string; createdAt: string; updatedAt: string };
/** Where a scheduled task runs: as one of the agent's subagents, or in a normal chat (one chat, or a new chat each time). */
export type ScheduleTarget = "agent" | "chat";
export type ScheduleRunStatus = "running" | "completed" | "skipped" | "failed" | "stopped" | "deferred";
/** Why a schedule turned itself off: its one run happened, it ran as many times as allowed, its end time passed, its stop condition was met, or its chat was deleted. */
export type ScheduleEndReason = "done" | "max_runs" | "ends_at" | "condition" | "chat_deleted" | "failed";
/**
 * modelId, reasoningPresetId and tools override the defaults for this schedule's runs; tools lists provider ids (agent).
 * A chat schedule keeps the tool switches of the chat it was made in (toolState). A recurring schedule repeats by rule.
 */
export type AgentSchedule = { id: string; kind: "once" | "recurring"; title: string; instructions: string; nextRunAt?: string; intervalMinutes?: number; enabled: boolean; lastRunAt?: string; modelId?: string; reasoningPresetId?: string; tools?: string[];
  /** What single tools may do in this task's runs, where that differs from the agent's settings. Set by the person only. */
  toolLevels?: ToolLevels;
  /** The only folder of the private storage this agent task may use; without one, what the agent may use. */
  storageFolder?: StorageFolder; createdAt: string; updatedAt: string;
  target?: ScheduleTarget; conversationId?: string; sourceConversationId?: string; mode?: "prompt" | "wake"; rule?: ScheduleRule; timeZone?: string;
  /** Run only when this holds (checked by the model at each run); otherwise the run leaves no trace. */
  runCondition?: string;
  /** The task ends once this holds (the model decides). */
  stopCondition?: string;
  endsAt?: string; maxRuns?: number; runCount?: number; notify?: boolean; toolState?: ToolState;
  /** A note the last run left for the next one (what it saw, to compare against). */
  memo?: string;
  lastStatus?: ScheduleRunStatus; lastError?: string; endReason?: ScheduleEndReason; deferCount?: number };
/** needs_input: the run stopped to ask the person something; their reply in the task's thread resumes it. */
export type AgentRunStatus = "queued" | "running" | "waiting" | "needs_input" | "completed" | "failed" | "cancelled";
/** One stage of a run as the subagent reported it with set_progress; the last one is the current stage while it runs. */
export type AgentRunStep = { title: string; at: string };
/** What a run waiting for the person asked, with the answers it suggested (shown as buttons). */
export type AgentRunQuestion = { text: string; options?: string[] };
/**
 * What a scheduled run may use, as its task said when the run was queued. The run keeps this copy: changing or deleting
 * the task must not hand a waiting run, or a later reply in its thread, more than the person gave that task.
 * addresses: the web addresses in the task's own text, without the notes its runs leave.
 */
export type AgentRunLimits = Pick<AgentSchedule, "modelId" | "reasoningPresetId" | "tools" | "toolLevels" | "storageFolder"> & { addresses?: string[] };
export type AgentRun = { id: string; userId: string; conversationId?: string; kind: "task" | "heartbeat" | "schedule"; scheduleId?: string; title: string; instructions: string; report: "always" | "if_needed"; status: AgentRunStatus; result?: string; error?: string; createdAt: string; startedAt?: string; finishedAt?: string;
  /** The model that did the work, and the tokens its requests used (input includes cache reads), once the run ends. */
  modelName?: string; inputTokens?: number; outputTokens?: number;
  /** One line on where the task stands, from set_progress. */
  summary?: string; steps?: AgentRunStep[]; question?: AgentRunQuestion;
  /** When the person marked the finished task as done (reviewed); a reply reopens it. */
  acknowledgedAt?: string; updatedAt?: string; limits?: AgentRunLimits };

const now = () => new Date().toISOString();
const optional = <T>(value: T | null | undefined) => value ?? undefined;

export function normalizeAgentSettings(value: unknown): AgentSettings {
  const raw = value && typeof value === "object" ? value as Partial<AgentSettings> : {};
  const text = (input: unknown, max: number) => typeof input === "string" ? input.slice(0, max) : undefined;
  const bounded = (input: unknown, min: number, max: number, fallback: number) => Number.isFinite(Number(input)) ? Math.min(max, Math.max(min, Math.round(Number(input)))) : fallback;
  const rules: AgentToolRules = {};
  for (const [provider, rule] of Object.entries(raw.toolRules && typeof raw.toolRules === "object" ? raw.toolRules : {})) {
    if (!rule || typeof rule !== "object") continue;
    const decision = (input: unknown) => input === "allow" || input === "ask" ? input : undefined;
    const tools = Object.fromEntries(Object.entries(rule.tools && typeof rule.tools === "object" ? rule.tools : {}).map(([name, value]) => [name.slice(0, 200), decision(value)]).filter(([, value]) => value)) as Record<string, "allow" | "ask">;
    rules[provider.slice(0, 200)] = { ...(decision(rule.read) ? { read: decision(rule.read) } : {}), ...(decision(rule.write) ? { write: decision(rule.write) } : {}), ...(Object.keys(tools).length ? { tools } : {}) };
  }
  return {
    enabled: raw.enabled !== false,
    modelId: text(raw.modelId, 500) || undefined, aliasBaseModelId: text(raw.aliasBaseModelId, 500) || undefined, reasoningPresetId: text(raw.reasoningPresetId, 500) || undefined,
    subagentModelId: text(raw.subagentModelId, 500) || undefined,
    heartbeatMinutes: bounded(raw.heartbeatMinutes, 1, 10080, DEFAULT_AGENT_SETTINGS.heartbeatMinutes),
    instructions: text(raw.instructions, 20_000) ?? "",
    mainPrompt: text(raw.mainPrompt, 50_000)?.trim() || undefined,
    subagentTemplate: text(raw.subagentTemplate, 20_000)?.trim() || undefined,
    compactPercent: bounded(raw.compactPercent, 10, 95, DEFAULT_AGENT_SETTINGS.compactPercent),
    toolTimeoutMinutes: bounded(raw.toolTimeoutMinutes, 0, 1440, DEFAULT_AGENT_SETTINGS.toolTimeoutMinutes),
    ...(raw.toolState && typeof raw.toolState === "object" ? { toolState: raw.toolState } : {}),
    toolRules: rules,
    timeZone: text(raw.timeZone, 100), locale: text(raw.locale, 50), language: raw.language === "ko" || raw.language === "en" ? raw.language : undefined,
  };
}

type ProfileRow = { user_id: string; conversation_id: string; settings: string; next_heartbeat_at: string | null; last_heartbeat_at: string | null };
const profile = (row: ProfileRow): AgentProfile => ({ userId: row.user_id, conversationId: row.conversation_id, settings: normalizeAgentSettings(JSON.parse(row.settings)), nextHeartbeatAt: optional(row.next_heartbeat_at), lastHeartbeatAt: optional(row.last_heartbeat_at) });

export function readAgentProfile(userId: string): AgentProfile | undefined {
  const row = db.prepare("SELECT * FROM agent_profiles WHERE user_id = ?").get(userId) as ProfileRow | undefined;
  return row ? profile(row) : undefined;
}

export function listAgentProfiles(): AgentProfile[] {
  return (db.prepare("SELECT * FROM agent_profiles").all() as ProfileRow[]).map(profile);
}

export function createAgentProfile(userId: string, conversationId: string, settings: AgentSettings) {
  const stamp = now();
  db.transaction(() => {
    db.prepare("INSERT INTO agent_profiles(user_id, conversation_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(userId, conversationId, JSON.stringify(settings), stamp, stamp);
    registerAgentConversation(userId, conversationId, "main");
  })();
  return readAgentProfile(userId)!;
}

/** The agent gets another main chat (its own was deleted, or a restored backup did not have it). */
export function setAgentMainConversation(userId: string, conversationId: string) {
  db.transaction(() => {
    db.prepare("DELETE FROM agent_conversations WHERE user_id = ? AND kind = 'main'").run(userId);
    db.prepare("UPDATE agent_profiles SET conversation_id = ?, updated_at = ? WHERE user_id = ?").run(conversationId, now(), userId);
    registerAgentConversation(userId, conversationId, "main");
  })();
}

export function saveAgentSettings(userId: string, settings: AgentSettings) {
  db.prepare("UPDATE agent_profiles SET settings = ?, updated_at = ? WHERE user_id = ?").run(JSON.stringify(normalizeAgentSettings(settings)), now(), userId);
}

export function setAgentHeartbeat(userId: string, next: string | null, last?: string) {
  db.prepare(`UPDATE agent_profiles SET next_heartbeat_at = ?${last ? ", last_heartbeat_at = ?" : ""}, updated_at = ? WHERE user_id = ?`).run(...(last ? [next, last, now(), userId] : [next, now(), userId]));
}

export function registerAgentConversation(userId: string, conversationId: string, kind: "main" | "sub", runId?: string) {
  db.prepare("INSERT OR REPLACE INTO agent_conversations(conversation_id, user_id, kind, run_id) VALUES (?, ?, ?, ?)").run(conversationId, userId, kind, runId ?? null);
}

export function agentConversation(conversationId: string): { userId: string; kind: "main" | "sub"; runId?: string } | undefined {
  const row = db.prepare("SELECT user_id, kind, run_id FROM agent_conversations WHERE conversation_id = ?").get(conversationId) as { user_id: string; kind: "main" | "sub"; run_id: string | null } | undefined;
  return row ? { userId: row.user_id, kind: row.kind, runId: optional(row.run_id) } : undefined;
}

// ---------------------------------------------------------------- messages waiting for the main chat
/**
 * What arrives for the agent's chat (the person's messages, results, reminders) is stored before anyone is told it was
 * accepted, and stays here until it is in the chat: a restart in between loses nothing.
 */
export type InboxEntry = { seq: number; message: StoredMessage };

export function addToInbox(userId: string, message: StoredMessage) {
  db.prepare("INSERT INTO agent_inbox(user_id, message, created_at) VALUES (?, ?, ?)").run(userId, JSON.stringify(message), now());
}

export function readInbox(userId: string): InboxEntry[] {
  const rows = db.prepare("SELECT seq, message FROM agent_inbox WHERE user_id = ? ORDER BY seq").all(userId) as Array<{ seq: number; message: string }>;
  return rows.map(row => ({ seq: row.seq, message: JSON.parse(row.message) as StoredMessage }));
}

/** Called inside the transaction that writes these messages into the chat. */
export function clearInbox(userId: string, upTo: number) {
  db.prepare("DELETE FROM agent_inbox WHERE user_id = ? AND seq <= ?").run(userId, upTo);
}

export function inboxAccounts(): string[] {
  return (db.prepare("SELECT DISTINCT user_id AS userId FROM agent_inbox").all() as Array<{ userId: string }>).map(row => row.userId);
}

// ---------------------------------------------------------------- workboard items
type ItemRow = { id: string; kind: AgentItemKind; title: string; body: string | null; status: string | null; starts_at: string | null; ends_at: string | null; created_at: string; updated_at: string };
const item = (row: ItemRow): AgentItem => ({ id: row.id, kind: row.kind, title: row.title, body: optional(row.body), status: optional(row.status), startsAt: optional(row.starts_at), endsAt: optional(row.ends_at), createdAt: row.created_at, updatedAt: row.updated_at });

export function listAgentItems(userId: string, kind?: AgentItemKind): AgentItem[] {
  const rows = kind
    ? db.prepare("SELECT * FROM agent_items WHERE user_id = ? AND kind = ? ORDER BY COALESCE(starts_at, updated_at) DESC LIMIT 500").all(userId, kind)
    : db.prepare("SELECT * FROM agent_items WHERE user_id = ? ORDER BY kind, COALESCE(starts_at, updated_at) DESC LIMIT 1500").all(userId);
  return (rows as ItemRow[]).map(item);
}

export type AgentItemInput = { kind?: AgentItemKind; title?: string; body?: string | null; status?: string | null; startsAt?: string | null; endsAt?: string | null };
const iso = (value: unknown) => { if (value === null) return null; if (typeof value !== "string" || !value.trim()) return undefined; const time = Date.parse(value); if (!Number.isFinite(time)) throw Object.assign(new Error(`Invalid time: ${value}`), { status: 400 }); return new Date(time).toISOString(); };

export function addAgentItem(userId: string, input: AgentItemInput): AgentItem {
  const kind = input.kind;
  if (kind !== "todo" && kind !== "event" && kind !== "memory") throw Object.assign(new Error("kind must be todo, event or memory."), { status: 400 });
  const title = String(input.title || "").trim().slice(0, 300);
  if (!title) throw Object.assign(new Error("A title is required."), { status: 400 });
  if ((db.prepare("SELECT COUNT(*) AS n FROM agent_items WHERE user_id = ?").get(userId) as { n: number }).n >= 2000) throw Object.assign(new Error("The workboard is full (2000 items). Remove some first."), { status: 409 });
  const id = randomUUID(), stamp = now();
  db.prepare("INSERT INTO agent_items(id, user_id, kind, title, body, status, starts_at, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, userId, kind, title, input.body?.slice(0, 20_000) || null, input.status?.slice(0, 40) || (kind === "todo" ? "open" : null), iso(input.startsAt) ?? null, iso(input.endsAt) ?? null, stamp, stamp);
  return getAgentItem(userId, id)!;
}

export function getAgentItem(userId: string, id: string) {
  const row = db.prepare("SELECT * FROM agent_items WHERE id = ? AND user_id = ?").get(id, userId) as ItemRow | undefined;
  return row ? item(row) : undefined;
}

export function updateAgentItem(userId: string, id: string, input: AgentItemInput): AgentItem {
  const current = getAgentItem(userId, id);
  if (!current) throw Object.assign(new Error("Workboard item not found."), { status: 404 });
  const title = input.title !== undefined ? String(input.title).trim().slice(0, 300) : current.title;
  if (!title) throw Object.assign(new Error("A title is required."), { status: 400 });
  const pick = <T>(value: T | null | undefined, fallback: T | undefined) => value === undefined ? fallback ?? null : value;
  const startsAt = iso(input.startsAt), endsAt = iso(input.endsAt);
  db.prepare("UPDATE agent_items SET title = ?, body = ?, status = ?, starts_at = ?, ends_at = ?, updated_at = ? WHERE id = ? AND user_id = ?")
    .run(title, pick(input.body?.slice(0, 20_000), current.body), pick(input.status?.slice(0, 40), current.status), pick(startsAt, current.startsAt), pick(endsAt, current.endsAt), now(), id, userId);
  // The agent keeps running notes in its memories and changes one in most of its replies. That does not reach the chats
  // that were already told (it would make them read everything again each time); what the person changes does.
  return getAgentItem(userId, id)!;
}

export function removeAgentItem(userId: string, id: string) {
  const memory = getAgentItem(userId, id)?.kind === "memory";
  const removed = db.prepare("DELETE FROM agent_items WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  if (removed && memory) forgetMemorySnapshots(userId, "agent");
  return removed;
}

// ---------------------------------------------------------------- schedules (notify-wakeup and scheduled tasks)
type ScheduleRow = { id: string; kind: "once" | "recurring"; title: string; instructions: string; next_run_at: string | null; interval_minutes: number | null; enabled: number; last_run_at: string | null; model_id?: string | null; reasoning_preset_id?: string | null; tools?: string | null; tool_levels?: string | null; storage_folder?: string | null; created_at: string; updated_at: string;
  target?: string | null; conversation_id?: string | null; source_conversation_id?: string | null; mode?: string | null; rule?: string | null; time_zone?: string | null; run_condition?: string | null; stop_condition?: string | null; ends_at?: string | null; max_runs?: number | null; run_count?: number | null;
  notify?: number | null; tool_state?: string | null; memo?: string | null; last_status?: string | null; last_error?: string | null; end_reason?: string | null; defer_count?: number | null };
const toolList = (value: string | null | undefined): string[] | undefined => { if (!value) return undefined; try { const list = JSON.parse(value); return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : undefined; } catch { return undefined; } };
const ruleOf = (row: Pick<ScheduleRow, "rule" | "interval_minutes" | "kind">): ScheduleRule | undefined => {
  if (row.rule) { try { return normalizeRule(JSON.parse(row.rule)); } catch { /* an unreadable rule falls back to the interval */ } }
  return row.kind === "recurring" && row.interval_minutes ? { type: "interval", minutes: row.interval_minutes } : undefined;
};
const schedule = (row: ScheduleRow): AgentSchedule => ({ id: row.id, kind: row.kind, title: row.title, instructions: row.instructions, nextRunAt: optional(row.next_run_at), intervalMinutes: optional(row.interval_minutes), enabled: row.enabled === 1, lastRunAt: optional(row.last_run_at),
  modelId: optional(row.model_id), reasoningPresetId: optional(row.reasoning_preset_id), tools: toolList(row.tools), ...(row.tool_levels ? { toolLevels: parsedLevels(row.tool_levels) } : {}), ...(row.storage_folder ? { storageFolder: parsedFolder(row.storage_folder) } : {}), createdAt: row.created_at, updatedAt: row.updated_at,
  target: row.target === "chat" ? "chat" : "agent", conversationId: optional(row.conversation_id), sourceConversationId: optional(row.source_conversation_id), mode: row.mode === "wake" ? "wake" : "prompt",
  rule: ruleOf(row), timeZone: optional(row.time_zone), runCondition: optional(row.run_condition), stopCondition: optional(row.stop_condition), endsAt: optional(row.ends_at), maxRuns: optional(row.max_runs), runCount: row.run_count ?? 0,
  notify: row.notify !== 0, toolState: parsedToolState(row.tool_state), memo: optional(row.memo), lastStatus: optional(row.last_status) as AgentSchedule["lastStatus"], lastError: optional(row.last_error), endReason: optional(row.end_reason) as AgentSchedule["endReason"], deferCount: row.defer_count ?? 0 });
const parsedLevels = (value: string) => { try { return normalizeLevels(JSON.parse(value)); } catch { return {}; } };
/** An unreadable value stays a limit (a folder that does not exist, so no access), never the whole storage. */
const cleanFolder = (value: unknown) => normalizeToolState({ version: 2, providers: { storage: { enabled: true, folder: value } } }).providers.storage!.folder;
const parsedFolder = (value: string) => { let parsed: unknown = {}; try { parsed = JSON.parse(value); } catch { /* an unreadable limit */ } return cleanFolder(parsed); };
function saveFolder(userId: string, id: string, folder: StorageFolder | null | undefined) {
  if (folder !== undefined) db.prepare("UPDATE agent_schedules SET storage_folder = ? WHERE id = ? AND user_id = ?").run(folder === null ? null : JSON.stringify(cleanFolder(folder)), id, userId);
}
/**
 * A session limited to a folder must not reach further through a task: what it schedules keeps the limit (the callers
 * pass it on), and it may only change tasks that have the same limit or write into its own chat.
 */
export function checkTaskFolder(limit: StorageFolder | undefined, task: AgentSchedule, conversationId: string) {
  if (!limit || (task.target === "chat" && task.conversationId === conversationId)) return;
  const own = task.target === "chat" ? task.toolState?.providers.storage?.folder : task.storageFolder;
  if (own?.id !== limit.id || (limit.access === "read" && own.access !== "read")) throw fail("This chat may use only one storage folder, and that task is not limited to it. The person can change the task in Scheduled tasks.", 403);
}
/** Saved apart from the other fields, so no model-facing path can set it by accident. */
function saveLevels(userId: string, id: string, levels: ToolLevels | null | undefined) {
  if (levels === undefined) return;
  const clean = normalizeLevels(levels);
  db.prepare("UPDATE agent_schedules SET tool_levels = ? WHERE id = ? AND user_id = ?").run(Object.keys(clean).length ? JSON.stringify(clean) : null, id, userId);
}
function parsedToolState(value: string | null | undefined): ToolState | undefined {
  if (!value) return undefined;
  try { const parsed = JSON.parse(value) as ToolState; return parsed && typeof parsed === "object" && parsed.providers ? parsed : undefined; } catch { return undefined; }
}

/** Every schedule of the account, or only the agent's own, the chat ones, or those of one chat. */
export function listAgentSchedules(userId: string, filter: { target?: ScheduleTarget; conversationId?: string } = {}): AgentSchedule[] {
  const conditions = ["user_id = ?"], values: string[] = [userId];
  if (filter.target) { conditions.push("COALESCE(target, 'agent') = ?"); values.push(filter.target); }
  if (filter.conversationId) { conditions.push("conversation_id = ?"); values.push(filter.conversationId); }
  return (db.prepare(`SELECT * FROM agent_schedules WHERE ${conditions.join(" AND ")} ORDER BY enabled DESC, next_run_at IS NULL, next_run_at`).all(...values) as ScheduleRow[]).map(schedule);
}

export function getAgentSchedule(userId: string, id: string) {
  const row = db.prepare("SELECT * FROM agent_schedules WHERE id = ? AND user_id = ?").get(id, userId) as ScheduleRow | undefined;
  return row ? schedule(row) : undefined;
}

/**
 * kind switches between one-time and recurring; null clears an override (model, reasoning, tools) back to the defaults.
 * A recurring schedule repeats by `rule`; the older `everyMinutes` is an interval rule.
 */
export type AgentScheduleInput = { title?: string; instructions?: string; at?: string | null; inMinutes?: number; everyMinutes?: number; enabled?: boolean; kind?: "once" | "recurring"; modelId?: string | null; reasoningPresetId?: string | null; tools?: string[] | null; toolLevels?: ToolLevels | null; storageFolder?: StorageFolder | null;
  target?: ScheduleTarget; conversationId?: string | null; sourceConversationId?: string | null; mode?: "prompt" | "wake"; rule?: unknown; timeZone?: string | null; runCondition?: string | null; stopCondition?: string | null; endsAt?: string | null; maxRuns?: number | null;
  notify?: boolean; toolState?: ToolState | null; memo?: string | null };
const overrideText = (value: string | null | undefined, current: string | undefined, max = 500) => value === undefined ? current ?? null : value === null ? null : value.trim().slice(0, max) || null;
const overrideTools = (value: string[] | null | undefined, current: string[] | undefined) => { const list = value === undefined ? current : value === null ? undefined : [...new Set(value.filter(item => typeof item === "string" && item).map(item => item.slice(0, 500)))].slice(0, 200); return list ? JSON.stringify(list) : null; };
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });
const timeOf = (value: string | null | undefined, label: string) => { if (!value) return undefined; const time = Date.parse(value); if (!Number.isFinite(time)) throw fail(`Invalid ${label}: ${value}`); return time; };
const maxRunsOf = (value: number | null | undefined) => { if (value === null || value === undefined) return null; const runs = Math.round(Number(value)); if (!Number.isFinite(runs) || runs < 1 || runs > 100_000) throw fail("The number of runs must be between 1 and 100000."); return runs; };

/** The rule a recurring schedule follows, checked against the plan's shortest allowed gap. */
function checkedRule(value: unknown, everyMinutes: number | undefined, timeZone: string, minIntervalMinutes: number): ScheduleRule {
  let rule: ScheduleRule;
  try { rule = value !== undefined && value !== null ? normalizeRule(value) : normalizeRule({ type: "interval", minutes: everyMinutes }); }
  catch (error) { throw fail(error instanceof Error ? error.message : String(error)); }
  const gap = shortestGapMinutes(rule, timeZone);
  if (gap !== undefined && gap < minIntervalMinutes) throw fail(`Recurring work must be at least ${minIntervalMinutes} minutes apart.`);
  if (rule.type !== "interval" && !upcomingOccurrences(rule, Date.now(), timeZone, 1).length) throw fail("This rule never runs.");
  return rule;
}

/** A one-time wakeup at `at` (or `inMinutes` from now), or a recurring one by `rule` (or every `everyMinutes`), first at `at` or its first slot. */
export function addAgentSchedule(userId: string, input: AgentScheduleInput, minIntervalMinutes: number, at = Date.now()): AgentSchedule {
  const title = String(input.title || "").trim().slice(0, 200), instructions = String(input.instructions || "").trim().slice(0, 20_000);
  if (!title || !instructions) throw fail("A title and instructions are required.");
  if ((db.prepare("SELECT COUNT(*) AS n FROM agent_schedules WHERE user_id = ? AND enabled = 1").get(userId) as { n: number }).n >= 200) throw fail("Too many active schedules (200).", 409);
  const timeZone = validTimeZone(input.timeZone);
  const every = input.everyMinutes !== undefined ? Math.round(Number(input.everyMinutes)) : undefined;
  const recurring = input.kind === "recurring" || (input.kind !== "once" && (every !== undefined || (input.rule !== undefined && input.rule !== null)));
  const rule = recurring ? checkedRule(input.rule, every, timeZone, minIntervalMinutes) : undefined;
  const given = timeOf(input.at, "time");
  const first = given ?? (input.inMinutes !== undefined ? at + Math.max(0, Number(input.inMinutes)) * 60_000 : rule ? nextOccurrence(rule, at, timeZone, rule.type === "interval" ? at : undefined) : undefined);
  if (first === undefined || !Number.isFinite(first)) throw fail("Give a time (at), a delay (in_minutes) or a repeat rule.");
  const endsAt = timeOf(input.endsAt, "end time");
  if (endsAt !== undefined && endsAt <= Math.max(first, at)) throw fail("The end time must come after the first run.");
  const target: ScheduleTarget = input.target === "chat" ? "chat" : "agent";
  const id = randomUUID(), stamp = now();
  db.prepare(`INSERT INTO agent_schedules(id, user_id, kind, title, instructions, next_run_at, interval_minutes, enabled, model_id, reasoning_preset_id, tools, created_at, updated_at,
      target, conversation_id, source_conversation_id, mode, rule, time_zone, run_condition, stop_condition, ends_at, max_runs, run_count, notify, tool_state, memo)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`)
    .run(id, userId, rule ? "recurring" : "once", title, instructions, new Date(Math.max(first, at)).toISOString(), rule?.type === "interval" ? rule.minutes : null, overrideText(input.modelId, undefined), overrideText(input.reasoningPresetId, undefined), overrideTools(input.tools, undefined), stamp, stamp,
      target, target === "chat" ? input.conversationId || null : null, input.sourceConversationId || null, input.mode === "wake" ? "wake" : "prompt", rule ? JSON.stringify(rule) : null, timeZone,
      overrideText(input.runCondition, undefined, 4000), overrideText(input.stopCondition, undefined, 4000), endsAt !== undefined ? new Date(endsAt).toISOString() : null, maxRunsOf(input.maxRuns), input.notify === false ? 0 : 1,
      input.toolState ? JSON.stringify(input.toolState) : null, overrideText(input.memo, undefined, 4000));
  saveLevels(userId, id, input.toolLevels); saveFolder(userId, id, input.storageFolder);
  return getAgentSchedule(userId, id)!;
}

export function updateAgentSchedule(userId: string, id: string, input: AgentScheduleInput, minIntervalMinutes: number): AgentSchedule {
  const current = getAgentSchedule(userId, id);
  if (!current) throw fail("Schedule not found.", 404);
  const kind = input.kind === "once" || input.kind === "recurring" ? input.kind : input.rule !== undefined && input.rule !== null ? "recurring" : current.kind;
  const timeZone = validTimeZone(input.timeZone === undefined ? current.timeZone : input.timeZone);
  const ruleChanged = input.rule !== undefined || input.everyMinutes !== undefined || input.timeZone !== undefined || kind !== current.kind;
  const rule = kind === "recurring" ? (ruleChanged ? checkedRule(input.rule ?? (input.everyMinutes === undefined ? current.rule : undefined), input.everyMinutes ?? current.intervalMinutes, timeZone, minIntervalMinutes) : current.rule) : undefined;
  if (kind === "recurring" && !rule) throw fail(`Recurring work must be at least ${minIntervalMinutes} minutes apart.`);
  const given = timeOf(input.at, "time");
  const enabled = input.enabled === undefined ? current.enabled : input.enabled;
  const reviving = enabled && !current.enabled;
  const endsAt = input.endsAt === undefined ? current.endsAt : input.endsAt === null ? undefined : new Date(timeOf(input.endsAt, "end time")!).toISOString();
  const maxRuns = input.maxRuns === undefined ? current.maxRuns ?? null : maxRunsOf(input.maxRuns);
  // Turning back on a task that ended after its last allowed run starts its count again.
  const runCount = reviving && current.endReason === "max_runs" ? 0 : current.runCount ?? 0;
  // A one-time wakeup that already ran has no next time; turning it back on needs one. A changed rule, or recurring
  // work without a next time, starts at the rule's next slot.
  let next = given !== undefined ? given : current.nextRunAt ? Date.parse(current.nextRunAt) : undefined;
  if (rule && given === undefined && (ruleChanged || next === undefined || (reviving && next <= Date.now()))) next = nextOccurrence(rule, Date.now(), timeZone, rule.type === "interval" ? Date.now() : undefined);
  if (next === undefined && enabled) throw fail("Give a time for the one-time run.");
  if (enabled && endsAt && next !== undefined && next > Date.parse(endsAt)) throw fail("The next run would come after the end time. Move the end time first.");
  if (enabled && maxRuns !== null && runCount >= maxRuns) throw fail("This task already ran as many times as allowed. Raise the number of runs first.");
  const target: ScheduleTarget = input.target === undefined ? current.target ?? "agent" : input.target === "chat" ? "chat" : "agent";
  db.prepare(`UPDATE agent_schedules SET kind = ?, title = ?, instructions = ?, next_run_at = ?, interval_minutes = ?, enabled = ?, model_id = ?, reasoning_preset_id = ?, tools = ?, updated_at = ?,
      target = ?, conversation_id = ?, mode = ?, rule = ?, time_zone = ?, run_condition = ?, stop_condition = ?, ends_at = ?, max_runs = ?, run_count = ?, notify = ?, tool_state = ?, memo = ?,
      end_reason = CASE WHEN ? THEN NULL ELSE end_reason END, defer_count = CASE WHEN ? THEN 0 ELSE defer_count END WHERE id = ? AND user_id = ?`)
    .run(kind, input.title?.trim().slice(0, 200) || current.title, input.instructions?.trim().slice(0, 20_000) || current.instructions, next !== undefined ? new Date(next).toISOString() : null, rule?.type === "interval" ? rule.minutes : null, Number(enabled),
      overrideText(input.modelId, current.modelId), overrideText(input.reasoningPresetId, current.reasoningPresetId), overrideTools(input.tools, current.tools), now(),
      target, target === "chat" ? (input.conversationId === undefined ? current.conversationId ?? null : input.conversationId || null) : null, input.mode === undefined ? current.mode ?? "prompt" : input.mode === "wake" ? "wake" : "prompt",
      rule ? JSON.stringify(rule) : null, timeZone, overrideText(input.runCondition, current.runCondition, 4000), overrideText(input.stopCondition, current.stopCondition, 4000), endsAt ?? null, maxRuns, runCount,
      Number(input.notify === undefined ? current.notify !== false : input.notify), input.toolState === undefined ? (current.toolState ? JSON.stringify(current.toolState) : null) : input.toolState ? JSON.stringify(input.toolState) : null,
      overrideText(input.memo, current.memo, 4000), Number(reviving), Number(reviving), id, userId);
  saveLevels(userId, id, input.toolLevels); saveFolder(userId, id, input.storageFolder);
  return getAgentSchedule(userId, id)!;
}

export function removeAgentSchedule(userId: string, id: string) {
  return db.transaction(() => {
    const task = getAgentSchedule(userId, id);
    if (!task) return false;
    // Runs made before runs kept their own limits take them now: a later reply in their thread still needs them.
    db.prepare("UPDATE agent_runs SET limits = ? WHERE schedule_id = ? AND user_id = ? AND limits IS NULL").run(JSON.stringify(scheduleLimits(task)), id, userId);
    db.prepare("UPDATE agent_runs SET status = 'cancelled', error = ?, finished_at = ?, acknowledged_at = ?, updated_at = ? WHERE schedule_id = ? AND user_id = ? AND status = 'queued'")
      .run("The task was deleted.", now(), now(), now(), id, userId);
    db.prepare("DELETE FROM schedule_runs WHERE schedule_id = ? AND user_id = ?").run(id, userId);
    return db.prepare("DELETE FROM agent_schedules WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  })();
}

/** Schedules due now, across every account. */
export function dueAgentSchedules(at = new Date()): Array<AgentSchedule & { userId: string }> {
  return (db.prepare("SELECT * FROM agent_schedules WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at LIMIT 200").all(at.toISOString()) as Array<ScheduleRow & { user_id: string }>).map(row => ({ ...schedule(row), userId: row.user_id }));
}

/** What a scheduled task's runs may use, copied onto each run when it is queued. */
export function scheduleLimits(task: AgentSchedule): AgentRunLimits {
  const { modelId, reasoningPresetId, tools, toolLevels, storageFolder } = task;
  return { modelId, reasoningPresetId, tools, toolLevels, storageFolder, addresses: addressesIn([task.instructions, task.runCondition, task.stopCondition].filter(Boolean).join("\n")) };
}

/** Lets a repeating task's due slot pass without a run (its previous run is not done), not counting it as one of its runs. */
export function skipAgentSlot(id: string, at: number, due?: string): boolean {
  const row = db.prepare("SELECT * FROM agent_schedules WHERE id = ? AND enabled = 1 AND next_run_at = ?").get(id, due ?? null) as ScheduleRow | undefined;
  const rule = row && ruleOf(row);
  if (!row || !rule || row.kind === "once") return false;
  const next = nextOccurrence(rule, at, validTimeZone(row.time_zone), rule.type === "interval" ? Date.parse(row.next_run_at!) : undefined);
  const ended: ScheduleEndReason | undefined = next === undefined ? "done" : row.ends_at && next > Date.parse(row.ends_at) ? "ends_at" : undefined;
  if (ended) endAgentSchedule((row as ScheduleRow & { user_id: string }).user_id, id, ended);
  else db.prepare("UPDATE agent_schedules SET next_run_at = ?, defer_count = 0, updated_at = ? WHERE id = ?").run(new Date(next!).toISOString(), now(), id);
  return true;
}

/**
 * Moves a schedule past this run: a one-time wakeup turns off, recurring work moves to its next slot after now. Work
 * that reached its number of runs or its end time turns off too, with the reason. With `due` (the time the caller found
 * it due), only while that is still its next run: false means it was removed, turned off, moved or taken meanwhile.
 */
export function advanceAgentSchedule(id: string, at = Date.now(), due?: string): boolean {
  const row = db.prepare("SELECT * FROM agent_schedules WHERE id = ?").get(id) as ScheduleRow | undefined;
  if (!row || (due !== undefined && (row.enabled !== 1 || row.next_run_at !== due))) return false;
  const runCount = (row.run_count ?? 0) + 1, stamp = new Date(at).toISOString();
  const stop = (reason: ScheduleEndReason) => db.prepare("UPDATE agent_schedules SET enabled = 0, last_run_at = ?, next_run_at = NULL, run_count = ?, end_reason = ?, defer_count = 0, updated_at = ? WHERE id = ?").run(stamp, runCount, reason, now(), id).changes > 0;
  const rule = ruleOf(row);
  if (row.kind === "once" || !rule) return stop("done");
  if (row.max_runs && runCount >= row.max_runs) return stop("max_runs");
  const next = nextOccurrence(rule, at, validTimeZone(row.time_zone), rule.type === "interval" && row.next_run_at ? Date.parse(row.next_run_at) : undefined);
  if (next === undefined) return stop("done");
  if (row.ends_at && next > Date.parse(row.ends_at)) return stop("ends_at");
  return db.prepare("UPDATE agent_schedules SET next_run_at = ?, last_run_at = ?, run_count = ?, defer_count = 0, updated_at = ? WHERE id = ?").run(new Date(next).toISOString(), stamp, runCount, now(), id).changes > 0;
}

/** Holds a due run back for a while (its chat is busy), without counting it as a run. */
export function deferAgentSchedule(id: string, delayMs: number) {
  db.prepare("UPDATE agent_schedules SET next_run_at = ?, defer_count = COALESCE(defer_count, 0) + 1, updated_at = ? WHERE id = ?").run(new Date(Date.now() + delayMs).toISOString(), now(), id);
}

/** Ends a schedule after this run: its stop condition was met, its chat is gone, or it failed for good. */
export function endAgentSchedule(userId: string, id: string, reason: ScheduleEndReason) {
  db.prepare("UPDATE agent_schedules SET enabled = 0, next_run_at = NULL, end_reason = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(reason, now(), id, userId);
}

/** What the last run did, and the note it left for the next one. */
export function recordScheduleOutcome(id: string, outcome: { status: ScheduleRunStatus; error?: string | null; memo?: string | null }) {
  db.prepare(`UPDATE agent_schedules SET last_status = ?, last_error = ?${outcome.memo !== undefined ? ", memo = ?" : ""}, updated_at = ? WHERE id = ?`)
    .run(...[outcome.status, outcome.error ?? null, ...(outcome.memo !== undefined ? [outcome.memo ? outcome.memo.slice(0, 4000) : null] : []), now(), id]);
}

// ---------------------------------------------------------------- subagent runs
type RunRow = { id: string; user_id: string; conversation_id: string | null; kind: AgentRun["kind"]; schedule_id: string | null; title: string; instructions: string; report: AgentRun["report"]; status: AgentRunStatus; result: string | null; error: string | null; created_at: string; started_at: string | null; finished_at: string | null; model_name?: string | null; input_tokens?: number | null; output_tokens?: number | null;
  summary?: string | null; steps?: string | null; question?: string | null; acknowledged_at?: string | null; updated_at?: string | null; limits?: string | null };
const parsed = <T>(value: string | null | undefined): T | undefined => { if (!value) return undefined; try { return JSON.parse(value) as T; } catch { return undefined; } };
const run = (row: RunRow): AgentRun => ({ id: row.id, userId: row.user_id, conversationId: optional(row.conversation_id), kind: row.kind, scheduleId: optional(row.schedule_id), title: row.title, instructions: row.instructions, report: row.report, status: row.status, result: optional(row.result), error: optional(row.error), createdAt: row.created_at, startedAt: optional(row.started_at), finishedAt: optional(row.finished_at), modelName: optional(row.model_name ?? null), inputTokens: optional(row.input_tokens ?? null), outputTokens: optional(row.output_tokens ?? null),
  summary: optional(row.summary ?? null), steps: parsed<AgentRunStep[]>(row.steps), question: parsed<AgentRunQuestion>(row.question), acknowledgedAt: optional(row.acknowledged_at ?? null), updatedAt: optional(row.updated_at ?? null) ?? row.finished_at ?? row.started_at ?? row.created_at, limits: parsedLimits(row.limits) });
function parsedLimits(value: string | null | undefined): AgentRunLimits | undefined {
  const saved = parsed<AgentRunLimits>(value);
  if (!saved) return undefined;
  return { ...saved, ...(saved.toolLevels ? { toolLevels: normalizeLevels(saved.toolLevels) } : {}), ...(saved.storageFolder ? { storageFolder: cleanFolder(saved.storageFolder) } : {}) };
}

/** What a run may use; undefined when that is not known any more (an old run whose task is gone), which is not "everything". */
export function limitsOfRun(run: AgentRun): AgentRunLimits | undefined {
  if (run.kind !== "schedule") return {};
  if (run.limits) return run.limits;
  const task = run.scheduleId ? getAgentSchedule(run.userId, run.scheduleId) : undefined;
  return task && scheduleLimits(task);
}

/** Runs an account started within the last hour, and runs not yet finished: limits against a model that keeps spawning work. */
export function agentRunLoad(userId: string, at = Date.now()) {
  const recent = (db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE user_id = ? AND created_at >= ?").get(userId, new Date(at - 3600_000).toISOString()) as { n: number }).n;
  const open = (db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE user_id = ? AND status IN ('queued', 'running', 'waiting')").get(userId) as { n: number }).n;
  return { recent, open };
}
export const AGENT_RUN_LIMITS = { perHour: 60, open: 20 };

export function createAgentRun(userId: string, input: { kind: AgentRun["kind"]; title: string; instructions: string; report?: AgentRun["report"]; scheduleId?: string; limits?: AgentRunLimits }): AgentRun {
  const id = randomUUID();
  const stamp = now();
  db.prepare("INSERT INTO agent_runs(id, user_id, kind, schedule_id, title, instructions, report, status, created_at, updated_at, limits) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)")
    .run(id, userId, input.kind, input.scheduleId ?? null, input.title.trim().slice(0, 200) || "Task", input.instructions.slice(0, 40_000), input.report ?? "if_needed", stamp, stamp, input.limits ? JSON.stringify(input.limits) : null);
  return getAgentRun(userId, id)!;
}

/**
 * The chat of the latest earlier run of the same periodic series (the periodic check, or one recurring schedule) whose
 * LMFuseFramework session was kept open; a closed session leaves no record, so its chat is not offered.
 */
export function keptSeriesConversation(userId: string, run: Pick<AgentRun, "id" | "kind" | "scheduleId">): string | undefined {
  if (run.kind !== "heartbeat" && !(run.kind === "schedule" && run.scheduleId)) return undefined;
  const row = db.prepare(`SELECT r.conversation_id AS conversationId FROM agent_runs r
    WHERE r.user_id = ? AND r.id <> ? AND r.conversation_id IS NOT NULL AND r.status IN ('completed', 'failed', 'cancelled')
      AND ${run.kind === "heartbeat" ? "r.kind = 'heartbeat'" : "r.kind = 'schedule' AND r.schedule_id = ?"}
      AND EXISTS (SELECT 1 FROM lmf_sessions s WHERE s.conversation_id = r.conversation_id)
    ORDER BY r.created_at DESC LIMIT 1`).get(...(run.kind === "heartbeat" ? [userId, run.id] : [userId, run.id, run.scheduleId])) as { conversationId: string } | undefined;
  return row?.conversationId;
}

/** Chats of a recurring schedule's runs whose LMFuseFramework session is still open. */
export function scheduleConversationsWithSessions(userId: string, scheduleId: string): string[] {
  return (db.prepare(`SELECT DISTINCT r.conversation_id AS conversationId FROM agent_runs r WHERE r.user_id = ? AND r.schedule_id = ? AND r.conversation_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM lmf_sessions s WHERE s.conversation_id = r.conversation_id)`).all(userId, scheduleId) as Array<{ conversationId: string }>).map(row => row.conversationId);
}

export function getAgentRun(userId: string, id: string) {
  const row = db.prepare("SELECT * FROM agent_runs WHERE id = ? AND user_id = ?").get(id, userId) as RunRow | undefined;
  return row ? run(row) : undefined;
}

export function listAgentRuns(userId: string, input: { status?: "active" | "finished"; limit?: number; offset?: number } = {}): { runs: AgentRun[]; total: number } {
  const filter = input.status === "active" ? "AND status IN ('queued', 'running', 'waiting', 'needs_input')" : input.status === "finished" ? "AND status IN ('completed', 'failed', 'cancelled')" : "";
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM agent_runs WHERE user_id = ? ${filter}`).get(userId) as { n: number }).n;
  const rows = db.prepare(`SELECT * FROM agent_runs WHERE user_id = ? ${filter} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(userId, Math.min(200, input.limit ?? 50), Math.max(0, input.offset ?? 0)) as RunRow[];
  return { runs: rows.map(run), total };
}

/**
 * The task board: runs the person asked for or that a schedule started, newest change first. Periodic checks appear only
 * while they need the person (approval, a question) or failed unseen; quiet ones stay in the full history.
 */
export function listAgentBoardRuns(userId: string, limit = 80): AgentRun[] {
  return (db.prepare(`SELECT * FROM agent_runs WHERE user_id = ? AND (kind <> 'heartbeat' OR status IN ('waiting', 'needs_input') OR (status = 'failed' AND acknowledged_at IS NULL) OR report = 'always')
    ORDER BY COALESCE(updated_at, created_at) DESC LIMIT ?`).all(userId, Math.min(200, limit)) as RunRow[]).map(run);
}

/** The oldest queued runs of each account, accounts taking turns: one account's backlog does not hide another's run. */
export function queuedAgentRuns(perAccount = AGENT_RUN_LIMITS.open): AgentRun[] {
  return (db.prepare(`SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at, id) AS turn FROM agent_runs WHERE status = 'queued')
    WHERE turn <= ? ORDER BY turn, created_at LIMIT 2000`).all(perAccount) as RunRow[]).map(run);
}

/** Whether a run of the same series (the periodic check, or one scheduled task) is still queued, working or waiting for approval. */
export function seriesRunOpen(userId: string, series: { kind: "heartbeat" } | { kind: "schedule"; scheduleId: string }) {
  const statement = db.prepare(`SELECT 1 FROM agent_runs WHERE user_id = ? AND status IN ('queued', 'running', 'waiting') AND kind = ? ${series.kind === "schedule" ? "AND schedule_id = ?" : ""} LIMIT 1`);
  return Boolean(series.kind === "schedule" ? statement.get(userId, series.kind, series.scheduleId) : statement.get(userId, series.kind));
}

/** Runs that have waited for an approval since before `before`. */
export function runsWaitingSince(before: string): AgentRun[] {
  return (db.prepare("SELECT * FROM agent_runs WHERE status = 'waiting' AND COALESCE(updated_at, created_at) <= ?").all(before) as RunRow[]).map(run);
}

/**
 * Takes a queued run for starting it. Only one caller gets true, however many saw it queued: several clocks and events
 * look at the queue, and a run started twice has two chats, of which the first to end closes the other's session.
 */
export function claimAgentRun(id: string, startedAt = now()) {
  return db.prepare("UPDATE agent_runs SET status = 'running', started_at = ?, updated_at = ? WHERE id = ? AND status = 'queued'").run(startedAt, startedAt, id).changes === 1;
}

/** Takes a run that is not working for continuing it with the person's reply. Of two replies at once, one gets it. */
export function claimRunForReply(id: string) {
  return db.prepare("UPDATE agent_runs SET status = 'running', updated_at = ? WHERE id = ? AND status IN ('needs_input', 'completed', 'failed', 'cancelled')").run(now(), id).changes === 1;
}

export function runningAgentRunIds(): string[] {
  return (db.prepare("SELECT id FROM agent_runs WHERE status = 'running'").all() as Array<{ id: string }>).map(row => row.id);
}

type Nullable<T> = { [K in keyof T]?: T[K] | null };
type RunPatch = Nullable<Pick<AgentRun, "result" | "error" | "conversationId" | "startedAt" | "finishedAt" | "modelName" | "inputTokens" | "outputTokens" | "summary" | "acknowledgedAt">> & Partial<Pick<AgentRun, "status" | "report">> & { steps?: AgentRunStep[] | null; question?: AgentRunQuestion | null };
/** Changes a run; undefined leaves a field, null clears it. Every change moves the run's updated time. */
export function updateAgentRun(id: string, patch: RunPatch) {
  const columns: Record<string, string> = { status: "status", result: "result", error: "error", conversationId: "conversation_id", startedAt: "started_at", finishedAt: "finished_at", modelName: "model_name", inputTokens: "input_tokens", outputTokens: "output_tokens", summary: "summary", steps: "steps", question: "question", acknowledgedAt: "acknowledged_at", report: "report" };
  const entries = Object.entries(patch).filter(([key, value]) => key in columns && value !== undefined).map(([key, value]) => [key, (key === "steps" || key === "question") && value !== null ? JSON.stringify(value) : value] as const);
  if (!entries.length) return;
  db.prepare(`UPDATE agent_runs SET ${entries.map(([key]) => `${columns[key]} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...entries.map(([, value]) => value ?? null), now(), id);
}

/** Adds a progress stage (the previous one is then done) and, when given, the run's one-line summary. */
export function addAgentRunStep(id: string, title: string, summary?: string) {
  const row = db.prepare("SELECT steps FROM agent_runs WHERE id = ?").get(id) as { steps: string | null } | undefined;
  if (!row) return;
  const steps = parsed<AgentRunStep[]>(row.steps) ?? [];
  const clean = title.trim().slice(0, 200);
  if (clean && steps[steps.length - 1]?.title !== clean) steps.push({ title: clean, at: now() });
  updateAgentRun(id, { steps: steps.slice(-50), ...(summary?.trim() ? { summary: summary.trim().slice(0, 400) } : {}) });
}

/** Runs left running when the server stopped cannot resume; they are marked failed at start. */
export function failInterruptedAgentRuns(message: string): AgentRun[] {
  return db.transaction(() => {
    const cut = (db.prepare("SELECT * FROM agent_runs WHERE status IN ('running', 'waiting')").all() as RunRow[]).map(run);
    db.prepare("UPDATE agent_runs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE status IN ('running', 'waiting')").run(message, now(), now());
    return cut;
  })();
}

/** How long the transcript of a finished run is kept, and how many per account; the run's own record (its result) stays. */
export const TRANSCRIPT_RETENTION = { days: 90, unseenDays: 180, perAccount: 2000 };

/**
 * Chats of finished runs that may be cleared: older than the retention, or beyond the newest ones of the account (those
 * at least a day old). A chat several runs shared counts by its latest run; one with an open run stays, and a task the
 * person has not looked at yet stays longer.
 */
export function clearableTranscripts(limit = 50, at = Date.now()): Array<{ userId: string; conversationId: string }> {
  const ago = (days: number) => new Date(at - days * 86_400_000).toISOString();
  return db.prepare(`SELECT userId, conversationId FROM (
      SELECT *, ROW_NUMBER() OVER (PARTITION BY userId ORDER BY last DESC) AS place FROM (
        SELECT r.user_id AS userId, r.conversation_id AS conversationId, MAX(COALESCE(r.finished_at, r.updated_at, r.created_at)) AS last,
          MAX(r.status NOT IN ('completed', 'failed', 'cancelled')) AS open, MAX(r.acknowledged_at IS NULL) AS unseen
        FROM agent_runs r JOIN agent_conversations c ON c.conversation_id = r.conversation_id AND c.kind = 'sub' GROUP BY r.user_id, r.conversation_id))
    WHERE open = 0 AND ((last < ? AND unseen = 0) OR last < ? OR (place > ? AND last < ?)) LIMIT ?`)
    .all(ago(TRANSCRIPT_RETENTION.days), ago(TRANSCRIPT_RETENTION.unseenDays), TRANSCRIPT_RETENTION.perAccount, ago(1), limit) as Array<{ userId: string; conversationId: string }>;
}

/** After a transcript was deleted: its runs no longer point at it. */
export function forgetTranscript(conversationId: string) {
  db.transaction(() => {
    db.prepare("UPDATE agent_runs SET conversation_id = NULL WHERE conversation_id = ?").run(conversationId);
    db.prepare("DELETE FROM agent_conversations WHERE conversation_id = ? AND kind = 'sub'").run(conversationId);
  })();
}

/** Tasks whose last run was cut off by the restart no longer say "running"; one whose run is still queued will run. */
export function failInterruptedSchedules(message: string) {
  return db.prepare(`UPDATE agent_schedules SET last_status = 'failed', last_error = ? WHERE last_status = 'running'
    AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.schedule_id = agent_schedules.id AND r.status = 'queued')`).run(message).changes;
}
