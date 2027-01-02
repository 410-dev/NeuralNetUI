import { readConfig } from "../config";
import { readConversation } from "../conversations";
import { chatFolder } from "../drive-tree";
import { estimateTokens } from "../harness";
import { managedToolsInstalled } from "../managed-tools";
import { effectiveContextWindowTokens } from "../model-context";
import { personalPlan } from "../personal-runtime";
import { chatSwitches } from "../personal-store";
import { normalizePersonalSwitches } from "../personalization";
import { planDisabledToolIds } from "../plans";
import { accountLevels } from "../toolbox";
import { resolveTools, toolSources } from "../tools";
import { withAccountSwitches } from "../tools/levels";
import type { ToolState } from "../tools/state";
import { requestToolState, setStorageFolder } from "../tools/state";
import type { ToolProviderSource, ToolRequestContext } from "../tools/types";
import type { UserRole } from "../types";
import { TOOL_DEFAULTS, agentToolState, requestLanguage, runtimeModel } from "./request";
import type { StartChatJobInput } from "./types";

const overheadCache = new Map<string, { at: number; value: { toolDefinitionTokens: number; systemTokens: number } }>();

/**
 * What every request of a chat carries besides the conversation, estimated before anything is sent: the tool
 * definitions the switched-on tools would offer, and (for the agent's chat) its own system prompt. The context donut
 * shows these from the first message on. Listing MCP tools may call the servers, so results are kept for a minute.
 */
export async function estimateRequestOverhead(userId: string, userRole: UserRole, input: { modelId: string; aliasBaseModelId?: string; tools?: unknown; conversationId?: string; personalization?: unknown; temporary?: boolean; clientContext?: StartChatJobInput["clientContext"]; agent?: { systemPrompt: string; toolState?: ToolState; sources: ToolProviderSource[] } }) {
  const config = await readConfig();
  const { model } = runtimeModel(config, { modelId: input.modelId, aliasBaseModelId: input.aliasBaseModelId }, userId);
  const levels = accountLevels(userId);
  const plain = input.agent ? agentToolState(withAccountSwitches(input.agent.toolState ?? TOOL_DEFAULTS, levels), false) : withAccountSwitches(requestToolState(input.tools), levels);
  const folder = !input.agent && input.conversationId ? chatFolder(input.conversationId) : undefined;
  const state = folder ? setStorageFolder(plain, folder) : plain;
  const conversation = input.conversationId ? await readConversation(input.conversationId, userId).catch(() => undefined) : undefined;
  const history = (conversation?.branches || []).flatMap(branch => branch.messages).flatMap(message => message.toolEvents || []);
  // Only a chat of this account's own says anything about what it was told.
  const own = conversation ? input.conversationId : undefined;
  const personal = personalPlan({ userId, conversationId: own, place: input.agent ? "agent" : "chat", language: input.clientContext?.language, contextWindow: effectiveContextWindowTokens(model, config.models),
    ...(input.agent ? {} : { switches: normalizePersonalSwitches(input.personalization, chatSwitches(userId, own)), temporary: conversation?.temporary ?? input.temporary === true }) });
  // The chat's tool calls are in the key: definitions read on demand join the list.
  const key = JSON.stringify([userId, model.id, input.conversationId || "", input.agent ? input.agent.systemPrompt : "", personal.text, personal.tools, state, history.length]);
  const cached = overheadCache.get(key);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const request: ToolRequestContext = {
      userId, role: userRole, conversationId: input.conversationId || "",
      locale: requestLanguage(input.clientContext),
      clientContext: input.clientContext, config, model, signal: controller.signal,
      history: () => history,
      services: { complete: async () => ({ text: "" }) },
      disabledTools: planDisabledToolIds(userId), managedTools: managedToolsInstalled(userId),
      ...(input.agent ? { agent: { userId, mode: "main" as const, autonomous: false } } : {}),
    };
    const resolved = await resolveTools(request, state, [...toolSources(), ...(input.agent?.sources ?? []), personal.source]);
    const definitions = resolved.definitions;
    // Skill instructions join the system prompt, so they count with it.
    const skillPrompt = resolved.instructions.join("\n\n");
    const value = { toolDefinitionTokens: definitions.length ? estimateTokens(definitions) : 0, systemTokens: (input.agent ? estimateTokens(input.agent.systemPrompt) : 0) + (skillPrompt ? estimateTokens(skillPrompt) : 0) + (personal.text ? estimateTokens(personal.text) : 0) };
    overheadCache.set(key, { at: Date.now(), value });
    if (overheadCache.size > 500) overheadCache.delete(overheadCache.keys().next().value!);
    return value;
  } finally { clearTimeout(timer); }
}
