import { promises as fs } from "node:fs";
import { MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH, readSystemPromptOverrides } from "./system-prompt";
import path from "node:path";
import { z } from "zod";
import { isTextAttachmentType } from "./text-attachments";
import type { ChatBranch, Conversation, ConversationSummary, StoredAttachment, StoredMessage } from "./types";
import { completeStorageMigration, dataDir, db, storageMigrationCompleted } from "./database";
import { MESSAGE_COLUMNS, messageToRow, rowToMessage, type MessageRow } from "./message-fields";
import { chatsHolding, excerptAround, holdsForm, searchForms } from "./conversation-search";
import { assertRoomForChat, countedDeletedChatBytes, trashQuotaBytes } from "./storage-usage";
import { deleteUploadFiles, ensureLegacyUploadsMigrated, purgeDeletedUploads } from "./uploads";
import { discardChatJobs, hasChatDisposal } from "./chat-disposal";
import { disposeConversationTools } from "./tools";
import { requestLmfSessionSweep } from "./lmf-maintenance";

export const messageSchema = z.object({
  id: z.string().min(1),
  revisionGroupId: z.string().min(1).optional(),
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  reasoning: z.string().optional(),
  reasoningDurationSeconds: z.number().nonnegative().optional(),
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  reasoningTokens: z.number().int().nonnegative().optional(),
  totalTokens: z.number().int().nonnegative().optional(),
  completionDurationSeconds: z.number().nonnegative().optional(),
  contextTokens: z.number().int().nonnegative().optional(),
  toolDefinitionTokens: z.number().int().nonnegative().optional(),
  timeToFirstTokenSeconds: z.number().nonnegative().optional(),
  promptProcessingSeconds: z.number().nonnegative().optional(),
  totalDurationSeconds: z.number().nonnegative().optional(),
  modelName: z.string().max(200).optional(),
  finishReason: z.enum(["length", "content_filter"]).optional(),
  agentKind: z.enum(["notice", "context"]).optional(),
  contextPrefix: z.string().max(20_000).optional(),
  agentRunId: z.string().max(200).optional(),
  scheduledTask: z.object({ id: z.string().min(1).max(200), title: z.string().max(300), runId: z.string().max(200).optional(), mode: z.enum(["prompt", "wake"]).optional() }).optional(),
  contextCalibration: z.object({ real: z.number().nonnegative(), estimated: z.number().nonnegative(), counted: z.number().nonnegative() }).optional(),
  routedModel: z.string().max(200).optional(),
  providerFailures: z.array(z.object({ provider: z.string().max(200), label: z.string().max(300), model: z.string().max(200).optional(), error: z.string().max(2000), auth: z.boolean(), rateLimited: z.boolean().optional() })).max(12).optional(),
  steps: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("reasoning"), text: z.string(), seconds: z.number().nonnegative().optional(), startedAt: z.number().nonnegative().optional(), promptSeconds: z.number().nonnegative().optional() }),
    z.object({ kind: z.literal("content"), text: z.string() }),
    z.object({ kind: z.literal("tools"), ids: z.array(z.string().min(1)) }),
    z.object({ kind: z.literal("compaction"), seconds: z.number().nonnegative().optional(), summary: z.string().optional(), reasoning: z.string().optional(), retainedToolIds: z.array(z.string().min(1)).optional(), method: z.enum(["drop", "roll"]).optional(), savedTokens: z.number().int().nonnegative().optional(), startedAt: z.number().nonnegative().optional() }),
  ])).optional(),
  toolEvents: z.array(z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    status: z.enum(["calling", "waiting", "completed", "error"]),
    reasoningOffset: z.number().int().nonnegative().optional(),
    arguments: z.unknown().optional(),
    result: z.unknown().optional(),
    startedAt: z.string(),
    completedAt: z.string().optional(),
  })).optional(),
  attachments: z.array(z.object({
    id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string(),
    mimeType: z.string().refine((value) => value.startsWith("image/") || value === "application/pdf" || isTextAttachmentType(value), "Unsupported attachment type"),
    size: z.number().nonnegative(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    url: z.string(),
    thumbnailUrl: z.string().optional(),
  })).optional(),
  createdAt: z.string(),
} satisfies Record<keyof StoredMessage, z.ZodType>);

const branchSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  parentBranchId: z.string().optional(),
  forkedFromMessageId: z.string().optional(),
  messages: z.array(messageSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const conversationSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  title: z.string().min(1),
  modelId: z.string().min(1),
  reasoningPresetId: z.string().optional(),
  /** This chat's own system prompts by model id, then reasoning preset id. */
  systemPromptOverrides: z.record(z.string(), z.record(z.string(), z.string().max(MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH))).optional(),
  activeBranchId: z.string().min(1),
  temporary: z.boolean().optional(),
  branches: z.array(branchSchema).min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
}).superRefine((conversation, context) => {
  const branchIds = new Set(conversation.branches.map((branch) => branch.id));
  if (!branchIds.has(conversation.activeBranchId)) {
    context.addIssue({ code: "custom", path: ["activeBranchId"], message: "Active branch does not belong to this conversation." });
  }
  for (const [index, branch] of conversation.branches.entries()) {
    if (branch.parentBranchId && !branchIds.has(branch.parentBranchId)) {
      context.addIssue({ code: "custom", path: ["branches", index, "parentBranchId"], message: "Parent branch does not belong to this conversation." });
    }
  }
});

const conversationsDir = path.join(dataDir, "conversations");
const legacyMigrationName = "legacy-conversations-v1";
let legacyMigration: Promise<void> | undefined;

/** The save was refused because the chat is not what the page thinks it is; `code` tells the page what to do. */
export class ChatConflictError extends Error {
  readonly status = 409; readonly code: "stale" | "replying";
  constructor(code: "stale" | "replying", message: string) { super(message); this.name = "ChatConflictError"; this.code = code; }
}
export const staleChat = () => new ChatConflictError("stale", "이 채팅은 다른 탭이나 기기에서 바뀌었습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.");
export const replyingChat = () => new ChatConflictError("replying", "이 채팅에서 응답이 진행 중입니다. 응답이 끝난 뒤 다시 시도해 주세요.");

const upsertConversation = db.prepare(`
  INSERT INTO conversations(id, title, model_id, reasoning_preset_id, active_branch_id, created_at, updated_at, user_id, temporary, system_prompt_overrides, revision)
  VALUES (@id, @title, @modelId, @reasoningPresetId, @activeBranchId, @createdAt, @updatedAt, @userId, @temporary, @systemPromptOverrides, 1)
  ON CONFLICT(id) DO UPDATE SET title = excluded.title, model_id = excluded.model_id, reasoning_preset_id = excluded.reasoning_preset_id, active_branch_id = excluded.active_branch_id,
    created_at = excluded.created_at, updated_at = excluded.updated_at, system_prompt_overrides = excluded.system_prompt_overrides, revision = conversations.revision + 1
`);
const upsertBranch = db.prepare(`
  INSERT INTO branches(id, conversation_id, name, parent_branch_id, forked_from_message_id, position, created_at, updated_at)
  VALUES (@id, @conversationId, @name, @parentBranchId, @forkedFromMessageId, @position, @createdAt, @updatedAt)
  ON CONFLICT(id) DO UPDATE SET name = excluded.name, parent_branch_id = excluded.parent_branch_id, forked_from_message_id = excluded.forked_from_message_id,
    position = excluded.position, created_at = excluded.created_at, updated_at = excluded.updated_at
    WHERE branches.conversation_id = excluded.conversation_id
`);
// Ids are chosen by the browser and unique on the whole server: a row of another chat is never touched or linked.
const upsertMessage = db.prepare(`
  INSERT INTO messages(conversation_id, ${MESSAGE_COLUMNS.join(", ")}) VALUES (@conversation_id, ${MESSAGE_COLUMNS.map(column => `@${column}`).join(", ")})
  ON CONFLICT(id) DO UPDATE SET ${MESSAGE_COLUMNS.filter(column => column !== "id").map(column => `${column} = excluded.${column}`).join(", ")}
    WHERE messages.conversation_id = excluded.conversation_id
`);
const insertBranchMessage = db.prepare("INSERT INTO branch_messages(branch_id, message_id, position) VALUES (?, ?, ?)");
const insertAttachment = db.prepare("INSERT OR IGNORE INTO message_attachments(message_id, upload_id, position) VALUES (?, ?, ?)");
const taken = (what: string) => new Error(`This ${what} id already belongs to another chat.`);

function writeMessage(conversationId: string, message: StoredMessage, known?: MessageRow) {
  const row = messageToRow(message);
  if (known && MESSAGE_COLUMNS.every(column => known[column] === row[column])) return;
  if (!upsertMessage.run({ ...row, conversation_id: conversationId }).changes) throw taken("message");
}
function writeAttachments(message: StoredMessage, known: readonly string[]) {
  const ids = [...new Set((message.attachments || []).map(attachment => attachment.id))];
  if (ids.length === known.length && ids.every((id, index) => id === known[index])) return;
  db.prepare("DELETE FROM message_attachments WHERE message_id = ?").run(message.id);
  ids.forEach((id, position) => insertAttachment.run(message.id, id, position));
}
function grouped<Row>(rows: Row[], key: (row: Row) => string, value: (row: Row) => string) {
  const groups = new Map<string, string[]>();
  for (const row of rows) { const group = groups.get(key(row)); if (group) group.push(value(row)); else groups.set(key(row), [value(row)]); }
  return groups;
}
const storedBytes = (id: string) => (db.prepare("SELECT bytes FROM conversation_sizes WHERE conversation_id = ?").get(id) as { bytes: number } | undefined)?.bytes ?? 0;

/** `client`: the save comes from a page, which has to know the latest revision and may not grow a full account. */
type SaveOptions = { guard?: () => boolean; client?: { revision?: number } };

/**
 * Makes the stored chat equal to `record` and writes only what differs. The rows that stay are never deleted in
 * between: artifact links, context states and whatever else refers to them would go with them.
 */
function storeConversation(record: Conversation, userId: string, { guard, client }: SaveOptions = {}) {
  return db.transaction(() => {
    type Owner = { user_id: string | null; title: string; title_managed: number; temporary: number; deleted_at: string | null; system_prompt_overrides: string | null; revision: number };
    const owner = db.prepare("SELECT user_id, title, title_managed, temporary, deleted_at, system_prompt_overrides, revision FROM conversations WHERE id = ?").get(record.id) as Owner | undefined;
    if (guard && (!guard() || !owner)) throw new Error("Conversation was deleted or its task was replaced.");
    if (owner && owner.user_id !== userId) throw new Error("Conversation not found.");
    if (owner?.deleted_at) throw new Error("Conversation was deleted.");
    if (client && owner && client.revision !== owner.revision) throw staleChat();
    const bytesBefore = storedBytes(record.id);
    if (owner?.title_managed) record.title = owner.title;
    const temporary = owner ? owner.temporary : Number(record.temporary === true);
    // A record that does not carry the chat's prompts (an older tab, a runtime save) keeps the stored ones.
    const prompts = record.systemPromptOverrides !== undefined ? JSON.stringify(readSystemPromptOverrides(record.systemPromptOverrides)) : owner?.system_prompt_overrides ?? null;
    upsertConversation.run({ id: record.id, title: record.title, modelId: record.modelId, activeBranchId: record.activeBranchId, createdAt: record.createdAt, updatedAt: record.updatedAt, userId, reasoningPresetId: record.reasoningPresetId ?? null, temporary, systemPromptOverrides: prompts });
    record.temporary = temporary === 1;

    const messages = new Map<string, StoredMessage>();
    for (const branch of record.branches) for (const message of branch.messages) if (!messages.has(message.id)) messages.set(message.id, message);
    const branchIds = new Set(record.branches.map(branch => branch.id));
    if (branchIds.size !== record.branches.length) throw new Error("Two branches have the same id.");

    const knownBranches = db.prepare("SELECT id, position FROM branches WHERE conversation_id = ? ORDER BY position").all(record.id) as Array<{ id: string; position: number }>;
    const knownLinks = grouped(db.prepare("SELECT bm.branch_id, bm.message_id FROM branch_messages bm JOIN branches b ON b.id = bm.branch_id WHERE b.conversation_id = ? ORDER BY bm.branch_id, bm.position").all(record.id) as Array<{ branch_id: string; message_id: string }>, row => row.branch_id, row => row.message_id);
    for (const { id } of knownBranches) if (!branchIds.has(id)) db.prepare("DELETE FROM branches WHERE id = ?").run(id);
    // Positions are unique within a chat: the ones in use move out of the way before new ones are given out.
    if (knownBranches.some(({ id, position }) => record.branches[position]?.id !== id)) db.prepare("UPDATE branches SET position = position + 1000000 WHERE conversation_id = ?").run(record.id);
    for (const [position, branch] of record.branches.entries()) {
      const forkedFromMessageId = branch.forkedFromMessageId && messages.has(branch.forkedFromMessageId) ? branch.forkedFromMessageId : null;
      const { changes } = upsertBranch.run({ id: branch.id, conversationId: record.id, name: branch.name, parentBranchId: branch.parentBranchId ?? null, forkedFromMessageId, position, createdAt: branch.createdAt, updatedAt: branch.updatedAt });
      if (!changes) throw taken("branch");
    }

    db.prepare("DELETE FROM messages WHERE conversation_id = ? AND id NOT IN (SELECT value FROM json_each(?))").run(record.id, JSON.stringify([...messages.keys()]));
    const knownMessages = new Map((db.prepare(`SELECT ${MESSAGE_COLUMNS.join(", ")} FROM messages WHERE conversation_id = ?`).all(record.id) as MessageRow[]).map(row => [String(row.id), row]));
    const knownAttachments = grouped(db.prepare("SELECT ma.message_id, ma.upload_id FROM message_attachments ma JOIN messages m ON m.id = ma.message_id WHERE m.conversation_id = ? ORDER BY ma.message_id, ma.position").all(record.id) as Array<{ message_id: string; upload_id: string }>, row => row.message_id, row => row.upload_id);
    for (const message of messages.values()) { writeMessage(record.id, message, knownMessages.get(message.id)); writeAttachments(message, knownAttachments.get(message.id) || []); }
    for (const branch of record.branches) {
      const known = knownLinks.get(branch.id) || [], same = branch.messages.findIndex((message, index) => message.id !== known[index]);
      const from = same < 0 ? branch.messages.length : same;
      if (known.length > from) db.prepare("DELETE FROM branch_messages WHERE branch_id = ? AND position >= ?").run(branch.id, from);
      for (let position = from; position < branch.messages.length; position++) insertBranchMessage.run(branch.id, branch.messages[position].id, position);
    }
    // Shrinking, switching branches and renaming stay possible in a full account.
    if (client && storedBytes(record.id) > bytesBefore) assertRoomForChat(userId);
    return (owner?.revision ?? 0) + 1;
  }).immediate();
}

function assertOwnAttachments(messages: readonly StoredMessage[], userId: string) {
  const own = db.prepare("SELECT 1 FROM uploads WHERE id = ? AND user_id = ? AND deleted_at IS NULL");
  for (const id of new Set(messages.flatMap(message => message.attachments?.map(attachment => attachment.id) || []))) if (!own.get(id, userId)) throw new Error("Conversation contains an inaccessible attachment.");
}

/** The chat a reply is written into, checked inside the transaction that writes. */
function replyTarget(userId: string, conversationId: string, guard?: () => boolean) {
  const row = db.prepare("SELECT revision FROM conversations WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(conversationId, userId) as { revision: number } | undefined;
  if (!row || guard && !guard()) throw new Error("Conversation was deleted or its task was replaced.");
  return row.revision + 1;
}

/**
 * Writes one assistant message, new or updated, and the chat's time; nothing else of the chat is read or touched. This
 * is what a reply uses while it streams. A new message goes to the end of the branch.
 */
export function saveReply(userId: string, conversationId: string, branchId: string, message: StoredMessage, guard?: () => boolean): { revision: number; updatedAt: string } {
  const reply = messageSchema.parse(message) as StoredMessage;
  if (reply.role !== "assistant") throw new Error("Only a reply can be saved on its own.");
  return db.transaction(() => {
    const revision = replyTarget(userId, conversationId, guard), updatedAt = new Date().toISOString();
    if (!db.prepare("UPDATE branches SET updated_at = ? WHERE id = ? AND conversation_id = ?").run(updatedAt, branchId, conversationId).changes) throw new Error("Conversation branch not found.");
    writeMessage(conversationId, reply);
    if (reply.attachments) { assertOwnAttachments([reply], userId); writeAttachments(reply, []); }
    if (!db.prepare("SELECT 1 FROM branch_messages WHERE branch_id = ? AND message_id = ?").get(branchId, reply.id)) {
      const { next } = db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS next FROM branch_messages WHERE branch_id = ?").get(branchId) as { next: number };
      insertBranchMessage.run(branchId, reply.id, next);
    }
    db.prepare("UPDATE conversations SET updated_at = ?, revision = ? WHERE id = ?").run(updatedAt, revision, conversationId);
    return { revision, updatedAt };
  }).immediate();
}

/** Takes back a reply that was being written, for one that is going to be written again. */
export function discardReply(userId: string, conversationId: string, messageId: string, guard?: () => boolean) {
  db.transaction(() => {
    const revision = replyTarget(userId, conversationId, guard);
    db.prepare("DELETE FROM messages WHERE id = ? AND conversation_id = ? AND role = 'assistant'").run(messageId, conversationId);
    db.prepare("UPDATE conversations SET updated_at = ?, revision = ? WHERE id = ?").run(new Date().toISOString(), revision, conversationId);
  }).immediate();
}

/**
 * Raised by whatever a page's save could undo: messages, branches, the chat's own prompts. Its title, pin and temporary
 * mark are not in danger, a save keeps the stored ones, so a title that arrives after the reply makes no page stale.
 */
export const conversationRevision = (id: string, userId: string) => (db.prepare("SELECT revision FROM conversations WHERE id = ? AND user_id = ?").get(id, userId) as { revision: number } | undefined)?.revision;

async function ensureLegacyConversationsMigrated(userId: string) {
  if (storageMigrationCompleted(legacyMigrationName)) return;
  legacyMigration ??= (async () => {
    await ensureLegacyUploadsMigrated();
    const legacyOwner = db.prepare("SELECT id FROM users WHERE role = 'superadmin' ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
    await fs.mkdir(conversationsDir, { recursive: true });
    const files = (await fs.readdir(conversationsDir)).filter((file) => file.endsWith(".json"));
    for (const file of files) {
      try {
        const record = conversationSchema.parse(JSON.parse(await fs.readFile(path.join(conversationsDir, file), "utf8")));
        storeConversation(record, legacyOwner?.id || userId);
      } catch (error) {
        console.error(`Skipping invalid legacy conversation: ${file}`, error);
      }
    }
    completeStorageMigration(legacyMigrationName);
  })().finally(() => { legacyMigration = undefined; });
  await legacyMigration;
}

/** Longer than a temporary chat stays open unattended; the page that leaves one deletes it at once. */
const TEMPORARY_CHAT_HOURS = 12;

/**
 * Removes the account's temporary chats that nobody has written in for hours. Another tab or device may still have a
 * younger one open, so only `all` (the person deletes every chat) takes those too.
 */
export async function discardTemporaryConversations(userId: string, { all = false }: { all?: boolean } = {}) {
  const before = new Date(Date.now() - (all ? 0 : TEMPORARY_CHAT_HOURS * 3600_000)).toISOString();
  const rows = db.prepare("SELECT id FROM conversations WHERE user_id = ? AND temporary = 1 AND deleted_at IS NULL AND (? OR updated_at < ?)").all(userId, Number(all), before) as Array<{ id: string }>;
  const doomed = rows.filter(row => !hasChatDisposal(row.id, userId));
  for (const { id } of doomed) await permanentlyDeleteConversation(id, userId, true).catch(() => undefined);
  return doomed.length;
}

/** Turns a temporary chat into an ordinary saved one. */
export function promoteConversation(id: string, userId: string) {
  return db.prepare("UPDATE conversations SET temporary = 0 WHERE id = ? AND user_id = ? AND temporary = 1 AND deleted_at IS NULL").run(id, userId).changes > 0;
}

export function isTemporaryConversation(id: string, userId: string) {
  const row = db.prepare("SELECT temporary FROM conversations WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(id, userId) as { temporary: number } | undefined;
  return row?.temporary === 1;
}

export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  await ensureLegacyConversationsMigrated(userId);
  const rows = db.prepare(`
    SELECT c.id, c.title, c.active_branch_id AS activeBranchId, COUNT(b.id) AS branchCount, c.updated_at AS updatedAt, c.pinned_at AS pinnedAt
    FROM conversations c
    LEFT JOIN branches b ON b.conversation_id = c.id
    WHERE c.user_id = ? AND c.temporary = 0 AND c.deleted_at IS NULL AND c.id NOT IN (SELECT conversation_id FROM agent_conversations)
    GROUP BY c.id
    ORDER BY c.pinned_at IS NULL, c.pinned_at DESC, c.updated_at DESC
  `).all(userId) as Array<ConversationSummary & { pinnedAt: string | null }>;
  return rows.map(row => ({ ...row, pinnedAt: row.pinnedAt || undefined }));
}

export async function listManagedConversationIds(userId:string){await ensureLegacyConversationsMigrated(userId);return(db.prepare("SELECT id FROM conversations WHERE user_id=? AND temporary=0 AND id NOT IN (SELECT conversation_id FROM agent_conversations) ORDER BY updated_at DESC").all(userId) as Array<{id:string}>).map(row=>row.id);}

const ORDINARY_CHATS = "c.user_id = ? AND c.temporary = 0 AND c.id NOT IN (SELECT conversation_id FROM agent_conversations)";
type ChatFilter = { query?: string; inactiveHours?: number };

/** The chat manager's filter as a WHERE clause; the search itself has already been done when it is used. */
async function filteredChats(userId: string, input: ChatFilter, state: "all" | "active" | "deleted", signal?: AbortSignal) {
  const query = String(input.query || "").trim().slice(0, 200);
  const inactiveHours = Number.isFinite(input.inactiveHours) && Number(input.inactiveHours) > 0 ? Math.min(24 * 365 * 20, Number(input.inactiveHours)) : 0;
  let where = ORDINARY_CHATS + (state === "active" ? " AND c.deleted_at IS NULL" : state === "deleted" ? " AND c.deleted_at IS NOT NULL" : "");
  const args: unknown[] = [userId];
  if (inactiveHours) { where += " AND c.updated_at <= ?"; args.push(new Date(Date.now() - inactiveHours * 3600_000).toISOString()); }
  if (query) {
    const ids: string[] = [], chats = db.prepare(`SELECT c.id, c.title FROM conversations c WHERE ${where}`).all(...args) as Array<{ id: string; title: string }>;
    const byId = new Set(chats.filter(chat => chat.id.toLowerCase().includes(query.toLowerCase())).map(chat => chat.id));
    for await (const chat of chatsHolding(chats.filter(item => !byId.has(item.id)), query, signal)) ids.push(chat.id);
    where += " AND c.id IN (SELECT value FROM json_each(?))"; args.push(JSON.stringify([...byId, ...ids]));
  }
  return { where, args, query, inactiveHours };
}

export async function listConversationsPage(userId: string, input: ChatFilter & { page?: number; pageSize?: number; state?: "all" | "active" | "deleted" } = {}, signal?: AbortSignal) {
  await ensureLegacyConversationsMigrated(userId);
  const state = input.state === "active" || input.state === "deleted" ? input.state : "all";
  const { where, args, query, inactiveHours } = await filteredChats(userId, input, state, signal);
  const { total } = db.prepare(`SELECT COUNT(*) AS total FROM conversations c WHERE ${where}`).get(...args) as { total: number };
  const pageSize = Math.max(1, Math.min(100, Math.floor(input.pageSize || 10))), pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(pageCount, Math.floor(input.page || 1)));
  const items = db.prepare(`
    SELECT c.id, c.title, c.active_branch_id AS activeBranchId, COUNT(b.id) AS branchCount, c.updated_at AS updatedAt, c.deleted_at AS deletedAt
    FROM conversations c LEFT JOIN branches b ON b.conversation_id = c.id
    WHERE ${where} GROUP BY c.id ORDER BY c.updated_at DESC, c.id LIMIT ? OFFSET ?
  `).all(...args, pageSize, (page - 1) * pageSize) as Array<ConversationSummary & { deletedAt: string | null }>;
  return { items: items.map(item => ({ ...item, deletedAt: item.deletedAt || undefined })), total, page, pageSize, pageCount, query, state, inactiveHours };
}

export async function conversationsReferencingUpload(uploadId:string,userId:string){
  await Promise.all([ensureLegacyConversationsMigrated(userId),ensureLegacyUploadsMigrated()]);
  if(!/^[a-zA-Z0-9_-]+$/.test(uploadId))throw new Error("Invalid upload id");
  if(!db.prepare("SELECT 1 FROM uploads WHERE id=? AND user_id=? AND deleted_at IS NULL").get(uploadId,userId))throw Object.assign(new Error("File not found."),{code:"ENOENT"});
  const rows=db.prepare(`
    SELECT c.id,c.title,c.active_branch_id AS activeBranchId,COUNT(DISTINCT b.id) AS branchCount,c.updated_at AS updatedAt,c.id IN (SELECT conversation_id FROM agent_conversations) AS agent
    FROM conversations c
    JOIN messages m ON m.conversation_id=c.id
    JOIN message_attachments ma ON ma.message_id=m.id AND ma.upload_id=?
    LEFT JOIN branches b ON b.conversation_id=c.id
    WHERE c.user_id=? AND c.deleted_at IS NULL
    GROUP BY c.id ORDER BY c.updated_at DESC,c.id
  `).all(uploadId,userId) as Array<Omit<ConversationSummary,"agent">&{agent:number}>;
  return rows.map(({agent,...row}):ConversationSummary=>agent?{...row,agent:true}:row);
}

const isAgentChat = (id: string) => Boolean(db.prepare("SELECT 1 FROM agent_conversations WHERE conversation_id = ?").get(id));
/** The agent has one chat and no screen to bring it back from the trash. */
const agentChatKept = () => Object.assign(new Error("에이전트의 채팅에서 쓰고 있어 지울 수 없습니다."), { status: 409 });

export async function deleteConversations(ids:string[],userId:string){
  await ensureLegacyConversationsMigrated(userId);
  const unique=[...new Set(ids.map(String))];
  if(!unique.length||unique.length>5000)throw new Error("Select 1 to 5000 conversations.");
  if(unique.some(id=>!/^[a-zA-Z0-9_-]+$/.test(id)))throw new Error("Invalid conversation id");
  const placeholders=unique.map(()=>"?").join(",");const stamp=new Date().toISOString();
  const deleted=db.transaction(()=>{
    const found=(db.prepare(`SELECT id FROM conversations WHERE user_id=? AND temporary=0 AND deleted_at IS NULL AND id NOT IN (SELECT conversation_id FROM agent_conversations) AND id IN (${placeholders})`).all(userId,...unique) as Array<{id:string}>).map(row=>row.id);
    if(found.length!==unique.length)throw Object.assign(new Error("One or more conversations were not found."),{code:"ENOENT"});
    db.prepare(`UPDATE conversations SET deleted_at=? WHERE user_id=? AND deleted_at IS NULL AND id IN (${placeholders})`).run(stamp,userId,...unique);
    return found;
  })();
  for(const id of deleted)discardChatJobs(userId,id);requestLmfSessionSweep();void disposeConversationTools(userId,deleted);
  return deleted;
}

export async function deleteConversationsMatching(userId:string,input:{query?:string;inactiveHours?:number}){
  await ensureLegacyConversationsMigrated(userId);
  const { where, args } = await filteredChats(userId, input, "active");
  const ids = (db.prepare(`SELECT c.id FROM conversations c WHERE ${where} ORDER BY c.updated_at`).all(...args) as Array<{ id: string }>).map(row => row.id);
  return ids.length?deleteConversations(ids,userId):[];
}

export async function deleteReferencedConversationsAndUpload(uploadId:string,conversationIds:string[],userId:string){
  await Promise.all([ensureLegacyConversationsMigrated(userId),ensureLegacyUploadsMigrated()]);
  if(!/^[a-zA-Z0-9_-]+$/.test(uploadId))throw new Error("Invalid upload id");
  const unique=[...new Set(conversationIds.map(String))];if(unique.some(id=>!/^[a-zA-Z0-9_-]+$/.test(id)))throw new Error("Invalid conversation id");
  const stamp=new Date().toISOString();
  const deleted=db.transaction(()=>{
    if(!db.prepare("SELECT 1 FROM uploads WHERE id=? AND user_id=? AND deleted_at IS NULL").get(uploadId,userId))throw Object.assign(new Error("File not found."),{code:"ENOENT"});
    const referenced=(db.prepare(`SELECT DISTINCT c.id FROM conversations c JOIN messages m ON m.conversation_id=c.id JOIN message_attachments ma ON ma.message_id=m.id WHERE ma.upload_id=? AND c.user_id=? AND c.deleted_at IS NULL ORDER BY c.id`).all(uploadId,userId) as Array<{id:string}>).map(row=>row.id);
    if(referenced.length!==unique.length||referenced.some(id=>!unique.includes(id)))throw new Error("Every active conversation using this file must be selected.");
    if(referenced.some(isAgentChat))throw agentChatKept();
    if(unique.length){const placeholders=unique.map(()=>"?").join(",");db.prepare(`UPDATE conversations SET deleted_at=? WHERE user_id=? AND deleted_at IS NULL AND id IN (${placeholders})`).run(stamp,userId,...unique);}
    db.prepare("UPDATE uploads SET deleted_at=? WHERE id=? AND user_id=? AND deleted_at IS NULL").run(stamp,uploadId,userId);
    return referenced;
  })();
  for(const id of deleted)discardChatJobs(userId,id);requestLmfSessionSweep();void disposeConversationTools(userId,deleted);
  return{deletedConversations:deleted.length,deletedFile:true};
}

type ConversationRow = {
  id: string;
  title: string;
  model_id: string;
  reasoning_preset_id: string | null;
  active_branch_id: string;
  created_at: string;
  updated_at: string;
  temporary: number;
  deleted_at: string | null;
  system_prompt_overrides?: string | null;
  revision: number;
};
type BranchRow = {
  id: string;
  name: string;
  parent_branch_id: string | null;
  forked_from_message_id: string | null;
  created_at: string;
  updated_at: string;
};
type AttachmentRow = {
  message_id: string;
  id: string;
  name: string;
  mime_type: string;
  size: number;
  width: number | null;
  height: number | null;
};

async function readConversationRecord(id: string, userId: string, includeDeleted=false): Promise<(Conversation&{deletedAt?:string}) | null> {
  await ensureLegacyConversationsMigrated(userId);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid conversation id");
  const conversation = db.prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ? ${includeDeleted?"":"AND deleted_at IS NULL"}`).get(id, userId) as ConversationRow | undefined;
  if (!conversation) return null;

  const branchRows = db.prepare("SELECT id, name, parent_branch_id, forked_from_message_id, created_at, updated_at FROM branches WHERE conversation_id = ? ORDER BY position").all(id) as BranchRow[];
  const messageRows = db.prepare(`
    SELECT bm.branch_id, ${MESSAGE_COLUMNS.map(column => `m.${column}`).join(", ")}
    FROM branch_messages bm
    JOIN branches b ON b.id = bm.branch_id
    JOIN messages m ON m.id = bm.message_id AND m.conversation_id = b.conversation_id
    WHERE b.conversation_id = ?
    ORDER BY b.position, bm.position
  `).all(id) as MessageRow[];
  const attachmentRows = db.prepare(`
    SELECT ma.message_id, u.id, u.name, u.mime_type, u.size, u.width, u.height
    FROM message_attachments ma
    JOIN uploads u ON u.id = ma.upload_id
    JOIN messages m ON m.id = ma.message_id
    WHERE m.conversation_id = ?
    ORDER BY ma.message_id, ma.position
  `).all(id) as AttachmentRow[];

  const attachments = new Map<string, StoredAttachment[]>();
  for (const row of attachmentRows) {
    const values = attachments.get(row.message_id) || [];
    values.push({
      id: row.id, name: row.name, mimeType: row.mime_type, size: row.size,
      width: row.width ?? undefined, height: row.height ?? undefined,
      url: `/api/uploads/${row.id}`, ...(row.mime_type.startsWith("image/") ? { thumbnailUrl: `/api/uploads/${row.id}?variant=thumbnail` } : {}),
    });
    attachments.set(row.message_id, values);
  }
  const messagesByBranch = new Map<string, StoredMessage[]>();
  for (const row of messageRows) {
    const branchId = String(row.branch_id), message = rowToMessage(row), files = attachments.get(message.id);
    const values = messagesByBranch.get(branchId);
    if (files) message.attachments = files;
    if (values) values.push(message); else messagesByBranch.set(branchId, [message]);
  }
  const branches: ChatBranch[] = branchRows.map((row) => ({
    id: row.id,
    name: row.name,
    parentBranchId: row.parent_branch_id ?? undefined,
    forkedFromMessageId: row.forked_from_message_id ?? undefined,
    messages: messagesByBranch.get(row.id) || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
  const parsed=conversationSchema.parse({
    id: conversation.id,
    title: conversation.title,
    modelId: conversation.model_id,
    reasoningPresetId: conversation.reasoning_preset_id ?? undefined,
    ...(conversation.system_prompt_overrides ? { systemPromptOverrides: storedPrompts(conversation.system_prompt_overrides) } : {}),
    activeBranchId: conversation.active_branch_id,
    temporary: conversation.temporary === 1,
    branches,
    createdAt: conversation.created_at,
    updatedAt: conversation.updated_at,
  });
  return { ...parsed, revision: conversation.revision, ...(conversation.deleted_at ? { deletedAt: conversation.deleted_at } : {}) };
}

export async function readConversation(id:string,userId:string):Promise<Conversation|null>{return readConversationRecord(id,userId,false);}
export async function readManagedConversation(id:string,userId:string){return readConversationRecord(id,userId,true);}

/** Saves a whole chat. The reply carries its new revision, which the next save from a page has to bring back. */
export async function writeConversation(input: unknown, userId: string, guard?: () => boolean, client?: SaveOptions["client"]): Promise<Conversation> {
  await Promise.all([ensureLegacyConversationsMigrated(userId), ensureLegacyUploadsMigrated()]);
  const parsed: Conversation = conversationSchema.parse(input);
  assertOwnAttachments(parsed.branches.flatMap(branch => branch.messages), userId);
  const revision = storeConversation(parsed, userId, { guard, client });
  return { ...parsed, revision };
}

export async function deleteConversation(id: string, userId: string) {
  await ensureLegacyConversationsMigrated(userId);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid conversation id");
  if (isAgentChat(id)) throw agentChatKept();
  // A temporary chat has no place in the trash: leaving it is the end of it.
  if (isTemporaryConversation(id, userId)) return permanentlyDeleteConversation(id, userId, true);
  const result=db.prepare("UPDATE conversations SET deleted_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL").run(new Date().toISOString(),id,userId);
  if(!result.changes)throw Object.assign(new Error("Conversation not found."),{code:"ENOENT"});
  discardChatJobs(userId, id);
  requestLmfSessionSweep();void disposeConversationTools(userId,[id]);
}

export async function permanentlyDeleteConversation(id:string,userId:string,allowActive=false){
  await ensureLegacyConversationsMigrated(userId);
  if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new Error("Invalid conversation id");
  const target=db.prepare("SELECT deleted_at FROM conversations WHERE id=? AND user_id=?").get(id,userId) as {deleted_at:string|null}|undefined;if(!target||!allowActive&&!target.deleted_at)throw Object.assign(new Error("Deleted conversation not found."),{code:"ENOENT"});
  const orphanedIds = db.transaction(() => {
    const candidates = db.prepare(`
      SELECT DISTINCT ma.upload_id AS id
      FROM message_attachments ma
      JOIN messages m ON m.id = ma.message_id
      WHERE m.conversation_id = ? AND m.conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)
    `).all(id, userId) as Array<{ id: string }>;
    const result = db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(id, userId);
    if (!result.changes) throw Object.assign(new Error("Conversation not found."), { code: "ENOENT" });
    for (const table of ["conversation_personal", "conversation_folders"]) db.prepare(`DELETE FROM ${table} WHERE conversation_id = ?`).run(id);
    const orphaned = candidates.filter(({ id: uploadId }) => {
      const row = db.prepare("SELECT retained, EXISTS(SELECT 1 FROM message_attachments WHERE upload_id = ?) AS referenced FROM uploads WHERE id = ?").get(uploadId, uploadId) as { retained:number; referenced:number } | undefined;
      return row?.retained !== 1 && row?.referenced !== 1;
    });
    for (const { id: uploadId } of orphaned) db.prepare("DELETE FROM uploads WHERE id = ?").run(uploadId);
    return orphaned.map(({ id: uploadId }) => uploadId);
  })();
  discardChatJobs(userId, id);
  requestLmfSessionSweep();void disposeConversationTools(userId,[id]);
  await deleteUploadFiles(orphanedIds);
}

export async function restoreConversation(id:string,userId:string){
  await ensureLegacyConversationsMigrated(userId);if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new Error("Invalid conversation id");
  const result=db.prepare("UPDATE conversations SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL").run(new Date().toISOString(),id,userId);
  if(!result.changes)throw Object.assign(new Error("Deleted conversation not found."),{code:"ENOENT"});
}

/**
 * Removes for good what has been in the trash too long, and the oldest of it, chats and files alike, while the trash
 * holds more than the account's trash quota.
 */
export async function purgeTrash(userId: string, retentionDays: number) {
  const cutoff = new Date(Date.now() - Math.max(1, Math.min(60, Math.floor(retentionDays))) * 86400_000).toISOString();
  const counted = countedDeletedChatBytes(userId) > 0;
  const items = db.prepare(`
    SELECT c.id, 1 AS chat, c.deleted_at, COALESCE(s.bytes, 0) AS bytes, 0 AS referenced FROM conversations c LEFT JOIN conversation_sizes s ON s.conversation_id = c.id WHERE c.user_id = ? AND c.deleted_at IS NOT NULL
    UNION ALL SELECT u.id, 0, u.deleted_at, u.size, EXISTS (SELECT 1 FROM message_attachments WHERE upload_id = u.id) FROM uploads u WHERE u.user_id = ? AND u.deleted_at IS NOT NULL
    ORDER BY 3, 1
  `).all(userId, userId) as Array<{ id: string; chat: number; deleted_at: string; bytes: number; referenced: number }>;
  const size = (item: typeof items[number]) => item.chat && !counted ? 0 : item.bytes;
  let excess = items.reduce((sum, item) => sum + size(item), 0) - trashQuotaBytes(userId), removed = 0;
  for (const item of items) {
    // A file of a deleted chat goes after that chat; files as such are purgeDeletedUploads' work.
    if (item.referenced || item.deleted_at > cutoff && (excess <= 0 || !size(item))) continue;
    excess -= size(item);
    if (item.chat) { await permanentlyDeleteConversation(item.id, userId); removed += 1; }
  }
  return removed + await purgeDeletedUploads(userId, retentionDays, countedDeletedChatBytes(userId));
}

export async function deleteAllConversations(userId: string) {
  const conversations = await listConversations(userId);
  for (const conversation of conversations) await deleteConversation(conversation.id, userId);
  await discardTemporaryConversations(userId, { all: true });
  return conversations.length;
}

export function renameConversation(id: string, userId: string, title: string, automatic = false) {
  const clean = z.string().trim().min(1).max(200).parse(title);
  return db.prepare(`UPDATE conversations SET title = ?, title_managed = 1 WHERE id = ? AND user_id = ? AND deleted_at IS NULL ${automatic ? "AND title_managed = 0" : ""}`).run(clean, id, userId).changes > 0;
}

function storedPrompts(value: string) {
  try { return readSystemPromptOverrides(JSON.parse(value)); } catch { return {}; }
}

/** Replaces a chat's own system prompts, edited from the reasoning menu before the next message is sent. */
export function setConversationSystemPrompts(id: string, userId: string, overrides: unknown) {
  const prompts = readSystemPromptOverrides(overrides);
  if (Object.values(prompts).some(presets => Object.values(presets).some(prompt => prompt.length > MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH))) return false;
  return db.prepare("UPDATE conversations SET system_prompt_overrides = ?, revision = revision + 1 WHERE id = ? AND user_id = ? AND deleted_at IS NULL").run(JSON.stringify(prompts), id, userId).changes > 0;
}

/** Pins a saved chat to the top of the history list, or unpins it. */
export function setConversationPinned(id: string, userId: string, pinned: boolean) {
  return db.prepare("UPDATE conversations SET pinned_at = ? WHERE id = ? AND user_id = ? AND temporary = 0 AND deleted_at IS NULL").run(pinned ? new Date().toISOString() : null, id, userId).changes > 0;
}

const MAX_SEARCH_RESULTS = 100;
/** Every branch that holds the query (or whose chat's title does), the newest chats first. */
export async function searchConversations(userId: string, input: string, signal?: AbortSignal) {
  await ensureLegacyConversationsMigrated(userId);
  const query = input.trim().slice(0, 200);
  if (!query) return [];
  type Chat = { id: string; title: string; activeBranchId: string };
  const chats = db.prepare(`SELECT c.id, c.title, c.active_branch_id AS activeBranchId FROM conversations c WHERE ${ORDINARY_CHATS} AND c.deleted_at IS NULL ORDER BY c.updated_at DESC`).all(userId) as Chat[];
  const forms = searchForms(query), first = (condition: string) => `(SELECT m.content FROM branch_messages bm JOIN messages m ON m.id = bm.message_id WHERE bm.branch_id = b.id ${condition} ORDER BY bm.position LIMIT 1)`;
  const branches = db.prepare(`SELECT b.id AS branchId, b.name AS branchName, ${first(`AND ${holdsForm("m.content", forms)}`)} AS hit, ${first("")} AS opening FROM branches b WHERE b.conversation_id = ? ORDER BY b.position`);
  const results = [];
  for await (const chat of chatsHolding(chats, query, signal)) {
    const rows = branches.all(...forms, chat.id) as Array<{ branchId: string; branchName: string; hit: string | null; opening: string | null }>;
    const titled = rows.every(row => row.hit === null);
    for (const { branchId, branchName, hit, opening } of rows) if (hit !== null || titled && opening !== null) results.push({ ...chat, branchId, branchName, content: excerptAround(hit ?? opening ?? "", query).text, otherBranch: branchId !== chat.activeBranchId });
    if (results.length >= MAX_SEARCH_RESULTS) break;
  }
  return results.slice(0, MAX_SEARCH_RESULTS);
}
