import { db } from "./database.ts";

/**
 * The requests a computer received, for its dashboard: when, from whom, which tool, how long it took and whether it
 * worked. What was sent and returned is never kept. Rows belong to the computer's MCP connection and go with it.
 */
export type ComputerCall = { id: number; source?: string; tool: string; ok: boolean; durationMs: number; at: string };
const KEPT = 300;

/** `source`: the app that asked; empty for NeuralNetUI's own chats and agent. */
export function recordComputerCall(connectionId: string, tool: string, ok: boolean, durationMs: number, source = "") {
  try {
    db.prepare("INSERT INTO computer_calls(connection_id, source, tool, ok, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(connectionId, source.slice(0, 80), tool.slice(0, 80), ok ? 1 : 0, Math.max(0, Math.round(durationMs)), new Date().toISOString());
    db.prepare("DELETE FROM computer_calls WHERE connection_id = ? AND id <= (SELECT id FROM computer_calls WHERE connection_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)").run(connectionId, connectionId, KEPT);
  } catch (error) { console.error("A computer call could not be recorded", error); } // it must not fail the call itself
}

/** Runs one call and records how it went. `failed` tells a tool's own error answer from a good one. */
export async function recordedCall<T>(connectionId: string, tool: string, run: () => Promise<T>, failed: (value: T) => boolean, source = ""): Promise<T> {
  const started = Date.now();
  try { const value = await run(); recordComputerCall(connectionId, tool, !failed(value), Date.now() - started, source); return value; }
  catch (error) { recordComputerCall(connectionId, tool, false, Date.now() - started, source); throw error; }
}

export function listComputerCallLog(connectionId: string, limit = 50): ComputerCall[] {
  return (db.prepare("SELECT id, source, tool, ok, duration_ms, created_at FROM computer_calls WHERE connection_id = ? ORDER BY id DESC LIMIT ?").all(connectionId, limit) as Array<{ id: number; source: string; tool: string; ok: number; duration_ms: number; created_at: string }>)
    .map(row => ({ id: row.id, ...(row.source ? { source: row.source } : {}), tool: row.tool, ok: row.ok === 1, durationMs: row.duration_ms, at: row.created_at }));
}
export const countComputerCalls = (connectionId: string, sinceMs: number) => (db.prepare("SELECT COUNT(*) AS n FROM computer_calls WHERE connection_id = ? AND created_at >= ?").get(connectionId, new Date(Date.now() - sinceMs).toISOString()) as { n: number }).n;
