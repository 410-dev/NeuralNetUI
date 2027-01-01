import { db } from "./database.ts";
import { allFolders, DriveError, folderPath, requireFolder, subtreeIds, type DriveFolder } from "./drive-tree.ts";
import type { DriveFile, DriveListing } from "./types.ts";
import { toAttachment, trashFiles, type StorageSort, type UploadRow } from "./uploads.ts";
import { countedChatBytes, fileBytes } from "./storage-usage.ts";

const ORDER: Record<StorageSort, string> = { created_desc: "u.created_at DESC, u.id", created_asc: "u.created_at ASC, u.id", name_asc: "LOWER(u.name) ASC, u.id", name_desc: "LOWER(u.name) DESC, u.id", size_asc: "u.size ASC, u.id", size_desc: "u.size DESC, u.id" };
const COLUMNS = `u.id, u.name, u.mime_type, u.size, u.width, u.height, u.created_at, u.retained, d.folder_id,
  (SELECT COUNT(DISTINCT m.conversation_id) FROM message_attachments ma JOIN messages m ON m.id = ma.message_id JOIN conversations c ON c.id = m.conversation_id WHERE ma.upload_id = u.id AND c.deleted_at IS NULL) AS reference_count`;
const toFile = (row: UploadRow & { folder_id: string | null }): DriveFile => ({ ...toAttachment(row), createdAt: row.created_at!, referenceCount: row.reference_count || 0, retained: row.retained === 1, folderId: row.folder_id });
const fold = (value: string) => value.normalize("NFC").toLowerCase();

/** What is in one folder (null: the root), or, with a query, everything below it whose name holds the query. */
export function searchDrive(userId: string, input: { folderId: string | null; query?: string; sort?: StorageSort; offset?: number; limit?: number }) {
  if (input.folderId) requireFolder(userId, input.folderId);
  const query = String(input.query || "").trim().slice(0, 200), order = ORDER[input.sort as StorageSort] || ORDER.name_asc;
  const below = input.folderId ? subtreeIds(userId, input.folderId) : undefined, inside = new Set(below);
  const folders = allFolders(userId).filter(folder => query ? folder.id !== input.folderId && (!below || inside.has(folder.id)) && fold(folder.name).includes(fold(query)) : folder.parentId === input.folderId);
  const where = query ? `${below ? "AND d.folder_id IN (SELECT value FROM json_each(?))" : ""} AND (instr(lower(u.name), lower(?)) > 0 OR instr(u.name, ?) > 0)` : "AND d.folder_id IS ?";
  const args = query ? [...(below ? [JSON.stringify(below)] : []), query, query] : [input.folderId];
  const from = `FROM uploads u LEFT JOIN drive_files d ON d.upload_id = u.id WHERE u.user_id = ? AND u.deleted_at IS NULL ${where}`;
  const total = (db.prepare(`SELECT COUNT(*) AS total ${from}`).get(userId, ...args) as { total: number }).total;
  const files = (db.prepare(`SELECT ${COLUMNS} ${from} ORDER BY ${order} LIMIT ? OFFSET ?`).all(userId, ...args, Math.max(1, Math.min(200, input.limit ?? 200)), Math.max(0, input.offset ?? 0)) as Array<UploadRow & { folder_id: string | null }>).map(toFile);
  return { folders: query ? folders.slice(0, 200) : folders, files, total };
}

/** Active files with this name directly in a folder (case does not matter, as for folders). */
export const folderFiles = (userId: string, folderId: string, name: string) => (db.prepare("SELECT u.id, u.name, u.created_at AS createdAt FROM uploads u JOIN drive_files d ON d.upload_id = u.id WHERE u.user_id = ? AND u.deleted_at IS NULL AND d.folder_id = ? ORDER BY u.created_at").all(userId, folderId) as Array<{ id: string; name: string; createdAt: string }>).filter(file => fold(file.name) === fold(name));

export function driveListing(userId: string, input: Parameters<typeof searchDrive>[1]): DriveListing {
  const found = searchDrive(userId, input), account = db.prepare("SELECT storage_quota_bytes AS quota FROM users WHERE id = ?").get(userId) as { quota: number };
  const counts = new Map((db.prepare(`SELECT id, SUM(n) AS n FROM (
    SELECT d.folder_id AS id, COUNT(*) AS n FROM drive_files d JOIN uploads u ON u.id = d.upload_id WHERE u.user_id = ? AND u.deleted_at IS NULL GROUP BY d.folder_id
    UNION ALL SELECT parent_id, COUNT(*) FROM drive_folders WHERE user_id = ? AND parent_id IS NOT NULL GROUP BY parent_id) GROUP BY id`).all(userId, userId) as Array<{ id: string; n: number }>).map(row => [row.id, row.n]));
  const withPath = (folder: DriveFolder) => ({ ...folder, items: counts.get(folder.id) ?? 0, ...(input.query ? { location: folderPath(userId, folder.parentId).map(item => item.name) } : {}) });
  return {
    path: folderPath(userId, input.folderId).map(({ id, name }) => ({ id, name })), folders: found.folders.map(withPath),
    files: input.query ? found.files.map(file => ({ ...file, location: folderPath(userId, file.folderId).map(item => item.name) })) : found.files,
    total: found.total, quotaBytes: account.quota, usedBytes: fileBytes(userId) + countedChatBytes(userId),
  };
}

/**
 * Deletes files and folders, all or none. Files go to the trash; the folders themselves are gone, so a file restored
 * later appears in the root. As everywhere in storage, files attached to saved chats stop the deletion.
 */
export async function deleteDriveItems(userId: string, input: { fileIds?: string[]; folderIds?: string[] }) {
  const folders = [...new Set(input.folderIds ?? [])], chosen = [...new Set(input.fileIds ?? [])];
  if (!folders.length && !chosen.length) throw new DriveError("empty", "Nothing was selected.");
  if (folders.length + chosen.length > 1000) throw new DriveError("too_many", "Up to 1000 items can be deleted at once.");
  return db.transaction(() => {
    const tree = new Set<string>();
    for (const id of folders) { requireFolder(userId, id); for (const inner of subtreeIds(userId, id)) tree.add(inner); }
    const inside = (db.prepare("SELECT u.id FROM uploads u JOIN drive_files d ON d.upload_id = u.id WHERE u.user_id = ? AND u.deleted_at IS NULL AND d.folder_id IN (SELECT value FROM json_each(?))").all(userId, JSON.stringify([...tree])) as Array<{ id: string }>).map(row => row.id);
    const files = [...new Set([...chosen, ...inside])];
    if (files.length) {
      const used = (db.prepare("SELECT COUNT(DISTINCT u.id) AS count FROM uploads u JOIN message_attachments a ON a.upload_id = u.id JOIN messages m ON m.id = a.message_id JOIN conversations c ON c.id = m.conversation_id WHERE u.user_id = ? AND u.deleted_at IS NULL AND c.deleted_at IS NULL AND u.id IN (SELECT value FROM json_each(?))").get(userId, JSON.stringify(files)) as { count: number }).count;
      if (used) throw new DriveError("in_use", `${used} of these files are attached to saved chats and cannot be deleted. Nothing was deleted.`, 409);
      trashFiles(files, userId);
    }
    for (const id of folders) db.prepare("DELETE FROM drive_folders WHERE id = ? AND user_id = ?").run(id, userId);
    return { files: files.length, folders: tree.size };
  })();
}
