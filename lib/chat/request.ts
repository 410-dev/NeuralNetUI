import { AGENT_UI_SKILL, BROWSER_ONLY_PROVIDERS } from "../agent/policy";
import { aliasBaseModel, aliasWithBaseModel } from "../alias-base-model";
import { canUseModel, readConfig } from "../config";
import { chatFolder, getFolder } from "../drive-tree";
import type { FolderTarget } from "../drive-tree";
import { HIDDEN_MODEL_ERROR, modelHiddenFor } from "../hidden-models";
import { BUILTIN_TOOL_PROVIDERS, isSkillProvider } from "../tools/catalog";
import type { ToolState } from "../tools/state";
import { requestToolState, setStorageFolder } from "../tools/state";
import type { ChatJob, StartChatJobInput } from "./types";

/** The model a request names, with the served model behind it: `base` is what the account is charged for. */
export function runtimeModel(config: Awaited<ReturnType<typeof readConfig>>, input: Pick<StartChatJobInput, "modelId" | "aliasBaseModelId">, userId: string) {
  const selected = config.models.find(model => model.id === input.modelId);
  if (!selected || !canUseModel(selected, { id: userId } as never)) throw new Error("The selected model is unavailable.");
  if (modelHiddenFor(userId, selected.id)) throw new Error(HIDDEN_MODEL_ERROR);
  if (!selected.isAlias) return { selected, model: selected, base: selected };
  const base = aliasBaseModel(selected, config.models, input.aliasBaseModelId);
  if (!base || input.aliasBaseModelId && base.id !== input.aliasBaseModelId || base.visible === false || !canUseModel(base, { id: userId } as never)) throw new Error("The selected alias base model is unavailable.");
  return { selected, base, model: aliasWithBaseModel(selected, base, userId) };
}

/** The language the person reads, as their browser says. */
export const requestLanguage = (client: StartChatJobInput["clientContext"]) => client?.language === "ko" || client?.locale?.toLowerCase().startsWith("ko") ? "ko" : "en";

/** An agent whose tool switches were never saved has every tool at its default, as its settings show. */
export const TOOL_DEFAULTS: ToolState = { version: 2, providers: {} };

/** A scheduled chat run keeps the chat's tools except those only a watching browser can answer. */
export function scheduledToolState(state: ToolState): ToolState {
  return { version: 2, providers: { ...state.providers, ...Object.fromEntries([...BROWSER_ONLY_PROVIDERS].map(id => [id, { ...state.providers[id], enabled: false }])) } };
}

/**
 * The agent's tools: code that runs in the person's browser is not offered to the agent until a virtual computer is
 * available, and automatic runs also leave out what only the person can answer there (questions, location).
 */
export function agentToolState(state: ToolState, autonomous: boolean, mode: "main" | "sub" = "main"): ToolState {
  const off = Object.fromEntries([...BROWSER_ONLY_PROVIDERS].filter(id => autonomous || id === "code-runner").map(id => [id, { ...state.providers[id], enabled: false }]));
  // Of the skills, the agent gets only A2UI Express (recommended, so on unless switched off in the agent settings), and
  // only in its main chat, since nobody sees a subagent's transcript.
  const skills = Object.fromEntries(BUILTIN_TOOL_PROVIDERS.filter(isSkillProvider).map(({ id }) => [id, { ...state.providers[id], enabled: mode === "main" && id === AGENT_UI_SKILL && state.providers[id]?.enabled !== false }]));
  return { version: 2, providers: { ...state.providers, ...off, ...skills } };
}

/**
 * The storage folder of an ordinary chat is kept on the server: whatever a browser (or a scheduled message) sends, a chat
 * that was given a folder stays in it until the person clears it. The agent's sessions carry theirs in their own settings.
 */
export function withChatFolder(state: ToolState, job: Pick<ChatJob, "agent" | "input">): ToolState {
  if (job.agent) return state;
  const folder = chatFolder(job.input.conversationId);
  return folder ? setStorageFolder(state, folder) : state;
}

/** A generated picture is the reply itself, so it is always kept: in the chat's folder when it may write there, else in the root. */
export function generatedImageFolder(job: ChatJob): FolderTarget | undefined {
  const scope = withChatFolder(job.agent ? job.agent.toolState ?? TOOL_DEFAULTS : requestToolState(job.input.tools), job).providers.storage?.folder;
  return scope?.access === "write" && getFolder(job.userId, scope.id) ? { folderId: scope.id } : undefined;
}
