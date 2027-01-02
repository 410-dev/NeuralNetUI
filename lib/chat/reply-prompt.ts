import { applyContextState, type ContextState } from "../context-state";
import { loadContextState } from "../context-store";
import { harnessCompletion, HISTORICAL_SUMMARY_PREFIX } from "../harness-runtime";
import { managedToolsInstalled } from "../managed-tools";
import { effectiveContextWindowTokens } from "../model-context";
import { personalPlan, type PersonalPlan } from "../personal-runtime";
import { chatSwitches, keepMemorySnapshot, memorySnapshot } from "../personal-store";
import { planDisabledToolIds } from "../plans";
import { readRoleTurns } from "../role-turns";
import { readSystemPromptOverrides } from "../system-prompt";
import { accountLevels } from "../toolbox";
import { resolveTools, toolSources, type ResolvedTools } from "../tools";
import { withAccountSwitches } from "../tools/levels";
import { requestToolState, type ToolState } from "../tools/state";
import type { ToolRequestContext } from "../tools/types";
import type { ChatWaitPhase, HarnessSettings } from "../types";
import { promptCacheCold, traceAgentToolRecords } from "./prompt-cache";
import type { ReplyRequest } from "./reply-request";
import { agentToolState, requestLanguage, scheduledToolState, TOOL_DEFAULTS, withChatFolder } from "./request";
import { setWaitPhase } from "./transcript";
import type { ChatJob, UpstreamMessage } from "./types";
import { upstreamMessages } from "./upstream";

/** What the model is given: the chat as messages, the system prompt in front of it, and the tools it may call. */
export type ReplyPrompt = {
  systemPrompt: string;
  messages: UpstreamMessage[];
  /** The branch's stored summary, dropped details and edits, which are already applied to `messages`. */
  contextState?: ContextState;
  tools: ResolvedTools;
  harnessContext: HarnessContext;
};
/** What the harness's own model calls (summaries, titles) run with. */
export type HarnessContext = Parameters<typeof harnessCompletion>[0];

export async function composePrompt(job: ChatJob, request: ReplyRequest, harness: HarnessSettings): Promise<ReplyPrompt> {
  const personal = await personalPart(job, request);
  const systemPrompt = [request.systemPrompt, personal.text].filter(Boolean).join("\n\n");
  const { messages, contextState } = await chatMessages(job, request, systemPrompt, harness);
  const harnessContext: HarnessContext = { config: request.config, model: request.model, userId: job.userId, sessionId: job.input.conversationId, signal: job.controller.signal, onPhase: (phase: ChatWaitPhase) => setWaitPhase(job, phase) };
  const tools = await offeredTools(job, request, harnessContext, personal);
  return { ...withInstructions(messages, systemPrompt, tools.instructions.join("\n\n")), contextState, tools, harnessContext };
}

/** What the person told every model, after the model's own prompt (and the agent's). */
async function personalPart(job: ChatJob, { config, connection, model }: ReplyRequest) {
  const { conversationId, clientContext } = job.input;
  const personal = personalPlan({
    userId: job.userId, conversationId, place: job.agent ? "agent" : "chat", language: clientContext?.language, contextWindow: effectiveContextWindowTokens(model, config.models),
    ...(job.agent ? {} : { switches: chatSwitches(job.userId, conversationId), temporary: job.conversation.temporary === true }),
    fresh: memorySnapshot(conversationId) !== undefined && await promptCacheCold(job, connection.driver),
  });
  if (personal.memoryList !== undefined) keepMemorySnapshot(job.userId, conversationId, personal.memoryList);
  return personal;
}

/** The chat as the model receives it: shaped by the branch's context state (summary, dropped details, context-view edits). */
async function chatMessages(job: ChatJob, { config, connection, model, selected, ownPromptAllowed }: ReplyRequest, systemPrompt: string, harness: HarnessSettings) {
  let contextState: ContextState | undefined;
  if (job.agent?.mode === "main") {
    try { await traceAgentToolRecords(job, connection.driver, harness.compactKeepTurns); }
    catch (error) { console.warn("Agent tool records were not summarized:", error instanceof Error ? error.message : error); }
  }
  try { contextState = loadContextState(job.input.branchId); } catch (error) { console.warn("Context state could not be read:", error); }
  const applied = applyContextState(job.input.messages.map(message => ({ ...message, reasoning: message.reasoning_content })), contextState);
  const input = { ...job.input, messages: applied.entries.map(({ message: { reasoning, ...message } }) => ({ ...message, ...(reasoning ? { reasoning_content: reasoning } : { reasoning_content: undefined }) })) };
  // Role turn markers (experimental): the chat's own switch for this model, only while the workspace allows them and
  // the account may personalize this model's prompts. The agent keeps its own message format.
  const roleTurns = !job.agent && ownPromptAllowed && config.harnessSettings?.roleTurnsEnabled === true ? readRoleTurns(readSystemPromptOverrides(job.conversation.systemPromptOverrides), selected.id) : undefined;
  const messages = await upstreamMessages(input, job.userId, systemPrompt, config.toolSettings, model, roleTurns);
  if (!applied.summary) return { messages, contextState };
  const systems = messages.findLastIndex(message => message.role === "system") + 1;
  return { messages: [...messages.slice(0, systems), { role: "system", content: `${HISTORICAL_SUMMARY_PREFIX}${applied.summary}` }, ...messages.slice(systems)], contextState };
}

/** The switches of this reply's tools: the agent's or the request's own, with the account's levels and the chat's folder. */
function replyToolState(job: ChatJob): ToolState {
  const levels = accountLevels(job.userId), switched = (state: ToolState) => withAccountSwitches(state, levels);
  if (job.agent) return withChatFolder(agentToolState(switched(job.agent.toolState ?? TOOL_DEFAULTS), job.agent.autonomous, job.agent.mode), job);
  const state = switched(requestToolState(job.input.tools));
  // A scheduled run has no browser to answer questions, report a location or run code in.
  return withChatFolder(job.scheduled ? scheduledToolState(state) : state, job);
}

/** Every provider the request switched on and the server allows, fixed for the whole reply. */
async function offeredTools(job: ChatJob, { config, model }: ReplyRequest, harnessContext: HarnessContext, personal: PersonalPlan): Promise<ResolvedTools> {
  const { conversationId, clientContext, modelId, reasoningPresetId } = job.input, { agent, scheduled } = job;
  const scheduledRun = scheduled ? { scheduleId: scheduled.scheduleId, runId: scheduled.runId } : agent?.scheduledRun;
  const toolState = replyToolState(job);
  const context: ToolRequestContext = {
    userId: job.userId, role: job.userRole, conversationId,
    locale: requestLanguage(clientContext),
    clientContext, config, model, signal: job.controller.signal,
    history: () => [...job.conversation.branches.flatMap(branch => branch.messages), job.message].flatMap(message => message.toolEvents || []),
    services: { complete: (id, effort, prompt, input, maxTokens) => harnessCompletion(harnessContext, id || modelId, effort, prompt, input, maxTokens) },
    disabledTools: planDisabledToolIds(job.userId),
    managedTools: managedToolsInstalled(job.userId),
    ...(agent ? { gate: agent.gate, agent: { userId: job.userId, mode: agent.mode, runId: agent.runId, autonomous: agent.autonomous } } : {}),
    selection: { modelId, ...(reasoningPresetId ? { reasoningPresetId } : {}) },
    ...(scheduledRun ? { scheduledRun } : {}),
    toolState,
  };
  const tools = await resolveTools(context, toolState, [...toolSources(), ...(agent?.sources ?? []), personal.source]);
  job.unavailableTools = tools.unavailable;
  for (const dropped of tools.rejected) console.warn(`Tool ${dropped.name} from ${dropped.provider} was not offered: ${dropped.reason}.`);
  return tools;
}

/** Enabled skills teach the model how to use their functions: their instructions follow the system prompt. */
function withInstructions(messages: UpstreamMessage[], systemPrompt: string, instructions: string) {
  if (!instructions) return { messages, systemPrompt };
  const extended = [systemPrompt, instructions].filter(Boolean).join("\n\n");
  const rest = systemPrompt && messages[0]?.role === "system" ? messages.slice(1) : messages;
  return { messages: [{ role: "system", content: extended }, ...rest], systemPrompt: extended };
}
