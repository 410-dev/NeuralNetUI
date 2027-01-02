import { randomUUID } from "node:crypto";
import { db } from "./database.ts";
import { normalizeStorageFolder, type StorageFolder } from "./tools/state.ts";

/**
 * Folders of the private storage, database side only. A file without a row in drive_files sits in the root. A folder
 * that is deleted takes its drive_files rows with it, so a file restored from the trash later appears in the root.
 */
export type DriveFolder = { id: string; parentId: string | null; name: string; createdAt: string; updatedAt: string };
/** The folder an AI session was given. Without one a session works with the whole storage. */
export type FolderScope = StorageFolder;
/** Where a new file goes. `within` is checked in the same transaction that stores the file. */
export type FolderTarget = { folderId: string; within?: string };

export type DriveErrorCode = "not_found" | "scope_missing" | "read_only" | "name_invalid" | "name_taken" | "cycle" | "too_deep" | "too_many" | "in_use" | "outside" | "empty";
export class DriveError extends Error {
  code: DriveErrorCode; status: number;
  constructor(code: DriveErrorCode, message: string, status = 400) { super(message); this.code = code; this.status = status; }
}

export const MAX_FOLDER_DEPTH = 32, MAX_FOLDERS = 5000;
type Row = { id: string; parent_id: string | null; name: string; created_at: string; updated_at: string };
const toFolder = (row: Row): DriveFolder => ({ id: row.id, parentId: row.parent_id, name: row.name, createdAt: row.created_at, updatedAt: row.updated_at });
const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

export function folderName(value: unknown) {
  const name = String(value ?? "").normalize("NFC").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (!name || name === "." || name === ".." || /[\\/]/.test(name) || name.length > 120) throw new DriveError("name_invalid", "A folder name needs 1 to 120 characters and cannot contain / or \\.");
  return name;
}

export function getFolder(userId: string, id: string): DriveFolder | undefined {
  const row = db.prepare("SELECT * FROM drive_folders WHERE id = ? AND user_id = ?").get(id, userId) as Row | undefined;
  return row && toFolder(row);
}
export function requireFolder(userId: string, id: string): DriveFolder {
  const folder = getFolder(userId, id);
  if (!folder) throw new DriveError("not_found", "Folder not found.", 404);
  return folder;
}
export const allFolders = (userId: string) => (db.prepare("SELECT * FROM drive_folders WHERE user_id = ? ORDER BY name_key, id").all(userId) as Row[]).map(toFolder);
export const childFolders = (userId: string, parentId: string | null) => (db.prepare("SELECT * FROM drive_folders WHERE user_id = ? AND parent_id IS ? ORDER BY name_key, id").all(userId, parentId) as Row[]).map(toFolder);

/** From the top folder down to this one. */
export function folderPath(userId: string, id: string | null): DriveFolder[] {
  const path: DriveFolder[] = [], seen = new Set<string>();
  for (let current = id; current && !seen.has(current);) {
    seen.add(current);
    const folder = getFolder(userId, current);
    if (!folder) break;
    path.unshift(folder); current = folder.parentId;
  }
  return path;
}

/** The folder and every folder below it. UNION (not UNION ALL) ends the walk even on damaged data. */
export function subtreeIds(userId: string, id: string): string[] {
  return (db.prepare(`WITH RECURSIVE tree(id) AS (SELECT id FROM drive_folders WHERE id = ? AND user_id = ? UNION SELECT f.id FROM drive_folders f JOIN tree t ON f.parent_id = t.id WHERE f.user_id = ?) SELECT id FROM tree`).all(id, userId, userId) as Array<{ id: string }>).map(row => row.id);
}

/** Whether `folderId` is `rootId` or below it. */
export const folderInside = (userId: string, folderId: string | null | undefined, rootId: string) => Boolean(folderId) && folderPath(userId, folderId!).some(folder => folder.id === rootId);
export const fileFolder = (userId: string, uploadId: string) => (db.prepare("SELECT d.folder_id FROM drive_files d JOIN uploads u ON u.id = d.upload_id WHERE d.upload_id = ? AND u.user_id = ?").get(uploadId, userId) as { folder_id: string } | undefined)?.folder_id ?? null;
/** Whether an active file of this account lies in the folder or below it. */
export const fileInside = (userId: string, uploadId: string, rootId: string) =>
  Boolean(db.prepare("SELECT 1 FROM uploads WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(uploadId, userId)) && folderInside(userId, fileFolder(userId, uploadId), rootId);

// ---- the folder a session was given

/** The session's folder. One that was deleted gives no access at all, never the whole storage. */
export function scopeRoot(userId: string, scope: FolderScope): DriveFolder {
  const folder = getFolder(userId, scope.id);
  if (!folder) throw new DriveError("scope_missing", "The storage folder this session was given no longer exists, so it has no access to storage. The person can choose another folder.", 404);
  return folder;
}
/** Where tools of this session save files: the given folder, or the root (undefined) when none was given. */
export function saveTarget(userId: string, scope: FolderScope | undefined): FolderTarget | undefined {
  if (!scope) return undefined;
  const root = scopeRoot(userId, scope);
  if (scope.access !== "write") throw new DriveError("read_only", `This session may only read the storage folder "${root.name}", so nothing was saved.`, 403);
  return { folderId: root.id, within: root.id };
}

const SCOPE_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The folder chosen for a chat. It is kept with the chat, so every device and every scheduled message follows it. */
export function chatFolder(conversationId: string): FolderScope | undefined {
  const row = db.prepare("SELECT folder_id, access FROM conversation_folders WHERE conversation_id = ?").get(conversationId) as { folder_id: string; access: string } | undefined;
  return row && { id: row.folder_id, access: row.access === "write" ? "write" : "read" };
}
export function setChatFolder(userId: string, conversationId: string, scope: FolderScope | undefined) {
  if (!db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, userId)) throw new DriveError("not_found", "Conversation not found.", 404);
  if (!scope) { db.prepare("DELETE FROM conversation_folders WHERE conversation_id = ?").run(conversationId); return; }
  db.prepare("INSERT INTO conversation_folders(conversation_id, folder_id, access) VALUES (?, ?, ?) ON CONFLICT(conversation_id) DO UPDATE SET folder_id = excluded.folder_id, access = excluded.access").run(conversationId, scope.id, scope.access);
}

// ---- changes

/** Puts a stored file into a folder. Runs inside the caller's transaction. Filing a file also keeps it. */
export function placeFile(userId: string, uploadId: string, target: FolderTarget | null | undefined) {
  if (!target) { db.prepare("DELETE FROM drive_files WHERE upload_id = ? AND EXISTS (SELECT 1 FROM uploads WHERE id = ? AND user_id = ?)").run(uploadId, uploadId, userId); return; }
  requireFolder(userId, target.folderId);
  if (target.within && !folderInside(userId, target.folderId, target.within)) throw new DriveError("outside", "That folder is outside the folder this session was given.", 403);
  if (!db.prepare("UPDATE uploads SET retained = 1 WHERE id = ? AND user_id = ?").run(uploadId, userId).changes) throw new DriveError("not_found", "File not found.", 404);
  db.prepare("INSERT INTO drive_files(upload_id, folder_id) VALUES (?, ?) ON CONFLICT(upload_id) DO UPDATE SET folder_id = excluded.folder_id").run(uploadId, target.folderId);
}

function assertNameFree(userId: string, parentId: string | null, name: string, except?: string) {
  const clash = db.prepare("SELECT id FROM drive_folders WHERE user_id = ? AND parent_id IS ? AND name_key = ?").get(userId, parentId, nameKey(name)) as { id: string } | undefined;
  if (clash && clash.id !== except) throw new DriveError("name_taken", `A folder named "${name}" is already there.`, 409);
}

export function createFolder(userId: string, parentId: string | null, nameInput: unknown): DriveFolder {
  const name = folderName(nameInput);
  return db.transaction(() => {
    if (parentId) { requireFolder(userId, parentId); if (folderPath(userId, parentId).length >= MAX_FOLDER_DEPTH) throw new DriveError("too_deep", `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep.`); }
    if ((db.prepare("SELECT COUNT(*) AS count FROM drive_folders WHERE user_id = ?").get(userId) as { count: number }).count >= MAX_FOLDERS) throw new DriveError("too_many", `An account can have ${MAX_FOLDERS} folders.`);
    assertNameFree(userId, parentId, name);
    const id = randomUUID(), stamp = new Date().toISOString();
    db.prepare("INSERT INTO drive_folders(id, user_id, parent_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, userId, parentId, name, nameKey(name), stamp, stamp);
    return requireFolder(userId, id);
  })();
}

export function renameFolder(userId: string, id: string, nameInput: unknown): DriveFolder {
  const name = folderName(nameInput);
  return db.transaction(() => {
    const folder = requireFolder(userId, id);
    assertNameFree(userId, folder.parentId, name, id);
    db.prepare("UPDATE drive_folders SET name = ?, name_key = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(name, nameKey(name), new Date().toISOString(), id, userId);
    return requireFolder(userId, id);
  })();
}

function levelsBelow(userId: string, id: string) {
  return (db.prepare(`WITH RECURSIVE tree(id, level) AS (SELECT id, 1 FROM drive_folders WHERE id = ? AND user_id = ? UNION SELECT f.id, t.level + 1 FROM drive_folders f JOIN tree t ON f.parent_id = t.id WHERE f.user_id = ? AND t.level <= ${MAX_FOLDER_DEPTH + 1}) SELECT MAX(level) AS levels FROM tree`).get(id, userId, userId) as { levels: number | null }).levels ?? 1;
}

/** Moves files and folders into a folder (null: the root), all or none. `within` keeps both ends inside a session's folder. */
export function moveItems(userId: string, input: { fileIds?: string[]; folderIds?: string[]; target: string | null; within?: string }) {
  const files = [...new Set(input.fileIds ?? [])], folders = [...new Set(input.folderIds ?? [])];
  if (!files.length && !folders.length) throw new DriveError("empty", "Nothing was selected.");
  if (files.length + folders.length > 1000) throw new DriveError("too_many", "Up to 1000 items can be moved at once.");
  return db.transaction(() => {
    if (input.target) requireFolder(userId, input.target);
    const outside = () => { throw new DriveError("outside", "That is outside the folder this session was given.", 403); };
    if (input.within && !folderInside(userId, input.target, input.within)) outside();
    const targetPath = input.target ? folderPath(userId, input.target) : [];
    let moved = 0;
    for (const id of folders) {
      const folder = requireFolder(userId, id);
      if (input.within && (id === input.within || !folderInside(userId, id, input.within))) outside();
      if (targetPath.some(item => item.id === id)) throw new DriveError("cycle", `"${folder.name}" cannot be moved into itself.`);
      if (folder.parentId === input.target) continue;
      if (targetPath.length + levelsBelow(userId, id) > MAX_FOLDER_DEPTH) throw new DriveError("too_deep", `Folders can be nested ${MAX_FOLDER_DEPTH} levels deep.`);
      assertNameFree(userId, input.target, folder.name, id);
      db.prepare("UPDATE drive_folders SET parent_id = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(input.target, new Date().toISOString(), id, userId);
      moved++;
    }
    for (const id of files) {
      if (!db.prepare("SELECT 1 FROM uploads WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(id, userId)) throw new DriveError("not_found", "File not found.", 404);
      if (input.within && !fileInside(userId, id, input.within)) outside();
      if (fileFolder(userId, id) === input.target) continue;
      placeFile(userId, id, input.target ? { folderId: input.target } : null);
      moved++;
    }
    return { moved };
  })();
}

/** Rows of chats that are gone; part of the hourly maintenance. */
export const removeOrphanedChatFolders = () => db.prepare("DELETE FROM conversation_folders WHERE conversation_id NOT IN (SELECT id FROM conversations)").run().changes;

// ---- backup images

type Rows = Array<Record<string, unknown>>;
export const driveBackupRows = (userId: string) => ({
  drive_folders: db.prepare("SELECT id, user_id, parent_id, name, created_at, updated_at FROM drive_folders WHERE user_id = ?").all(userId) as Rows,
  drive_files: db.prepare("SELECT d.upload_id, d.folder_id FROM drive_files d JOIN uploads u ON u.id = d.upload_id WHERE u.user_id = ?").all(userId) as Rows,
  conversation_folders: db.prepare("SELECT s.conversation_id, s.folder_id, s.access FROM conversation_folders s JOIN conversations c ON c.id = s.conversation_id WHERE c.user_id = ?").all(userId) as Rows,
});

/**
 * Puts an image's folders back, inside the restore's transaction and after its files and chats are in place. Folders
 * already there keep their place; a folder of the same name in the same place is used instead of a second one.
 */
export function restoreDriveRows(userId: string, rows: { drive_folders: Rows; drive_files: Rows; conversation_folders: Rows }, mode: "merge" | "replace", ownUploads: Set<unknown>, ownConversations: Set<unknown>) {
  if (mode === "replace") db.prepare("DELETE FROM drive_folders WHERE user_id = ?").run(userId);
  const incoming = new Map(rows.drive_folders.map(row => [String(row.id), row])), placed = new Map<string, string>(), open = new Set<string>();
  const place = (id: string): string | null => {
    const known = placed.get(id); if (known) return known;
    const row = incoming.get(id);
    if (!row || open.has(id)) return null;
    open.add(id);
    const owner = db.prepare("SELECT user_id FROM drive_folders WHERE id = ?").get(id) as { user_id: string } | undefined;
    if (owner && owner.user_id !== userId) throw new DriveError("not_found", "A folder in the backup belongs to another account.", 403);
    let result = owner ? id : undefined;
    if (!result) {
      let parent = row.parent_id ? place(String(row.parent_id)) : null;
      if (parent && folderPath(userId, parent).length >= MAX_FOLDER_DEPTH) parent = null;
      const name = folderName(row.name), stamp = new Date().toISOString();
      const same = db.prepare("SELECT id FROM drive_folders WHERE user_id = ? AND parent_id IS ? AND name_key = ?").get(userId, parent, nameKey(name)) as { id: string } | undefined;
      if (same) result = same.id;
      else {
        if (!SCOPE_ID.test(id)) throw new DriveError("name_invalid", "The backup holds an invalid folder id.");
        db.prepare("INSERT INTO drive_folders(id, user_id, parent_id, name, name_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, userId, parent, name, nameKey(name), String(row.created_at || stamp), String(row.updated_at || stamp));
        result = id;
      }
    }
    open.delete(id); placed.set(id, result); return result;
  };
  for (const id of incoming.keys()) place(id);
  const unplace = db.prepare("DELETE FROM drive_files WHERE upload_id = ?"), insert = db.prepare("INSERT OR REPLACE INTO drive_files(upload_id, folder_id) VALUES (?, ?)"), release = db.prepare("DELETE FROM conversation_folders WHERE conversation_id = ?");
  for (const id of ownUploads) unplace.run(id);
  for (const row of rows.drive_files) { const folder = placed.get(String(row.folder_id)); if (folder && ownUploads.has(row.upload_id)) insert.run(row.upload_id, folder); }
  for (const id of ownConversations) release.run(id);
  // A chat whose folder is gone keeps pointing at nothing, which means no access.
  for (const row of rows.conversation_folders) if (ownConversations.has(row.conversation_id)) setChatFolder(userId, String(row.conversation_id), normalizeStorageFolder({ id: placed.get(String(row.folder_id)) ?? row.folder_id, access: row.access }));
}
