import { db } from "./database.ts";

const bytes = (sql: string, ...args: unknown[]) => (db.prepare(sql).get(...args) as { bytes: number }).bytes;
const CHATS = "SELECT COALESCE(SUM(s.bytes), 0) AS bytes FROM conversations c JOIN conversation_sizes s ON s.conversation_id = c.id WHERE c.user_id = ?";
/** Bytes an account's own chats take: not the deleted ones, nor the agent's work, which the person cannot see or delete (it is cleared by age). */
export const chatBytes = (userId: string) => bytes(`${CHATS} AND c.deleted_at IS NULL AND c.id NOT IN (SELECT conversation_id FROM agent_conversations WHERE kind = 'sub')`, userId);
export const deletedChatBytes = (userId: string) => bytes(`${CHATS} AND c.deleted_at IS NOT NULL`, userId);
/** Whether chats count toward the storage quota (Settings > Policies; on unless switched off). */
export const chatsCount = () => (db.prepare("SELECT json_extract(value, '$.policies.chatsCountTowardStorage') AS counted FROM app_config WHERE id = 1").get() as { counted: number | null } | undefined)?.counted !== 0;
export const countedChatBytes = (userId: string) => chatsCount() ? chatBytes(userId) : 0;
/** Deleted chats count toward the trash quota when chats count at all. */
export const countedDeletedChatBytes = (userId: string) => chatsCount() ? deletedChatBytes(userId) : 0;
export const fileBytes = (userId: string) => bytes("SELECT COALESCE(SUM(size), 0) AS bytes FROM uploads WHERE user_id = ? AND deleted_at IS NULL", userId);
export const trashedFileBytes = (userId: string) => bytes("SELECT COALESCE(SUM(size), 0) AS bytes FROM uploads WHERE user_id = ? AND deleted_at IS NOT NULL", userId);
/** What the quota is compared with. */
export const usedStorageBytes = (userId: string) => fileBytes(userId) + countedChatBytes(userId);
export const usedTrashBytes = (userId: string) => trashedFileBytes(userId) + countedDeletedChatBytes(userId);
/** Files announced but not finished. Backup images on their way to a restore are not files of the account. */
const pendingBytes = (userId: string, exceptSession?: string) => bytes("SELECT COALESCE(SUM(size), 0) AS bytes FROM storage_upload_sessions WHERE user_id = ? AND completed_upload_id IS NULL AND purpose = 'file' AND id IS NOT ?", userId, exceptSession ?? null);

function quotas(userId: string) {
  const row = db.prepare("SELECT storage_quota_bytes AS storage, trash_quota_bytes AS trash FROM users WHERE id = ?").get(userId) as { storage: number; trash: number } | undefined;
  if (!row) throw new Error("Storage owner not found.");
  return row;
}
export const storageQuotaBytes = (userId: string) => quotas(userId).storage;
export const trashQuotaBytes = (userId: string) => quotas(userId).trash;

/**
 * The storage quota, for everything that adds a file: active files, chats when they count, and uploads on their way.
 * Call it inside the transaction that adds the bytes. `exceptSession`: the upload that is being finished; `replacing`:
 * bytes the new content takes the place of. Content that does not grow always fits, so a full account can still edit
 * files down and delete.
 */
export function assertRoom(userId: string, extraBytes: number, { exceptSession, replacing = 0 }: { exceptSession?: string; replacing?: number } = {}) {
  const quota = storageQuotaBytes(userId), after = usedStorageBytes(userId) + pendingBytes(userId, exceptSession) - replacing + extraBytes;
  if (extraBytes > replacing && after > quota) throw new Error(`Storage quota exceeded: this needs more than the remaining storage (${after} / ${quota} bytes).`);
}

/** Bytes the account can still add, by the same count. */
export const remainingStorageBytes = (userId: string) => Math.max(0, storageQuotaBytes(userId) - usedStorageBytes(userId) - pendingBytes(userId));

/** Chats cannot grow without end when they count: a full account frees space first. */
export function assertRoomForChat(userId: string) {
  if (!chatsCount()) return;
  const quota = (db.prepare("SELECT storage_quota_bytes AS quota FROM users WHERE id = ?").get(userId) as { quota: number } | undefined)?.quota;
  if (quota !== undefined && usedStorageBytes(userId) >= quota) throw Object.assign(new Error("저장소가 가득 차서 채팅을 이어 갈 수 없습니다. 파일이나 오래된 채팅을 지운 뒤 다시 시도해 주세요."), { status: 507 });
}
