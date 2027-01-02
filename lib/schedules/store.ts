import { randomUUID } from "node:crypto";
import { db } from "../database.ts";
import type { ScheduleRunStatus } from "../agent/store.ts";

/** One run of a chat scheduled task. Agent-targeted tasks keep their runs in agent_runs instead. */
export type ScheduleRun = { id: string; seq: number; scheduleId: string; conversationId?: string; userMessageId?: string; assistantMessageId?: string; status: ScheduleRunStatus; note?: string; error?: string; startedAt: string; finishedAt?: string };
type Row = { seq: number; id: string; user_id: string; schedule_id: string; conversation_id: string | null; user_message_id: string | null; assistant_message_id: string | null; status: ScheduleRunStatus; note: string | null; error: string | null; started_at: string; finished_at: string | null };
const run = (row: Row): ScheduleRun => ({ id: row.id, seq: row.seq, scheduleId: row.schedule_id, conversationId: row.conversation_id ?? undefined, userMessageId: row.user_message_id ?? undefined, assistantMessageId: row.assistant_message_id ?? undefined, status: row.status, note: row.note ?? undefined, error: row.error ?? undefined, startedAt: row.started_at, finishedAt: row.finished_at ?? undefined });

export function createScheduleRun(userId: string, input: { scheduleId: string; conversationId?: string; userMessageId?: string; assistantMessageId?: string; status?: ScheduleRunStatus; error?: string }): ScheduleRun {
  const id = `srun-${randomUUID()}`, stamp = new Date().toISOString();
  const finished = input.status && input.status !== "running" ? stamp : null;
  db.prepare("INSERT INTO schedule_runs(id, user_id, schedule_id, conversation_id, user_message_id, assistant_message_id, status, error, started_at, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, userId, input.scheduleId, input.conversationId ?? null, input.userMessageId ?? null, input.assistantMessageId ?? null, input.status ?? "running", input.error ?? null, stamp, finished);
  return getScheduleRun(id)!;
}

export function getScheduleRun(id: string) {
  const row = db.prepare("SELECT * FROM schedule_runs WHERE id = ?").get(id) as Row | undefined;
  return row ? run(row) : undefined;
}

/** Ends a run once: false when it had already ended (or was removed), and nothing changes then. */
export function finishScheduleRun(id: string, outcome: { status: ScheduleRunStatus; note?: string | null; error?: string | null }) {
  return db.prepare("UPDATE schedule_runs SET status = ?, note = ?, error = ?, finished_at = ? WHERE id = ? AND status = 'running'").run(outcome.status, outcome.note?.slice(0, 4000) ?? null, outcome.error?.slice(0, 4000) ?? null, new Date().toISOString(), id).changes === 1;
}

export function listScheduleRuns(userId: string, scheduleId: string, limit = 30): ScheduleRun[] {
  return (db.prepare("SELECT * FROM schedule_runs WHERE user_id = ? AND schedule_id = ? ORDER BY seq DESC LIMIT ?").all(userId, scheduleId, Math.min(200, limit)) as Row[]).map(run);
}

/**
 * Chat runs an account started within the last hour: a limit against tasks that fire too often together. Only runs that
 * put their message into a chat count; counting refused ones too kept a busy account blocked for good.
 */
export function recentScheduleRunCount(userId: string, at = Date.now()) {
  return (db.prepare("SELECT COUNT(*) AS n FROM schedule_runs WHERE user_id = ? AND started_at >= ? AND user_message_id IS NOT NULL").get(userId, new Date(at - 3600_000).toISOString()) as { n: number }).n;
}

/** The latest run sequence that wrote into a chat: a save from a browser that has not seen it must not drop its messages. */
export function scheduledSeqOf(conversationId: string): number {
  return (db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM schedule_runs WHERE conversation_id = ? AND user_message_id IS NOT NULL").get(conversationId) as { seq: number }).seq;
}

/** Messages that runs after `seq` put into a chat and that are still there (skipped runs remove theirs). */
export function scheduledMessageIdsAfter(conversationId: string, seq: number): string[] {
  const rows = db.prepare("SELECT user_message_id, assistant_message_id FROM schedule_runs WHERE conversation_id = ? AND seq > ? AND status <> 'skipped' ORDER BY seq").all(conversationId, seq) as Array<{ user_message_id: string | null; assistant_message_id: string | null }>;
  return rows.flatMap(row => [row.user_message_id, row.assistant_message_id]).filter((value): value is string => Boolean(value));
}

/** Runs that were still going when the server stopped cannot resume. */
export function failInterruptedScheduleRuns(message: string) {
  return db.prepare("UPDATE schedule_runs SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'").run(message, new Date().toISOString()).changes;
}
