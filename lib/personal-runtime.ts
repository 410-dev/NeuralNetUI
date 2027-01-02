import { readUserPreferences } from "./auth";
import { readPastChat, searchPastChats } from "./chat-reference";
import { activeParts, instructionsPrompt, joinSections, memoryBudget, memoryList, memoryPrompt, namePrompt, type PersonalizationSettings, type PersonalSection, type PersonalSwitches } from "./personalization";
import { addMemory, listMemories, memorySnapshot, readPersonalization, removeMemory, updateMemory } from "./personal-store";
import { PERSONAL_TOOL_PROVIDERS } from "./tools/catalog";
import type { ToolProvider, ToolProviderSource } from "./tools/types";
import type { Locale } from "./types";

/** What personalization adds to one request: text after the system prompt, and the functions that go with it. */
export interface PersonalPlan {
  sections: PersonalSection[];
  text: string;
  /** The memories in the prompt, to be kept with the chat as what it was told. */
  memoryList?: string;
  source: ToolProviderSource;
  /** Ids of the function sets offered. */
  tools: string[];
}

const manifest = (id: string) => PERSONAL_TOOL_PROVIDERS.find(item => item.id === id)!;

/** Wording follows the language the account uses the interface in. */
const languageOf = (userId: string, fallback?: string): Locale => { const saved = readUserPreferences(userId).language; return saved === "ko" || saved === "en" ? saved : fallback === "ko" ? "ko" : "en"; };

const memoryProvider: ToolProvider = {
  manifest: manifest("personal-memory"),
  tools: () => [{ name: "user_memory", description: "Your memories about the user, which are given to you at the start of every chat. add: save one new fact (one short sentence, with enough context to be understood alone). update: correct a memory by id. remove: delete one by id. list: read all of them with their ids. Save on your own when you learn something lasting; say so only if the user asks.",
    inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: { action: { type: "string", enum: ["add", "update", "remove", "list"] }, id: { type: "string", description: "update and remove: the id in square brackets." }, content: { type: "string", description: "add and update: the whole memory, in the user's language." } } } }],
  async execute(_name, args, ctx) {
    const id = String(args.id || "").replace(/^\[|\]$/g, "");
    if (args.action === "add") return { result: { saved: addMemory(ctx.userId, "chat", args.content) } };
    if (args.action === "update") return { result: { saved: updateMemory(ctx.userId, "chat", id, args.content) } };
    if (args.action === "remove") { if (!removeMemory(ctx.userId, "chat", id)) throw new Error("Memory not found."); return { result: { removed: id } }; }
    if (args.action === "list") return { result: { memories: listMemories(ctx.userId, "chat") } };
    throw new Error("action must be add, update, remove or list.");
  },
};

const referenceProvider = (settings: PersonalizationSettings, language: Locale): ToolProvider => ({
  manifest: manifest("chat-reference"),
  // Reading a chat calls a model, often the one this chat is using.
  releasesModelWhileRunning: true,
  tools: () => [
    { name: "search_past_chats", readOnly: true, description: "Find the user's earlier chats with you by words in their titles or messages. Returns ids, titles, dates and a matching line. Use it when the user refers to something from another conversation (\"the plan we made last week\") or when earlier work would help. Without a query it lists the latest chats.",
      inputSchema: { type: "object", additionalProperties: false, properties: { query: { type: "string", description: "A few distinctive words, separated by spaces." }, limit: { type: "integer", minimum: 1, maximum: 20 } } } },
    { name: "read_past_chat", readOnly: true, description: "Read one earlier chat as a summary. Give a focus when you look for something specific.",
      inputSchema: { type: "object", additionalProperties: false, required: ["chat_id"], properties: { chat_id: { type: "string", description: "From search_past_chats." }, focus: { type: "string", description: "What you need to know from it." } } } },
  ],
  async execute(name, args, ctx) {
    if (name === "search_past_chats") return { result: await searchPastChats(ctx.userId, ctx.conversationId, { query: typeof args.query === "string" ? args.query : undefined, limit: Number(args.limit) }, ctx.signal) };
    return { result: await readPastChat(ctx, settings, language, { chatId: String(args.chat_id || ""), focus: typeof args.focus === "string" ? args.focus : undefined }) };
  },
});

/**
 * `fresh`: read the memories again instead of repeating what the chat was told (its prompt cache has gone cold).
 * A temporary chat reads memories but does not write them.
 */
export function personalPlan(input: { userId: string; conversationId?: string; place: "chat" | "agent"; switches?: PersonalSwitches; temporary?: boolean; language?: string; contextWindow?: number; fresh?: boolean }): PersonalPlan {
  const { userId, place } = input, settings = readPersonalization(userId), parts = activeParts(settings, place, input.switches), language = languageOf(userId, input.language);
  const sections: PersonalSection[] = [], add = (id: PersonalSection["id"], text: string) => { if (text) sections.push({ id, text }); };
  if (parts.name) add("name", namePrompt(settings.name, language));
  if (parts.instructions) add("instructions", instructionsPrompt(settings.instructions, language));
  let list: string | undefined;
  const writable = place === "agent" || !input.temporary;
  if (parts.memory) {
    list = (input.fresh || !input.conversationId ? undefined : memorySnapshot(input.conversationId)) ?? memoryList(listMemories(userId, place), memoryBudget(input.contextWindow), language, place === "chat");
    add("memory", memoryPrompt(list, language, writable ? place : undefined));
  }
  // The agent changes its memories with its workboard, so only ordinary chats get the memory function.
  const providers = [...(parts.memory && place === "chat" && writable ? [memoryProvider] : []), ...(parts.reference ? [referenceProvider(settings, language)] : [])];
  return { sections, text: joinSections(sections), ...(list !== undefined ? { memoryList: list } : {}), source: { id: "personalization", providers: () => providers }, tools: providers.map(provider => provider.manifest.id) };
}
