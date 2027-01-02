import { accountLevels } from "./toolbox";
import { withAccountSwitches } from "./tools/levels";
import { progressEvent } from "./inference-progress";
import { HIDDEN_MODEL_ERROR, modelHiddenFor } from "./hidden-models";
import { readRoleTurns, wrapUserTurn, type RoleTurns } from "./role-turns";
import { nativeChatResponse, observeLmStudioPrefill } from "./lm-studio-progress";
import { blindOverflowStep, CONTINUE_AFTER_DROP_PROMPT, contextOverflowDetails, DEFAULT_HARNESS_SETTINGS, estimateTokens, measuredContextInput, textWeight, weightTokens, onlyOutputTooLarge, outputRoom, projectedInputTokens, rollingMessages, contextThresholdReached, usesCompactionThreshold, VISUAL_TOOL_CONTENT_PREFIX } from "./harness";
import { contextUsage } from "./context-usage";
import { harnessCompletion, prepareContext, compactForResume, compactToolContext, dropContextDetails, rollContext, HISTORICAL_SUMMARY_PREFIX, type CompactionRecord, type CompactionUpdate } from "./harness-runtime";
import { applyContextState, messageBeforeKeptTurns, type ContextState } from "./context-state";
import { compactionRunning, loadContextState, updateContextState } from "./context-store";
import { effectiveContextWindowTokens } from "./model-context";
import { db } from "./database";
import { registerChatDisposal } from "./chat-disposal";
import { presetEffortValue, reasoningEffort } from "./model-edits";
import { presetVisibleTo } from "./reasoning-capabilities";
import { restoreToolHistory, settlePendingTools } from "./conversation-messages";
import { readSsePayload } from "./stream-protocol";
import { canUseModel, readConfig } from "./config";
import { aliasBaseModel, aliasWithBaseModel } from "./alias-base-model";
import { ChatConflictError, discardReply, readConversation, renameConversation, replyingChat, saveReply, setConversationSystemPrompts } from "./conversations";
import { DEFAULT_REPETITION_SETTINGS, detectTextRepetition, detectToolCallRepetition, normalizeRepetitionSettings, toolArgumentText, type RepetitionFinding, type RepetitionSettings } from "./repetition.ts";
import { readUpload, readUploadModelContent, saveGeneratedImage } from "./uploads";
import { chatFolder, getFolder, setChatFolder, type FolderTarget } from "./drive-tree";
import { chatEndpoint, chatHeaders, connectionForModel, connectionRoot, envApiKey, hasModelResidency, hasNativeModelControl } from "./connection-drivers";
import { chatFetcher, providerRequestBody, templateEffortFallback } from "./provider-requests.ts";
import type { ConnectionConfig, ConnectionDriver } from "./types";
import { agentConversation } from "./agent/store";
import { AGENT_UI_SKILL, BROWSER_ONLY_PROVIDERS } from "./agent/policy";
import type { ToolGate, ToolProviderSource } from "./tools/types";
import { describeModelError, ModelServerError, providerMessage } from "./model-errors";
import { createStreamStats, describeStreamFailure, noteChunk, noteRecord } from "./stream-diagnostics";
import { routedModelLabel, deleteRemoteLmfSession, forgetLmfSession, isLmfSessionGone, LMF_SESSION_HEADER, lmfChargedInput, lmfErrorFailures, lmfPayloadFailures, lmfSessionFrom, lmfSessionTtlMs, saveLmfSession, storedLmfSession, type LmfFailure } from "./lmf";
import { connectionEndpoints, routeConnection } from "./connection-routing";
import { readPersonalSampling, resolveSampling, samplingRequestFields, type SamplingParams } from "./sampling-params";
import { createResidencyAdapter } from "./residency-adapter";
import { modelResidency } from "./residency-runtime";
import { progressFetch, SERVER_RESPONSE_TIMEOUT_MS, withSlowProgress } from "./chat-progress";
import { resolveTools, toolSources } from "./tools";
import { managedToolsInstalled } from "./managed-tools";
import { BUILTIN_TOOL_PROVIDERS, isSkillProvider, streamingPhaseFor } from "./tools/catalog";
import { requestToolState, setStorageFolder, type ToolState } from "./tools/state";
import type { ToolExecution, ToolRequestContext } from "./tools/types";
import type { ChatWaitPhase, Conversation, MessageStep, ModelConfig, StoredMessage, ToolEvent, ToolSettings, UserRole } from "./types";
import type { ModelContentPart } from "./document-processing";
import { promises as fs } from "node:fs";
import { assertRoomForChat } from "./storage-usage";
import { acquirePlanAdmission, assertPlanAccess, planDisabledToolIds, clearLiveTokenUsage, recordTokenUsage, releasePlanAdmission, remainingPlanOutputTokens, setLiveTokenUsage } from "./plans";
import { generateCompatibleImage } from "./image-generation";
import { createThinkingSplitter, effectiveThinkingTags, normalizeThinkingTags, type ThinkingTag } from "./thinking-tags";
import { canPersonalizeSystemPrompt, readModelSystemPrompts, readSystemPromptOverrides, resolveChatPrompt } from "./system-prompt";
import { personalPlan } from "./personal-runtime";
import { chatPromptRecords, chatSwitches, keepMemorySnapshot, memorySnapshot, setChatSwitches } from "./personal-store";
import { bindPrompt } from "./prompt-records";
import { normalizePersonalSwitches } from "./personalization";
import { readUserPreferences } from "./auth";

type InputMessage = { id?: string; role: "user" | "assistant" | "system"; content: string; contextPrefix?: string; reasoning_content?: string; toolEvents?: ToolEvent[]; attachments?: Array<{ id: string }> };
type UpstreamMessage = { role: string; content: unknown; reasoning_content?: string; tool_calls?: unknown; tool_call_id?: string; name?: string };
type ToolCall = { id: string; function: { name: string; arguments: string }; type: "function" };
type JobStatus = "running" | "waiting" | "completed" | "stopped" | "error";

export type ChatJobSnapshot = {
  /** A routing model's error whose failed accounts the reply's card already lists: the chat shows no error toast for it. */
  errorInCard?: boolean;
  conversationId: string;
  branchId: string;
  status: JobStatus;
  message: StoredMessage;
  error?: string;
  waitPhase?: ChatWaitPhase;
  waitProgress?: number;
  /** The latest loop found in this response; the client offers to stop, retry or ignore it. */
  repetition?: RepetitionFinding;
  /** Server clock (epoch ms) when the current wait phase began, for a live "n seconds" label. */
  waitPhaseStartedAt?: number;
  /** Tools this reply goes without because their server or computer does not answer; the model was told as well. */
  unavailableTools?: Array<{ name: string; reason: string }>;
  /** Server clock when this snapshot was made, so the browser can correct for its own clock. */
  serverTime: number;
};

export type StartChatJobInput = {
  conversationId: string;
  branchId: string;
  assistantMessageId: string;
  revisionGroupId?: string;
  modelId: string;
  /** Current per-chat base for an alias. Omitted models use the alias recommendation. */
  aliasBaseModelId?: string;
  reasoningPresetId?: string;
  /** This chat's own system prompts by model id, then reasoning preset id. */
  systemPromptOverrides?: Record<string, Record<string, string>>;
  /** This chat's personalization switches. Left out (older clients, scheduled runs): the stored ones. */
  personalization?: unknown;
  sendReasoning?: boolean;
  /** Tool switches for this request: the provider format, or the legacy switch object from older clients. */
  tools?: ToolState | Record<string, unknown>;
  messages: InputMessage[];
  clientContext?: { timeZone?: string; locale?: string; language?: "en" | "ko" };
};

export function runtimeModel(config: Awaited<ReturnType<typeof readConfig>>, input: Pick<StartChatJobInput, "modelId" | "aliasBaseModelId">, userId: string) {
  const selected = config.models.find(model => model.id === input.modelId);
  if (!selected || !canUseModel(selected, { id: userId } as never)) throw new Error("The selected model is unavailable.");
  if (modelHiddenFor(userId, selected.id)) throw new Error(HIDDEN_MODEL_ERROR);
  if (!selected.isAlias) return { selected, model: selected, base: selected };
  const base = aliasBaseModel(selected, config.models, input.aliasBaseModelId);
  if (!base || input.aliasBaseModelId && base.id !== input.aliasBaseModelId || base.visible === false || !canUseModel(base, { id: userId } as never)) throw new Error("The selected alias base model is unavailable.");
  return { selected, base, model: aliasWithBaseModel(selected, base, userId) };
}

/** Set by the agent runtime for its main chat and subagent sessions. */
export type AgentJobOptions = {
  mode: "main" | "sub";
  runId?: string;
  /** No one started this turn: tool calls follow the agent's automatic-run rules. */
  autonomous: boolean;
  /** Appended to the model's system prompt. */
  systemPrompt: string;
  /** Compaction threshold (share of the context window) that replaces the harness setting. */
  compactPercent: number;
  /** Tools on for this session; missing means the request's own. */
  toolState?: ToolState;
  /** Extra tool sources (the agent's own tools). */
  sources: ToolProviderSource[];
  gate?: ToolGate;
  /** A running tool call is cancelled after this long (time spent waiting for approval does not count). */
  toolTimeoutMs?: number;
  /**
   * Called once when the reply ends, however it ends. `looped` means it was stopped for repeating itself before any tool
   * had run, and was discarded: it can be written again. With `loop` alone the reply, with what its tools did, was kept.
   */
  onSettled?: (result: { status: JobStatus; content: string; error?: string; looped?: boolean; loop?: RepetitionFinding; usage?: { input: number; output: number }; modelName?: string }) => void;
  /** Set when a scheduled task started this subagent run. */
  scheduledRun?: { scheduleId: string; runId: string };
};

/** Set by the scheduler when a scheduled task wakes a normal chat. Nobody started the turn, so it does not take the account's one-reply slot. */
export type ScheduledJobOptions = {
  scheduleId: string;
  runId: string;
  /** Put on the reply, so the chat shows which task it answers. */
  mark?: StoredMessage["scheduledTask"];
  onSettled?: (result: { status: JobStatus; content: string; error?: string; messageId: string }) => void;
};

const requestLanguage = (client: StartChatJobInput["clientContext"]) => client?.language === "ko" || client?.locale?.toLowerCase().startsWith("ko") ? "ko" : "en";

/** One open connection that watches a reply. */
type Viewer = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  /** It has not read the last frame yet, and newer ones were left out since `stalledAt`. */
  stalledAt?: number;
};

type ChatJob = {
  agent?: AgentJobOptions;
  scheduled?: ScheduledJobOptions;
  /** Set when an agent reply was stopped for repeating itself: it is dropped from the chat so it can be regenerated. */
  agentLoop?: RepetitionFinding;
  /** The loop found in the answer being streamed, in an agent reply whose tools already ran: only that answer is asked for again. */
  turnLoop?: RepetitionFinding;
  /** Where the answer being streamed starts in the message's texts. */
  turnStart?: { content: number; reasoning: number };
  /** Gives the model slot back while a person is asked; the next request takes one again. */
  releaseSlot?: () => void;
  /** Providers whose tools this reply goes without, e.g. a computer that is off. */
  unavailableTools?: Array<{ name: string; reason: string }>;
  /** Tokens every request of this reply used, as the server reported them (input includes cache reads). */
  usageTotals?: { input: number; output: number };
  /** One controller per running tool call, so a single call can be cancelled without stopping the reply. */
  toolAborts?: Map<string, { controller: AbortController; reason?: string }>;
  /** Set for LMFuseFramework connections: the session this chat continues, created on the first turn. */
  lmf?: { connection: ConnectionConfig; model: string; sessionId?: string; names?: Pick<ModelConfig, "routeDisplayNames">; router?: boolean };
  userId: string;
  userRole: UserRole;
  input: StartChatJobInput;
  status: JobStatus;
  message: StoredMessage;
  conversation: Conversation;
  controller: AbortController;
  viewers: Set<Viewer>;
  /** Size (bytes) and time of the last frame, which set the pace of the next. */
  lastFrame: { size: number; at: number };
  waiting: Map<string, (value: unknown) => void>;
  error?: string;
  waitPhase?: ChatWaitPhase;
  waitProgress?: number;
  discarded?: boolean;
  unregister?: () => void;
  expiryTimer?: ReturnType<typeof setTimeout>;
  persistTimer?: ReturnType<typeof setTimeout>;
  broadcastTimer?: ReturnType<typeof setTimeout>;
  broadcastDue?: number;
  repetitionRules: RepetitionSettings;
  /** Start/end pairs that mark reasoning inside the model's text, from the served model. */
  thinkingTags?: ThinkingTag[];
  thinkingTagsCross?: boolean;
  repetition?: RepetitionFinding;
  repetitionCheck: { size: number; at: number };
  startedAt: number;
  waitPhaseStartedAt?: number;
  /** The prompt-processing stage that just ended, waiting to be stamped on the reasoning step that follows it. */
  lastPromptSeconds?: number;
};

declare global {
  var neuralChatJobs: Map<string, ChatJob> | undefined;
}

const jobs = globalThis.neuralChatJobs ?? new Map<string, ChatJob>();
globalThis.neuralChatJobs = jobs;
const encoder = new TextEncoder();

function parseArguments(value: string) { try { return JSON.parse(value || "{}") ?? {}; } catch { return { _invalidJson: value }; } }
function token(value: unknown) { return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined; }
function usageFrom(payload: Record<string, unknown>) {
  const value = payload.usage as Record<string, unknown> | undefined; if (!value) return {};
  const details = (value.completion_tokens_details || value.output_tokens_details) as Record<string, unknown> | undefined;
  return {
    inputTokens: token(value.prompt_tokens ?? value.input_tokens), outputTokens: token(value.completion_tokens ?? value.output_tokens),
    reasoningTokens: token(details?.reasoning_tokens), totalTokens: token(value.total_tokens),
    cachedTokens: token((value.prompt_tokens_details as Record<string, unknown> | undefined)?.cached_tokens),
    // LMFuseFramework (0.3.8+): the conversation's size as the last model call saw it. prompt_tokens adds up every
    // call the CLI made for this request, so it can be several times the context.
    contextInputTokens: token(value.context_tokens),
  };
}

/**
 * The agent's tools: code that runs in the person's browser is not offered to the agent until a virtual computer is
 * available, and automatic runs also leave out what only the person can answer there (questions, location).
 */
/** The agent always watches for loops: when every rule is off in harness settings it uses the defaults. */
function agentRepetitionRules(rules: RepetitionSettings, agent: boolean): RepetitionSettings {
  return agent && !Object.values(rules).some(rule => rule.enabled) ? DEFAULT_REPETITION_SETTINGS : rules;
}

/** Cancels one running tool call; the model receives a "cancelled" result and the reply continues. */
export function cancelChatTool(job: ChatJob, toolCallId: string, reason = "cancelled by the person") {
  const entry = job.toolAborts?.get(toolCallId);
  if (!entry || entry.controller.signal.aborted) return false;
  entry.reason = reason; entry.controller.abort();
  return true;
}

/** An agent whose tool switches were never saved has every tool at its default, as its settings show. */
const TOOL_DEFAULTS: ToolState = { version: 2, providers: {} };

/** A scheduled chat run keeps the chat's tools except those only a watching browser can answer. */
function scheduledToolState(state: ToolState): ToolState {
  return { version: 2, providers: { ...state.providers, ...Object.fromEntries([...BROWSER_ONLY_PROVIDERS].map(id => [id, { ...state.providers[id], enabled: false }])) } };
}

function agentToolState(state: ToolState, autonomous: boolean, mode: "main" | "sub" = "main"): ToolState {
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
function withChatFolder(state: ToolState, job: Pick<ChatJob, "agent" | "input">): ToolState {
  if (job.agent) return state;
  const folder = chatFolder(job.input.conversationId);
  return folder ? setStorageFolder(state, folder) : state;
}

/** A generated picture is the reply itself, so it is always kept: in the chat's folder when it may write there, else in the root. */
function generatedImageFolder(job: ChatJob): FolderTarget | undefined {
  const scope = withChatFolder(job.agent ? job.agent.toolState ?? TOOL_DEFAULTS : requestToolState(job.input.tools), job).providers.storage?.folder;
  return scope?.access === "write" && getFolder(job.userId, scope.id) ? { folderId: scope.id } : undefined;
}

/** Keeps the session id LMFuseFramework named for this chat, for the next turn and the next request. */
function rememberLmfSession(job: ChatJob, sessionId: string | undefined) {
  // Saving on every turn also marks the session as used now, which restarts its TTL.
  if (!job.lmf || !sessionId) return;
  job.lmf.sessionId = sessionId;
  try { saveLmfSession(job.input.conversationId, job.lmf.connection.id, job.lmf.model, sessionId); }
  catch (error) { console.error("Unable to store the LMFuseFramework session", error); }
}

/** Appends streamed text to the open step of the same kind, or opens a new one. */
function appendStep(job: ChatJob, kind: "reasoning" | "content", text: string) {
  if (!text) return;
  const steps = job.message.steps ? [...job.message.steps] : [];
  const last = steps.at(-1);
  if (last && last.kind === kind) steps[steps.length - 1] = { ...last, text: last.text + text };
  else {
    steps.push(kind === "reasoning" ? { kind, text, startedAt: Date.now(), ...(job.lastPromptSeconds ? { promptSeconds: roundTenth(job.lastPromptSeconds) } : {}) } : { kind, text });
    job.lastPromptSeconds = undefined;
  }
  job.message = { ...job.message, steps };
}

const roundTenth = (seconds: number) => Math.round(seconds * 10) / 10;

/**
 * Times wait phases. Leaving a prompt-processing stage adds it to the message's total and keeps it for the reasoning
 * step that follows; stages are not merged, so each one is shown on its own.
 */
function trackPhase(job: ChatJob, next?: ChatWaitPhase) {
  if (job.waitPhase === next) return;
  const now = Date.now();
  if (job.waitPhase === "processing-prompt" && job.waitPhaseStartedAt) {
    const seconds = Math.max(0, (now - job.waitPhaseStartedAt) / 1000);
    job.message = { ...job.message, promptProcessingSeconds: roundTenth((job.message.promptProcessingSeconds || 0) + seconds) };
    job.lastPromptSeconds = seconds;
  }
  job.waitPhaseStartedAt = next ? now : undefined;
}

/** Stamps how long the whole response took, from the request reaching the server. */
function stampTotalDuration(job: ChatJob) {
  job.message = { ...job.message, totalDurationSeconds: roundTenth(Math.max(0, (Date.now() - job.startedAt) / 1000)) };
}

function pushStep(job: ChatJob, step: MessageStep) {
  if (step.kind === "tools") job.lastPromptSeconds = undefined;
  job.message = { ...job.message, steps: [...(job.message.steps || []), step] };
}

/** Stamps the reasoning step that just ended with how long it ran. */
function closeReasoningStep(job: ChatJob, seconds: number) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    const step = steps[index];
    if (step.kind === "reasoning") {
      // Measured on the same clock the live counter uses (from the step's start), so the finished time never reads lower.
      const wall = step.startedAt !== undefined ? (Date.now() - step.startedAt) / 1000 : 0;
      if (step.seconds === undefined) { steps[index] = { ...step, seconds: Math.max(1, Math.ceil(Math.max(seconds, wall))) }; job.message = { ...job.message, steps }; }
      return;
    }
    if (step.kind === "content" || step.kind === "tools") return;
  }
}

/** Fills the compaction step opened when the phase began, or opens a finished one. */
function completeCompaction(job: ChatJob, record: CompactionRecord) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  const open = steps.findLastIndex(step => step.kind === "compaction" && step.seconds === undefined);
  const current = open >= 0 && steps[open].kind === "compaction" ? steps[open] : undefined;
  const seconds = Math.max(1, Math.round(record.seconds));
  const finished: MessageStep = { kind: "compaction", seconds, startedAt: current?.startedAt ?? Date.now() - seconds * 1000,
    ...(record.method ? { method: record.method } : {}), ...(record.savedTokens !== undefined ? { savedTokens: Math.round(record.savedTokens) } : {}),
    ...(record.summary ? { summary: record.summary } : {}), ...(record.reasoning ? { reasoning: record.reasoning } : {}), ...(current?.retainedToolIds?.length ? { retainedToolIds: current.retainedToolIds } : {}) };
  if (open >= 0) steps[open] = finished; else steps.push(finished);
  job.message = { ...job.message, steps };
}

/** Streams the compaction model into the same open transcript fold that completion finalizes. */
function updateCompaction(job: ChatJob, record: CompactionUpdate) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  let open = steps.findLastIndex(step => step.kind === "compaction" && step.seconds === undefined);
  if (open < 0) { steps.push({ kind: "compaction", startedAt: Date.now() }); open = steps.length - 1; }
  const current = steps[open];
  const retainedToolIds = current.kind === "compaction" ? current.retainedToolIds : undefined;
  const startedAt = current.kind === "compaction" ? current.startedAt ?? Date.now() : Date.now();
  steps[open] = { kind: "compaction", startedAt, ...(record.summary ? { summary: record.summary } : {}), ...(record.reasoning ? { reasoning: record.reasoning } : {}), ...(retainedToolIds?.length ? { retainedToolIds } : {}) };
  job.message = { ...job.message, steps }; broadcast(job);
}

/** Mark the newest tool observation as retained while keeping the fold in chronological order. */
function beginToolCompaction(job: ChatJob) {
  const steps = job.message.steps ? [...job.message.steps] : [];
  if (steps.some(step => step.kind === "compaction" && step.seconds === undefined)) return;
  const latestTools = steps.findLastIndex(step => step.kind === "tools");
  const retainedToolIds = latestTools >= 0 && steps[latestTools].kind === "tools" ? steps[latestTools].ids : [];
  steps.push({ kind: "compaction", startedAt: Date.now(), ...(retainedToolIds.length ? { retainedToolIds } : {}) });
  job.message = { ...job.message, steps };
}

function snapshot(job: ChatJob): ChatJobSnapshot {
  return { conversationId: job.input.conversationId, branchId: job.input.branchId, status: job.status, message: job.message, waitPhase: job.waitPhase, waitProgress: job.waitProgress, ...(job.repetition ? { repetition: job.repetition } : {}), ...(job.unavailableTools?.length ? { unavailableTools: job.unavailableTools } : {}), ...(job.waitPhase && job.waitPhaseStartedAt ? { waitPhaseStartedAt: job.waitPhaseStartedAt } : {}), serverTime: Date.now(), ...(job.error ? { error: job.error } : {}), ...(job.error && job.lmf?.router && job.message.providerFailures?.length ? { errorInCard: true } : {}) };
}

/** Whether a tool of this reply has run. From then on the reply is never written again from the start: its effects are real. */
const toolsRan = (job: ChatJob) => (job.message.toolEvents || []).some(event => event.completedAt);
/** The model's own arguments: what the server added for a card starts with an underscore. */
const ownArguments = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith("_"))) : value;
const finishedCalls = (job: ChatJob) => (job.message.toolEvents || []).filter(event => event.completedAt).map(event => ({ name: event.name, arguments: ownArguments(event.arguments), result: event.result }));

/**
 * Looks for a loop in the reasoning, the answer, the tool calls made so far and the arguments of calls still
 * streaming. Runs at most every 120 new characters or second; a new or grown finding is broadcast. An agent's reply has
 * no one to press "retry": it stops here, and true means that the answer being streamed has to be cut.
 */
function inspectRepetition(job: ChatJob, streamingCalls: Iterable<ToolCall> = [], force = false): boolean {
  const rules = job.repetitionRules;
  if (job.agentLoop || job.discarded || !Object.values(rules).some(rule => rule.enabled)) return false;
  const calls = [...streamingCalls];
  const size = job.message.content.length + (job.message.reasoning?.length || 0) + calls.reduce((sum, call) => sum + call.function.arguments.length, 0) + (job.message.toolEvents?.length || 0) * 1000;
  const now = Date.now();
  if (!force && size - job.repetitionCheck.size < 120 && now - job.repetitionCheck.at < 1000) return false;
  job.repetitionCheck = { size, at: now };
  const argumentText = calls.map(call => toolArgumentText(call.function.arguments)).join("\n\n");
  // What an agent says again in each round of tools is not a loop; its repeated calls are judged by their results.
  const from = job.agent ? job.turnStart : undefined;
  const found = detectTextRepetition((job.message.reasoning || "").slice(from?.reasoning ?? 0), "reasoning", rules)
    || detectTextRepetition(job.message.content.slice(from?.content ?? 0), "content", rules)
    || (job.agent ? undefined : detectToolCallRepetition(finishedCalls(job), rules))
    || (argumentText ? detectTextRepetition(argumentText, "tool", rules) : undefined);
  if (!found || found.id === job.repetition?.id && found.count === job.repetition.count) return false;
  if (!job.agent) { job.repetition = found; broadcast(job, true); return false; }
  // The cut text is not saved anywhere, so the loop is logged for diagnosis.
  console.warn(`Agent reply stopped for repeating itself (${job.input.conversationId}): ${found.segment}/${found.kind} x${found.count}: ${JSON.stringify(found.sample)}`
    + ` · tools so far: ${(job.message.toolEvents || []).map(event => event.name).join(", ") || "none"}`);
  if (toolsRan(job)) { job.turnLoop = found; return true; }
  // Nothing has happened yet: the whole reply is discarded and the agent runtime writes it again.
  job.agentLoop = found; job.controller.abort();
  return false;
}

function setWaitPhase(job: ChatJob, phase?: ChatWaitPhase) {
  if (job.discarded || job.controller.signal.aborted || !["running", "waiting"].includes(job.status) || job.waitPhase === phase) return;
  trackPhase(job, phase); job.waitPhase = phase; job.waitProgress = undefined;
  if (phase === "compacting-context" && !(job.message.steps || []).some(step => step.kind === "compaction" && step.seconds === undefined)) pushStep(job, { kind: "compaction" });
  broadcast(job, true);
}

function setWaitProgress(job: ChatJob, phase: ChatWaitPhase, progress: number) {
  if (job.discarded || job.controller.signal.aborted || job.status !== "running" || !Number.isFinite(progress)) return;
  const percent = Math.round(Math.max(0, Math.min(1, progress)) * 100);
  if (job.waitPhase === phase && job.waitProgress === percent) return;
  trackPhase(job, phase); job.waitPhase = phase; job.waitProgress = percent;
  // A cached prompt may finish inside the text stream's 80ms batching interval.
  // Publish progress transitions before the first output clears them.
  broadcast(job, true);
}

const frameOf = (value: ChatJobSnapshot | "done") => encoder.encode(`data: ${value === "done" ? "[DONE]" : JSON.stringify(value)}\n\n`);
const inProgress = (job: ChatJob) => job.status === "running" || job.status === "waiting";

const FRAME_MS = 80, MAX_FRAME_MS = 2_000, MAX_URGENT_FRAME_MS = 500;
/** Every frame is the whole reply, so a long one is sent less often: about this much per second to each viewer. */
const FRAME_BYTES_PER_SECOND = 300_000, SMALL_FRAME_BYTES = 20_000;
/** Connections that watch one reply, and how long one may leave a frame unread before it is closed (it can connect again). */
const MAX_VIEWERS = 32, STALLED_VIEWER_MS = 60_000;

/** When the next frame is due. Urgent ones (a phase, a tool, a card) do not wait unless the reply is large. */
function frameDue(job: ChatJob, urgent: boolean, now = Date.now()) {
  const { size, at } = job.lastFrame, pace = size / FRAME_BYTES_PER_SECOND * 1000;
  if (urgent) return size < SMALL_FRAME_BYTES ? now : Math.max(now, at + Math.min(MAX_URGENT_FRAME_MS, pace));
  return Math.max(now + FRAME_MS, at + Math.min(MAX_FRAME_MS, pace));
}

function broadcast(job: ChatJob, immediate = false) {
  if (job.discarded) return;
  if (inProgress(job)) {
    schedulePersist(job);
    const now = Date.now(), due = frameDue(job, immediate, now);
    if (due > now) {
      if (job.broadcastTimer && job.broadcastDue! <= due) return;
      if (job.broadcastTimer) clearTimeout(job.broadcastTimer);
      job.broadcastDue = due;
      job.broadcastTimer = setTimeout(() => { job.broadcastTimer = undefined; publish(job); }, due - now);
      return;
    }
  }
  if (job.broadcastTimer) { clearTimeout(job.broadcastTimer); job.broadcastTimer = undefined; }
  publish(job);
}

/** The frame for the reply as it is now; every viewer gets the same bytes. */
function currentFrame(job: ChatJob) {
  const frame = frameOf(snapshot(job));
  job.lastFrame = { size: frame.length, at: Date.now() };
  return frame;
}

/**
 * Sends the reply to everyone who reads along. A viewer that has not read its last frame is passed over, so that nothing
 * piles up for it: it gets the newest state once it reads again (see subscribeToChatJob), and is closed if it never does.
 */
function publish(job: ChatJob) {
  if (job.discarded || !job.viewers.size) return;
  const frame = currentFrame(job), now = Date.now();
  for (const viewer of [...job.viewers]) {
    try {
      if ((viewer.controller.desiredSize ?? 0) > 0) { viewer.controller.enqueue(frame); viewer.stalledAt = undefined; }
      else if (now - (viewer.stalledAt ??= now) > STALLED_VIEWER_MS) { job.viewers.delete(viewer); viewer.controller.error(new Error("The viewer stopped reading.")); }
    } catch { job.viewers.delete(viewer); }
  }
}

/** Adds the accounts LMFuseFramework reports as failed to the reply (each one once, across the reply's requests). */
function noteProviderFailures(job: ChatJob, failures: LmfFailure[] | undefined) {
  if (!failures?.length) return;
  const known = job.message.providerFailures || [];
  const added = failures.filter(item => !known.some(other => other.provider === item.provider && other.model === item.model && other.error === item.error));
  if (!added.length) return;
  job.message = { ...job.message, providerFailures: [...known, ...added].slice(-12) };
  broadcast(job, true);
}

/**
 * The error for a model server's refusal. For LMFuseFramework the body's failed accounts are kept on the reply
 * and the readable `error.message` becomes the error text instead of the raw JSON body.
 */
function upstreamError(job: ChatJob, detail: string, status: number) {
  if (job.lmf) {
    noteProviderFailures(job, lmfErrorFailures(detail, job.lmf.names));
    try {
      const message = (JSON.parse(detail) as { error?: { message?: unknown } })?.error?.message;
      if (typeof message === "string" && message.trim()) return new Error(message.trim());
    } catch { /* not JSON: the body as it is */ }
  }
  return new ModelServerError(detail || `Model server responded with ${status}`, status, detail);
}

async function persist(job: ChatJob) {
  if (job.persistTimer) { clearTimeout(job.persistTimer); job.persistTimer = undefined; }
  const { conversationId, branchId } = job.input, current = () => !job.discarded && jobs.get(conversationId) === job;
  // A looping reply is written again from the start, so nothing of it stays.
  if (job.agentLoop) discardReply(job.userId, conversationId, job.message.id, current);
  else saveReply(job.userId, conversationId, branchId, job.message, current);
}

function schedulePersist(job: ChatJob) {
  if (job.persistTimer) return;
  job.persistTimer = setTimeout(() => { job.persistTimer = undefined; void persist(job).catch(() => undefined); }, 350);
}

function finishViewers(job: ChatJob) {
  for (const { controller, stalledAt } of job.viewers) {
    try {
      // The last state is for everyone, also for one that is still behind.
      if (stalledAt !== undefined && !job.discarded) controller.enqueue(currentFrame(job));
      controller.enqueue(frameOf("done")); controller.close();
    } catch { /* disconnected browser */ }
  }
  job.viewers.clear();
}

async function upstreamMessages(input: StartChatJobInput, userId: string, systemPrompt: string, settings: ToolSettings, model: ModelConfig, roleTurns?: RoleTurns): Promise<UpstreamMessage[]> {
  const converted = await Promise.all(input.messages.filter((message) => message.content || message.attachments?.length || message.toolEvents?.length).map(async (message) => {
    const attachments = message.role === "user" ? message.attachments || [] : [];
    const attachmentContent = attachments.length ? (await Promise.all(attachments.map(({ id }) => readUploadModelContent(id, userId, settings, model)))).flat() : [];
    if (model.imageInput === false && attachmentContent.some(part => part.type === "image_file" || part.type === "image_url")) throw new Error("The selected model does not accept image input.");
    // The agent chat's time line goes in front of what was written (also after a context-view edit of the text).
    const written = message.contextPrefix ? `${message.contextPrefix}\n${message.content}` : message.content;
    // Role turn markers go around the whole user text, also when the message is only attachments.
    const text = roleTurns?.enabled && message.role === "user" ? wrapUserTurn(written, roleTurns) : written;
    const content = attachments.length ? [...(text ? [{ type: "text", text }] : []), ...attachmentContent] : text;
    return restoreToolHistory({ role: message.role, content, toolEvents: message.toolEvents, ...(input.sendReasoning && message.role === "assistant" && message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}) });
  }));
  return [...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []), ...converted.flat()];
}

/** OpenAI-compatible HTTP has no local-file primitive; materialize only for that fallback path. */
async function materializeImageFiles(body: Record<string, unknown>) {
  const messages = Array.isArray(body.messages) ? body.messages as UpstreamMessage[] : [];
  const converted = await Promise.all(messages.map(async message => {
    if (!Array.isArray(message.content)) return message;
    const content = await Promise.all(message.content.map(async (part: Record<string, unknown>) => {
      if (part.type !== "image_file" || typeof part.file_path !== "string" || typeof part.mime_type !== "string") return part;
      const data = await fs.readFile(part.file_path);
      return { type:"image_url", image_url:{ url:`data:${part.mime_type};base64,${data.toString("base64")}` }, ...(part._neural_context_tokens ? { _neural_context_tokens:part._neural_context_tokens } : {}) };
    }));
    return { ...message, content };
  }));
  return { ...body, messages:converted };
}

const EMPTY_CALL_TOKENS = estimateTokens({ id: "", type: "function", function: { name: "", arguments: "" } });

async function streamTurn(job: ChatJob, body: Record<string, unknown>, headers: Record<string, string>, native?: { baseUrl: string; effort?: string; sampling?: SamplingParams }, allowProgress = false, threshold?: number, baseInput?: number, chargeModelId?: string, pollLmStudioStatus = false) {
  const turnController = new AbortController();
  const signal = AbortSignal.any([job.controller.signal, turnController.signal]);
  const prefillTimerController = new AbortController();
  let prefillSeen = false; let outputStarted = false; let statusPollStarted = false;
  setWaitPhase(job, "preparing-response");
  const statusPollController = new AbortController();
  const stopStatusPoll = () => statusPollController.abort();
  const startStatusPoll = () => {
    if (!pollLmStudioStatus || !native || statusPollStarted || signal.aborted) return;
    statusPollStarted = true;
    void observeLmStudioPrefill(native.baseUrl, String(body.model), AbortSignal.any([signal, statusPollController.signal]), () => {
      if (outputStarted || prefillSeen) return;
      prefillSeen = true;
      prefillTimerController.abort();
      setWaitPhase(job, "processing-prompt");
      stopStatusPoll();
    }, headers.Authorization).catch(() => undefined);
  };
  const setResponsePhase = (phase: ChatWaitPhase) => {
    if (prefillSeen && !outputStarted && (phase === "preparing-response" || phase === "waiting-server")) return;
    setWaitPhase(job, phase);
  };
  let response: Response;
  const stats = createStreamStats();
  try {
    const nativeResponse = native ? await nativeChatResponse({ baseUrl: native.baseUrl, authorization: headers.Authorization, model: String(body.model), messages: body.messages as UpstreamMessage[], effort: native.effort, sampling: native.sampling, maxTokens: body.max_tokens as number | undefined, tools: body.tools as Parameters<typeof nativeChatResponse>[0]["tools"], signal, onInferenceStart: startStatusPoll }) : undefined;
    const httpBody: Record<string, unknown> = nativeResponse ? body : await materializeImageFiles(body);
    if (!nativeResponse) startStatusPoll();
    const driver = (typeof body._driver === "string" ? body._driver : "openai") as ConnectionDriver;
    const send = () => progressFetch(String(body._endpoint), {
      method: "POST", signal,
      // An LMFuseFramework chat continues its session; the first turn asks the server to open one.
      headers: job.lmf ? { ...headers, [LMF_SESSION_HEADER]: job.lmf.sessionId || "new" } : headers,
      body: JSON.stringify(providerRequestBody(driver, Object.fromEntries(Object.entries(httpBody).filter(([key]) => key !== "_endpoint" && key !== "_driver"))), (key, value) => key === "_neural_context_tokens" ? undefined : value),
    }, setResponsePhase, "preparing-response", chatFetcher(driver), SERVER_RESPONSE_TIMEOUT_MS, prefillTimerController.signal);
    response = nativeResponse || await send();
    if (!response.ok && !nativeResponse && typeof httpBody.reasoning_effort === "string") {
      // The chat template refused this reasoning value before inference: retry once with the nearest one it takes.
      const detail = await response.text();
      const fallback = templateEffortFallback(detail, httpBody.reasoning_effort);
      if (fallback === undefined) throw upstreamError(job, detail, response.status);
      console.warn(`[chat] ${String(body.model)}: chat template refused reasoning_effort "${httpBody.reasoning_effort}"; retrying with ${fallback ? `"${fallback}"` : "no value"}`);
      if (fallback) httpBody.reasoning_effort = fallback; else delete httpBody.reasoning_effort;
      response = await send();
    }
    if (!response.ok && job.lmf?.sessionId) {
      const detail = await response.text();
      // The stored session was closed or expired on the server: start a new one from the full history this request carries.
      if (!isLmfSessionGone(response.status, detail)) throw upstreamError(job, detail, response.status);
      forgetLmfSession(job.input.conversationId, job.lmf.connection.id, job.lmf.model); job.lmf.sessionId = undefined;
      response = await send();
    }
    if (!response.ok) throw upstreamError(job, await response.text(), response.status);
    rememberLmfSession(job, lmfSessionFrom(response.headers));
    if (!response.body) throw new Error("The model server returned no response stream.");
  } catch (error) { stopStatusPoll(); throw error; }
  stats.headersAt = Date.now();
  const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
  const calls = new Map<number, ToolCall>(); let content = ""; let reasoning = ""; let usage: Record<string, number | undefined> = {};
  let visibleStarted: number | undefined; let visibleEnded: number | undefined; let reasoningStarted: number | undefined; let reasoningEnded: number | undefined;
  let compact = false;
  const inputEstimate = projectedInputTokens(estimateTokens(body.messages) + estimateTokens(body.tools || []), baseInput);
  let terminated = false; let sawPayload = false; let finishReason: string | undefined;
  // Running weights of what was written: counting the whole text again for every token made long replies slow.
  let writtenWeight = 0; let callWeight = 0;
  // Servers that omit usage are charged the local estimate; a live copy feeds manual usage refreshes.
  let chargedUsage = { inputTokens: 0, outputTokens: 0 };
  const thinking = createThinkingSplitter(job.thinkingTags ?? effectiveThinkingTags(undefined), { cross: job.thinkingTagsCross });
  const emitText = (contentDelta: string, reasoningDelta: string) => {
    const now = performance.now();
    if (contentDelta || reasoningDelta) { visibleStarted ??= now; visibleEnded = now; }
    if (reasoningDelta) { reasoningStarted ??= now; reasoningEnded = now; }
    content += contentDelta; reasoning += reasoningDelta; writtenWeight += textWeight(contentDelta) + textWeight(reasoningDelta);
    if (contentDelta || reasoningDelta) {
      outputStarted = true; stopStatusPoll();
      setWaitPhase(job, undefined);
      job.message = { ...job.message, content: job.message.content + contentDelta, reasoning: (job.message.reasoning || "") + reasoningDelta };
      appendStep(job, "reasoning", reasoningDelta);
      if (contentDelta) { closeReasoningStep(job, (reasoningEnded ?? now) - (reasoningStarted ?? now) > 0 ? ((reasoningEnded ?? now) - (reasoningStarted ?? now)) / 1000 : 1); appendStep(job, "content", contentDelta); }
      broadcast(job);
    }
  };
  const readPayload = (payload: Record<string, unknown>) => {
    sawPayload = true;
    if (job.lmf) {
      rememberLmfSession(job, lmfSessionFrom(undefined, payload));
      // LMF names the accounts that failed before the one answering, in a chunk without choices.
      const failures = lmfPayloadFailures(payload, job.lmf.names);
      if (failures) { noteProviderFailures(job, failures); if (!Array.isArray(payload.choices) || !payload.choices.length) return; }
    }
    const progress = allowProgress ? progressEvent(payload) : undefined;
    if (progress && !content && !reasoning && !calls.size) {
      if (progress.phase === "processing-prompt") { prefillSeen = true; prefillTimerController.abort(); stopStatusPoll(); }
      setWaitProgress(job, progress.phase, progress.progress); return;
    }
    if (payload.type === "tool_call.name") {
      outputStarted = true; stopStatusPoll();
      setWaitPhase(job, streamingPhaseFor(String(payload.name || ""))); return;
    }
    // LMF writes an emulated tool call whole at the end; meanwhile it names the tool being written.
    const lmfToolCall = (payload.lmf as { tool_call?: { name?: unknown } } | undefined)?.tool_call;
    if (lmfToolCall && typeof lmfToolCall.name === "string") {
      outputStarted = true; stopStatusPoll();
      setWaitPhase(job, streamingPhaseFor(lmfToolCall.name)); return;
    }
    if (!prefillSeen && !outputStarted) setWaitPhase(job, "preparing-response");
    usage = { ...usage, ...usageFrom(payload) };
    const choices = Array.isArray(payload.choices) ? payload.choices as Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }> : [];
    if (choices[0]?.finish_reason) finishReason = String(choices[0].finish_reason);
    const delta = choices[0]?.delta || {};
    const rawContent = typeof delta.content === "string" ? delta.content : "";
    const rawReasoning = typeof (delta.reasoning_content ?? delta.reasoning) === "string" ? String(delta.reasoning_content ?? delta.reasoning) : "";
    // Tags the server left in the text, or a reply it put wholly into reasoning, are sorted here.
    for (const piece of [...thinking.push("reasoning", rawReasoning), ...thinking.push("content", rawContent)]) emitText(piece.kind === "content" ? piece.text : "", piece.kind === "reasoning" ? piece.text : "");
    if (Array.isArray(delta.tool_calls)) for (const part of delta.tool_calls as Array<Record<string, unknown>>) {

      outputStarted = true; stopStatusPoll();
      const index = typeof part.index === "number" ? part.index : calls.size;
      const fn = part.function as Record<string, unknown> | undefined;
      const previous = calls.get(index) || { id: "", type: "function" as const, function: { name: "", arguments: "" } };
      const id = typeof part.id === "string" ? part.id : "", name = typeof fn?.name === "string" ? fn.name : "", args = typeof fn?.arguments === "string" ? fn.arguments : "";
      callWeight += textWeight(id) + textWeight(name) + textWeight(args);
      calls.set(index, { id: `${previous.id}${id}` || `tool-${crypto.randomUUID()}`, type: "function", function: { name: `${previous.function.name}${name}`, arguments: `${previous.function.arguments}${args}` } });
      // One phase per delta: clearing and re-setting it would broadcast twice for every argument token.
      setWaitPhase(job, streamingPhaseFor(calls.get(index)?.function.name || ""));
    }
    if ((rawContent || rawReasoning || Array.isArray(delta.tool_calls)) && inspectRepetition(job, calls.values())) { terminated = true; turnController.abort(); }
    const outputEstimate = weightTokens(writtenWeight) + weightTokens(0) + Math.ceil(callWeight) + calls.size * EMPTY_CALL_TOKENS;
    const used = Math.max(inputEstimate, measuredContextInput(usage, inputEstimate, !!job.lmf) ?? 0) + Math.max(outputEstimate, usage.outputTokens ?? 0, usage.reasoningTokens ?? 0);
    chargedUsage = { inputTokens: job.lmf ? lmfChargedInput(job.lmf.connection, usage.inputTokens ?? inputEstimate, usage.cachedTokens) : usage.inputTokens ?? inputEstimate, outputTokens: usage.outputTokens ?? outputEstimate };
    if (chargeModelId) setLiveTokenUsage(job.userId, job.message.id, chargeModelId, chargedUsage.inputTokens, chargedUsage.outputTokens);
    job.message.contextTokens = used;
    if (threshold && used >= threshold) { compact = true; terminated = true; turnController.abort(); }
  };
  const consume = (record: string) => {
    noteRecord(stats, record);
    const data = record.split(/\r?\n/).filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n").trim();
    if (!data) return;
    let payload: ReturnType<typeof readSsePayload>;
    try { payload = readSsePayload(data); }
    catch (error) {
      // An error event of an LMF stream names the accounts that failed.
      if (job.lmf) noteProviderFailures(job, lmfErrorFailures(data, job.lmf.names));
      throw error;
    }
    if (payload === "done") terminated = true;
    else readPayload(payload);
  };
  try {
    while (!terminated) {
      const { done, value } = await withSlowProgress(() => reader.read(), () => setResponsePhase("waiting-server"), SERVER_RESPONSE_TIMEOUT_MS, outputStarted ? undefined : prefillTimerController.signal); if (done) break;
      noteChunk(stats, value.byteLength);
      buffer += decoder.decode(value, { stream: true }); const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
      for (const record of records) { consume(record); if (terminated) break; }
    }
    buffer += decoder.decode();
    if (!terminated && buffer.trim()) consume(buffer);
    for (const piece of thinking.flush()) emitText(piece.kind === "content" ? piece.text : "", piece.kind === "reasoning" ? piece.text : "");
    if (!sawPayload || !terminated && !finishReason) throw new Error("The model response stream ended before completion.");
  } catch (error) {
    if (error instanceof Error && contextOverflowDetails(error) && Boolean(content || reasoning || calls.size))
      Object.assign(error, { neuralPartialOutput: true });
    // A user stop or a context-threshold cut is expected; anything else is logged with the stream's timing.
    if (!signal.aborted) console.warn(describeStreamFailure(stats, error, {
      conversation: job.input.conversationId, model: String(body.model), lmfSession: job.lmf?.sessionId,
      host: (() => { try { return new URL(String(body._endpoint)).host; } catch { return undefined; } })(),
      sawPayload, outputStarted,
    }));
    // A stopped or failed stream still consumed the tokens the server already produced.
    if (chargeModelId && sawPayload) recordTokenUsage(job.userId, chargeModelId, chargedUsage.inputTokens, chargedUsage.outputTokens);
    throw error;
  } finally {
    stopStatusPoll();
    if (chargeModelId) clearLiveTokenUsage(job.userId, job.message.id);
    setWaitPhase(job, undefined);
    await reader.cancel().catch(() => undefined); reader.releaseLock();
  }
  return {
    content, reasoning, calls: [...calls.values()], usage, chargedUsage, compact, finishReason,
    visibleDurationSeconds: visibleStarted === undefined ? undefined : Math.max(.001, ((visibleEnded || performance.now()) - visibleStarted) / 1000),
    reasoningDurationSeconds: reasoningStarted === undefined ? 0 : Math.max(.001, ((reasoningEnded || performance.now()) - reasoningStarted) / 1000),
  };
}

function addToolEvent(job: ChatJob, call: ToolCall): ToolEvent {
  const event: ToolEvent = {
    id: call.id,
    name: call.function.name,
    status: "calling",
    reasoningOffset: job.message.reasoning?.length || 0,
    arguments: parseArguments(call.function.arguments),
    startedAt: new Date().toISOString(),
  };
  job.message = { ...job.message, toolEvents: [...(job.message.toolEvents || []), event] }; broadcast(job, true); return event;
}

/** Some servers number their calls anew in every answer. An id used before in this chat would name two calls at once. */
function uniqueCallIds(job: ChatJob, calls: ToolCall[]): ToolCall[] {
  const used = new Set([...job.conversation.branches.flatMap(branch => branch.messages), job.message].flatMap(message => message.toolEvents || []).map(event => event.id));
  return calls.map(call => {
    const id = used.has(call.id) ? `tool-${crypto.randomUUID()}` : call.id;
    used.add(id);
    return id === call.id ? call : { ...call, id };
  });
}

function updateToolEvent(job: ChatJob, id: string, patch: Partial<ToolEvent>) {
  job.message = { ...job.message, toolEvents: (job.message.toolEvents || []).map((event) => event.id === id ? { ...event, ...patch } : event) }; broadcast(job, true);
}

function waitForBrowser(job: ChatJob, call: ToolCall) {
  job.controller.signal.throwIfAborted();
  // A person may take hours to answer, and others wait for the model meanwhile.
  job.releaseSlot?.();
  job.status = "waiting"; updateToolEvent(job, call.id, { status: "waiting" });
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => { job.waiting.delete(call.id); reject(new DOMException("Stopped", "AbortError")); };
    job.waiting.set(call.id, (value) => {
      job.controller.signal.removeEventListener("abort", abort); job.waiting.delete(call.id); job.status = "running";
      // Input has been accepted: immediately replace the approval/question UI with the active
      // tool state instead of leaving a stale approval card mounted until execution finishes.
      updateToolEvent(job, call.id, { status: "calling" }); resolve(value);
    });
    job.controller.signal.addEventListener("abort", abort, { once: true });
  });
}

/** How often one agent reply may be caught repeating itself before it ends. */
const MAX_LOOP_CUTS = 3;

async function run(job: ChatJob) {
  const requestStartedAt = performance.now(); let reasoningSeconds = 0;
  let releaseModel: (() => void) | undefined;
  let releaseRoute: (() => void) | undefined;
  job.releaseSlot = () => { releaseModel?.(); releaseModel = undefined; };
  try {
    let config = await readConfig();
    // The agent compacts at its own threshold and never retitles its chats.
    if (job.agent) config = { ...config, harnessSettings: { ...(config.harnessSettings || DEFAULT_HARNESS_SETTINGS), contextMode: "compacting", compactThreshold: job.agent.compactPercent, titleEnabled: false } };
    if (job.input.messages.some((message) => (message.attachments?.length || 0) > config.toolSettings.maxAttachmentsPerMessage)) throw new Error(`A message exceeds the configured ${config.toolSettings.maxAttachmentsPerMessage}-attachment limit.`);
    const { model, selected, base } = runtimeModel(config, job.input, job.userId);
    job.message = { ...job.message, modelName: selected.name };
    job.thinkingTags = effectiveThinkingTags(normalizeThinkingTags(model.thinkingTags)); job.thinkingTagsCross = model.thinkingTagsCross === true;
    // Whether earlier reasoning goes back to the model is the administrator's per-model choice, never the request's.
    job.input = { ...job.input, sendReasoning: (selected.rememberReasoning ?? base.rememberReasoning) === true };
    const chargeModelId = base.id;
    const configured = connectionForModel(config.connections, model);
    if (!configured) throw new Error("The selected model's connection is unavailable.");
    if (configured.disabled) throw new Error("The selected model's server is disabled.");
    // Backup addresses serve the same models; the request stays on the address chosen here for every round.
    const route = await routeConnection(configured, process.env.OPENAI_API_KEY || "");
    releaseRoute = route.release;
    const connection = route.connection;
    const preset = model.reasoningPresets.find((item) => item.id === job.input.reasoningPresetId && presetVisibleTo(item, job.userId));
    const effort = reasoningEffort(model, preset);
    // Inference parameters: the served model, an alias, the template, then the account's own values where allowed.
    const sampling = resolveSampling({ served: base, alias: selected.isAlias ? selected : undefined, preset, modelId: selected.id, personal: readPersonalSampling(readUserPreferences(job.userId).modelSamplingParams), userEditable: config.samplingUserEditable === true });
    // An account's own rewrite of this model and preset replaces the composed prompt, where the model allows it.
    // This chat's prompt, then the account's prompt for the model, then the server default — where the model allows it.
    const allowed = canPersonalizeSystemPrompt(selected, job.userRole);
    // A chat keeps the prompt it was given; the agent's sessions follow the settings as they are.
    const resolvedPrompt = resolveChatPrompt({ model, selectedId: selected.id, preset, allowed, personal: readModelSystemPrompts(readUserPreferences(job.userId))[selected.id], session: readSystemPromptOverrides(job.conversation.systemPromptOverrides), ...(job.agent ? {} : { records: chatPromptRecords(job.input.conversationId) }) });
    if (!job.agent) bindPrompt(job.userId, job.input.conversationId, { selected, preset, allowed, resolved: resolvedPrompt });
    const composedPrompt = resolvedPrompt.prompt;
    let systemPrompt = job.agent ? [composedPrompt, job.agent.systemPrompt].filter(Boolean).join("\n\n") : composedPrompt;
    if (model.imageGeneration === true) {
      if (connection.driver !== "openai") throw new Error("Image generation currently requires an OpenAI-compatible connection.");
      const latest = job.input.messages.findLast(message => message.role === "user");
      const userPrompt = latest?.content.trim() || "";
      if (!userPrompt) throw new Error("GPT Image 2 requires a text prompt.");
      if (model.imageInput === false && latest?.attachments?.length) throw new Error("The selected image-generation model does not accept image input.");
      const sourceImages = await Promise.all((latest?.attachments || []).map(async attachment => {
        const stored = await readUpload(attachment.id, job.userId);
        if (!["image/png", "image/jpeg", "image/webp"].includes(stored.metadata.mimeType)) throw new Error("Image editing accepts PNG, JPEG, and WebP attachments only.");
        return { data: await fs.readFile(stored.paths.original), name: stored.metadata.name, mimeType: stored.metadata.mimeType as "image/png" | "image/jpeg" | "image/webp" };
      }));
      assertPlanAccess(job.userId, model.id, model.sourceModel);
      const headers = chatHeaders(connection, process.env.OPENAI_API_KEY || "", job.input.conversationId);
      const prompt = [systemPrompt, userPrompt].filter(Boolean).join("\n\n");
      const generated = await withSlowProgress(() => generateCompatibleImage({
        baseUrl: connection.baseUrl, headers, model: model.sourceModel, prompt,
        maximumBytes: config.toolSettings.imageUploadLimitMb * 1024 * 1024,
        sourceImages,
        signal: job.controller.signal,
      }), () => setWaitPhase(job, "waiting-server"), SERVER_RESPONSE_TIMEOUT_MS);
      job.controller.signal.throwIfAborted();
      const stored = await saveGeneratedImage(generated.image, job.userId,
        `generated-image-${new Date().toISOString().replace(/[:.]/g, "-")}.${generated.extension}`, undefined, generated.mimeType, generatedImageFolder(job));
      const elapsedSeconds = Math.max(.001, (performance.now() - requestStartedAt) / 1000);
      job.message = {
        ...job.message, attachments: [stored.metadata],
        ...generated.usage,
        contextTokens: (generated.usage.inputTokens || 0) + (generated.usage.outputTokens || 0),
        completionDurationSeconds: elapsedSeconds,
      };
      recordTokenUsage(job.userId, chargeModelId, generated.usage.inputTokens, generated.usage.outputTokens);
      route.record(generated.usage.inputTokens, generated.usage.outputTokens);
      trackPhase(job); stampTotalDuration(job); job.waitPhase = undefined; job.waitProgress = undefined; job.status = "completed";
      await persist(job); broadcast(job, true); finishViewers(job); return;
    }
    // What the person told every model, after the model's own prompt (and the agent's).
    const personal = personalPlan({
      userId: job.userId, conversationId: job.input.conversationId, place: job.agent ? "agent" : "chat", language: job.input.clientContext?.language, contextWindow: effectiveContextWindowTokens(model, config.models),
      ...(job.agent ? {} : { switches: chatSwitches(job.userId, job.input.conversationId), temporary: job.conversation.temporary === true }), fresh: memorySnapshot(job.input.conversationId) !== undefined && await promptCacheCold(job, connection.driver),
    });
    if (personal.memoryList !== undefined) keepMemorySnapshot(job.userId, job.input.conversationId, personal.memoryList);
    systemPrompt = [systemPrompt, personal.text].filter(Boolean).join("\n\n");
    // The branch's context state (summary, dropped details, context-view edits) shapes what the model receives.
    let contextState: ContextState | undefined;
    // The agent's main chat: once the provider's prompt cache has gone cold, the tool records before the turns kept word
    // for word are reduced to one line per change (see toolsTracedThroughMessageId). Re-reading them costs as much as
    // anything else then, and they are most of that chat's context; a warm cache is never broken for it.
    if (job.agent?.mode === "main") {
      try { await traceAgentToolRecords(job, connection.driver, (config.harnessSettings || DEFAULT_HARNESS_SETTINGS).compactKeepTurns ?? DEFAULT_HARNESS_SETTINGS.compactKeepTurns); }
      catch (error) { console.warn("Agent tool records were not summarized:", error instanceof Error ? error.message : error); }
    }
    try { contextState = loadContextState(job.input.branchId); } catch (error) { console.warn("Context state could not be read:", error); }
    const appliedContext = applyContextState(job.input.messages.map(message => ({ ...message, reasoning: message.reasoning_content })), contextState);
    const contextInput = { ...job.input, messages: appliedContext.entries.map(({ message: { reasoning, ...message } }) => ({ ...message, ...(reasoning ? { reasoning_content: reasoning } : { reasoning_content: undefined }) })) };
    // Role turn markers (experimental): the chat's own switch for this model, only while the workspace allows them and
    // the account may personalize this model's prompts. The agent keeps its own message format.
    const roleTurns = !job.agent && allowed && config.harnessSettings?.roleTurnsEnabled === true ? readRoleTurns(readSystemPromptOverrides(job.conversation.systemPromptOverrides), selected.id) : undefined;
    let messages: UpstreamMessage[] = await upstreamMessages(contextInput, job.userId, systemPrompt, config.toolSettings, model, roleTurns);
    if (appliedContext.summary) {
      const systems = messages.findLastIndex(message => message.role === "system") + 1;
      messages = [...messages.slice(0, systems), { role: "system", content: `${HISTORICAL_SUMMARY_PREFIX}${appliedContext.summary}` }, ...messages.slice(systems)];
    }
    const harness = config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
    const harnessContext = { config, model, userId: job.userId, sessionId: job.input.conversationId, signal: job.controller.signal, onPhase: (phase: ChatWaitPhase) => setWaitPhase(job, phase) };
    const toolRequest: ToolRequestContext = {
      userId: job.userId, role: job.userRole, conversationId: job.input.conversationId,
      locale: requestLanguage(job.input.clientContext),
      clientContext: job.input.clientContext, config, model, signal: job.controller.signal,
      history: () => [...job.conversation.branches.flatMap(branch => branch.messages), job.message].flatMap(message => message.toolEvents || []),
      services: { complete: (modelId, effort, prompt, input, maxTokens) => harnessCompletion(harnessContext, modelId || job.input.modelId, effort, prompt, input, maxTokens) },
      disabledTools: planDisabledToolIds(job.userId),
      managedTools: managedToolsInstalled(job.userId),
      ...(job.agent ? { gate: job.agent.gate, agent: { userId: job.userId, mode: job.agent.mode, runId: job.agent.runId, autonomous: job.agent.autonomous } } : {}),
      selection: { modelId: job.input.modelId, ...(job.input.reasoningPresetId ? { reasoningPresetId: job.input.reasoningPresetId } : {}) },
      ...(job.scheduled ? { scheduledRun: { scheduleId: job.scheduled.scheduleId, runId: job.scheduled.runId } } : job.agent?.scheduledRun ? { scheduledRun: job.agent.scheduledRun } : {}),
    };
    // Every provider the request switched on and the server allows, fixed for the whole reply. A scheduled run has no
    // browser to answer questions, report a location or run code in.
    const levels = accountLevels(job.userId);
    const requestedState = withChatFolder(job.agent ? agentToolState(withAccountSwitches(job.agent.toolState ?? TOOL_DEFAULTS, levels), job.agent.autonomous, job.agent.mode) : job.scheduled ? scheduledToolState(withAccountSwitches(requestToolState(job.input.tools), levels)) : withAccountSwitches(requestToolState(job.input.tools), levels), job);
    toolRequest.toolState = requestedState;
    const resolvedTools = await resolveTools(toolRequest, requestedState, [...toolSources(), ...(job.agent?.sources ?? []), personal.source]);
    job.unavailableTools = resolvedTools.unavailable;
    for (const dropped of resolvedTools.rejected) console.warn(`Tool ${dropped.name} from ${dropped.provider} was not offered: ${dropped.reason}.`);
    // Enabled skills teach the model how to use their functions: their instructions follow the system prompt.
    const skillPrompt = resolvedTools.instructions.join("\n\n");
    if (skillPrompt) {
      const hadSystem = Boolean(systemPrompt);
      systemPrompt = [systemPrompt, skillPrompt].filter(Boolean).join("\n\n");
      if (hadSystem && messages[0]?.role === "system") messages[0] = { ...messages[0], content: systemPrompt };
      else messages = [{ role: "system", content: systemPrompt }, ...messages];
    }
    let tools = resolvedTools.definitions;
    const firstResponse = !job.conversation.branches.some(b => b.messages.some(m => m.role === "assistant" && m.content));
    const generateTitle = async () => {
      if (!harness.titleEnabled || !firstResponse) return;
      const managed = db.prepare("SELECT title_managed FROM conversations WHERE id = ? AND user_id = ?").get(job.input.conversationId, job.userId) as {title_managed:number} | undefined;
      if (!managed || managed.title_managed) return;
      try {
        const first = job.input.messages.find(m => m.role === "user");
        const title = (await harnessCompletion(harnessContext, harness.titleModelId, harness.titleEffort, harness.titlePrompt, JSON.stringify({user:first?.content.slice(0, 2000), assistant:job.message.content.slice(0, 2000)}), 256)).text.split(/\r?\n/)[0].replace(/^["'#*]+|["'*]+$/g, "").trim().slice(0,200);
        job.controller.signal.throwIfAborted();
        if (title && renameConversation(job.input.conversationId, job.userId, title, true)) job.conversation.title = title;
      } catch (error) { if (job.controller.signal.aborted) throw error; /* A title failure must not discard a chat response. */ }
    };
    if (harness.titleTiming === "before") await generateTitle();
    const originalUser = messages.findLast(m => m.role === "user");
    // The composer's donut reads the stored counters; the same reading has to drive compaction,
    // or a request the interface calls 89% full is sent untouched.
    const branchMessages = (job.conversation.branches.find(item => item.id === job.input.branchId) || job.conversation.branches[0])?.messages.filter(message => message.id !== job.message.id) || [];
    // Tool definitions are counted separately below (overhead), from this request's own list.
    const stored = contextUsage(branchMessages, job.input.sendReasoning === true, "", systemPrompt, 0, contextState);
    let measuredInput = stored.total - stored.definitions;
    let compactedBeforeSending = false;
    const messageCountBeforePreparation = messages.length;
    messages = await prepareContext(harnessContext, messages, {
      overhead: estimateTokens(tools), measured: measuredInput,
      onCompaction: record => { compactedBeforeSending = true; completeCompaction(job, record); }, onUpdate: record => updateCompaction(job, record),
      persistence: { save: change => {
        // The stored messages before the newest request and the pairs the compaction kept.
        const throughMessageId = messageBeforeKeptTurns(job.input.messages, change.keptTurns, true);
        if (!throughMessageId) return;
        try {
          updateContextState(job.input.branchId, state => ({ ...state,
            ...(change.summary !== undefined ? { summary: { text: change.summary, throughMessageId } } : {}),
            ...(change.droppedDetails ? { droppedThroughMessageId: throughMessageId } : {}) }));
        } catch (error) { console.warn("Context state could not be saved:", error); }
      } },
    });
    // A send-time compaction happened before any output, so it opens the transcript.
    if (compactedBeforeSending || messages.length !== messageCountBeforePreparation) { measuredInput = 0; if (compactedBeforeSending) broadcast(job, true); }
    let measuredEstimate = measuredInput > 0 ? estimateTokens(messages) + estimateTokens(tools) : undefined;
    job.message.contextTokens = estimateTokens(messages); broadcast(job, true);
    const sessionId = job.input.conversationId;
    const headers = chatHeaders(connection, envApiKey(connection.driver), sessionId);
    const cloud = !hasModelResidency(connection.driver);
    // Load and prompt progress comes from LM Studio's native API only.
    const progressEnabled = connection.driver === "lmstudio";
    const nativeServer = connection.driver === "lmstudio";
    const serverKey = connectionRoot(connection.baseUrl);
    const sameServer = config.connections.filter(item => connectionEndpoints(item).some(url => connectionRoot(url) === serverKey));
    const limits = sameServer.map(item => item.maxResidentModels || 0).filter(limit => limit > 0);
    const limit = limits.length ? Math.min(...limits) : 0;
    const policy = sameServer.some(item => item.modelWaitPolicy === "serial") ? "serial" : "capacity";
    // Servers with their own load API (LM Studio, Basalt, Strata) load the requested model before the chat request.
    const managedServer = hasNativeModelControl(connection.driver);
    // Hosted providers have nothing to load or unload; only the local servers get a residency adapter.
    const adapter = !cloud && (config.preferences.onDemand || limit > 0 || managedServer) ? createResidencyAdapter(connection, headers, model.contextWindowTokens, phase => setWaitPhase(job, phase), fetch, managedServer && progressEnabled ? progress => setWaitProgress(job, "loading-model", progress) : undefined) : undefined;
    job.lmf = undefined;
    if (connection.driver === "lmf") {
      const stored = storedLmfSession(job.input.conversationId, connection.id, model.sourceModel);
      const sessionId = storedLmfSession(job.input.conversationId, connection.id, model.sourceModel, lmfSessionTtlMs(connection));
      // A session idle past the TTL is deleted on the server and replaced; the chat continues from its full history.
      if (stored && !sessionId) void deleteRemoteLmfSession(connection, headers, stored).catch(() => undefined);
      job.lmf = { connection, model: model.sourceModel, sessionId, names: base, router: base.routerModel === true };
    }
    const acquireModel = () => modelResidency.acquire({ server: serverKey, model: model.sourceModel, limit, policy, adapter, signal: job.controller.signal, onPhase: phase => setWaitPhase(job, phase) });
    releaseModel = await acquireModel();
    let compactionResumes = 0;
    const recordCompaction = (record: CompactionRecord) => { completeCompaction(job, record); broadcast(job, true); };
    const compactionError = () => new Error(config.preferences.language === "ko"
      ? "출력 중 컨텍스트 압축 재개 횟수를 초과했습니다. 압축 임계값이 너무 낮거나 모델의 컨텍스트 길이가 너무 짧습니다. 하네스 설정에서 임계값·재개 횟수 또는 모델 컨텍스트 길이를 늘려 주세요."
      : "Context compaction resume limit exceeded. The compaction threshold is too low or the model context window is too short. Increase the threshold, resume limit, or context window.");
    /** `raw` is the model server's own text, given when it named no numbers to show instead. */
    const overflowError = (details?: ReturnType<typeof contextOverflowDetails>, raw?: string) => {
      const said = raw && providerMessage(raw);
      const ko = config.preferences.language === "ko", browsing = messages.some(message => Array.isArray(message.tool_calls) && JSON.stringify(message.tool_calls).includes("browser_"));
      const estimate = estimateTokens(messages) + estimateTokens(tools), limit = effectiveContextWindowTokens(model, config.models), blind = said && !details?.promptTokens;
      const tip = browsing ? (ko ? " 전체 페이지 대신 현재 화면을 캡처하거나 페이지를 나누어 탐색해 주세요." : " Capture the current viewport or browse the page in smaller sections.") : (ko ? " 새 채팅에서 이어 가거나 모델의 컨텍스트 길이를 늘려 주세요." : " Continue in a new chat or give the model a longer context.");
      if (blind) return new Error(ko
        ? `모델 서버가 컨텍스트를 초과했다고 응답했습니다. 이 요청은 약 ${estimate.toLocaleString()}토큰${limit ? `, 모델의 한도는 ${limit.toLocaleString()}토큰` : ""}입니다.${tip} 서버 응답: ${said.slice(0, 300)}`
        : `The model server reports that its context is exceeded. This request is about ${estimate.toLocaleString()} tokens${limit ? `; the model's limit is ${limit.toLocaleString()}` : ""}.${tip} The server said: ${said.slice(0, 300)}`);
      return new Error(ko
        ? `모델 입력 컨텍스트${details?.promptTokens ? ` ${details.promptTokens.toLocaleString()}토큰이` : "가"} 사용 가능한 범위${details?.contextWindow ? ` ${details.contextWindow.toLocaleString()}토큰을` : "를"} 초과했고, 안전하게 줄일 수 없습니다.${tip}`
        : `The model input${details?.promptTokens ? ` (${details.promptTokens.toLocaleString()} tokens)` : ""} exceeds the available context${details?.contextWindow ? ` (${details.contextWindow.toLocaleString()} tokens)` : ""} and could not be reduced safely.${tip}`);
    };
    let blindOverflows = 0, outputRefusals = 0, outputCap = Infinity;
    let detectedContextWindow: number | undefined;
    let skipToolCompactionOnce = false;
    // An agent's answer that repeated itself is asked for again, and a call that did is answered with a note, this often.
    let loopCuts = 0, loopNote: UpstreamMessage | undefined;
    const loopError = (loop: RepetitionFinding) => {
      job.turnLoop = loop;
      return new Error(config.preferences.language === "ko"
        ? `같은 내용을 계속 반복해서 멈췄습니다 (${loop.segment}/${loop.kind} ×${loop.count}: "${loop.sample}"). 그때까지 실행한 도구와 결과는 그대로 남아 있습니다.`
        : `Stopped for repeating the same thing (${loop.segment}/${loop.kind} x${loop.count}: "${loop.sample}"). The tools that ran and their results are kept.`);
    };
    for (let turn = 0; turn < config.toolSettings.maxToolRounds; turn += 1) {
      const configuredContextWindow = effectiveContextWindowTokens(model, config.models);
      const contextWindow = configuredContextWindow && detectedContextWindow ? Math.min(configuredContextWindow, detectedContextWindow) : configuredContextWindow || detectedContextWindow;
      let projectedInput = projectedInputTokens(estimateTokens(messages) + estimateTokens(tools), measuredInput, measuredEstimate);
      const skipToolCompaction = skipToolCompactionOnce; skipToolCompactionOnce = false;
      const thresholdTokens = contextWindow ? Math.min(contextWindow * .95, contextWindow * harness.compactThreshold / 100) : 0;
      if (contextWindow && turn > 0 && !skipToolCompaction && usesCompactionThreshold(harness) && projectedInput >= thresholdTokens) {
        // Drop Details first (no model call; the newest tool exchange stays), then the base method if still over.
        if (harness.dropDetailsFirst) messages = dropContextDetails(messages, undefined, recordCompaction);
        if (estimateTokens(messages) + estimateTokens(tools) >= thresholdTokens) {
          if (harness.contextMode === "compacting") {
            releaseModel?.(); releaseModel = undefined;
            if (++compactionResumes > harness.maxCompactionResumes) throw compactionError();
            beginToolCompaction(job);
            try { messages = await compactToolContext(harnessContext, messages, recordCompaction, record => updateCompaction(job, record)); }
            catch (error) { job.controller.signal.throwIfAborted(); throw overflowError({ contextWindow }); }
          } else {
            try { messages = rollContext(messages, Math.floor(thresholdTokens) - estimateTokens(tools), Math.floor(contextWindow * .95) - estimateTokens(tools), recordCompaction); }
            catch { throw overflowError({ contextWindow }); }
          }
        }
        measuredInput = 0; measuredEstimate = undefined;
        projectedInput = estimateTokens(messages) + estimateTokens(tools);
        if (projectedInput > contextWindow * .95) throw overflowError({ promptTokens: projectedInput, contextWindow });
        if (!releaseModel) releaseModel = await acquireModel();
      }
      if (contextWindow && harness.contextMode === "rolling") {
        const rolled = rollingMessages(messages, Math.floor(contextWindow * .95) - estimateTokens(tools));
        if (rolled.length !== messages.length) { measuredInput = 0; measuredEstimate = undefined; }
        messages = rolled; projectedInput = projectedInputTokens(estimateTokens(messages) + estimateTokens(tools), measuredInput, measuredEstimate);
      }
      if (contextWindow && projectedInput > contextWindow * .95) throw overflowError({ promptTokens: projectedInput, contextWindow });
      job.message.contextTokens = projectedInput;
      job.message.toolDefinitionTokens = tools.length ? estimateTokens(tools) : undefined;
      const remainingTokens = contextWindow ? Math.min(outputCap, outputRoom(contextWindow, projectedInput)) : 0;
      const planStatus = assertPlanAccess(job.userId, model.id, model.sourceModel);
      const planOutputLimit = remainingPlanOutputTokens(job.userId, chargeModelId, planStatus);
      const configuredOutputLimit = harness.maxOutputTokens > 0
        ? (remainingTokens ? Math.min(harness.maxOutputTokens, remainingTokens) : harness.maxOutputTokens)
        : remainingTokens;
      const outputLimit=planOutputLimit===undefined?configuredOutputLimit:configuredOutputLimit?Math.min(configuredOutputLimit,planOutputLimit):planOutputLimit;
      // 0 from the configured side means "no cap"; only an exhausted plan allowance stops the request.
      if(planOutputLimit!==undefined&&planOutputLimit<=0)throw new Error("토큰 출력 한도에 도달했습니다.");
      if (!releaseModel) releaseModel = await acquireModel();
      const body: Record<string, unknown> = { _endpoint: chatEndpoint(connection.driver, connection.baseUrl), _driver: connection.driver, model: model.sourceModel, messages: loopNote ? [...messages, loopNote] : messages, ...(outputLimit ? { max_tokens: outputLimit } : {}), stream: true, stream_options: { include_usage: true }, ...samplingRequestFields(sampling, connection.driver), ...(effort ? { reasoning_effort: effort } : {}), ...(tools.length ? { tools, tool_choice: "auto" } : {}) };
      let result: Awaited<ReturnType<typeof streamTurn>>;
      const before = job.message;
      job.turnStart = { content: before.content.length, reasoning: before.reasoning?.length || 0 };
      try {
        const configuredThreshold = contextWindow ? Math.floor(contextWindow * harness.compactThreshold / 100) : undefined;
        const streamThreshold = configuredThreshold && projectedInput >= configuredThreshold && contextWindow ? Math.floor(contextWindow * .95) : configuredThreshold;
        result = await streamTurn(job, body, headers, nativeServer ? { baseUrl: connection.baseUrl, effort: presetEffortValue(model, preset), sampling } : undefined, progressEnabled, usesCompactionThreshold(harness) ? streamThreshold : undefined, projectedInput, chargeModelId, connection.driver === "lmstudio");
      } catch (error) {
        const overflow = contextOverflowDetails(error);
        if (!overflow) throw error;
        const said = error instanceof Error ? error.message : String(error);
        if ((error as Error & { neuralPartialOutput?: boolean }).neuralPartialOutput) throw overflowError(overflow, said);
        const serverWindow = Math.min(contextWindow || Infinity, overflow.contextWindow || Infinity);
        const failedEstimate = estimateTokens(messages) + estimateTokens(tools);
        if (Number.isFinite(serverWindow)) detectedContextWindow = serverWindow;
        releaseModel?.(); releaseModel = undefined;
        // The input fits and only the output asked for was too large: the server's count of the input sets the next request's.
        if (Number.isFinite(serverWindow) && onlyOutputTooLarge(overflow, serverWindow, outputLimit) && ++outputRefusals <= 3) {
          measuredInput = overflow.promptTokens!; measuredEstimate = failedEstimate;
          if (outputRefusals > 1) outputCap = Math.max(1, Math.floor(outputLimit! / 2));
          skipToolCompactionOnce = turn > 0; turn -= 1; continue;
        }
        const blind = !overflow.promptTokens, step = blind ? blindOverflowStep(++blindOverflows, failedEstimate, contextWindow) : undefined;
        if (blind && !step) throw overflowError(overflow, said);
        // Its wording is unknown, so the output asked for may be what did not fit.
        if (blind && outputLimit) outputCap = Math.max(1, Math.floor(outputLimit / 2));
        if (step?.retry === "same") { console.warn("The model server reported a full context for a request that should fit; sending it once more."); skipToolCompactionOnce = turn > 0; turn -= 1; continue; }
        if (step?.retry === "smaller" && !(harness.contextMode === "compacting" && contextWindow)) {
          try { messages = rollingMessages(messages, step.target - estimateTokens(tools)); } catch { throw overflowError(overflow, said); }
          measuredInput = 0; measuredEstimate = undefined; skipToolCompactionOnce = turn > 0; turn -= 1; continue;
        }
        if (usesCompactionThreshold(harness) && Number.isFinite(serverWindow) && ++compactionResumes <= harness.maxCompactionResumes) {
          try {
            // The server's own count can exceed the estimate; aim below its window in estimate units.
            const target = step?.retry === "smaller" ? step.target - estimateTokens(tools) : Math.floor(serverWindow * .9 * Math.min(1, failedEstimate / Math.max(1, overflow.promptTokens || failedEstimate))) - estimateTokens(tools);
            if (harness.dropDetailsFirst) messages = dropContextDetails(messages, turn > 0 ? undefined : messages.findLastIndex(message => message.role === "user"), recordCompaction);
            if (estimateTokens(messages) > target) {
              if (harness.contextMode === "rolling") messages = rollContext(messages, target, target, recordCompaction);
              else {
                if (turn > 0) beginToolCompaction(job);
                messages = turn > 0
                  ? await compactToolContext(harnessContext, messages, recordCompaction, record => updateCompaction(job, record))
                  : await prepareContext(harnessContext, messages, { overhead: estimateTokens(tools), measured: step ? contextWindow : overflow.promptTokens, onCompaction: recordCompaction, onUpdate: record => updateCompaction(job, record) });
              }
            }
          } catch (compactionFailure) { job.controller.signal.throwIfAborted(); throw overflowError(overflow, said); }
          const compactedEstimate = estimateTokens(messages) + estimateTokens(tools);
          const correction = overflow.promptTokens ? Math.max(1, overflow.promptTokens / Math.max(1, failedEstimate)) : 1;
          measuredInput = Math.ceil(compactedEstimate * correction); measuredEstimate = compactedEstimate;
          if (projectedInputTokens(compactedEstimate, measuredInput, measuredEstimate) > serverWindow * .95) throw overflowError(overflow, said);
          releaseModel = await acquireModel(); skipToolCompactionOnce = turn > 0; turn -= 1; continue;
        }
        if (harness.contextMode === "rolling" && Number.isFinite(serverWindow) && overflow.promptTokens && overflow.promptTokens > serverWindow) {
          try {
            const estimated = estimateTokens(messages) + estimateTokens(tools);
            const scaledBudget = Math.floor(Math.min(serverWindow * .9, estimated * serverWindow * .85 / overflow.promptTokens)) - estimateTokens(tools);
            messages = rollingMessages(messages, scaledBudget);
          } catch { throw overflowError(overflow, said); }
          const rolledEstimate = estimateTokens(messages) + estimateTokens(tools);
          const correction = Math.max(1, overflow.promptTokens / Math.max(1, failedEstimate));
          measuredInput = Math.ceil(rolledEstimate * correction); measuredEstimate = rolledEstimate; turn -= 1; continue;
        }
        throw overflowError(overflow, said);
      }
      reasoningSeconds += result.reasoningDurationSeconds;
      recordTokenUsage(job.userId,chargeModelId,result.chargedUsage.inputTokens,result.chargedUsage.outputTokens);
      job.usageTotals = { input: (job.usageTotals?.input || 0) + (result.usage.inputTokens || 0), output: (job.usageTotals?.output || 0) + (result.usage.outputTokens || 0) };
      // A routing model names the provider and model that actually answered this turn.
      if (job.lmf?.sessionId && base.routerModel) {
        const routed = await routedModelLabel(job.lmf.connection, headers, job.lmf.sessionId, base).catch(() => undefined);
        if (routed) { job.message = { ...job.message, routedModel: routed }; broadcast(job, true); }
      }
      route.record(result.chargedUsage.inputTokens,result.chargedUsage.outputTokens);
      const contextInput = measuredContextInput(result.usage, estimateTokens(messages) + estimateTokens(tools), !!job.lmf);
      const serverMeasuredInput = contextInput ? contextInput + (result.usage.outputTokens || 0) : undefined;
      if (job.turnLoop) {
        // Only this answer is written again. The tools before it ran once, and their results stay in `messages`.
        const loop = job.turnLoop; job.turnLoop = undefined;
        if (++loopCuts > MAX_LOOP_CUTS) throw loopError(loop);
        job.message = { ...job.message, content: before.content, reasoning: before.reasoning, steps: before.steps };
        job.repetitionCheck = { size: 0, at: 0 };
        loopNote = { role: "user", content: "[Automatic note] Your last answer was cut off because it kept repeating the same text. Everything before it still stands, including the tools you ran. Go on from there without repeating yourself." };
        broadcast(job, true); turn -= 1; continue;
      }
      loopNote = undefined;
      if (result.compact) {
        job.controller.signal.throwIfAborted();
        releaseModel?.(); releaseModel = undefined;
        if (++compactionResumes > harness.maxCompactionResumes) throw compactionError();
        // The partial answer as plain text, followed by a request to go on from where it stopped.
        const partial = result.content.trim() ? [{ role: "assistant", content: result.content }, { role: "user", content: CONTINUE_AFTER_DROP_PROMPT }] : [];
        let handled = false;
        if (harness.dropDetailsFirst) {
          // Drop Details first, without a model call: earlier tool calls, results and reasoning go and the newest
          // finished tool exchange stays. The base method runs only if that is still over the threshold.
          messages = dropContextDetails(messages, undefined, recordCompaction);
          const withPartial = [...messages, ...partial];
          if (!contextThresholdReached(estimateTokens(withPartial) + estimateTokens(tools), contextWindow, harness.compactThreshold)) { messages = withPartial; handled = true; }
        }
        if (!handled && harness.contextMode === "compacting") {
          // Incomplete tool arguments are historical data only; never execute them.
          messages.push({ role: "assistant", content: result.content, reasoning_content: result.reasoning,
            ...(result.calls.length ? { tool_calls: result.calls } : {}) });
          messages = await compactForResume(harnessContext, messages, originalUser, recordCompaction, record => updateCompaction(job, record));
        } else if (!handled) {
          // Rolling: the oldest turns go until the partial answer and the request to continue fit.
          const withPartial = [...messages, ...partial];
          if (!contextWindow) messages = withPartial;
          else try { messages = rollContext(withPartial, Math.floor(contextWindow * harness.compactThreshold / 100) - estimateTokens(tools), Math.floor(contextWindow * .95) - estimateTokens(tools), recordCompaction); }
          catch { throw overflowError({ contextWindow }); }
        }
        measuredInput = 0; measuredEstimate = undefined;
        if (contextThresholdReached(estimateTokens(messages) + estimateTokens(tools), contextWindow, harness.compactThreshold) && harness.contextMode === "compacting") throw compactionError();
        releaseModel = await acquireModel();
        turn -= 1; // Compaction retries do not consume the tool execution budget.
        continue;
      }
      if (!result.calls.length) {
        closeReasoningStep(job, reasoningSeconds);
        const toolEvents = job.message.toolEvents?.map(event => event.result && typeof event.result === "object" && Number.isFinite(Number((event.result as Record<string, unknown>).contextTokens))
          ? { ...event, result: { ...(event.result as Record<string, unknown>), contextTokensConsumed: true } } : event);
        job.message = { ...job.message, ...(toolEvents ? { toolEvents } : {}), ...result.usage, contextTokens: (contextInput ?? estimateTokens(messages)) + (result.usage.outputTokens ?? estimateTokens(result.content)), reasoningDurationSeconds: job.message.reasoning ? Math.max(1, reasoningSeconds) : undefined,
          completionDurationSeconds: result.visibleDurationSeconds,
          ...(result.finishReason === "length" || result.finishReason === "content_filter" ? { finishReason: result.finishReason } : {}),
          timeToFirstTokenSeconds: Math.max(0, (performance.now() - requestStartedAt - (result.visibleDurationSeconds || 0) * 1000) / 1000) };
        // The donut calibrates its estimate with this reply's real context (see StoredMessage.contextCalibration).
        if (contextInput) {
          try {
            const reasoningDropped = job.input.sendReasoning ? 0 : result.usage.reasoningTokens || 0;
            const real = contextInput + Math.max(0, (result.usage.outputTokens || 0) - reasoningDropped);
            const stateNow = loadContextState(job.input.branchId);
            const earlier = job.conversation.branches.find(branch => branch.id === job.input.branchId)?.messages || [];
            const history = [...earlier.filter(message => message.id !== job.message.id), job.message];
            const estimate = contextUsage(history, job.input.sendReasoning === true, "", systemPrompt, 0, stateNow, { definitions: tools.length ? estimateTokens(tools) : 0 }, false);
            const counted = estimate.response + estimate.reasoning;
            if (estimate.total > counted) job.message = { ...job.message, contextCalibration: { real, estimated: estimate.total - counted, counted } };
          } catch (error) { console.warn("Context calibration skipped:", error); }
        }
        releaseModel?.(); releaseModel = undefined;
        if (harness.titleTiming === "after") await generateTitle();
        trackPhase(job); stampTotalDuration(job); job.waitPhase = undefined; job.waitProgress = undefined; job.status = "completed"; await persist(job); broadcast(job, true); finishViewers(job); return;
      }
      // A call cut off in the middle stays in the history as valid JSON, which every server can read.
      const calls = uniqueCallIds(job, result.calls).map(call => {
        const args = parseArguments(call.function.arguments), cutOff = typeof args === "object" && "_invalidJson" in args;
        return { args, cutOff, call: cutOff ? { ...call, function: { ...call.function, arguments: JSON.stringify(args) } } : call };
      });
      messages.push({ role: "assistant", content: result.content, ...(result.reasoning ? { reasoning_content: result.reasoning } : {}), tool_calls: calls.map(item => item.call) });
      if (serverMeasuredInput) { measuredInput = serverMeasuredInput; measuredEstimate = estimateTokens(messages) + estimateTokens(tools); }
      closeReasoningStep(job, result.reasoningDurationSeconds);
      pushStep(job, { kind: "tools", ids: calls.map(({ call }) => call.id) });
      broadcast(job, true);
      const visualToolContent: ModelContentPart[] = [];
      for (const { call, args, cutOff } of calls) {
        // A reply stopped mid-way (the person, or the agent's loop detection) runs none of its remaining calls.
        if (job.controller.signal.aborted) throw Object.assign(new Error("The reply was stopped."), { name: "AbortError" });
        const loop = job.agent && detectToolCallRepetition(finishedCalls(job), job.repetitionRules, { name: call.function.name, arguments: ownArguments(args) });
        addToolEvent(job, call); let execution: ToolExecution;
        const refused = cutOff
          ? { executed: false, error: `The arguments were not valid JSON${result.finishReason === "length" ? " because your output reached its length limit in the middle of the call" : ""}, so the tool was not run. Call it again with complete arguments${result.finishReason === "length" ? ", shorter or split over several calls" : ""}.` }
          : loop ? { executed: false, error: `Not run: you made the same call${loop.kind === "paragraph" ? "" : "s"} ${loop.count} times in a row with the same results. Do something else, or finish with what you have.` } : undefined;
        if (refused) {
          updateToolEvent(job, call.id, { status: "error", result: refused, completedAt: new Date().toISOString() });
          messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: JSON.stringify(refused) });
          if (loop && ++loopCuts > MAX_LOOP_CUTS) throw loopError(loop);
          continue;
        }
        // Some providers wait for approval or run their own model call (their own model calls). Do not hold
        // this chat's residency lease through either (a serial residency policy would self-deadlock).
        if (resolvedTools.releasesModel(call.function.name)) { releaseModel?.(); releaseModel = undefined; }
        // A single call can be cancelled (by the person, or after the agent's time limit) while the reply goes on.
        const toolAbort: { controller: AbortController; reason?: string } = { controller: new AbortController() };
        (job.toolAborts ??= new Map()).set(call.id, toolAbort);
        const cancelledResult = (): ToolExecution => ({ result: { cancelled: true, error: `The tool call was ${toolAbort.reason || "cancelled"} before it finished. Continue without its result.` } });
        const cancelled = new Promise<ToolExecution>(resolve => toolAbort.controller.signal.addEventListener("abort", () => resolve(cancelledResult()), { once: true }));
        const limit = job.agent?.toolTimeoutMs; let usedMs = 0;
        const limitTimer = limit ? setInterval(() => {
          // Time spent waiting for the person's approval does not count toward the limit.
          if (job.message.toolEvents?.find(event => event.id === call.id)?.status !== "waiting") usedMs += 5000;
          if (usedMs >= limit) cancelChatTool(job, call.id, `stopped after the ${Math.round(limit / 60_000)}-minute time limit`);
        }, 5000) : undefined;
        try {
          execution = await Promise.race([resolvedTools.execute(call.function.name, args, { callId: call.id, rawArguments: call.function.arguments, signal: AbortSignal.any([job.controller.signal, toolAbort.controller.signal]), updateEvent: patch => updateToolEvent(job, call.id, patch), waitForUser: () => waitForBrowser(job, call), setWaitPhase: phase => setWaitPhase(job, phase) }), cancelled]);
          if (toolAbort.controller.signal.aborted) { job.waiting.delete(call.id); updateToolEvent(job, call.id, { status: "error", result: execution.result, completedAt: new Date().toISOString() }); job.status = "running"; }
          else updateToolEvent(job, call.id, { status: "completed", result: execution.result, completedAt: new Date().toISOString() });
        }
        catch (error) {
          if ((error as Error).name === "AbortError" && job.controller.signal.aborted) throw error;
          execution = toolAbort.controller.signal.aborted ? cancelledResult() : { result: { error: error instanceof Error ? error.message : "Tool execution failed." } };
          updateToolEvent(job, call.id, { status: "error", result: execution.result, completedAt: new Date().toISOString() });
        } finally { if (limitTimer) clearInterval(limitTimer); job.toolAborts?.delete(call.id); }
        const textContent = execution.content?.filter((part): part is Extract<ModelContentPart, { type: "text" }> => part.type === "text").map((part) => part.text).join("\n\n");
        messages.push({ role: "tool", tool_call_id: call.id, name: call.function.name, content: textContent || JSON.stringify(execution.result) });
        const images = execution.content?.filter((part): part is Exclude<ModelContentPart, { type: "text" }> => part.type === "image_url" || part.type === "image_file") || [];
        if (images.length) visualToolContent.push({ type: "text", text: `${VISUAL_TOOL_CONTENT_PREFIX}${call.function.name} tool:` }, ...images);
      }
      if (visualToolContent.length) messages.push({ role: "user", content: visualToolContent });
      // Tools whose full definitions were just read (MCP on demand) are offered with them from the next request on.
      tools = resolvedTools.definitions;
    }
    throw new Error("The model repeated tool calls too many times.");
  } catch (error) {
    const stopped = (error as Error).name === "AbortError" || job.controller.signal.aborted;
    trackPhase(job); stampTotalDuration(job);
    job.message = settlePendingTools([job.message])[0];
    job.waitPhase = undefined; job.waitProgress = undefined;
    job.status = stopped ? "stopped" : "error";
    if (!stopped && error instanceof ModelServerError) console.warn(`The model server refused a request of ${job.input.conversationId} (HTTP ${error.status}): ${error.detail.slice(0, 4000)}`);
    job.error = stopped ? undefined : describeModelError(error, { admin: job.userRole !== "user", language: requestLanguage(job.input.clientContext) });
    if (job.message.reasoning) job.message.reasoningDurationSeconds ||= Math.max(1, reasoningSeconds);
    await persist(job).catch(() => undefined); broadcast(job, true); finishViewers(job);
  } finally {
    if (!job.agent && !job.scheduled) releasePlanAdmission(job.userId);
    try { job.scheduled?.onSettled?.({ status: job.status, content: job.message.content, error: job.error, messageId: job.message.id }); }
    catch (error) { console.error("Scheduled task settle handler failed", error); }
    try { job.agent?.onSettled?.({ status: job.status, content: job.message.content, error: job.error, looped: Boolean(job.agentLoop), loop: job.agentLoop ?? job.turnLoop, usage: job.usageTotals, modelName: job.message.routedModel || job.message.modelName }); }
    catch (error) { console.error("Agent settle handler failed", error); }
    releaseModel?.();
    releaseRoute?.();
    job.waiting.clear();
    job.input = { ...job.input, messages: [] };
    job.conversation = { ...job.conversation, branches: [] };
    if (!job.discarded && jobs.get(job.input.conversationId) === job) {
      job.expiryTimer = setTimeout(() => discardJob(job), 60_000);
      job.expiryTimer.unref();
      const completed = [...jobs.values()].filter(item => item.expiryTimer);
      for (const stale of completed.slice(0, Math.max(0, completed.length - 64))) discardJob(stale);
    }
  }
}

/**
 * The reply already being written here, for a request that asks for that very reply again (a page that reconnects).
 * Anything else is refused: it would neither be answered nor saved. An unattended run is always refused, since its own
 * reply would never start and its settle handler never be called.
 */
function runningReply(input: StartChatJobInput, userId: string, unattended: boolean): ChatJob | undefined {
  if (compactionRunning(input.conversationId)) throw new ChatConflictError("replying", "이 채팅의 컨텍스트를 압축하고 있습니다. 끝난 뒤 다시 시도해 주세요.");
  const existing = jobs.get(input.conversationId);
  if (!existing || existing.userId !== userId || !inProgress(existing)) return undefined;
  if (unattended) throw new Error("Another reply started in this chat first.");
  if (existing.message.id !== input.assistantMessageId) throw replyingChat();
  return existing;
}

export async function startChatJob(input: StartChatJobInput, userId: string, userRole: UserRole = "user", options: { agent?: AgentJobOptions; scheduled?: ScheduledJobOptions } = {}) {
  // The agent's own sessions start only through the agent runtime, which supplies their tools and rules.
  if (!options.agent && agentConversation(input.conversationId)) throw new Error("This chat belongs to the agent. Send messages from the agent screen.");
  const unattended = Boolean(options.scheduled) || options.agent?.mode === "sub";
  const joined = runningReply(input, userId, unattended);
  if (joined) return snapshot(joined);
  const conversation = await readConversation(input.conversationId, userId);
  if (!conversation) throw new Error("Conversation not found.");
  if (!conversation.branches.some((branch) => branch.id === input.branchId)) throw new Error("Conversation branch not found.");
  const config = await readConfig();
  // From here to the new job nothing waits, so no second reply can slip in between.
  const meanwhile = runningReply(input, userId, unattended);
  if (meanwhile) return snapshot(meanwhile);
  assertRoomForChat(userId);
  const { base } = runtimeModel(config, input, userId);
  // Agent sessions run beside the person's own chats, so they do not take the one-reply-at-a-time slot; limits still apply.
  const takesSlot = !options.agent && !options.scheduled;
  if (takesSlot) acquirePlanAdmission(userId, base.id, base.sourceModel); else assertPlanAccess(userId, base.id, base.sourceModel);
  try { return beginJob(input, userId, userRole, options, conversation, config); }
  // run() gives the slot back when the reply ends; one that never began has to do it here.
  catch (error) { if (takesSlot) releasePlanAdmission(userId); throw error; }
}

function beginJob(input: StartChatJobInput, userId: string, userRole: UserRole, options: { agent?: AgentJobOptions; scheduled?: ScheduledJobOptions }, conversation: Conversation, config: Awaited<ReturnType<typeof readConfig>>) {
  const existing = jobs.get(input.conversationId);
  // The folder chosen before a chat's first message arrives with that message; from then on the stored one counts. A
  // scheduled task hands its folder to the chat it opens, but does not give one to a chat that is already going.
  const opening = !conversation.branches.some(branch => branch.messages.some(message => message.role === "assistant"));
  if (!options.agent && (opening || !options.scheduled) && !chatFolder(input.conversationId)) {
    const folder = requestToolState(input.tools).providers.storage?.folder;
    if (folder) setChatFolder(userId, input.conversationId, folder);
  }
  if (input.systemPromptOverrides) setConversationSystemPrompts(input.conversationId, userId, input.systemPromptOverrides);
  if (!options.agent && input.personalization !== undefined) setChatSwitches(userId, input.conversationId, input.personalization);
  const job: ChatJob = {
    agent: options.agent, scheduled: options.scheduled, userId, userRole, input, conversation: input.systemPromptOverrides ? { ...conversation, systemPromptOverrides: readSystemPromptOverrides(input.systemPromptOverrides) } : conversation, status: "running", waitPhase: "preparing-response", controller: new AbortController(), viewers: new Set(), lastFrame: { size: 0, at: 0 }, waiting: new Map(),
    repetitionRules: agentRepetitionRules(normalizeRepetitionSettings(config.harnessSettings?.repetitionDetection), Boolean(options.agent)), repetitionCheck: { size: 0, at: 0 },
    startedAt: Date.now(), waitPhaseStartedAt: Date.now(),
    message: { id: input.assistantMessageId, revisionGroupId: input.revisionGroupId, role: "assistant", content: "", reasoning: "", toolEvents: [], createdAt: new Date().toISOString(), ...(options.scheduled?.mark ? { scheduledTask: options.scheduled.mark } : {}) },
  };
  if (existing) discardJob(existing);
  jobs.set(input.conversationId, job);
  job.unregister = registerChatDisposal(input.conversationId, userId, () => discardJob(job));
  void run(job); return snapshot(job);
}

function discardJob(job: ChatJob) {
  job.discarded = true; job.controller.abort();
  if (job.persistTimer) clearTimeout(job.persistTimer);
  if (job.broadcastTimer) clearTimeout(job.broadcastTimer);
  if (job.expiryTimer) clearTimeout(job.expiryTimer);
  finishViewers(job); job.waiting.clear(); job.unregister?.();
  if (jobs.get(job.input.conversationId) === job) jobs.delete(job.input.conversationId);
}

export function getChatJob(conversationId: string, userId: string) {
  const job = jobs.get(conversationId); return job?.userId === userId ? job : undefined;
}

/** Whether a reply is being written in this chat (or waits for a tool approval). */
export function chatReplying(conversationId: string) {
  const job = jobs.get(conversationId); return job?.status === "running" || job?.status === "waiting";
}

export function subscribeToChatJob(job: ChatJob) {
  let viewer: Viewer;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      viewer = { controller };
      controller.enqueue(currentFrame(job));
      if (!inProgress(job)) { controller.enqueue(frameOf("done")); controller.close(); return; }
      // The oldest connection makes room; a page that lost its connection comes back with a new one.
      const [oldest] = job.viewers;
      if (job.viewers.size >= MAX_VIEWERS) { job.viewers.delete(oldest); try { oldest.controller.close(); } catch { /* gone already */ } }
      job.viewers.add(viewer);
    },
    pull(controller) {
      // Everything sent so far was read. One that fell behind gets the state it missed.
      if (viewer.stalledAt === undefined || !job.viewers.has(viewer)) return;
      viewer.stalledAt = undefined; controller.enqueue(currentFrame(job));
    },
    cancel() { job.viewers.delete(viewer); },
  });
}

export function submitChatToolInput(job: ChatJob, toolCallId: string, value: unknown) {
  const resolver = job.waiting.get(toolCallId); if (!resolver) throw new Error("This tool is not waiting for input."); resolver(value); return snapshot(job);
}

export function stopChatJob(job: ChatJob) { job.controller.abort(); }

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

/** Prompt caches of other providers last about this long without a request (Anthropic's default is five minutes). */
const DEFAULT_CACHE_SECONDS = 5 * 60;

async function promptCacheCold(job: ChatJob, driver: string) {
  if (driver === "lmf") {
    const { lmfCacheOfConversation } = await import("./lmf-maintenance");
    const cache = await lmfCacheOfConversation(job.input.conversationId).catch(() => undefined);
    if (cache) return cache.remainingSeconds <= 0;
  }
  // Without the server's word: the time since the last reply ended.
  const branch = job.conversation.branches.find(item => item.id === job.input.branchId);
  const last = branch?.messages.findLast(message => message.role === "assistant" && message.id !== job.message.id && !message.agentKind);
  if (!last) return false;
  const ended = Date.parse(last.createdAt) + (last.totalDurationSeconds || 0) * 1000;
  return Number.isFinite(ended) && Date.now() - ended > DEFAULT_CACHE_SECONDS * 1000;
}

async function traceAgentToolRecords(job: ChatJob, driver: string, keepTurns: number) {
  const through = messageBeforeKeptTurns(job.input.messages, keepTurns, true);
  if (!through) return;
  const order = new Map(job.input.messages.map((message, index) => [message.id, index]));
  const state = loadContextState(job.input.branchId);
  const current = state.toolsTracedThroughMessageId ? order.get(state.toolsTracedThroughMessageId) ?? -1 : -1;
  const target = order.get(through) ?? -1;
  // Only forward, and only when something new would be traced.
  if (target <= current || !job.input.messages.slice(current + 1, target + 1).some(message => message.toolEvents?.length)) return;
  if (!await promptCacheCold(job, driver)) return;
  updateContextState(job.input.branchId, value => ({ ...value, toolsTracedThroughMessageId: through }));
}
