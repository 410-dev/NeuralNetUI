import { db } from "../database";
import { listAgentRuns, type AgentSchedule, type AgentScheduleInput } from "../agent/store";
import { listScheduleRuns } from "./store";
import { nextRuns } from "./tool";

/** A task as the scheduled task screen shows it: the next runs and the chat it writes into. */
export function presentSchedule(task: AgentSchedule, titles: Map<string, string | null>) {
  const chat = task.conversationId ? titles.get(task.conversationId) : undefined;
  return { ...task, toolState: undefined, nextRuns: nextRuns(task, 5).map(at => new Date(at).toISOString()), conversationTitle: chat ?? undefined, conversationMissing: Boolean(task.conversationId && chat === undefined) };
}

/** Titles of the account's chats that these tasks write into; deleted chats are left out. */
export function chatTitles(userId: string, tasks: AgentSchedule[]) {
  const ids = [...new Set(tasks.flatMap(task => [task.conversationId, task.sourceConversationId]).filter((value): value is string => Boolean(value)))];
  const titles = new Map<string, string | null>();
  for (let index = 0; index < ids.length; index += 200) {
    const slice = ids.slice(index, index + 200);
    const rows = db.prepare(`SELECT id, title FROM conversations WHERE user_id = ? AND deleted_at IS NULL AND id IN (${slice.map(() => "?").join(",")})`).all(userId, ...slice) as Array<{ id: string; title: string }>;
    for (const row of rows) titles.set(row.id, row.title);
  }
  return titles;
}

/** The last runs of a task, whichever kind: chat runs from schedule_runs, agent runs from agent_runs. */
export function scheduleHistory(userId: string, task: AgentSchedule) {
  if (task.target === "chat") return listScheduleRuns(userId, task.id, 30).map(run => ({ id: run.id, status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, conversationId: run.conversationId, messageId: run.assistantMessageId, note: run.note, error: run.error }));
  return listAgentRuns(userId, { limit: 200 }).runs.filter(run => run.scheduleId === task.id).slice(0, 30)
    .map(run => ({ id: run.id, status: run.status === "cancelled" ? "stopped" : run.status === "queued" || run.status === "waiting" || run.status === "needs_input" ? "running" : run.status, startedAt: run.startedAt ?? run.createdAt, finishedAt: run.finishedAt, agentRunId: run.id, note: run.result?.slice(0, 300), error: run.error }));
}

/** Whether a chat may receive scheduled runs: the account's own, saved, not temporary and not the agent's. */
export function usableChat(userId: string, conversationId: string) {
  const row = db.prepare("SELECT temporary, deleted_at FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, userId) as { temporary: number; deleted_at: string | null } | undefined;
  if (!row || row.deleted_at) return "missing";
  if (row.temporary) return "temporary";
  if (db.prepare("SELECT 1 FROM agent_conversations WHERE conversation_id = ?").get(conversationId)) return "agent";
  return "ok";
}

const text = (value: unknown) => typeof value === "string" ? value : undefined;
const nullableText = (value: unknown) => value === null ? null : typeof value === "string" ? value : undefined;

/** The editor's fields as store input; anything left out stays as it is. */
export function scheduleInputFromBody(body: Record<string, unknown>): AgentScheduleInput {
  return {
    title: text(body.title), instructions: text(body.instructions),
    ...(body.target === "agent" || body.target === "chat" ? { target: body.target } : {}),
    ...("conversationId" in body ? { conversationId: nullableText(body.conversationId) ?? null } : {}),
    ...(body.mode === "wake" || body.mode === "prompt" ? { mode: body.mode } : {}),
    ...(body.kind === "once" || body.kind === "recurring" ? { kind: body.kind } : {}),
    ...("at" in body ? { at: nullableText(body.at) } : {}),
    ...(typeof body.inMinutes === "number" ? { inMinutes: body.inMinutes } : {}),
    ...(typeof body.everyMinutes === "number" ? { everyMinutes: body.everyMinutes } : {}),
    ...(body.rule && typeof body.rule === "object" ? { rule: body.rule } : {}),
    ...("timeZone" in body ? { timeZone: nullableText(body.timeZone) } : {}),
    ...("runCondition" in body ? { runCondition: nullableText(body.runCondition) } : {}),
    ...("stopCondition" in body ? { stopCondition: nullableText(body.stopCondition) } : {}),
    ...("endsAt" in body ? { endsAt: nullableText(body.endsAt) || null } : {}),
    ...("maxRuns" in body ? { maxRuns: typeof body.maxRuns === "number" ? body.maxRuns : null } : {}),
    ...(typeof body.notify === "boolean" ? { notify: body.notify } : {}),
    ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
    ...("modelId" in body ? { modelId: nullableText(body.modelId) } : {}),
    ...("reasoningPresetId" in body ? { reasoningPresetId: nullableText(body.reasoningPresetId) } : {}),
    ...("memo" in body ? { memo: nullableText(body.memo) } : {}),
    ...(body.storageFolder === null || (body.storageFolder && typeof body.storageFolder === "object") ? { storageFolder: body.storageFolder as AgentScheduleInput["storageFolder"] } : {}),
    ...(body.toolLevels === null || (body.toolLevels && typeof body.toolLevels === "object") ? { toolLevels: body.toolLevels as AgentScheduleInput["toolLevels"] } : {}),
    ...(body.tools === null ? { tools: null } : Array.isArray(body.tools) ? { tools: body.tools.filter((item): item is string => typeof item === "string") } : {}),
  };
}
