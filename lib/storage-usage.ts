import { db } from "./database.ts";

/** Bytes an account's own chats take: not the deleted ones, nor the agent's work, which the person cannot see or delete (it is cleared by age). */
export const chatBytes = (userId: string) => (db.prepare("SELECT COALESCE(SUM(s.bytes), 0) AS bytes FROM conversations c JOIN conversation_sizes s ON s.conversation_id = c.id WHERE c.user_id = ? AND c.deleted_at IS NULL AND c.id NOT IN (SELECT conversation_id FROM agent_conversations WHERE kind = 'sub')").get(userId) as { bytes: number }).bytes;
export const deletedChatBytes = (userId: string) => (db.prepare("SELECT COALESCE(SUM(s.bytes), 0) AS bytes FROM conversations c JOIN conversation_sizes s ON s.conversation_id = c.id WHERE c.user_id = ? AND c.deleted_at IS NOT NULL").get(userId) as { bytes: number }).bytes;
/** Whether chats count toward the storage quota (Settings > Policies; on unless switched off). */
export const chatsCount = () => (db.prepare("SELECT json_extract(value, '$.policies.chatsCountTowardStorage') AS counted FROM app_config WHERE id = 1").get() as { counted: number | null } | undefined)?.counted !== 0;
export const countedChatBytes = (userId: string) => chatsCount() ? chatBytes(userId) : 0;
export const fileBytes = (userId: string) => (db.prepare("SELECT COALESCE(SUM(size), 0) AS bytes FROM uploads WHERE user_id = ? AND deleted_at IS NULL").get(userId) as { bytes: number }).bytes;
/** What the quota is compared with. */
export const usedStorageBytes = (userId: string) => fileBytes(userId) + countedChatBytes(userId);

/** Chats cannot grow without end when they count: a full account frees space first. */
export function assertRoomForChat(userId: string) {
  if (!chatsCount()) return;
  const quota = (db.prepare("SELECT storage_quota_bytes AS quota FROM users WHERE id = ?").get(userId) as { quota: number } | undefined)?.quota;
  if (quota !== undefined && usedStorageBytes(userId) >= quota) throw Object.assign(new Error("저장소가 가득 차서 채팅을 이어 갈 수 없습니다. 파일이나 오래된 채팅을 지운 뒤 다시 시도해 주세요."), { status: 507 });
}
