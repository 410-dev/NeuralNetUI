import { readApiResponse } from "./client-response.ts";
import type { DriveListing } from "./types.ts";

/** Browser-side calls of the drive, with errors in the person's language. */
export type FolderNode = { id: string; parentId: string | null; name: string };

const TEXT: Record<string, [string, string]> = {
  not_found: ["항목을 찾을 수 없습니다. 이미 옮겼거나 삭제했을 수 있습니다.", "The item was not found. It may have been moved or deleted."],
  name_invalid: ["폴더 이름은 1~120자이고 / 와 \\ 를 쓸 수 없습니다.", "A folder name needs 1 to 120 characters, without / or \\."],
  name_taken: ["같은 이름의 폴더가 이미 있습니다.", "A folder with this name is already there."],
  cycle: ["폴더를 자기 자신이나 그 안으로 옮길 수 없습니다.", "A folder cannot be moved into itself."],
  too_deep: ["폴더는 32단계까지 만들 수 있습니다.", "Folders can be nested 32 levels deep."],
  too_many: ["한 번에 처리할 수 있는 개수를 넘었습니다.", "That is more than can be handled at once."],
  in_use: ["저장된 채팅에서 쓰는 파일이 있어 삭제하지 않았습니다. 저장소 관리에서 어떤 채팅인지 볼 수 있습니다.", "Nothing was deleted: some files are used in saved chats. The storage manager shows which ones."],
};

/** `code` says why the server refused, for a screen that acts on it. */
export class DriveRequestError extends Error {
  readonly code: string;
  constructor(message: string, code: string) { super(message); this.code = code; }
}

export async function driveRequest<T>(ko: boolean, url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch(url, { cache: "no-store", method: init?.method, signal: init?.signal, ...(init?.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }) });
  if (!response.ok) {
    const code = String((await response.clone().json().catch(() => ({})))?.code), text = TEXT[code];
    if (text) throw new DriveRequestError(text[ko ? 0 : 1], code);
  }
  return readApiResponse<T>(response, ko ? "ko" : "en");
}
export const loadFolders = (ko: boolean, signal?: AbortSignal) => driveRequest<{ folders: FolderNode[] }>(ko, "/api/drive/folders", { signal }).then(body => body.folders);

/** A folder with at least `count` of its files (the server sends up to 200 at a time), so a refresh shows as much as before. */
export async function loadListing(ko: boolean, url: (offset: number) => string, count: number, signal?: AbortSignal): Promise<DriveListing> {
  const listing = await driveRequest<DriveListing>(ko, url(0), { signal });
  while (listing.files.length < Math.min(count, listing.total)) {
    const next = await driveRequest<DriveListing>(ko, url(listing.files.length), { signal });
    const fresh = next.files.filter(file => !listing.files.some(item => item.id === file.id));
    if (!fresh.length) break;
    listing.files.push(...fresh);
  }
  return listing;
}

async function retried<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); } catch (error) { if (attempt >= 2) throw error; await new Promise(resolve => window.setTimeout(resolve, 350 * (attempt + 1))); }
  }
}

type UploadSession = { id: string; totalChunks: number; chunkSize: number };
const sessionUrl = (id: string) => `/api/storage/uploads/${encodeURIComponent(id)}`;

/** Opens an upload and sends the file's parts (8 MB each, small enough for a proxy). `onSent` gets the bytes sent since its last call. */
async function sendParts(ko: boolean, file: File, purpose: { folderId: string | null } | { purpose: "backup" }, onSent: (bytes: number) => void) {
  const session = await driveRequest<UploadSession>(ko, "/api/storage/uploads", { method: "POST", body: { name: file.name, size: file.size, ...purpose } });
  const base = sessionUrl(session.id);
  try {
    for (let index = 0; index < session.totalChunks; index++) {
      const chunk = file.slice(index * session.chunkSize, Math.min(file.size, (index + 1) * session.chunkSize));
      await retried(async () => readApiResponse(await fetch(`${base}/chunks/${index}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: chunk }), ko ? "ko" : "en"));
      onSent(chunk.size);
    }
  } catch (error) { cancelUpload(session.id); throw error; }
  return session.id;
}
export function cancelUpload(id: string) { void fetch(sessionUrl(id), { method: "DELETE" }).catch(() => undefined); }

async function uploadToFolder(ko: boolean, file: File, folderId: string | null, onSent: (bytes: number) => void) {
  const id = await sendParts(ko, file, { folderId }, onSent);
  try { await retried(async () => readApiResponse(await fetch(`${sessionUrl(id)}/complete`, { method: "POST" }), ko ? "ko" : "en")); }
  catch (error) { cancelUpload(id); throw error; }
}
/** Sends a backup image; the returned session is what POST /api/backup restores. */
export const uploadBackupImage = (ko: boolean, file: File, onSent: (bytes: number) => void) => sendParts(ko, file, { purpose: "backup" }, onSent);

export type UploadProgress = { name: string; index: number; count: number; percent: number };
/** Uploads files one after another, as every storage screen does; one that fails does not stop the rest. Returns the text to show. */
export async function uploadFiles(ko: boolean, files: File[], folderId: string | null, onProgress: (progress: UploadProgress) => void) {
  const total = files.reduce((sum, file) => sum + file.size, 0) || 1, failures: string[] = []; let sent = 0;
  for (const [at, file] of files.entries()) {
    const show = () => onProgress({ name: file.name, index: at + 1, count: files.length, percent: Math.min(100, sent / total * 100) }), before = sent;
    show();
    try { await uploadToFolder(ko, file, folderId, bytes => { sent += bytes; show(); }); }
    catch (error) { failures.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
    // A file that failed counts as done too, so the bar still reaches the end.
    sent = before + file.size; show();
  }
  const saved = files.length - failures.length;
  return { failed: failures.length, notice: failures.length ? (ko ? `${saved}개 저장, ${failures.length}개 실패 · ${failures.join(" · ")}` : `${saved} saved, ${failures.length} failed · ${failures.join(" · ")}`) : (ko ? `${saved}개 파일을 올렸습니다.` : `Uploaded ${saved} file(s).`) };
}

/**
 * The one rule for deleting files: those still used in saved chats are left out of a batch and named afterwards, and a
 * single one opens its chats instead (`inUse` of one, nothing to delete).
 */
export function splitInUse<T extends { referenceCount: number }>(files: T[]) { return { free: files.filter(file => file.referenceCount === 0), inUse: files.filter(file => file.referenceCount > 0) }; }
/** What the confirmation says about getting the files back: the trash is named only to people who can open it. */
export function deletionDetail(ko: boolean, showTrash: boolean, folders = false) {
  if (!showTrash) return `${folders ? (ko ? "폴더 안의 파일도 모두 삭제됩니다. " : "Every file inside is deleted too. ") : ""}${ko ? "삭제한 뒤에는 직접 되돌릴 수 없습니다." : "You cannot undo this yourself."}`;
  return folders ? (ko ? "폴더 안의 파일도 모두 휴지통으로 갑니다. 나중에 복원한 파일은 드라이브 맨 위에 나타납니다." : "Every file inside goes to the trash too. Files restored later appear at the top of the drive.")
    : (ko ? "파일은 휴지통에 보관 기간 동안 남습니다." : "Files stay in the trash until its retention ends.");
}
export const skippedText = (ko: boolean, count: number) => count ? (ko ? ` 채팅에서 사용 중인 ${count}개 파일은 건너뛰었습니다.` : ` Skipped ${count} file(s) still used in chats.`) : "";
