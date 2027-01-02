import { db } from "./database.ts";

/**
 * Finds text in chats; used by the history search, the chat manager and the model's search_past_chats. The comparison
 * runs inside SQLite, a few chats at a time, and the server answers others in between. Words of one or two Korean
 * syllables must be found, which a trigram index cannot do, so there is none.
 */
const CHATS_PER_STEP = 20;
const asciiLower = (value: string) => value.replace(/[A-Z]+/g, part => part.toLowerCase());

/** SQLite's lower() only knows ASCII, so other letters with case (É, Ж) are also looked for in their other forms. */
export function searchForms(query: string) {
  const lower = query.toLowerCase(), upper = query.toUpperCase();
  return [...new Set([lower, asciiLower(query), asciiLower(upper), asciiLower(upper.slice(0, 1) + lower.slice(1))])];
}
/** A condition that is true when `expression` holds one of the forms, which are bound in order. */
export const holdsForm = (expression: string, forms: readonly string[]) => `(${forms.map(() => `instr(lower(${expression}), ?) > 0`).join(" OR ")})`;

/** The chats, in the order given, whose title or messages hold the query. Reading stops when the caller stops. */
export async function* chatsHolding<Chat extends { id: string; title: string }>(chats: readonly Chat[], query: string, signal?: AbortSignal): AsyncGenerator<Chat> {
  const forms = searchForms(query);
  const search = db.prepare(`SELECT value AS id FROM json_each(?) WHERE EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = value AND ${holdsForm("m.content", forms)})`);
  for (let start = 0; start < chats.length; start += CHATS_PER_STEP) {
    signal?.throwIfAborted();
    const step = chats.slice(start, start + CHATS_PER_STEP), titled = new Set(step.filter(chat => forms.some(form => asciiLower(chat.title).includes(form))).map(chat => chat.id));
    const found = new Set((search.all(JSON.stringify(step.filter(chat => !titled.has(chat.id)).map(chat => chat.id)), ...forms) as Array<{ id: string }>).map(row => row.id));
    for (const chat of step) if (titled.has(chat.id) || found.has(chat.id)) yield chat;
    await new Promise(resolve => setImmediate(resolve));
  }
}

/** The part of a text around the first place the query occurs. */
export function excerptAround(text: string, query: string, before = 60, length = 240) {
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  const start = Math.max(0, at - before);
  return { start, text: text.slice(start, start + length) };
}
