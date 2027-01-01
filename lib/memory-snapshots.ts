import { db } from "./database.ts";

/**
 * After the person corrected a memory, or one was removed, no chat may go on sending the old one, so the lists the chats were told are
 * dropped (see memorySnapshot in lib/personal-store.ts). "agent" covers the agent's chat and its subagents.
 */
export function forgetMemorySnapshots(userId: string, store: "chat" | "agent") {
  db.prepare(`UPDATE conversation_personal SET memory = NULL WHERE memory IS NOT NULL AND conversation_id IN (SELECT id FROM conversations WHERE user_id = ?) AND conversation_id ${store === "agent" ? "IN" : "NOT IN"} (SELECT conversation_id FROM agent_conversations)`).run(userId);
}
