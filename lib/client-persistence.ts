import type { Conversation } from "./types";

/** A save the server refused; `code` is "stale" (the chat was changed elsewhere) or "replying" (a reply runs in it). */
export class ConversationSaveError extends Error {
  readonly status: number; readonly code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.name = "ConversationSaveError"; this.status = status; this.code = code; }
}

/** Saves the whole chat with the revision this page loaded, so that the server can refuse an old copy. */
export async function saveConversationRequest(next: Conversation, create: boolean, request: typeof fetch = fetch): Promise<Conversation> {
  const response = await request(create ? "/api/conversations" : `/api/conversations/${next.id}`, {
    method: create ? "POST" : "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new ConversationSaveError(body.error || `Unable to save conversation (${response.status}).`, response.status, body.code);
  if (body.id !== next.id || !Array.isArray(body.branches)) throw new Error("Invalid conversation save response.");
  return body as Conversation;
}

/** The change saved on top of `chat`, the copy on screen (null: a new chat). `rebased` is the newer copy it had to be put on. */
export type SavedChange<Made> = { made: Made; saved: Conversation; rebased?: Conversation };

/**
 * Saves a change to a chat. When another tab, device or task has changed the chat since, it is loaded again and the
 * same change is made once more on top of that; `make` gives undefined when the change no longer fits. `onMade` shows
 * each attempt. What the chat is like now goes along with a refusal as `current`.
 */
export async function saveChange<Made extends { chat: Conversation }>(chat: Conversation | null, make: (chat: Conversation | null) => Made | undefined, tools: {
  load: (id: string) => Promise<Conversation>; gone: string; onMade?: (made: Made) => void; request?: typeof fetch;
}): Promise<SavedChange<Made>> {
  let base = chat, rebased: Conversation | undefined;
  try {
    for (;;) {
      const made = make(base); if (!made) throw new ConversationSaveError(tools.gone, 409, "gone");
      tools.onMade?.(made);
      try { return { made, saved: await saveConversationRequest(made.chat, made.chat.revision === undefined, tools.request), rebased }; }
      catch (error) {
        if (rebased || !(error instanceof ConversationSaveError) || error.code !== "stale") throw error;
        base = rebased = await tools.load(made.chat.id);
      }
    }
  } catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), { current: rebased ?? chat }); }
}
