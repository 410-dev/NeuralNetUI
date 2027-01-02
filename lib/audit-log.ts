import { db } from "./database.ts";

/** What administrators did, for the superadmin to read. An account that is gone is null; the detail of its deletion names it. */
export type AuditLogAccount = { id: string; username: string; displayName: string } | null;
export type AuditLogEntry = { id: number; at: string; action: string; detail: string | null; actor: AuditLogAccount; target: AuditLogAccount };
export type AuditLogPage = { entries: AuditLogEntry[]; total: number; page: number; pageSize: number; pageCount: number };

type Row = { id: number; created_at: string; action: string; detail: string | null; actor_user_id: string | null; actor_username: string | null; actor_name: string | null; target_user_id: string | null; target_username: string | null; target_name: string | null };
const account = (id: string | null, username: string | null, name: string | null): AuditLogAccount => id ? { id, username: username || "", displayName: name || username || "" } : null;

/** Newest first. `query` looks in the action, the detail and both names; `userId` keeps what one account did or was the target of. */
export function auditLogPage({ page = 1, pageSize = 50, query = "", userId = "" }: { page?: number; pageSize?: number; query?: string; userId?: string } = {}): AuditLogPage {
  const from = "FROM admin_audit_log l LEFT JOIN users a ON a.id = l.actor_user_id LEFT JOIN users t ON t.id = l.target_user_id";
  const conditions: string[] = [], values: Record<string, string> = {};
  if (query.trim()) {
    conditions.push("(l.action LIKE @like ESCAPE '\\' OR l.detail LIKE @like ESCAPE '\\' OR a.username LIKE @like ESCAPE '\\' OR t.username LIKE @like ESCAPE '\\')");
    values.like = `%${query.trim().slice(0, 120).replace(/[\\%_]/g, "\\$&")}%`;
  }
  if (userId) { conditions.push("(l.actor_user_id = @user OR l.target_user_id = @user)"); values.user = userId; }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = (db.prepare(`SELECT COUNT(*) AS count ${from} ${where}`).get(values) as { count: number }).count;
  const size = Math.min(200, Math.max(1, Math.floor(pageSize) || 50)), pageCount = Math.max(1, Math.ceil(total / size)), current = Math.min(pageCount, Math.max(1, Math.floor(page) || 1));
  const rows = db.prepare(`SELECT l.*, a.username AS actor_username, a.display_name AS actor_name, t.username AS target_username, t.display_name AS target_name ${from} ${where} ORDER BY l.id DESC LIMIT @size OFFSET @offset`)
    .all({ ...values, size, offset: (current - 1) * size }) as Row[];
  return {
    entries: rows.map(row => ({ id: row.id, at: row.created_at, action: row.action, detail: row.detail, actor: account(row.actor_user_id, row.actor_username, row.actor_name), target: account(row.target_user_id, row.target_username, row.target_name) })),
    total, page: current, pageSize: size, pageCount,
  };
}
