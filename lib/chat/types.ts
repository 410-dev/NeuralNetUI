import type { RepetitionFinding, RepetitionSettings } from "../repetition.ts";
import type { ThinkingTag } from "../thinking-tags";
import type { ToolState } from "../tools/state";
import type { ToolGate, ToolProviderSource } from "../tools/types";
import type { ChatWaitPhase, ConnectionConfig, Conversation, ModelConfig, StoredMessage, ToolEvent, UserRole } from "../types";

type InputMessage = { id?: string; role: "user" | "assistant" | "system"; content: string; contextPrefix?: string; reasoning_content?: string; toolEvents?: ToolEvent[]; attachments?: Array<{ id: string }> };
export type UpstreamMessage = { role: string; content: unknown; reasoning_content?: string; tool_calls?: unknown; tool_call_id?: string; name?: string };
export type ToolCall = { id: string; function: { name: string; arguments: string }; type: "function" };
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

/** One open connection that watches a reply. */
export type Viewer = {
  controller: ReadableStreamDefaultController<Uint8Array>;
  /** It has not read the last frame yet, and newer ones were left out since `stalledAt`. */
  stalledAt?: number;
};

export type ChatJob = {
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
