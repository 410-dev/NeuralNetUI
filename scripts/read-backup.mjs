/**
 * Reads the data of a backup image in a process of its own. An image may come from anybody: a file of a few kilobytes
 * can unpack to text that needs gigabytes once it is parsed, and running out of memory ends the process that parses.
 * That must be this one (lib/backup-image.ts starts it with a memory limit) and not the server.
 *
 * In: a JSON description on standard input. Out: one file per table with one checked row per line, and meta.json.
 * A refusal is one line of JSON, { "error": "..." }, on standard output and exit code 2.
 */
import { createHash } from "node:crypto";
import { closeSync, openSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";

const refuse = message => { process.stdout.write(JSON.stringify({ error: message })); process.exit(2); };
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);

/** @type {{ dataFile: string, outDir: string, version: number, tables: Record<string, { columns: string[], required: string[], optional?: boolean, max?: number }>, maxRows: number, maxMetaBytes: number, personal?: { owner?: string, skipConversations: string[] } }} */
const job = JSON.parse(readFileSync(0, "utf8"));

let data;
try { data = JSON.parse(readFileSync(job.dataFile, "utf8")); } catch { refuse("백업 이미지의 데이터를 읽을 수 없습니다."); }
if (!plain(data)) refuse("백업 이미지의 데이터를 읽을 수 없습니다.");
// Image version 0 had no tables in a global image; each later format change gets its step here.
if (job.version === 0) data.tables ??= {};
const source = plain(data.tables) ? data.tables : {};

/** @type {Record<string, Array<Record<string, string | number | null>>>} */
const tables = {};
let total = 0;
for (const [table, { columns, required, optional, max = job.maxRows }] of Object.entries(job.tables)) {
  const rows = source[table] ?? (optional ? [] : undefined);
  if (!Array.isArray(rows)) refuse(`백업 이미지에 ${table} 데이터가 없습니다.`);
  total += rows.length;
  if (rows.length > max || total > job.maxRows) refuse("백업 이미지의 항목 수가 너무 많습니다.");
  // All rows of a table have the same columns: those an older version did not know are missing in every one of them.
  const present = rows.length && plain(rows[0]) ? columns.filter(column => Object.hasOwn(rows[0], column)) : [];
  tables[table] = rows.map((candidate, index) => {
    const bad = () => refuse(`${table}의 ${index + 1}번째 항목이 올바르지 않습니다.`);
    if (!plain(candidate)) bad();
    const row = {};
    for (const column of present) {
      const value = candidate[column];
      if (value !== null && typeof value !== "string" && !Number.isFinite(value)) bad();
      row[column] = value;
    }
    if (required.some(column => row[column] === undefined || row[column] === null)) bad();
    return row;
  });
  delete source[table];
}

let meta = { profile: data.profile, modelSettings: data.modelSettings, config: data.config };
if (job.personal) personal(job.personal);
const text = JSON.stringify(meta);
if (Buffer.byteLength(text) > job.maxMetaBytes) refuse("백업 이미지의 설정 데이터가 너무 큽니다.");
for (const [table, rows] of Object.entries(tables)) writeRows(table, rows);
writeFileSync(path.join(job.outDir, "meta.json"), text, { mode: 0o600 });

function writeRows(table, rows) {
  const file = openSync(path.join(job.outDir, `${table}.ndjson`), "wx", 0o600);
  let part = "";
  for (const row of rows) { part += `${JSON.stringify(row)}\n`; if (part.length > 1_000_000) { writeSync(file, part); part = ""; } }
  writeSync(file, part); closeSync(file);
}

/** One account's chats and files: only rows that belong together, under ids that can be this account's. */
function personal({ owner, skipConversations }) {
  const keep = (table, test) => { tables[table] = tables[table].filter(test); };
  // The agent's chats live with the agent, which an image does not hold; images of older versions still carry them.
  const skip = new Set(skipConversations);
  if (skip.size) {
    keep("conversations", row => !skip.has(row.id));
    const branches = new Set(tables.branches.filter(row => skip.has(row.conversation_id)).map(row => row.id)), messages = new Set(tables.messages.filter(row => skip.has(row.conversation_id)).map(row => row.id));
    for (const table of ["branches", "messages", "artifact_storage_links"]) keep(table, row => !skip.has(row.conversation_id));
    for (const table of ["branch_messages", "context_summaries", "context_states"]) keep(table, row => !branches.has(row.branch_id));
    keep("message_attachments", row => !messages.has(row.message_id));
  }
  // Linked computers belong to the server they joined; an address of that kind in an image would name somebody's computer.
  const links = new Set(tables.mcp_connections.filter(row => !/^https?:\/\//i.test(String(row.url))).map(row => row.id));
  keep("mcp_connections", row => !links.has(row.id)); keep("mcp_tool_policies", row => !links.has(row.connection_id));

  for (const table of ["conversations", "uploads", "mcp_connections", "drive_folders"]) if (tables[table].some(row => !/^[a-zA-Z0-9_-]{1,200}$/.test(String(row.id)))) refuse("백업 이미지에 올바르지 않은 데이터 식별자가 있습니다.");
  for (const table of ["branches", "messages"]) if (tables[table].some(row => typeof row.id !== "string" || !row.id || row.id.length > 200)) refuse("백업 이미지에 올바르지 않은 데이터 식별자가 있습니다.");
  const ids = Object.fromEntries(["conversations", "branches", "messages", "uploads", "mcp_connections"].map(table => [table, new Set(tables[table].map(row => row.id))]));
  const broken = (table, column, target, optional = false) => tables[table].some(row => optional && !row[column] ? false : !ids[target].has(row[column]));
  if (broken("branches", "conversation_id", "conversations") || broken("branches", "parent_branch_id", "branches", true) || broken("branches", "forked_from_message_id", "messages", true)
    || broken("messages", "conversation_id", "conversations") || broken("branch_messages", "branch_id", "branches") || broken("branch_messages", "message_id", "messages")
    || broken("artifact_storage_links", "conversation_id", "conversations") || broken("artifact_storage_links", "upload_id", "uploads")
    || broken("message_attachments", "message_id", "messages") || broken("message_attachments", "upload_id", "uploads")
    || broken("context_summaries", "branch_id", "branches") || broken("context_states", "branch_id", "branches")
    || broken("mcp_tool_policies", "connection_id", "mcp_connections") || broken("conversations", "active_branch_id", "branches")) refuse("백업 이미지의 데이터 연결이 올바르지 않습니다.");
  // A message is only ever shown in the chat it belongs to.
  const chatOfBranch = new Map(tables.branches.map(row => [row.id, row.conversation_id])), chatOfMessage = new Map(tables.messages.map(row => [row.id, row.conversation_id]));
  if (tables.branch_messages.some(row => chatOfBranch.get(row.branch_id) !== chatOfMessage.get(row.message_id))) refuse("백업 이미지의 데이터 연결이 올바르지 않습니다.");
  const once = (table, column, target) => { const seen = new Set(); keep(table, row => ids[target].has(row[column]) && !seen.has(row[column]) && seen.add(row[column])); };
  once("drive_files", "upload_id", "uploads"); once("conversation_folders", "conversation_id", "conversations"); once("conversation_personal", "conversation_id", "conversations");

  // The name of the file inside the image stays the old one.
  for (const row of tables.uploads) row.file_id = row.id;
  if (owner) remap(owner);
}

/**
 * Another account's image gets ids derived from the old ones and the account: restoring it twice meets the same rows,
 * and never those of the account it came from. References and attachment addresses follow.
 */
function remap(owner) {
  const ids = new Map();
  for (const table of ["conversations", "branches", "messages", "uploads", "mcp_connections", "drive_folders"]) for (const row of tables[table]) ids.set(row.id, createHash("sha256").update(JSON.stringify([owner, row.id])).digest("hex"));
  const rewrite = value => {
    if (typeof value === "string") return ids.get(value) ?? value.replace(/\/api\/uploads\/([a-zA-Z0-9_-]+)/g, (full, id) => ids.has(id) ? `/api/uploads/${ids.get(id)}` : full);
    if (Array.isArray(value)) return value.map(rewrite);
    return plain(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [ids.get(key) ?? key, rewrite(item)])) : value;
  };
  // A branch's context state names messages inside its JSON.
  for (const row of tables.context_states) try { row.state = JSON.stringify(rewrite(JSON.parse(row.state))); } catch { /* read as an empty state */ }
  for (const rows of Object.values(tables)) for (const row of rows) for (const [column, value] of Object.entries(row)) if (column !== "file_id" && typeof value === "string") row[column] = rewrite(value);
  meta = rewrite(meta);
}
