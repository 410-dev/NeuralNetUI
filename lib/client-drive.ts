import { readApiResponse } from "./client-response";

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

export async function driveRequest<T>(ko: boolean, url: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  const response = await fetch(url, { cache: "no-store", method: init?.method, signal: init?.signal, ...(init?.body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }) });
  if (!response.ok) {
    const text = TEXT[String((await response.clone().json().catch(() => ({})))?.code)];
    if (text) throw new Error(text[ko ? 0 : 1]);
  }
  return readApiResponse<T>(response, ko ? "ko" : "en");
}
export const loadFolders = (ko: boolean, signal?: AbortSignal) => driveRequest<{ folders: FolderNode[] }>(ko, "/api/drive/folders", { signal }).then(body => body.folders);

async function retried<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); } catch (error) { if (attempt >= 2) throw error; await new Promise(resolve => window.setTimeout(resolve, 350 * (attempt + 1))); }
  }
}

/** Sends one file in the storage's 8 MB chunks. `onSent` gets the bytes sent since its last call. */
export async function uploadToFolder(ko: boolean, file: File, folderId: string | null, onSent: (bytes: number) => void) {
  const session = await driveRequest<{ id: string; totalChunks: number; chunkSize: number }>(ko, "/api/storage/uploads", { method: "POST", body: { name: file.name, size: file.size, folderId } });
  const base = `/api/storage/uploads/${encodeURIComponent(session.id)}`;
  try {
    for (let index = 0; index < session.totalChunks; index++) {
      const chunk = file.slice(index * session.chunkSize, Math.min(file.size, (index + 1) * session.chunkSize));
      await retried(async () => readApiResponse(await fetch(`${base}/chunks/${index}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: chunk }), ko ? "ko" : "en"));
      onSent(chunk.size);
    }
    await retried(async () => readApiResponse(await fetch(`${base}/complete`, { method: "POST" }), ko ? "ko" : "en"));
  } catch (error) { void fetch(base, { method: "DELETE" }).catch(() => undefined); throw error; }
}
