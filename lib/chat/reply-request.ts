import { readUserPreferences } from "../auth";
import { readConfig } from "../config";
import { connectionForModel } from "../connection-drivers";
import type { RoutedConnection } from "../connection-routing";
import { DEFAULT_HARNESS_SETTINGS } from "../harness";
import { reasoningEffort } from "../model-edits";
import { chatPromptRecords } from "../personal-store";
import { bindPrompt } from "../prompt-records";
import { presetVisibleTo } from "../reasoning-capabilities";
import { readPersonalSampling, resolveSampling } from "../sampling-params";
import { canPersonalizeSystemPrompt, readModelSystemPrompts, readSystemPromptOverrides, resolveChatPrompt } from "../system-prompt";
import { effectiveThinkingTags, normalizeThinkingTags } from "../thinking-tags";
import type { ConnectionConfig } from "../types";
import { runtimeModel } from "./request";
import type { ChatJob } from "./types";

/** The settings and the model of a reply, fixed when it starts. Throws when this account or server cannot answer with it. */
export async function chooseModel(job: ChatJob) {
  let config = await readConfig();
  // The agent compacts at its own threshold and never retitles its chats.
  if (job.agent) config = { ...config, harnessSettings: { ...(config.harnessSettings || DEFAULT_HARNESS_SETTINGS), contextMode: "compacting", compactThreshold: job.agent.compactPercent, titleEnabled: false } };
  if (job.input.messages.some((message) => (message.attachments?.length || 0) > config.toolSettings.maxAttachmentsPerMessage)) throw new Error(`A message exceeds the configured ${config.toolSettings.maxAttachmentsPerMessage}-attachment limit.`);
  const { model, selected, base } = runtimeModel(config, job.input, job.userId);
  job.message = { ...job.message, modelName: selected.name };
  job.thinkingTags = effectiveThinkingTags(normalizeThinkingTags(model.thinkingTags)); job.thinkingTagsCross = model.thinkingTagsCross === true;
  // Whether earlier reasoning goes back to the model is the administrator's per-model choice, never the request's.
  job.input = { ...job.input, sendReasoning: (selected.rememberReasoning ?? base.rememberReasoning) === true };
  const configured = connectionForModel(config.connections, model);
  if (!configured) throw new Error("The selected model's connection is unavailable.");
  if (configured.disabled) throw new Error("The selected model's server is disabled.");
  return { config, model, selected, base, configured };
}

/** All a reply needs to ask its model: who answers, where, how, and with which system prompt. */
export type ReplyRequest = ReturnType<typeof describeRequest>;

/** `route` is the address chosen for this reply; backup addresses serve the same models, so it is used for every round. */
export function describeRequest(job: ChatJob, { config, model, selected, base }: Awaited<ReturnType<typeof chooseModel>>, route: RoutedConnection<ConnectionConfig>) {
  const preset = model.reasoningPresets.find((item) => item.id === job.input.reasoningPresetId && presetVisibleTo(item, job.userId));
  const effort = reasoningEffort(model, preset);
  const preferences = readUserPreferences(job.userId);
  // Inference parameters: the served model, an alias, the template, then the account's own values where allowed.
  const sampling = resolveSampling({ served: base, alias: selected.isAlias ? selected : undefined, preset, modelId: selected.id, personal: readPersonalSampling(preferences.modelSamplingParams), userEditable: config.samplingUserEditable === true });
  // This chat's prompt, then the account's prompt for the model, then the server default — where the model allows it.
  const ownPromptAllowed = canPersonalizeSystemPrompt(selected, job.userRole);
  // A chat keeps the prompt it was given; the agent's sessions follow the settings as they are.
  const resolved = resolveChatPrompt({ model, selectedId: selected.id, preset, allowed: ownPromptAllowed, personal: readModelSystemPrompts(preferences)[selected.id], session: readSystemPromptOverrides(job.conversation.systemPromptOverrides), ...(job.agent ? {} : { records: chatPromptRecords(job.input.conversationId) }) });
  if (!job.agent) bindPrompt(job.userId, job.input.conversationId, { selected, preset, allowed: ownPromptAllowed, resolved });
  return {
    config, model, selected, base, route, connection: route.connection, preset, effort, sampling, ownPromptAllowed,
    /** The served model the account is charged for. */
    chargeModelId: base.id,
    systemPrompt: job.agent ? [resolved.prompt, job.agent.systemPrompt].filter(Boolean).join("\n\n") : resolved.prompt,
  };
}
