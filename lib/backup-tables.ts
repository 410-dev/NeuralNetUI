import { db } from "./database";

/**
 * Which tables and columns a backup image holds. The columns come from the database itself, so a new one is in the next
 * image without a line here; what must stay out is listed.
 */
export const PERSONAL_TABLES = ["conversations", "branches", "messages", "branch_messages", "uploads", "artifact_storage_links", "message_attachments", "context_summaries", "context_states", "mcp_connections", "mcp_tool_policies", "drive_folders", "drive_files", "conversation_folders", "user_memories", "conversation_personal"] as const;
export const ACCOUNT_TABLES = ["users", "plans", "plan_token_limits", "reset_credits", "mcp_connections", "mcp_tool_policies", "sso_identities"] as const;
export type BackupTable = typeof PERSONAL_TABLES[number] | typeof ACCOUNT_TABLES[number];
export type Row = Record<string, string | number | null>;

const LEFT_OUT: Partial<Record<BackupTable, string[]>> = {
  // Counts the writes on one server.
  conversations: ["revision"],
  // Derived from the name when a folder is put back.
  drive_folders: ["name_key"],
  // The memories as a chat was last told them: a copy for the prompt cache.
  conversation_personal: ["memory"],
  // A sign-in at the SSO server belongs to the server it was made on.
  sso_identities: ["refresh_token", "active", "last_sign_in_at", "checked_at"],
};
/** Not in the images of older versions. */
const ADDED_LATER = new Set<BackupTable>(["artifact_storage_links", "context_states", "mcp_connections", "mcp_tool_policies", "drive_folders", "drive_files", "conversation_folders", "user_memories", "conversation_personal", "sso_identities"]);
/** More rows than an account can have: these are put back one by one. */
const MOST_ROWS: Partial<Record<BackupTable, number>> = { drive_folders: 20_000, user_memories: 5_000, mcp_connections: 20_000 };

/** `required`: columns without which a row is not one. The owner is filled in by the restore. */
export function backupTable(table: BackupTable) {
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: string | null; pk: number }>).filter(column => !LEFT_OUT[table]?.includes(column.name));
  return {
    columns: columns.map(column => column.name),
    required: columns.filter(column => column.name !== "user_id" && (column.pk || column.notnull && column.dflt_value === null)).map(column => column.name),
    ...(ADDED_LATER.has(table) ? { optional: true } : {}), ...(MOST_ROWS[table] ? { max: MOST_ROWS[table] } : {}),
  };
}
export const backupColumns = (table: BackupTable, alias = table as string) => backupTable(table).columns.map(column => `${alias}.${column}`).join(", ");
