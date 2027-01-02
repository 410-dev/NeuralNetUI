import { runtimeModel } from "./chat/request";
import { canUseModel, readConfig } from "./config";
import { readUserPreferences } from "./auth";
import { chatPromptRecords, keepPromptRecord } from "./personal-store";
import { presetVisibleTo } from "./reasoning-capabilities";
import { canPersonalizeSystemPrompt, readModelSystemPrompts, resolveChatPrompt, type PromptRecord } from "./system-prompt";
import type { Conversation, ModelConfig, ReasoningPreset, UserRole } from "./types";

type Resolved = ReturnType<typeof resolveChatPrompt>;

/** Binds the prompt a chat is given now, or marks the one it already has as used. */
export function bindPrompt(userId: string, conversationId: string, input: { selected: ModelConfig; preset?: ReasoningPreset; allowed: boolean; resolved: Resolved; replace?: boolean }) {
  const { selected, preset, allowed, resolved } = input, stamp = new Date().toISOString();
  const kept = input.replace ? undefined : resolved.record;
  const record: PromptRecord = {
    modelId: selected.id, modelName: selected.name, ...(preset ? { presetId: preset.id, presetName: preset.name } : {}),
    prompt: kept?.prompt ?? resolved.current, source: kept?.source ?? resolved.source, recordedAt: kept?.recordedAt ?? stamp, usedAt: stamp, ...(allowed ? {} : { hidden: true }),
  };
  // Keeping the record is not worth failing a reply for.
  try { keepPromptRecord(userId, conversationId, record); } catch (error) { console.error("The chat's system prompt could not be recorded", error); }
}

async function settingsPrompt(userId: string, role: UserRole, modelId: string, presetId: string | undefined, records: readonly PromptRecord[]) {
  const config = await readConfig();
  const { selected, model } = runtimeModel(config, { modelId }, userId);
  const preset = model.reasoningPresets.find(item => item.id === presetId && presetVisibleTo(item, userId)), allowed = canPersonalizeSystemPrompt(selected, role);
  return { selected, preset, allowed, resolved: resolveChatPrompt({ model, selectedId: selected.id, preset, allowed, personal: readModelSystemPrompts(readUserPreferences(userId))[selected.id], records }) };
}

/** The chat's prompts take the text the settings hold now. */
export async function refreshPrompt(userId: string, role: UserRole, conversationId: string, modelId: string, presetId?: string) {
  bindPrompt(userId, conversationId, { ...await settingsPrompt(userId, role, modelId, presetId, chatPromptRecords(conversationId)), replace: true });
}

/** A chat from before prompts were recorded gets its model's prompt the first time it is opened. */
export async function bindOpenedChat(userId: string, role: UserRole, conversation: Conversation) {
  if (chatPromptRecords(conversation.id).length || !conversation.branches.some(branch => branch.messages.some(message => message.role === "assistant"))) return;
  try { bindPrompt(userId, conversation.id, await settingsPrompt(userId, role, conversation.modelId, conversation.reasoningPresetId, [])); } catch { /* its model is already gone */ }
}

/** The records as their owner may see them: a prompt closed to the account is named without its text. */
export async function shownPromptRecords(userId: string, role: UserRole, conversationId: string): Promise<PromptRecord[]> {
  const config = await readConfig();
  return Promise.all(chatPromptRecords(conversationId).map(async record => {
    const model = config.models.find(item => item.id === record.modelId), available = Boolean(model && canUseModel(model, { id: userId } as never));
    const hidden = model ? !canPersonalizeSystemPrompt(model, role) : record.hidden === true && role !== "admin" && role !== "superadmin";
    const now = available ? await settingsPrompt(userId, role, record.modelId, record.presetId, [record]).catch(() => undefined) : undefined;
    return { ...record, prompt: hidden ? "" : record.prompt, hidden, available, outdated: now?.resolved.outdated ?? false };
  }));
}
