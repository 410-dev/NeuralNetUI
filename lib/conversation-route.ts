import { chatReplying } from "./chat-runtime";
import { ChatConflictError, replyingChat, writeConversation } from "./conversations";
import { scheduledRunIn } from "./schedules/runtime";
import type { Conversation } from "./types";

/**
 * A page's save of a whole chat, for both routes that take one. The page sends the revision it loaded: without the
 * latest one it would delete what another tab, device or task has written since, and while a reply runs the two would
 * overwrite each other. A chat that does not exist yet is created.
 */
export async function saveFromPage(input: Conversation, userId: string) {
  if (typeof input?.id === "string" && (chatReplying(input.id) || scheduledRunIn(input.id))) throw replyingChat();
  return writeConversation(input, userId, undefined, { revision: Number.isSafeInteger(input?.revision) ? input.revision : undefined });
}

/** `code` tells the page whether to load the chat again ("stale") or to wait for the reply ("replying"). */
export function conversationError(error: unknown, fallback: string, otherwise = 400) {
  const status = typeof (error as { status?: unknown })?.status === "number" ? (error as { status: number }).status : otherwise;
  return Response.json({ error: error instanceof Error ? error.message : fallback, ...(error instanceof ChatConflictError ? { code: error.code } : {}) }, { status });
}
