import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { copyFile, link, lstat, mkdir, open, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { AuthError } from "./auth";
import type { CheckedImage } from "./backup-image";
import { backupColumns, type BackupTable, type Row } from "./backup-tables";
import { db } from "./database";
import { sniffRasterMimeType } from "./document-processing";
import { driveBackupRows, restoreDriveRows } from "./drive-tree";
import { personalBackupRows, restorePersonalRows } from "./personal-store";
import { storageQuotaBytes, trashQuotaBytes, usedStorageBytes, usedTrashBytes } from "./storage-usage";
import { storedFileMimeType, uploadsDir } from "./uploads";

/** One account's chats, files, settings and connections in a backup image: writing them out and putting them back. */
export type RestoreMode = "merge" | "replace";
const LINKED = "nnui-link:%";
/** Not in an image: the agent with its chats, tasks and schedules (the backup card says so), and temporary chats. */
const CHATS = "c.user_id = ? AND c.temporary = 0 AND c.id NOT IN (SELECT conversation_id FROM agent_conversations)";

// ---- writing

const QUERIES: Array<[BackupTable, string]> = [
  ["conversations", `SELECT ${backupColumns("conversations", "c")} FROM conversations c WHERE ${CHATS}`],
  ["branches", `SELECT ${backupColumns("branches", "b")} FROM branches b JOIN conversations c ON c.id = b.conversation_id WHERE ${CHATS}`],
  ["messages", `SELECT ${backupColumns("messages", "m")} FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE ${CHATS}`],
  ["branch_messages", `SELECT ${backupColumns("branch_messages", "l")} FROM branch_messages l JOIN branches b ON b.id = l.branch_id JOIN conversations c ON c.id = b.conversation_id WHERE ${CHATS}`],
  ["message_attachments", `SELECT ${backupColumns("message_attachments", "a")} FROM message_attachments a JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id WHERE ${CHATS}`],
  ["artifact_storage_links", `SELECT ${backupColumns("artifact_storage_links", "l")} FROM artifact_storage_links l JOIN conversations c ON c.id = l.conversation_id WHERE ${CHATS}`],
  ["context_summaries", `SELECT ${backupColumns("context_summaries", "s")} FROM context_summaries s JOIN branches b ON b.id = s.branch_id JOIN conversations c ON c.id = b.conversation_id WHERE ${CHATS}`],
  ["context_states", `SELECT ${backupColumns("context_states", "s")} FROM context_states s JOIN branches b ON b.id = s.branch_id JOIN conversations c ON c.id = b.conversation_id WHERE ${CHATS}`],
  ["mcp_connections", `SELECT ${backupColumns("mcp_connections", "m")} FROM mcp_connections m WHERE m.user_id = ? AND m.url NOT LIKE '${LINKED}'`],
  ["mcp_tool_policies", `SELECT ${backupColumns("mcp_tool_policies", "p")} FROM mcp_tool_policies p JOIN mcp_connections m ON m.id = p.connection_id WHERE m.user_id = ? AND m.url NOT LIKE '${LINKED}'`],
];

/** Writes one JSON object, a row at a time; `tables` come as they are read. */
export async function writeImageData(file: string, meta: Record<string, unknown>, tables: Iterable<[string, Iterable<unknown>]>, signal?: AbortSignal) {
  await pipeline(Readable.from((async function* () {
    yield JSON.stringify(meta).slice(0, -1) + (Object.keys(meta).length ? "," : "") + '"tables":{';
    let part = "", table = 0;
    for (const [name, rows] of tables) {
      part += `${table++ ? "," : ""}${JSON.stringify(name)}:[`;
      let row = 0;
      // The stream writes each piece before it asks for the next: the server answers others in between.
      for (const value of rows) { part += `${row++ ? "," : ""}\n${JSON.stringify(value)}`; if (part.length > 500_000) { yield part; part = ""; } }
      part += "]";
    }
    yield `${part}}}`;
  })()), createWriteStream(file, { flags: "wx", mode: 0o600 }), { signal });
}

/** Writes an account's data and files into `content`. Returns the files that were already gone from the disk. */
export async function writePersonalImage(userId: string, content: string, modelSettings: unknown, signal?: AbortSignal) {
  const files = path.join(content, "files"), skipped = new Set<string>();
  await mkdir(files, { recursive: true });
  // A connection of its own sees one moment of the database however long the writing takes.
  const snapshot = new Database(db.name, { readonly: true, fileMustExist: true });
  try {
    snapshot.exec("BEGIN");
    const uploads = snapshot.prepare(`SELECT ${backupColumns("uploads", "u")} FROM uploads u WHERE u.user_id = ?`).all(userId) as Row[];
    for (const row of uploads) {
      signal?.throwIfAborted();
      const take = (name: string) => { const from = path.join(uploadsDir, name), to = path.join(files, name); return link(from, to).catch(() => copyFile(from, to)); };
      try { await take(`${row.id}.original`); row.size = (await stat(path.join(files, `${row.id}.original`))).size; } catch { skipped.add(String(row.id)); continue; }
      await take(`${row.id}.thumbnail`).catch(() => undefined);
    }
    const user = snapshot.prepare("SELECT display_name, preferences FROM users WHERE id = ?").get(userId) as { display_name: string; preferences: string };
    const present = (rows: Iterable<unknown>) => skipped.size ? (function* () { for (const row of rows) if (!skipped.has(String((row as Row).upload_id))) yield row; })() : rows;
    const drive = driveBackupRows(userId);
    const tables = (function* (): Generator<[string, Iterable<unknown>]> {
      for (const [table, sql] of QUERIES) yield [table, present(snapshot.prepare(sql).iterate(userId))];
      yield ["uploads", uploads.filter(row => !skipped.has(String(row.id)))];
      yield* Object.entries({ ...drive, drive_files: present(drive.drive_files), ...personalBackupRows(userId) });
    })();
    await writeImageData(path.join(content, "data.json"), { profile: { displayName: user.display_name, preferences: user.preferences }, modelSettings }, tables, signal);
  } finally { snapshot.close(); }
  return [...skipped];
}

// ---- putting back

/** Adds rows that all have the same columns. `update`: rows with the same key take the image's values and keep the rest. */
export function addRows(table: string, rows: Iterable<Row>, { update, also = "" }: { update?: string[]; also?: string } = {}) {
  let statement: ReturnType<typeof db.prepare> | undefined;
  for (const row of rows) {
    if (!statement) {
      const names = Object.keys(row);
      const conflict = update ? ` ON CONFLICT(${update.join(", ")}) DO UPDATE SET ${names.filter(name => !update.includes(name)).map(name => `${name} = excluded.${name}`).join(", ")}${also}` : "";
      statement = db.prepare(`INSERT INTO ${table}(${names.join(", ")}) VALUES (${names.map(name => `@${name}`).join(", ")})${conflict}`);
    }
    statement.run(row);
  }
}

type Incoming = { row: Row; files: Array<{ temporary: string; final: string; previous?: string; placed?: boolean }> };
const MAX_THUMBNAIL_BYTES = 1024 ** 2;

/** Checks the files of an image, and copies them next to the stored ones before anything in the database changes. */
async function stageUploads(rows: Row[], filesDir: string, signal?: AbortSignal): Promise<Incoming[]> {
  const staged: Incoming[] = [];
  mkdirSync(uploadsDir, { recursive: true });
  try {
    for (const { file_id: fileId, ...row } of rows) {
      signal?.throwIfAborted();
      const original = path.join(filesDir, `${fileId}.original`), info = await lstat(original).catch(() => undefined);
      if (!info?.isFile() || info.size !== Number(row.size)) throw new AuthError(`미디어 ${row.id}의 원본 파일이 없거나 크기가 일치하지 않습니다.`, 400);
      const header = async (file: string) => { const handle = await open(file, "r"), buffer = Buffer.alloc(32); try { return buffer.subarray(0, (await handle.read(buffer, 0, 32, 0)).bytesRead); } finally { await handle.close(); } };
      const name = String(row.name || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/]+/g, "-").slice(0, 240) || "file";
      // What the file is comes from its bytes, as with every other way into storage; the image can claim anything.
      const found = storedFileMimeType(await header(original), name), claimed = String(row.mime_type).toLowerCase();
      const known = found.startsWith("image/") || found === "application/pdf" || !/^(?!image\/)[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(claimed) || claimed === "application/pdf";
      const item: Incoming = { row: { ...row, name, mime_type: known ? found : claimed }, files: [] };
      staged.push(item);
      const thumbnail = path.join(filesDir, `${fileId}.thumbnail`), small = await lstat(thumbnail).catch(() => undefined);
      const takeThumbnail = found.startsWith("image/") && small?.isFile() && small.size <= MAX_THUMBNAIL_BYTES && sniffRasterMimeType(await header(thumbnail)) === "image/jpeg";
      // Anything else beside a file (text read from a PDF, resized pictures) is made again when it is needed.
      for (const [source, kind] of [[original, "original"], ...(takeThumbnail ? [[thumbnail, "thumbnail"]] : [])]) {
        const final = path.join(uploadsDir, `${row.id}.${kind}`), temporary = `${final}.${randomUUID()}.restore`;
        item.files.push({ temporary, final }); await copyFile(source, temporary);
      }
    }
    return staged;
  } catch (error) { discardStaged(staged); throw error; }
}
function discardStaged(staged: Incoming[]) {
  for (const file of staged.flatMap(item => item.files)) {
    rmSync(file.temporary, { force: true });
    if (file.placed) rmSync(file.final, { force: true });
    if (file.previous && existsSync(file.previous)) renameSync(file.previous, file.final);
  }
}

const readObject = (value: unknown) => { try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {}; } catch { return {}; } };

/**
 * Puts a checked image into an account. "merge" replaces the chats and files the image holds and keeps the others;
 * "replace" first removes the account's own. Linked computers and the agent are on neither side: their rows, blocked
 * tools and chats stay as they are. `renamedModels`: ids a custom model has to take here.
 */
export async function restorePersonalImage(image: CheckedImage, userId: string, mode: RestoreMode, filesDir: string, renamedModels: Map<string, string>, signal?: AbortSignal) {
  const incoming = image.all("uploads"), sizes = new Map<unknown, Row>();
  for (const row of incoming) { const size = Number(row.size); if (!Number.isSafeInteger(size) || size < 0) throw new AuthError("백업 이미지에 올바르지 않은 파일 크기가 있습니다.", 400); sizes.set(row.id, row); }
  const overQuota = () => new AuthError("복원할 이미지가 현재 계정의 저장소 또는 휴지통 할당량을 초과합니다.", 409);
  const total = (deleted: boolean) => [...sizes.values()].reduce((sum, row) => sum + (Boolean(row.deleted_at) === deleted ? Number(row.size) : 0), 0);
  if (total(false) > storageQuotaBytes(userId) || total(true) > trashQuotaBytes(userId)) throw overQuota();

  const staged = await stageUploads(incoming, filesDir, signal), restored = new Set(staged.map(item => item.row.id));
  let removed: string[] = [];
  const own = function* (table: BackupTable): Generator<Row> { for (const row of image.rows(table)) yield { ...row, user_id: userId }; };
  try {
    signal?.throwIfAborted();
    db.transaction(() => {
      const before = usedStorageBytes(userId), trashBefore = usedTrashBytes(userId);
      const chats = new Set<unknown>();
      for (const [table, rows] of [["conversations", image.rows("conversations")], ["uploads", incoming], ["mcp_connections", image.rows("mcp_connections")]] as const) {
        const owner = db.prepare(`SELECT user_id FROM ${table} WHERE id = ?`);
        for (const { id } of rows) { const found = owner.get(id) as { user_id: string } | undefined; if (found && found.user_id !== userId) throw new AuthError("다른 사용자의 데이터와 식별자가 충돌합니다.", 409); if (table === "conversations") chats.add(id); }
      }

      if (mode === "replace") db.prepare("DELETE FROM conversations WHERE user_id = ? AND id NOT IN (SELECT conversation_id FROM agent_conversations)").run(userId);
      // The chat's row stays, and with it what an older image does not know (its pin, its own prompts).
      else for (const table of ["branches", "messages", "artifact_storage_links"]) { const clear = db.prepare(`DELETE FROM ${table} WHERE conversation_id = ?`); for (const id of chats) clear.run(id); }
      if (mode === "replace") {
        // Files the agent's chats show stay with them.
        const gone = "user_id = ? AND NOT EXISTS (SELECT 1 FROM message_attachments WHERE upload_id = uploads.id)";
        removed = (db.prepare(`SELECT id FROM uploads WHERE ${gone}`).all(userId) as Array<{ id: string }>).map(row => row.id).filter(id => !restored.has(id));
        db.prepare(`DELETE FROM uploads WHERE ${gone}`).run(userId);
      }
      for (const file of staged.flatMap(item => item.files)) {
        if (existsSync(file.final)) { const previous = `${file.final}.${randomUUID()}.backup`; renameSync(file.final, previous); file.previous = previous; }
        renameSync(file.temporary, file.final); file.placed = true;
      }
      addRows("uploads", staged.map(item => ({ ...item.row, user_id: userId })), { update: ["id"] });
      addRows("conversations", (function* () { for (const row of own("conversations")) yield { ...row, model_id: renamedModels.get(String(row.model_id)) ?? row.model_id }; })(), { update: ["id"], also: ", revision = conversations.revision + 1" });
      for (const table of ["branches", "messages", "branch_messages"] as const) addRows(table, image.rows(table));
      // A file has one artifact link; it may be of a chat the image does not hold.
      const unlink = db.prepare("DELETE FROM artifact_storage_links WHERE upload_id = ?");
      for (const { upload_id: id } of image.rows("artifact_storage_links")) unlink.run(id);
      addRows("artifact_storage_links", own("artifact_storage_links"));
      restoreDriveRows(userId, { drive_folders: image.all("drive_folders"), drive_files: image.all("drive_files"), conversation_folders: image.all("conversation_folders") }, mode, restored, chats);
      restorePersonalRows(userId, { user_memories: image.all("user_memories"), conversation_personal: image.all("conversation_personal") }, mode, chats);
      for (const table of ["message_attachments", "context_summaries", "context_states"] as const) addRows(table, image.rows(table));
      restoreConnections(image, userId, mode);
      const { profile } = image.meta;
      if (profile) db.prepare("UPDATE users SET display_name = ?, preferences = ?, updated_at = ? WHERE id = ?").run(String(profile.displayName || "User").slice(0, 200), JSON.stringify(readObject(profile.preferences)), new Date().toISOString(), userId);

      // The same count as everywhere, chats included; an account that was over its limit may restore what does not add to it.
      const used = usedStorageBytes(userId), trashed = usedTrashBytes(userId);
      if (used > storageQuotaBytes(userId) && used > before || trashed > trashQuotaBytes(userId) && trashed > trashBefore) throw overQuota();
    }).immediate();
  } catch (error) {
    discardStaged(staged);
    if (/UNIQUE|FOREIGN KEY|CHECK|NOT NULL/.test(String((error as Error)?.message)) && /constraint/i.test(String((error as Error)?.message))) { console.error("A backup image was refused", error); throw new AuthError("백업 이미지의 데이터가 올바르지 않거나 다른 데이터와 충돌합니다.", 409); }
    throw error;
  }
  for (const file of staged.flatMap(item => item.files)) if (file.previous) rmSync(file.previous, { force: true });
  return { removedUploads: removed, restoredUploads: [...restored].map(String) };
}

/** MCP connections by name and id; those of linked computers are neither removed nor replaced. */
function restoreConnections(image: CheckedImage, userId: string, mode: RestoreMode) {
  if (mode === "replace") db.prepare("DELETE FROM mcp_connections WHERE user_id = ? AND url NOT LIKE ?").run(userId, LINKED);
  const skipped = new Set<unknown>(), rows: Row[] = [];
  for (const row of image.rows("mcp_connections")) {
    const same = "user_id = ? AND url NOT LIKE ? AND (id = ? OR name = ?)";
    db.prepare(`DELETE FROM mcp_connections WHERE ${same}`).run(userId, LINKED, row.id, row.name);
    // An account has one virtual computer.
    if (row.kind === "vm" && (rows.some(item => item.kind === "vm") || db.prepare("SELECT 1 FROM mcp_connections WHERE user_id = ? AND kind = 'vm'").get(userId))) { skipped.add(row.id); continue; }
    let name = String(row.name);
    for (let count = 2; db.prepare("SELECT 1 FROM mcp_connections WHERE user_id = ? AND name = ?").get(userId, name); count++) name = `${row.name} (${count})`;
    const added = { ...row, name, user_id: userId };
    addRows("mcp_connections", [added]); rows.push(added);
  }
  addRows("mcp_tool_policies", (function* () { for (const row of image.rows("mcp_tool_policies")) if (!skipped.has(row.connection_id)) yield row; })());
}
