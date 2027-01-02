/**
 * What generated forms and HTML artifacts keep in this browser. A small index remembers when each entry was last
 * written and which chat it belongs to, so entries can go with their chat, at sign-out, by age, or to make room.
 */
const FORM = "nnui-a2ui:", ARTIFACT = "nnui-artifact:", INDEX = "nnui-stored-index";
const FORM_DAYS = 14;

type Entry = { at: number; chat?: string };
type Index = Record<string, Entry>;

export const formKey = (conversationId: string, surfaceId: string) => `${FORM}${conversationId}:${surfaceId}`;
export const artifactKey = (accountId: string, artifactId: string) => `${ARTIFACT}${accountId}:${artifactId}`;

function readIndex(): Index {
  try { const value = JSON.parse(localStorage.getItem(INDEX) || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value as Index : {}; } catch { return {}; }
}
function writeIndex(index: Index) { try { localStorage.setItem(INDEX, JSON.stringify(index)); } catch { /* full: the entries themselves are what matters */ } }
function keysOf(prefixes: string[]) {
  const keys: string[] = [];
  try { for (let at = 0; at < localStorage.length; at++) { const key = localStorage.key(at); if (key && prefixes.some(prefix => key.startsWith(prefix))) keys.push(key); } } catch { /* storage may be denied */ }
  return keys;
}
function drop(keys: string[]) {
  if (!keys.length) return;
  const index = readIndex();
  for (const key of keys) { delete index[key]; try { localStorage.removeItem(key); } catch { /* storage may be denied */ } }
  writeIndex(index);
}

export function readStored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }
export function dropStored(key: string) { if (readStored(key) !== null) drop([key]); }

/** Saves one entry. When the browser's space is full, the entries unused for longest make room; false when even that fails. */
export function writeStored(key: string, value: string, chat?: string): boolean {
  for (;;) {
    try { localStorage.setItem(key, value); break; }
    catch {
      const index = readIndex();
      const oldest = keysOf([FORM, ARTIFACT]).filter(item => item !== key).sort((left, right) => (index[left]?.at ?? 0) - (index[right]?.at ?? 0))[0];
      if (!oldest) return false;
      drop([oldest]);
    }
  }
  const index = readIndex();
  index[key] = { at: Date.now(), ...(chat ?? index[key]?.chat ? { chat: chat ?? index[key].chat } : {}) };
  writeIndex(index);
  return true;
}

/** Forgets what belongs to these chats. */
export function forgetStoredChats(ids: string[]) {
  const index = readIndex(), gone = new Set(ids);
  drop(keysOf([FORM, ARTIFACT]).filter(key => gone.has(index[key]?.chat ?? "") || ids.some(id => key.startsWith(`${FORM}${id}:`))));
}
/** Forgets everything: for signing out, as the next person may be somebody else. */
export function forgetStoredData() { drop(keysOf([FORM, ARTIFACT])); }

/**
 * Forgets forms nobody touched for two weeks, and the forms an older version left without an index entry: those may
 * still hold what was typed into a password field.
 */
export function sweepStoredData(now = Date.now()) {
  const index = readIndex();
  drop(keysOf([FORM]).filter(key => !index[key] || now - index[key].at > FORM_DAYS * 86_400_000));
}
