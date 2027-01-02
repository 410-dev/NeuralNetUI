import { randomBytes } from "node:crypto";
import { mergeUserPreference, readUserPreferences } from "./auth";
import { db } from "./database";
import { addAgentItem, getAgentItem, listAgentItems, removeAgentItem, updateAgentItem } from "./agent/store";
import { forgetMemorySnapshots } from "./memory-snapshots";
import { DEFAULT_PERSONAL_SWITCHES, MAX_MEMORY_LENGTH, normalizePersonalization, normalizePersonalSwitches, type MemoryEntry, type PersonalizationSettings, type PersonalSwitches } from "./personalization";
import { MAX_PROMPT_RECORDS, readPromptRecords, type PromptRecord } from "./system-prompt";

/** Where personalization is kept: settings in the account's preferences, memories in tables, and each chat's own part. */

const fail = (message: string, status: number) => Object.assign(new Error(message), { status });
const now = () => new Date().toISOString();

export const readPersonalization = (userId: string): PersonalizationSettings => normalizePersonalization(readUserPreferences(userId).personalization);
export function savePersonalization(userId: string, patch: unknown) {
  const settings = normalizePersonalization(patch, readPersonalization(userId));
  mergeUserPreference(userId, "personalization", settings);
  return settings;
}

/** The switches a new chat starts with: the ones chosen last. */
export const lastPersonalSwitches = (userId: string): PersonalSwitches => normalizePersonalSwitches(readUserPreferences(userId).personalSwitches);
export function saveLastPersonalSwitches(userId: string, value: unknown) {
  const switches = normalizePersonalSwitches(value, lastPersonalSwitches(userId));
  mergeUserPreference(userId, "personalSwitches", switches);
  return switches;
}

// ---- memories

/** "chat" belongs to ordinary chats. "agent" is the memories on the agent's workboard, shared by its chat and subagents. */
export type MemoryStore = "chat" | "agent";
const MAX_MEMORIES = 500;
/** Workboard notes were always allowed to be long; a memory written here is not. */
const MAX_AGENT_MEMORY_LENGTH = 20_000;

function memoryText(value: unknown, store: MemoryStore) {
  const limit = store === "agent" ? MAX_AGENT_MEMORY_LENGTH : MAX_MEMORY_LENGTH;
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) throw fail("The memory is empty.", 400);
  if (text.length > limit) throw fail(`A memory is limited to ${limit} characters.`, 400);
  return text;
}

/** A workboard memory has a title and notes; here they are one text, its first line the title. */
function agentParts(text: string) {
  const at = text.indexOf("\n"), first = at < 0 ? text : text.slice(0, at), rest = at < 0 ? "" : text.slice(at + 1).trim();
  return first.length <= 300 ? { title: first.trim(), body: rest } : { title: `${first.slice(0, 297)}…`, body: text };
}
const agentEntry = (item: { id: string; title: string; body?: string; updatedAt: string }): MemoryEntry => ({ id: item.id, text: item.body && item.title.endsWith("…") && item.body.startsWith(item.title.slice(0, -1)) ? item.body : [item.title, item.body].filter(Boolean).join("\n"), updatedAt: item.updatedAt });

export function listMemories(userId: string, store: MemoryStore): MemoryEntry[] {
  if (store === "agent") return listAgentItems(userId, "memory").map(agentEntry);
  return (db.prepare("SELECT id, content, updated_at FROM user_memories WHERE user_id = ? ORDER BY updated_at DESC, id").all(userId) as Array<{ id: string; content: string; updated_at: string }>).map(row => ({ id: row.id, text: row.content, updatedAt: row.updated_at }));
}

export function addMemory(userId: string, store: MemoryStore, value: unknown): MemoryEntry {
  const text = memoryText(value, store);
  if (store === "agent") return agentEntry(addAgentItem(userId, { kind: "memory", ...agentParts(text) }));
  const same = listMemories(userId, "chat").find(entry => entry.text === text);
  if (same) return same;
  if ((db.prepare("SELECT COUNT(*) AS n FROM user_memories WHERE user_id = ?").get(userId) as { n: number }).n >= MAX_MEMORIES) throw fail(`The memory is full (${MAX_MEMORIES}). Remove or combine some first.`, 409);
  const id = randomBytes(4).toString("hex"), stamp = now();
  db.prepare("INSERT INTO user_memories(id, user_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, userId, text, stamp, stamp);
  return { id, text, updatedAt: stamp };
}

export function updateMemory(userId: string, store: MemoryStore, id: string, value: unknown): MemoryEntry {
  const text = memoryText(value, store);
  if (store === "agent") {
    if (getAgentItem(userId, id)?.kind !== "memory") throw fail("Memory not found.", 404);
    const entry = agentEntry(updateAgentItem(userId, id, agentParts(text)));
    forgetMemorySnapshots(userId, store);
    return entry;
  }
  const stamp = now();
  if (!db.prepare("UPDATE user_memories SET content = ?, updated_at = ? WHERE id = ? AND user_id = ?").run(text, stamp, id, userId).changes) throw fail("Memory not found.", 404);
  forgetMemorySnapshots(userId, store);
  return { id, text, updatedAt: stamp };
}

export function removeMemory(userId: string, store: MemoryStore, id: string) {
  if (store === "agent") return getAgentItem(userId, id)?.kind === "memory" && removeAgentItem(userId, id);
  const removed = db.prepare("DELETE FROM user_memories WHERE id = ? AND user_id = ?").run(id, userId).changes > 0;
  if (removed) forgetMemorySnapshots(userId, store);
  return removed;
}

export function clearMemories(userId: string, store: MemoryStore) {
  const count = store === "agent" ? db.prepare("DELETE FROM agent_items WHERE user_id = ? AND kind = 'memory'").run(userId).changes : db.prepare("DELETE FROM user_memories WHERE user_id = ?").run(userId).changes;
  forgetMemorySnapshots(userId, store);
  return count;
}

// ---- what one chat keeps

type PersonalRow = { switches: string | null; prompts: string | null; memory: string | null };
const parsed = (value: string | null | undefined): unknown => { try { return value ? JSON.parse(value) : undefined; } catch { return undefined; } };
const rowOf = (conversationId: string) => db.prepare("SELECT switches, prompts, memory FROM conversation_personal WHERE conversation_id = ?").get(conversationId) as PersonalRow | undefined;

function keep(userId: string, conversationId: string, column: keyof PersonalRow, value: unknown) {
  if (!db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, userId)) return false;
  db.prepare(`INSERT INTO conversation_personal(conversation_id, ${column}) VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET ${column} = excluded.${column}`).run(conversationId, value === undefined ? null : JSON.stringify(value));
  return true;
}

/** Rows of chats that are gone (deleted with their account, for instance); part of the hourly maintenance. */
export const removeOrphanedPersonal = () => db.prepare("DELETE FROM conversation_personal WHERE conversation_id NOT IN (SELECT id FROM conversations)").run().changes;

export const ownsConversation = (userId: string, conversationId: string) => Boolean(db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(conversationId, userId));

/** A chat's own switches; one that never had any follows the account's last choice. */
export function chatSwitches(userId: string, conversationId?: string): PersonalSwitches {
  const stored = conversationId ? parsed(rowOf(conversationId)?.switches) : undefined;
  return stored ? normalizePersonalSwitches(stored, DEFAULT_PERSONAL_SWITCHES) : lastPersonalSwitches(userId);
}
export const setChatSwitches = (userId: string, conversationId: string, value: unknown) => keep(userId, conversationId, "switches", normalizePersonalSwitches(value, chatSwitches(userId, conversationId)));

export const chatPromptRecords = (conversationId: string): PromptRecord[] => readPromptRecords(parsed(rowOf(conversationId)?.prompts));

/** Binds a prompt to the chat in place of the one it had for the same model and preset. The one used last is at the end. */
export function keepPromptRecord(userId: string, conversationId: string, record: PromptRecord) {
  const others = chatPromptRecords(conversationId).filter(item => item.modelId !== record.modelId || (item.presetId || "") !== (record.presetId || ""));
  return keep(userId, conversationId, "prompts", [...others, record].slice(-MAX_PROMPT_RECORDS));
}
export function removePromptRecord(userId: string, conversationId: string, modelId: string, presetId?: string) {
  return keep(userId, conversationId, "prompts", chatPromptRecords(conversationId).filter(item => item.modelId !== modelId || (item.presetId || "") !== (presetId || "")));
}

/** A copy of a chat starts with the prompts and switches of its source. */
export function copyChatPersonal(userId: string, from: string, to: string) {
  const source = rowOf(from);
  if (!source) return;
  if (source.switches) keep(userId, to, "switches", parsed(source.switches));
  if (source.prompts) keep(userId, to, "prompts", parsed(source.prompts));
}

/**
 * The memories as this chat was told them. They are part of the system prompt, and a changed prompt makes the provider
 * read the whole chat again, so a chat keeps its list while its prompt cache is warm.
 */
export const memorySnapshot = (conversationId: string): string | undefined => { const value = parsed(rowOf(conversationId)?.memory); return typeof value === "string" ? value : undefined; };
export const keepMemorySnapshot = (userId: string, conversationId: string, list: string) => keep(userId, conversationId, "memory", list);

// ---- backup images

type Rows = Array<Record<string, unknown>>;
/** A prompt the account may not read stays out of an image it can take along. */
export const personalBackupRows = (userId: string) => ({
  user_memories: db.prepare("SELECT id, user_id, content, created_at, updated_at FROM user_memories WHERE user_id = ?").all(userId) as Rows,
  conversation_personal: (db.prepare("SELECT p.conversation_id, p.switches, p.prompts FROM conversation_personal p JOIN conversations c ON c.id = p.conversation_id WHERE c.user_id = ?").all(userId) as Rows)
    .map(row => ({ ...row, prompts: row.prompts ? JSON.stringify(readPromptRecords(parsed(String(row.prompts))).filter(item => !item.hidden)) : null })),
});

export function restorePersonalRows(userId: string, rows: { user_memories: Rows; conversation_personal: Rows }, mode: "merge" | "replace", ownConversations: Set<unknown>) {
  if (mode === "replace") db.prepare("DELETE FROM user_memories WHERE user_id = ?").run(userId);
  const stamp = now();
  for (const row of rows.user_memories) if (typeof row.id === "string" && typeof row.content === "string" && row.content.trim())
    db.prepare("INSERT INTO user_memories(id, user_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(user_id, id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at")
      .run(row.id.slice(0, 64), userId, row.content.slice(0, MAX_MEMORY_LENGTH), String(row.created_at || stamp), String(row.updated_at || stamp));
  const forget = db.prepare("DELETE FROM conversation_personal WHERE conversation_id = ?"), insert = db.prepare("INSERT OR REPLACE INTO conversation_personal(conversation_id, switches, prompts) VALUES (?, ?, ?)");
  for (const id of ownConversations) forget.run(id);
  for (const row of rows.conversation_personal) if (ownConversations.has(row.conversation_id)) {
    const switches = parsed(row.switches ? String(row.switches) : null), prompts = readPromptRecords(parsed(row.prompts ? String(row.prompts) : null));
    if (switches || prompts.length) insert.run(row.conversation_id, switches ? JSON.stringify(normalizePersonalSwitches(switches)) : null, prompts.length ? JSON.stringify(prompts) : null);
  }
}
