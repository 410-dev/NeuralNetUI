import type { ModelContentPart } from "./document-processing.ts";
import { db } from "./database.ts";
import { childFolders, createFolder, DriveError, fileInside, folderInside, folderPath, moveItems, renameFolder, requireFolder, saveTarget, scopeRoot, type DriveFolder, type FolderScope } from "./drive-tree.ts";
import { deleteDriveItems, folderFiles, searchDrive } from "./drive.ts";
import { loadStoredFile, summary } from "./storage-tool.ts";
import { importUrlToStorage } from "./storage-url-import.ts";
import type { ModelConfig, ToolSettings } from "./types.ts";
import { readUpload, renameStoredFile, replaceStoredTextFile, saveTextFile } from "./uploads.ts";

/** storage_access for a session that was given one folder: a small file system rooted there, and nothing else. */
export type FolderToolLimits = { maxWrites: number; writesUsed?: number; changesUsed?: number };
const READ_ACTIONS = ["list", "search", "read"], WRITE_ACTIONS = ["write", "save_url", "edit", "rename", "move", "create_folder", "delete"];
const maxFiles = (limits: FolderToolLimits) => Math.max(1, Math.min(20, Math.floor(limits.maxWrites) || 5));
/** Ten changes for every new file the chat may make. */
const maxChanges = (limits: FolderToolLimits) => maxFiles(limits) * 10;

export function folderStorageToolDefinition(scope: FolderScope, name: string | undefined, maxWrites: number) {
  const write = scope.access === "write", limits = { maxWrites };
  const folder = name === undefined ? "a storage folder that no longer exists (every call will fail; tell the user to choose another folder)" : `the storage folder ${JSON.stringify(name)}`;
  return { type: "function", function: {
    name: "storage_access",
    description: `Work with files in ${folder}, the only part of the user's private storage this session can reach. Paths are relative to that folder, with / between names: "" is the folder itself, "reports/2026.md" a file in a subfolder. Name an item by path or by the id a listing returned. ${write
      ? `list, search and read look at files; write creates a UTF-8 text file (kind text keeps the name and extension, markdown adds .md); save_url downloads an HTTP(S) file into the folder; edit replaces a text file's whole content (read it first); rename, move and create_folder organize; delete moves a file or subfolder to the trash, where the user can restore files. This conversation can create ${maxFiles(limits)} files and make ${maxChanges(limits)} other changes.`
      : "It is read-only: list, search and read."}`,
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: {
      action: { type: "string", enum: write ? [...READ_ACTIONS, ...WRITE_ACTIONS] : READ_ACTIONS },
      path: { type: "string", description: `File or folder the action is about. For list and search: the folder to look in (default: the whole folder).${write ? " For write and create_folder: the path of the new item. For save_url: the folder to save into." : ""}` },
      file_id: { type: "string", description: "A file's id from a listing, instead of path." },
      folder_id: { type: "string", description: "A subfolder's id from a listing, instead of path." },
      query: { type: "string", description: "For search: part of a file or folder name." },
      limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
      offset: { type: "integer", minimum: 0, description: "For list and search: how many files to skip." },
      ...(write ? {
        kind: { type: "string", enum: ["text", "markdown"], description: "For write. Default: text." },
        content: { type: "string", description: "For write and edit: the complete UTF-8 text." },
        url: { type: "string", description: "For save_url: HTTP(S) file URL exactly as returned by the source." },
        name: { type: "string", description: "For rename: the new name. For save_url: optional file name." },
        destination: { type: "string", description: "For move: path of the folder to move into (\"\" is the top)." },
      } : {}),
    } },
  } };
}

const segments = (value: unknown) => {
  const parts = String(value ?? "").normalize("NFC").split("/").map(part => part.trim()).filter(part => part && part !== ".");
  if (parts.includes("..")) throw new DriveError("outside", "Paths cannot leave the folder this session was given.", 403);
  return parts;
};
const same = (left: string, right: string) => left.normalize("NFC").toLowerCase() === right.normalize("NFC").toLowerCase();

export async function executeFolderStorageTool(raw: Record<string, unknown>, userId: string, settings: ToolSettings, scope: FolderScope, limits: FolderToolLimits, model?: Pick<ModelConfig, "visionImageMode" | "visionMaxEdgePixels">, signal?: AbortSignal): Promise<{ result: unknown; content?: ModelContentPart[] }> {
  signal?.throwIfAborted();
  const action = String(raw.action || "").toLowerCase();
  // Looked up at every call: the folder may have been deleted, or files moved out, since the last one.
  const root = scopeRoot(userId, scope);
  if (![...READ_ACTIONS, ...WRITE_ACTIONS].includes(action)) throw new Error(`Storage action must be one of ${(scope.access === "write" ? [...READ_ACTIONS, ...WRITE_ACTIONS] : READ_ACTIONS).join(", ")}.`);
  const target = WRITE_ACTIONS.includes(action) ? saveTarget(userId, scope)! : undefined;

  const pathOf = (folderId: string | null) => { const path = folderPath(userId, folderId), index = path.findIndex(item => item.id === root.id); return path.slice(index + 1).map(item => item.name).join("/"); };
  const join = (folderId: string | null, name: string) => [pathOf(folderId), name].filter(Boolean).join("/");
  const walk = (parts: string[]): DriveFolder => parts.reduce((current, part) => {
    const next = childFolders(userId, current.id).find(item => same(item.name, part));
    if (!next) throw new DriveError("not_found", `No folder "${part}" in "${pathOf(current.id) || "/"}".`, 404);
    return next;
  }, root);
  const folderById = (id: string) => { const folder = requireFolder(userId, id); if (!folderInside(userId, id, root.id)) throw new DriveError("not_found", "Folder not found.", 404); return folder; };
  const folder = (value: unknown) => raw.folder_id ? folderById(String(raw.folder_id)) : walk(segments(value));
  const file = (required = true): { id: string; name: string } | undefined => {
    const id = String(raw.file_id || "").trim();
    if (id) {
      // The same answer for a file elsewhere and one that does not exist.
      if (!fileInside(userId, id, root.id)) throw new DriveError("not_found", "File not found in this folder.", 404);
      return { id, name: (db.prepare("SELECT name FROM uploads WHERE id = ?").get(id) as { name: string }).name };
    }
    const parts = segments(raw.path), name = parts.pop();
    if (!name) { if (required) throw new Error(`${action} needs a path or file_id.`); return undefined; }
    let parent: DriveFolder; try { parent = walk(parts); } catch (error) { if (required) throw error; return undefined; }
    const named = folderFiles(userId, parent.id, name);
    if (named.length > 1) throw new Error(`Several files are named "${name}" there; use file_id: ${named.slice(0, 20).map(item => `${item.id} (${item.createdAt})`).join(", ")}.`);
    if (!named.length && required) throw new DriveError("not_found", `No file "${parts.concat(name).join("/")}" in this folder.`, 404);
    return named[0];
  };
  const described = async (id: string) => { const { metadata } = await readUpload(id, userId); return { ...summary(metadata), path: join((db.prepare("SELECT folder_id AS id FROM drive_files WHERE upload_id = ?").get(id) as { id: string }).id, metadata.name) }; };

  if (action === "list" || action === "search") {
    const where = folder(raw.path), limit = Math.max(1, Math.min(100, Math.floor(Number(raw.limit)) || 50)), offset = Math.max(0, Math.floor(Number(raw.offset)) || 0);
    const query = action === "search" ? String(raw.query || "").trim().slice(0, 200) : "";
    if (action === "search" && !query) throw new Error("search needs a query.");
    const found = searchDrive(userId, { folderId: where.id, query, offset, limit, sort: "name_asc" });
    return { result: { folder: root.name, path: pathOf(where.id), access: scope.access, folders: found.folders.map(item => ({ id: item.id, name: item.name, path: join(item.parentId, item.name) })), files: found.files.map(item => ({ ...summary(item), path: join(item.folderId, item.name) })), total: found.total, truncated: offset + found.files.length < found.total } };
  }
  if (action === "read") return loadStoredFile(file()!.id, userId, settings, model, signal);

  const creates = action === "write" || action === "save_url", maximum = creates ? maxFiles(limits) : maxChanges(limits), used = (creates ? limits.writesUsed : limits.changesUsed) || 0;
  if (used >= maximum) throw new Error(creates ? `This conversation has reached its ${maximum}-file storage write limit.` : `This conversation has reached its limit of ${maximum} changes to stored files.`);
  const remaining = maximum - used - 1;

  if (action === "write") {
    const kind = raw.kind === "markdown" ? "markdown" as const : "text" as const, content = String(raw.content ?? "");
    const parts = segments(raw.path ?? raw.name), name = parts.pop();
    if (!name) throw new Error("write needs the path of the new file.");
    if (Buffer.byteLength(content, "utf8") > settings.textDownloadLimitMb * 1024 * 1024) throw new Error("The text file exceeds the configured text file limit.");
    const parent = walk(parts), stored = kind === "markdown" && !/\.md$/i.test(name) ? `${name.replace(/\.(?:md|txt)$/i, "")}.md` : name;
    if (folderFiles(userId, parent.id, stored).length) throw new Error(`"${join(parent.id, stored)}" already exists. Use edit to replace its content, or another name.`);
    const saved = await saveTextFile(name, kind, content, userId, { ...target!, folderId: parent.id });
    return { result: { file: await described(saved.id), created: true, remaining } };
  }
  if (action === "save_url") {
    const url = String(raw.url || "").trim(); if (!url) throw new Error("save_url requires a url.");
    const role = (db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role: string } | undefined)?.role, parent = folder(raw.path);
    const stored = await importUrlToStorage(url, userId, { name: typeof raw.name === "string" ? raw.name : undefined, limitBytes: Math.max(settings.imageDownloadLimitMb, settings.pdfSizeLimitMb, settings.textDownloadLimitMb) * 1024 * 1024, allowPrivateNetwork: role === "admin" || role === "superadmin", signal, folder: { ...target!, folderId: parent.id } });
    const image = stored.metadata.mimeType.startsWith("image/");
    return { result: { file: await described(stored.metadata.id), sourceUrl: stored.sourceUrl, created: true, image, markdown: stored.markdown, visibility: "owner-only", remaining }, content: [{ type: "text", text: `Saved ${stored.sourceUrl} as ${stored.metadata.name}. Use this exact Markdown in the user-facing answer to ${image ? "display the image" : "link the file"}: ${stored.markdown}` }] };
  }
  if (action === "edit") {
    if (typeof raw.content !== "string") throw new Error("edit needs the complete new content.");
    if (Buffer.byteLength(raw.content, "utf8") > settings.textDownloadLimitMb * 1024 * 1024) throw new Error("The text file exceeds the configured text file limit.");
    const item = file()!; await replaceStoredTextFile(item.id, userId, raw.content);
    return { result: { file: await described(item.id), edited: true, remaining } };
  }
  if (action === "create_folder") {
    const parts = segments(raw.path ?? raw.name), name = parts.pop();
    if (!name) throw new Error("create_folder needs the path of the new folder.");
    const made = createFolder(userId, walk(parts).id, name);
    return { result: { folder: { id: made.id, name: made.name, path: pathOf(made.id) }, created: true, remaining } };
  }
  // rename, move and delete take a file or a subfolder; a file wins when both have the name.
  const item = raw.folder_id ? undefined : file(Boolean(raw.file_id)), sub = item ? undefined : folder(raw.path);
  if (sub?.id === root.id) throw new DriveError("outside", "The folder this session was given cannot itself be renamed, moved or deleted.", 403);
  if (action === "rename") {
    const name = String(raw.name || "").trim(); if (!name) throw new Error("rename needs the new name.");
    if (sub) { const renamed = renameFolder(userId, sub.id, name); return { result: { folder: { id: renamed.id, name: renamed.name, path: pathOf(renamed.id) }, renamed: true, remaining } }; }
    await renameStoredFile(item!.id, userId, name);
    return { result: { file: await described(item!.id), renamed: true, remaining } };
  }
  if (action === "move") {
    if (raw.destination === undefined) throw new Error("move needs a destination folder.");
    moveItems(userId, { ...(sub ? { folderIds: [sub.id] } : { fileIds: [item!.id] }), target: walk(segments(raw.destination)).id, within: root.id });
    return { result: { ...(sub ? { folder: { id: sub.id, name: sub.name, path: pathOf(sub.id) } } : { file: await described(item!.id) }), moved: true, remaining } };
  }
  const deleted = await deleteDriveItems(userId, sub ? { folderIds: [sub.id] } : { fileIds: [item!.id] });
  return { result: { deleted: sub ? sub.name : item!.name, filesInTrash: deleted.files, restorable: true, remaining } };
}
