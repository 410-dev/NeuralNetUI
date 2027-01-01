import { promises as fs } from "node:fs";
import { MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH, readSystemPromptOverrides } from "./system-prompt";
import path from "node:path";
import { z } from "zod";
import { isTextAttachmentType } from "./text-attachments";
import type { ChatBranch, Conversation, ConversationSummary, ProviderFailure, StoredAttachment, StoredMessage } from "./types";
import { completeStorageMigration, dataDir, db, storageMigrationCompleted } from "./database";
import { deleteUploadFiles, ensureLegacyUploadsMigrated } from "./uploads";
import { discardChatJobs, hasChatDisposal } from "./chat-disposal";
import { disposeConversationTools } from "./tools";
import { requestLmfSessionSweep } from "./lmf-maintenance";

const messageSchema = z.object({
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
});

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

const insertConversation = db.prepare(`
  INSERT INTO conversations(id, title, model_id, reasoning_preset_id, active_branch_id, created_at, updated_at, user_id, temporary, pinned_at, system_prompt_overrides)
  VALUES (@id, @title, @modelId, @reasoningPresetId, @activeBranchId, @createdAt, @updatedAt, @userId, @temporary, @pinnedAt, @systemPromptOverrides)
`);
const insertBranch = db.prepare(`
  INSERT INTO branches(id, conversation_id, name, parent_branch_id, forked_from_message_id, position, created_at, updated_at)
  VALUES (@id, @conversationId, @name, @parentBranchId, @forkedFromMessageId, @position, @createdAt, @updatedAt)
`);
const insertMessage = db.prepare(`
  INSERT OR IGNORE INTO messages(
    id, conversation_id, revision_group_id, role, content, reasoning, reasoning_duration_seconds,
    input_tokens, output_tokens, reasoning_tokens, total_tokens, completion_duration_seconds, time_to_first_token_seconds, tool_events, steps, created_at
  ) VALUES (
    @id, @conversationId, @revisionGroupId, @role, @content, @reasoning, @reasoningDurationSeconds,
    @inputTokens, @outputTokens, @reasoningTokens, @totalTokens, @completionDurationSeconds, @timeToFirstTokenSeconds, @toolEvents, @steps, @createdAt
  )
`);
const insertBranchMessage = db.prepare("INSERT INTO branch_messages(branch_id, message_id, position) VALUES (?, ?, ?)");
const insertAttachment = db.prepare("INSERT OR IGNORE INTO message_attachments(message_id, upload_id, position) VALUES (?, ?, ?)");

function storeConversation(record: Conversation, userId: string, guard?: () => boolean) {
  db.transaction(() => {
    const owner = db.prepare("SELECT user_id, title, title_managed, temporary, deleted_at, pinned_at, system_prompt_overrides FROM conversations WHERE id = ?").get(record.id) as { user_id: string | null; title: string; title_managed: number; temporary: number; deleted_at:string|null; pinned_at:string|null; system_prompt_overrides:string|null } | undefined;
    if (guard && (!guard() || !owner)) throw new Error("Conversation was deleted or its task was replaced.");
    if (owner && owner.user_id !== userId) throw new Error("Conversation not found.");
    if (owner?.deleted_at) throw new Error("Conversation was deleted.");
    const summaries = db.prepare("SELECT cs.* FROM context_summaries cs JOIN branches b ON b.id = cs.branch_id WHERE b.conversation_id = ?").all(record.id) as Array<{branch_id: string; fingerprint: string; covered_count: number; summary: string}>;
    const contextStates = db.prepare("SELECT cs.* FROM context_states cs JOIN branches b ON b.id = cs.branch_id WHERE b.conversation_id = ?").all(record.id) as Array<{branch_id: string; state: string; updated_at: string}>;
    if (owner?.title_managed) record.title = owner.title;
    db.prepare("DELETE FROM conversations WHERE id = ? AND user_id = ?").run(record.id, userId);
    const temporary = owner ? owner.temporary : Number(record.temporary === true);
    // A record that does not carry the chat's prompts (an older tab, a runtime save) keeps the stored ones.
    const prompts = record.systemPromptOverrides !== undefined ? JSON.stringify(readSystemPromptOverrides(record.systemPromptOverrides)) : owner?.system_prompt_overrides ?? null;
    insertConversation.run({ ...record, userId, reasoningPresetId: record.reasoningPresetId ?? null, temporary, pinnedAt: owner?.pinned_at ?? null, systemPromptOverrides: prompts });
    record.temporary = temporary === 1;
    for (const [branchPosition, branch] of record.branches.entries()) {
      insertBranch.run({
        ...branch,
        conversationId: record.id,
        parentBranchId: branch.parentBranchId ?? null,
        forkedFromMessageId: branch.forkedFromMessageId ?? null,
        position: branchPosition,
      });
    }
    if (owner?.title_managed) db.prepare("UPDATE conversations SET title_managed = 1 WHERE id = ?").run(record.id);
    for (const summary of summaries) if (record.branches.some(b => b.id === summary.branch_id)) db.prepare("INSERT INTO context_summaries VALUES (@branch_id, @fingerprint, @covered_count, @summary)").run(summary);
    for (const state of contextStates) if (record.branches.some(b => b.id === state.branch_id)) db.prepare("INSERT INTO context_states(branch_id, state, updated_at) VALUES (@branch_id, @state, @updated_at)").run(state);
    for (const branch of record.branches) {
      for (const [messagePosition, message] of branch.messages.entries()) {
        insertMessage.run({
          ...message,
          conversationId: record.id,
          revisionGroupId: message.revisionGroupId ?? null,
          reasoning: message.reasoning ?? null,
          reasoningDurationSeconds: message.reasoningDurationSeconds ?? null,
          inputTokens: message.inputTokens ?? null,
          outputTokens: message.outputTokens ?? null,
          reasoningTokens: message.reasoningTokens ?? null,
          totalTokens: message.totalTokens ?? null,
          completionDurationSeconds: message.completionDurationSeconds ?? null,
          timeToFirstTokenSeconds: message.timeToFirstTokenSeconds ?? null,
          toolEvents: message.toolEvents?.length ? JSON.stringify(message.toolEvents) : null,
          steps: message.steps?.length ? JSON.stringify(message.steps) : null,
        });
        db.prepare("UPDATE messages SET context_tokens = ?, tool_definition_tokens = ?, prompt_processing_seconds = ?, total_duration_seconds = ? WHERE id = ? AND conversation_id = ?").run(message.contextTokens ?? null, message.toolDefinitionTokens ?? null, message.promptProcessingSeconds ?? null, message.totalDurationSeconds ?? null, message.id, record.id);
        // A save that does not carry the answering model (an older client, an edited copy) keeps the recorded one.
        if (message.agentKind) db.prepare("UPDATE messages SET agent_kind = ? WHERE id = ? AND conversation_id = ?").run(message.agentKind, message.id, record.id);
        if (message.contextPrefix) db.prepare("UPDATE messages SET context_prefix = ? WHERE id = ? AND conversation_id = ?").run(message.contextPrefix, message.id, record.id);
        if (message.agentRunId) db.prepare("UPDATE messages SET agent_run_id = ? WHERE id = ? AND conversation_id = ?").run(message.agentRunId, message.id, record.id);
        if (message.scheduledTask) db.prepare("UPDATE messages SET scheduled_task = ? WHERE id = ? AND conversation_id = ?").run(JSON.stringify(message.scheduledTask), message.id, record.id);
        if (message.contextCalibration) db.prepare("UPDATE messages SET context_calibration = ? WHERE id = ? AND conversation_id = ?").run(JSON.stringify(message.contextCalibration), message.id, record.id);
        if (message.providerFailures?.length) db.prepare("UPDATE messages SET provider_failures = ? WHERE id = ? AND conversation_id = ?").run(JSON.stringify(message.providerFailures), message.id, record.id);
        if (message.modelName || message.routedModel) db.prepare("UPDATE messages SET model_name = COALESCE(?, model_name), routed_model = COALESCE(?, routed_model) WHERE id = ? AND conversation_id = ?").run(message.modelName ?? null, message.routedModel ?? null, message.id, record.id);
        insertBranchMessage.run(branch.id, message.id, messagePosition);
        for (const [attachmentPosition, attachment] of (message.attachments || []).entries()) {
          insertAttachment.run(message.id, attachment.id, attachmentPosition);
        }
      }
    }
  })();
}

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

/**
 * Removes the caller's temporary chats. A temporary chat only exists so the streaming pipeline has
 * somewhere to write while it runs; leaving one, or abandoning the tab, discards it.
 */
export async function discardTemporaryConversations(userId: string, keepId?: string) {
  const rows = db.prepare("SELECT id FROM conversations WHERE user_id = ? AND temporary = 1 AND deleted_at IS NULL").all(userId) as Array<{ id: string }>;
  // A chat still streaming in another tab is not abandoned, so leave it for the next sweep.
  const doomed = rows.filter((row) => row.id !== keepId && !hasChatDisposal(row.id, userId));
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

export async function listConversationsPage(userId:string,input:{page?:number;pageSize?:number;query?:string;state?:"all"|"active"|"deleted";inactiveHours?:number}={}){
  await ensureLegacyConversationsMigrated(userId);
  const query=String(input.query||"").trim().slice(0,200);const state=input.state==="active"||input.state==="deleted"?input.state:"all";
  const stateSql=state==="active"?"AND c.deleted_at IS NULL":state==="deleted"?"AND c.deleted_at IS NOT NULL":"";
  const inactiveHours=Number.isFinite(input.inactiveHours)&&Number(input.inactiveHours)>0?Math.min(24*365*20,Number(input.inactiveHours)):0;
  const inactiveSql=inactiveHours?"AND c.updated_at <= ?":"";const inactiveArgs=inactiveHours?[new Date(Date.now()-inactiveHours*3600_000).toISOString()]:[];
  const searchSql=query?"AND (instr(lower(c.id),lower(?))>0 OR instr(lower(c.title),lower(?))>0 OR EXISTS(SELECT 1 FROM branches sb JOIN branch_messages sbm ON sbm.branch_id=sb.id JOIN messages sm ON sm.id=sbm.message_id WHERE sb.conversation_id=c.id AND instr(lower(sm.content),lower(?))>0))":"";
  const searchArgs=query?[query,query,query]:[];const args=[...inactiveArgs,...searchArgs];const total=(db.prepare(`SELECT COUNT(*) AS total FROM conversations c WHERE c.user_id = ? AND c.temporary = 0 AND c.id NOT IN (SELECT conversation_id FROM agent_conversations) ${stateSql} ${inactiveSql} ${searchSql}`).get(userId,...args) as {total:number}).total;
  const pageSize=Math.max(1,Math.min(100,Math.floor(input.pageSize||10)));const pageCount=Math.max(1,Math.ceil(total/pageSize));const page=Math.max(1,Math.min(pageCount,Math.floor(input.page||1)));
  const items=db.prepare(`
    SELECT c.id,c.title,c.active_branch_id AS activeBranchId,COUNT(b.id) AS branchCount,c.updated_at AS updatedAt,c.deleted_at AS deletedAt
    FROM conversations c LEFT JOIN branches b ON b.conversation_id=c.id
    WHERE c.user_id=? AND c.temporary=0 AND c.id NOT IN (SELECT conversation_id FROM agent_conversations) ${stateSql} ${inactiveSql} ${searchSql} GROUP BY c.id
    ORDER BY c.updated_at DESC,c.id LIMIT ? OFFSET ?
  `).all(userId,...args,pageSize,(page-1)*pageSize) as Array<ConversationSummary&{deletedAt:string|null}>;
  return{items:items.map(item=>({...item,deletedAt:item.deletedAt||undefined})),total,page,pageSize,pageCount,query,state,inactiveHours};
}

export async function conversationsReferencingUpload(uploadId:string,userId:string){
  await Promise.all([ensureLegacyConversationsMigrated(userId),ensureLegacyUploadsMigrated()]);
  if(!/^[a-zA-Z0-9_-]+$/.test(uploadId))throw new Error("Invalid upload id");
  if(!db.prepare("SELECT 1 FROM uploads WHERE id=? AND user_id=? AND deleted_at IS NULL").get(uploadId,userId))throw Object.assign(new Error("File not found."),{code:"ENOENT"});
  return db.prepare(`
    SELECT c.id,c.title,c.active_branch_id AS activeBranchId,COUNT(DISTINCT b.id) AS branchCount,c.updated_at AS updatedAt
    FROM conversations c
    JOIN messages m ON m.conversation_id=c.id
    JOIN message_attachments ma ON ma.message_id=m.id AND ma.upload_id=?
    LEFT JOIN branches b ON b.conversation_id=c.id
    WHERE c.user_id=? AND c.deleted_at IS NULL
    GROUP BY c.id ORDER BY c.updated_at DESC,c.id
  `).all(uploadId,userId) as ConversationSummary[];
}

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
  const query=String(input.query||"").trim().slice(0,200);const inactiveHours=Number.isFinite(input.inactiveHours)&&Number(input.inactiveHours)>0?Math.min(24*365*20,Number(input.inactiveHours)):0;
  const inactiveSql=inactiveHours?"AND c.updated_at <= ?":"";const inactiveArgs=inactiveHours?[new Date(Date.now()-inactiveHours*3600_000).toISOString()]:[];
  const searchSql=query?"AND (instr(lower(c.id),lower(?))>0 OR instr(lower(c.title),lower(?))>0 OR EXISTS(SELECT 1 FROM branches sb JOIN branch_messages sbm ON sbm.branch_id=sb.id JOIN messages sm ON sm.id=sbm.message_id WHERE sb.conversation_id=c.id AND instr(lower(sm.content),lower(?))>0))":"";
  const searchArgs=query?[query,query,query]:[];
  const ids=(db.prepare(`SELECT c.id FROM conversations c WHERE c.user_id=? AND c.temporary=0 AND c.deleted_at IS NULL AND c.id NOT IN (SELECT conversation_id FROM agent_conversations) ${inactiveSql} ${searchSql} ORDER BY c.updated_at`).all(userId,...inactiveArgs,...searchArgs) as Array<{id:string}>).map(row=>row.id);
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
};
type BranchRow = {
  id: string;
  name: string;
  parent_branch_id: string | null;
  forked_from_message_id: string | null;
  created_at: string;
  updated_at: string;
};
type MessageRow = {
  branch_id: string;
  id: string;
  revision_group_id: string | null;
  role: "user" | "assistant";
  content: string;
  reasoning: string | null;
  reasoning_duration_seconds: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  reasoning_tokens: number | null;
  total_tokens: number | null;
  completion_duration_seconds: number | null;
  time_to_first_token_seconds: number | null;
  prompt_processing_seconds: number | null;
  total_duration_seconds: number | null;
  model_name: string | null;
  agent_kind: string | null;
  routed_model: string | null;
  provider_failures: string | null;
  context_tokens: number | null;
  tool_definition_tokens: number | null;
  context_prefix: string | null;
  agent_run_id: string | null;
  scheduled_task: string | null;
  context_calibration: string | null;
  tool_events: string | null;
  steps: string | null;
  created_at: string;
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
    SELECT bm.branch_id, m.id, m.revision_group_id, m.role, m.content, m.reasoning, m.reasoning_duration_seconds,
           m.input_tokens, m.output_tokens, m.reasoning_tokens, m.total_tokens, m.completion_duration_seconds, m.time_to_first_token_seconds, m.prompt_processing_seconds, m.total_duration_seconds, m.model_name, m.routed_model, m.provider_failures, m.agent_kind, m.context_prefix, m.agent_run_id, m.scheduled_task, m.context_calibration, m.context_tokens, m.tool_definition_tokens, m.tool_events, m.steps, m.created_at
    FROM branch_messages bm
    JOIN messages m ON m.id = bm.message_id
    JOIN branches b ON b.id = bm.branch_id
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
    const values = messagesByBranch.get(row.branch_id) || [];
    values.push({
      id: row.id,
      revisionGroupId: row.revision_group_id ?? undefined,
      role: row.role,
      content: row.content,
      reasoning: row.reasoning ?? undefined,
      reasoningDurationSeconds: row.reasoning_duration_seconds ?? undefined,
      inputTokens: row.input_tokens ?? undefined,
      outputTokens: row.output_tokens ?? undefined,
      reasoningTokens: row.reasoning_tokens ?? undefined,
      totalTokens: row.total_tokens ?? undefined,
      completionDurationSeconds: row.completion_duration_seconds ?? undefined,
      contextTokens: row.context_tokens ?? undefined,
      toolDefinitionTokens: row.tool_definition_tokens ?? undefined,
      timeToFirstTokenSeconds: row.time_to_first_token_seconds ?? undefined,
      promptProcessingSeconds: row.prompt_processing_seconds ?? undefined,
      totalDurationSeconds: row.total_duration_seconds ?? undefined,
      modelName: row.model_name ?? undefined,
      agentKind: row.agent_kind === "notice" || row.agent_kind === "context" ? row.agent_kind : undefined,
      contextPrefix: row.context_prefix ?? undefined,
      agentRunId: row.agent_run_id ?? undefined,
      scheduledTask: parseScheduledTask(row.scheduled_task),
      contextCalibration: parseCalibration(row.context_calibration),
      routedModel: row.routed_model ?? undefined,
      providerFailures: parseProviderFailures(row.provider_failures),
      toolEvents: row.tool_events ? JSON.parse(row.tool_events) : undefined,
      steps: row.steps ? JSON.parse(row.steps) : undefined,
      attachments: attachments.get(row.id),
      createdAt: row.created_at,
    });
    messagesByBranch.set(row.branch_id, values);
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
  return{...parsed,...(conversation.deleted_at?{deletedAt:conversation.deleted_at}:{})};
}

export async function readConversation(id:string,userId:string):Promise<Conversation|null>{return readConversationRecord(id,userId,false);}
export async function readManagedConversation(id:string,userId:string){return readConversationRecord(id,userId,true);}

export async function writeConversation(input: unknown, userId: string, guard?: () => boolean): Promise<Conversation> {
  await Promise.all([ensureLegacyConversationsMigrated(userId), ensureLegacyUploadsMigrated()]);
  const parsed = conversationSchema.parse(input);
  const attachmentIds = parsed.branches.flatMap((branch) => branch.messages.flatMap((message) => message.attachments?.map((attachment) => attachment.id) || []));
  for (const uploadId of new Set(attachmentIds)) {
    if (!db.prepare("SELECT 1 FROM uploads WHERE id = ? AND user_id = ? AND deleted_at IS NULL").get(uploadId, userId)) throw new Error("Conversation contains an inaccessible attachment.");
  }
  storeConversation(parsed, userId, guard);
  return parsed;
}

export async function deleteConversation(id: string, userId: string) {
  await ensureLegacyConversationsMigrated(userId);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("Invalid conversation id");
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
    db.prepare("DELETE FROM conversation_personal WHERE conversation_id = ?").run(id);
    const orphaned = candidates.filter(({ id: uploadId }) => {
      const row = db.prepare("SELECT retained, EXISTS(SELECT 1 FROM message_attachments WHERE upload_id = ?) AS referenced FROM uploads WHERE id = ?").get(uploadId, uploadId) as { retained:number; referenced:number } | undefined;
      return row?.retained !== 1 && row?.referenced !== 1;
    });
    for (const { id: uploadId } of orphaned) db.prepare("DELETE FROM uploads WHERE id = ?").run(uploadId);
    return orphaned.map(({ id: uploadId }) => uploadId);
  })();
  discardChatJobs(userId, id);
  requestLmfSessionSweep();void disposeConversationTools(userId,[id]);
  await Promise.all(orphanedIds.map((uploadId) => deleteUploadFiles(uploadId)));
}

export async function restoreConversation(id:string,userId:string){
  await ensureLegacyConversationsMigrated(userId);if(!/^[a-zA-Z0-9_-]+$/.test(id))throw new Error("Invalid conversation id");
  const result=db.prepare("UPDATE conversations SET deleted_at = NULL, updated_at = ? WHERE id = ? AND user_id = ? AND deleted_at IS NOT NULL").run(new Date().toISOString(),id,userId);
  if(!result.changes)throw Object.assign(new Error("Deleted conversation not found."),{code:"ENOENT"});
}

export async function purgeExpiredConversations(userId:string,retentionDays:number){
  const cutoff=new Date(Date.now()-Math.max(1,Math.min(60,Math.floor(retentionDays)))*86400_000).toISOString();
  const ids=(db.prepare("SELECT id FROM conversations WHERE user_id=? AND deleted_at IS NOT NULL AND deleted_at<=? ORDER BY deleted_at").all(userId,cutoff) as Array<{id:string}>).map(row=>row.id);
  for(const id of ids)await permanentlyDeleteConversation(id,userId);
  return ids.length;
}

export async function deleteAllConversations(userId: string) {
  const conversations = await listConversations(userId);
  for (const conversation of conversations) await deleteConversation(conversation.id, userId);
  await discardTemporaryConversations(userId);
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
  return db.prepare("UPDATE conversations SET system_prompt_overrides = ? WHERE id = ? AND user_id = ? AND deleted_at IS NULL").run(JSON.stringify(prompts), id, userId).changes > 0;
}

/** Pins a saved chat to the top of the history list, or unpins it. */
export function setConversationPinned(id: string, userId: string, pinned: boolean) {
  return db.prepare("UPDATE conversations SET pinned_at = ? WHERE id = ? AND user_id = ? AND temporary = 0 AND deleted_at IS NULL").run(pinned ? new Date().toISOString() : null, id, userId).changes > 0;
}

export async function searchConversations(userId: string, query: string) {
  await ensureLegacyConversationsMigrated(userId);
  const needle = query.trim().slice(0, 200).toLocaleLowerCase();
  if (!needle) return [];
  const rows = db.prepare(`SELECT c.id, c.title, c.active_branch_id AS activeBranchId, b.id AS branchId, b.name AS branchName, m.content
    FROM conversations c JOIN branches b ON b.conversation_id = c.id JOIN branch_messages bm ON bm.branch_id = b.id JOIN messages m ON m.id = bm.message_id
    WHERE c.user_id = ? AND c.temporary = 0 AND c.deleted_at IS NULL AND c.id NOT IN (SELECT conversation_id FROM agent_conversations) ORDER BY c.updated_at DESC, b.position, bm.position`).all(userId) as Array<{id:string;title:string;activeBranchId:string;branchId:string;branchName:string;content:string}>;
  const seen = new Set<string>();
  return rows.filter(row => { const key = row.id + ":" + row.branchId; if (seen.has(key) || !(row.content.toLocaleLowerCase().includes(needle) || row.title.toLocaleLowerCase().includes(needle))) return false; seen.add(key); return true; }).slice(0, 100).map(row => { const at = row.content.toLocaleLowerCase().indexOf(needle); return {...row, content: row.content.slice(Math.max(0, at - 60), Math.max(0, at - 60) + 240), otherBranch: row.branchId !== row.activeBranchId}; });
}

function parseProviderFailures(value: string | null): ProviderFailure[] | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return undefined;
    const items = parsed.flatMap((item): ProviderFailure[] => item && typeof item.provider === "string" && typeof item.error === "string"
      ? [{ provider: item.provider, label: typeof item.label === "string" ? item.label : item.provider, ...(typeof item.model === "string" ? { model: item.model } : {}), error: item.error, auth: item.auth === true, ...(item.rateLimited === true ? { rateLimited: true } : {}) }] : []);
    return items.length ? items : undefined;
  } catch { return undefined; }
}

function parseScheduledTask(value: string | null): StoredMessage["scheduledTask"] {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    if (typeof parsed.id !== "string" || typeof parsed.title !== "string") return undefined;
    return { id: parsed.id, title: parsed.title, ...(typeof parsed.runId === "string" ? { runId: parsed.runId } : {}), ...(parsed.mode === "wake" || parsed.mode === "prompt" ? { mode: parsed.mode } : {}) };
  } catch { return undefined; }
}

function parseCalibration(value: string | null) {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as { real?: unknown; estimated?: unknown; counted?: unknown };
    const real = Number(parsed.real), estimated = Number(parsed.estimated), counted = Number(parsed.counted);
    return [real, estimated, counted].every(item => Number.isFinite(item) && item >= 0) ? { real, estimated, counted } : undefined;
  } catch { return undefined; }
}
