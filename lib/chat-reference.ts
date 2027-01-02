import { connectionForModel } from "./connection-drivers";
import { canUseModel } from "./config";
import { chatsHolding, excerptAround, holdsForm, searchForms } from "./conversation-search";
import { readConversation } from "./conversations";
import { db } from "./database";
import { estimateTokens } from "./harness";
import { effectiveContextWindowTokens } from "./model-context";
import { assertPlanAccess } from "./plans";
import { defaultSummaryPrompt, type PersonalizationSettings } from "./personalization";
import type { ToolCallContext } from "./tools/types";
import type { Locale, ModelConfig, StoredMessage } from "./types";

/**
 * Earlier chats for a model: a search that returns titles and matching lines, and a reading that returns a summary.
 * Only the person's ordinary chats are open to it: temporary and deleted ones and the agent's sessions are not.
 */
const ORDINARY = "c.user_id = ? AND c.temporary = 0 AND c.deleted_at IS NULL AND c.id NOT IN (SELECT conversation_id FROM agent_conversations)";
const MAX_TERMS = 6, MAX_RESULTS = 20;

function excerpt(text: string, term: string) {
  const { start, text: part } = excerptAround(text, term, 60, 200);
  return `${start > 0 ? "…" : ""}${part.replace(/\s+/g, " ").trim()}${start + 200 < text.length ? "…" : ""}`;
}

export async function searchPastChats(userId: string, currentId: string, input: { query?: string; limit?: number }, signal?: AbortSignal) {
  const limit = Math.max(1, Math.min(MAX_RESULTS, Math.floor(Number(input.limit)) || 8));
  const terms = [...new Set(String(input.query || "").toLowerCase().split(/\s+/).filter(Boolean))].slice(0, MAX_TERMS);
  type Row = { id: string; title: string; updatedAt: string };
  if (!terms.length) return { chats: (db.prepare(`SELECT c.id, c.title, c.updated_at AS updatedAt FROM conversations c WHERE ${ORDINARY} AND c.id <> ? ORDER BY c.updated_at DESC LIMIT ?`).all(userId, currentId, limit) as Row[]).map(row => ({ chat_id: row.id, title: row.title, updated_at: row.updatedAt })) };
  const found = new Map<string, Row & { hits: string[] }>();
  const all = db.prepare(`SELECT c.id, c.title, c.updated_at AS updatedAt FROM conversations c WHERE ${ORDINARY} AND c.id <> ?`).all(userId, currentId) as Row[];
  for (const term of terms) for await (const row of chatsHolding(all, term, signal)) { const known = found.get(row.id); if (known) known.hits.push(term); else found.set(row.id, { ...row, hits: [term] }); }
  const line = (id: string, term: string) => { const forms = searchForms(term); return db.prepare(`SELECT content FROM messages WHERE conversation_id = ? AND ${holdsForm("content", forms)} ORDER BY created_at DESC LIMIT 1`).get(id, ...forms); };
  // Chats with more of the words first, then the newest.
  const best = [...found.values()].sort((left, right) => right.hits.length - left.hits.length || right.updatedAt.localeCompare(left.updatedAt));
  return { total: best.length, chats: best.slice(0, limit).map(row => {
    const term = [...row.hits].sort((left, right) => right.length - left.length)[0], match = line(row.id, term) as { content: string } | undefined;
    return { chat_id: row.id, title: row.title, updated_at: row.updatedAt, ...(match ? { excerpt: excerpt(match.content, term) } : {}) };
  }) };
}

/** What was said, and only that: no tool calls or results, no reasoning, no lines the system added. */
export function chatTranscript(messages: readonly StoredMessage[], language: Locale) {
  const names = language === "ko" ? { user: "사용자", assistant: "모델" } : { user: "User", assistant: "Model" };
  return messages.filter(message => !message.agentKind && message.content.trim()).map(message => `[${names[message.role]}]\n${message.content.trim()}`);
}

/** Splits a transcript into parts of at most `budget` tokens. A message longer than that is cut into pieces. */
export function transcriptParts(turns: readonly string[], budget: number) {
  const parts: string[] = [];
  let current = "", size = 0;
  for (const turn of turns) {
    let rest = turn;
    while (rest) {
      const tokens = estimateTokens(rest);
      if (size + tokens <= budget) { current += (current ? "\n\n" : "") + rest; size += tokens; break; }
      if (current) { parts.push(current); current = ""; size = 0; continue; }
      const cut = Math.max(1, Math.floor(rest.length * budget / tokens * .9));
      parts.push(rest.slice(0, cut)); rest = rest.slice(cut);
    }
  }
  if (current) parts.push(current);
  return parts;
}

const MAX_PARTS = 8;
/**
 * The most one summarizing request reads. Local models read slowly and a request has two minutes, so a long chat is
 * read in several requests rather than one that fills the window.
 */
const MAX_PART_TOKENS = 20_000;

/** The model that summarizes: the one the person set, else the one answering this chat. */
function summaryModel(ctx: ToolCallContext, settings: PersonalizationSettings): ModelConfig {
  const { config, model, userId } = ctx;
  if (settings.summaryModelId) {
    const chosen = config.models.find(item => item.id === settings.summaryModelId);
    // Not replaced by another one: it may have been chosen so that whole chats stay on one server.
    if (!chosen || !canUseModel(chosen, { id: userId } as never)) throw new Error("The model set for summarizing chats (Personalization) is no longer available. Ask the user to choose another one.");
    return chosen;
  }
  const connection = connectionForModel(config.connections, model)?.id;
  return config.models.find(item => !item.isAlias && item.sourceModel === model.sourceModel && connectionForModel(config.connections, item)?.id === connection) || model;
}

export async function readPastChat(ctx: ToolCallContext, settings: PersonalizationSettings, locale: Locale, input: { chatId: string; focus?: string }) {
  const { userId, config } = ctx;
  if (input.chatId === ctx.conversationId) throw new Error("That is this chat; you already have it.");
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(input.chatId) || !db.prepare(`SELECT 1 FROM conversations c WHERE c.id = ? AND ${ORDINARY}`).get(input.chatId, userId)) throw new Error("Chat not found. Use a chat_id from search_past_chats.");
  const chat = await readConversation(input.chatId, userId);
  const branch = chat?.branches.find(item => item.id === chat.activeBranchId) || chat?.branches[0];
  const turns = chatTranscript(branch?.messages || [], locale);
  if (!chat || !turns.length) return { chat_id: input.chatId, title: chat?.title, summary: locale === "ko" ? "이 채팅에는 읽을 내용이 없습니다." : "This chat has no text." };
  const model = summaryModel(ctx, settings), served = model.isAlias ? config.models.find(item => !item.isAlias && (item.id === model.sourceModel || item.sourceModel === model.sourceModel)) || model : model;
  assertPlanAccess(userId, served.id, served.sourceModel);
  const prompt = settings.summaryPrompt.trim() || defaultSummaryPrompt(locale);
  const window = effectiveContextWindowTokens(model, config.models) || 32_000, output = Math.max(512, Math.min(4096, Math.floor(window * .1)));
  const budget = Math.max(1000, Math.min(MAX_PART_TOKENS, Math.floor(window * .4) - output - estimateTokens(prompt)));
  let parts = transcriptParts(turns, budget), skipped = 0;
  // A very long chat: its beginning and its latest part say most.
  if (parts.length > MAX_PARTS) { skipped = parts.length - MAX_PARTS; parts = [parts[0], ...parts.slice(1 - MAX_PARTS)]; }
  const focus = input.focus?.trim().slice(0, 500);
  let summary = "";
  for (const [index, part] of parts.entries()) {
    ctx.signal.throwIfAborted();
    const text = [`title: ${chat.title}`, `updated_at: ${chat.updatedAt}`, focus && `focus: ${focus}`, parts.length > 1 && `part: ${index + 1}/${parts.length}`,
      summary && `<summary_so_far>\n${summary}\n</summary_so_far>`, `<chat>\n${part}\n</chat>`,
      summary && (locale === "ko" ? "지금까지의 요약에 이 부분을 합쳐 하나의 요약으로 다시 쓰세요." : "Write one summary that joins the summary so far with this part.")].filter(Boolean).join("\n");
    summary = (await ctx.services.complete(model.id, "off", prompt, text, output)).text;
  }
  return { chat_id: chat.id, title: chat.title, updated_at: chat.updatedAt, messages: turns.length, summarized_by: model.name, ...(skipped ? { note: `${skipped} middle parts of this very long chat were not read.` } : {}), summary };
}
