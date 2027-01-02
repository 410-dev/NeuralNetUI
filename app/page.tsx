"use client";

import { contextUsage, type RequestOverhead } from "../lib/context-usage";
import { TextDialog } from "./text-dialog";
import { useMessageDialog } from "./message-dialog";
import { HistorySearch } from "./history-search";
import { StorageManager } from "./storage-manager";
import { DriveView } from "./drive";
import { FolderScopeDialog } from "./folder-scope";
import { ChatManager } from "./chat-manager";
import { AgentControlPanel, AgentSettingsDialog, WorkboardDialog, type AgentState } from "./agent-panel";
import { ComputerDashboard } from "./computer-dashboard";
import { ScheduledTaskOpener, ScheduledTasksManager } from "./scheduled-tasks";
import { ATTENTION, AgentTasksView, AgentThreadProvider, taskPhase, threadIndex } from "./agent-tasks";
import { choicePrefix } from "@/lib/agent/choice";
import { animateRemove, useSlidingThumb } from "./motion";
import type {
  ChatWaitPhase, ChatBranch, ConnectionConfig, Conversation, ConversationSummary, MessageStep, ModelConfig,
  PublicConfig, ReasoningPreset, StoredAttachment, StoredMessage, StorageFile, ToolEvent, AppearancePreferences,
  ArtifactDocument,
} from "@/lib/types";
import { setUserPolicies } from "@/lib/client-policies";
import { DEFAULT_POLICIES } from "@/lib/policies";
import { UsageDonut } from "./usage-donut";
import { USAGE_REFRESH_EVENT } from "@/lib/usage-popover";
import { formatModelWeight } from "@/lib/plan-usage";
import {
  BUILTIN_TOOL_PROVIDERS, clientRendererFor, mcpManifest, pendingApprovalKind, toolRequirementsMet,
} from "@/lib/tools/catalog";
import { normalizeCodeRunResult, readCodeRunRequest } from "@/lib/tools/code-runner";
import { runInBrowserSandbox } from "@/lib/code-runner-client";
import { readApiResponse } from "@/lib/client-response";
import { isSummarized, normalizeContextState, withoutContentOverride, type ContextState } from "@/lib/context-state";
import { parseCompactCommand, type CompactCommand } from "@/lib/compact-command";
import { ContextView } from "./context-view";
import {
  clearFunctionSelections, DEFAULT_TOOL_STATE, normalizeToolState, resolveProviderState, setProviderEnabled,
  setProviderFunctions, setProviderOption, setStorageFolder, type StorageFolder, type ToolState,
} from "@/lib/tools/state";
import { usePopoverPresence } from "./select-menu";
import { SidebarNav } from "./sidebar-nav";
import { accentColorOf, accentVariables, DEFAULT_APPEARANCE, DEFAULT_LOGIN_APPEARANCE } from "@/lib/appearance";
import { replaceAssistantContent } from "@/lib/transcript";
import { greetingFor, timeBandFor } from "@/lib/greetings";
import type { RepetitionFinding } from "@/lib/repetition";
import { isTextAttachmentType, textAttachmentMimeType } from "@/lib/text-attachments";
import {
  ArrowDown, Check, ChevronDown, Copy, LoaderCircle, Menu, X, Layers, ListChecks, MessageCircle, Power,
  PanelLeftClose, PanelLeftOpen, MessageSquareDashed, Save, Eye, EyeOff, AlarmClock,
} from "lucide-react";
import { FormEvent, KeyboardEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createClientId } from "@/lib/client-id";
import { pendingMultipleChoiceEvent } from "@/lib/conversation-messages";
import { isNearScrollBottom } from "@/lib/chat-scroll";
import { hasMobileComposerInput, shouldSubmitComposerOnEnter } from "@/lib/composer-keyboard";
import { saveConversationRequest } from "@/lib/client-persistence";
import { connectionForModel } from "@/lib/connection-drivers";
import { connectedModels, modelServerState, onlineReplacement, type ServerState } from "@/lib/model-availability";
import { aliasBaseModel, aliasFallbackBase, aliasWithBaseModel } from "@/lib/alias-base-model";
import { readRoleTurns, ROLE_TURNS_KEY, withRoleTurns, type RoleTurns } from "@/lib/role-turns";
import {
  canPersonalizeSystemPrompt, keptPrompt, resolveChatPrompt, withoutKeptPrompt, withSystemPromptOverride,
  type PromptRecord, type SystemPromptOverrides,
} from "@/lib/system-prompt";
import { SystemPromptDialog } from "@/app/system-prompt-dialog";
import { PersonalizationView, PersonalMenuContext, type PersonalMenu } from "@/app/personalization";
import {
  DEFAULT_PERSONALIZATION, DEFAULT_PERSONAL_SWITCHES, type PersonalizationSettings, type PersonalPart,
  type PersonalSection, type PersonalSwitches,
} from "@/lib/personalization";
import { useKeyboardReturn } from "@/lib/use-keyboard-return";
import { A2uiConversation, type A2uiAction } from "./a2ui-surface";
import { a2uiSurfaces } from "@/lib/a2ui/runtime";
import { agentModelAllowed } from "@/lib/agent/models";
import { isNativeShell, nativePush } from "@/lib/native-bridge";
import { copyTitle, duplicateConversation } from "@/lib/conversation-duplicate";
import {
  branchesHoldingRevision, deleteMessageEverywhere, deleteMessageFromBranch, revisionGroupOf,
} from "@/lib/branch-deletion";
import { copyFor } from "./chat-copy";
import {
  type ToolMenu, type QueuedPrompt, type MessageRevision, type ChatJobSnapshot, type CompletionOptions,
  ToolMenuContext,
} from "./chat-types";
import { ToolCancelContext, ToolWrapContext, Message, CompactionStep } from "./chat-message";
import { Composer } from "./composer";
import { serverClock, MarqueeText, ModelImageBadge } from "./chat-parts";
import { HistoryRow, ProfileCard } from "./chat-sidebar";
import { type AuthStatus, AuthScreen } from "./auth-screen";
import { ExportDialog } from "./export-dialog";
import { SettingsPanel, ChatDataSettings } from "./settings-panel";

const emptyConfig: PublicConfig = {
  connections: [{ id: "openai-default", name: "OpenAI API", driver: "openai", baseUrl: "http://localhost:8888/v1", apiKey: "", hasApiKey: false, models: [] }],
  profile: { name: "" },
  preferences: { sendReasoningToModel: false, exportReasoning: true, language: "en", onDemand: false, showModelIdentifiers: true, renderStrikethrough: true, appearance: DEFAULT_APPEARANCE },
  loginAppearance: DEFAULT_LOGIN_APPEARANCE,
  showModelWeights: false,
  organizationMode: false,
  policies: DEFAULT_POLICIES,
  showModelConnectionNames: false,
  planModelIds: [],
  userStorageSettings: { defaultQuotaBytes: 512 * 1024 * 1024, defaultTrashQuotaBytes: 1024 * 1024 * 1024, trashRetentionDays: 60 },
  toolSettings: { maxToolRounds: 8, maxMultipleChoiceQuestions: 3, maxAttachmentsPerMessage: 12, textDownloadLimitMb: 1, textCharacterLimit: 24_000, imageDownloadLimitMb: 10, imageUploadLimitMb: 20, pdfSizeLimitMb: 25, pdfPageLimit: 100, pdfTextCharacterLimit: 100_000, pdfVisionPageLimit: 6, pdfProcessingTimeoutSeconds: 30, temporaryFileTtlMinutes: 60, orphanUploadTtlHours: 24 },
  mcpConnections: [],
  mcpEntitlement: { enabled: false, maxConnections: 0, usedConnections: 0 },
  models: [],
};
const uid = createClientId;
const now = () => new Date().toISOString();
/** The drive folder in the page's address: null for the top of the drive, undefined when the address is not the drive's. */
function driveFolder(): string | null | undefined {
  const value = window.location.pathname === "/" ? new URLSearchParams(window.location.search).get("drive") : null;
  return value === null ? undefined : /^[A-Za-z0-9_-]{8,100}$/.test(value) ? value : null;
}
/** Whether the address is the personalization view's. */
const personalizationAddress = () => window.location.pathname === "/" && new URLSearchParams(window.location.search).get("personalization") === "1";
const titleFrom = (text: string) => text.trim().split(/\s+/).slice(0, 7).join(" ").slice(0, 58) || "New chat";

function attachmentAllowedForModel(model:ModelConfig|undefined,attachment:Pick<StoredAttachment,"mimeType">){
  if(!model)return false;
  if(attachment.mimeType.startsWith("image/"))return model.imageInput!==false&&(!model.imageGeneration||["image/png","image/jpeg","image/webp"].includes(attachment.mimeType));
  if(attachment.mimeType==="application/pdf"||isTextAttachmentType(attachment.mimeType))return model.imageGeneration!==true;
  return false;
}

type ThreadAnchor = { id: string; offset: number };

/** The first message (by the given id attribute) still visible at the top of the scroll box, and how far it sits from the top. */
function threadAnchor(element: HTMLElement, attribute: "data-message-id" | "data-context-message-id"): ThreadAnchor | undefined {
  const top = element.getBoundingClientRect().top;
  for (const node of element.querySelectorAll<HTMLElement>(`[${attribute}]`)) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom > top + 1) return { id: node.getAttribute(attribute) || "", offset: rect.top - top };
  }
  return undefined;
}

/**
 * Scrolls so the message with this id sits where the anchor says; false when the view has no such message. Rows
 * skipped by content-visibility take their real height only once they are drawn, which moves the target again, so
 * the alignment is repeated for a few frames until it holds.
 */
function alignThreadAnchor(element: HTMLElement, attribute: "data-message-id" | "data-context-message-id", anchor: ThreadAnchor | undefined) {
  if (!anchor?.id) return false;
  const selector = `[${attribute}="${CSS.escape(anchor.id)}"]`;
  const align = () => {
    const target = element.querySelector<HTMLElement>(selector);
    if (!target) return 0;
    const delta = target.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) > 1) element.scrollTop += delta;
    return Math.abs(delta);
  };
  if (!element.querySelector(selector)) return false;
  align();
  let frames = 0;
  const settle = () => { if (!element.isConnected || ++frames > 12) return; if (align() > 1 || frames < 3) requestAnimationFrame(settle); };
  requestAnimationFrame(settle);
  return true;
}

function normalizeConversationRevisions(record: Conversation): Conversation {
  const branches = record.branches.map((branch) => ({ ...branch, messages: branch.messages.map((message) => ({ ...message })) }));
  const groupByMessageId = new Map<string, string>();
  for (const branch of branches) {
    for (const message of branch.messages) {
      const knownGroup = message.revisionGroupId || groupByMessageId.get(message.id);
      if (knownGroup) { message.revisionGroupId = knownGroup; groupByMessageId.set(message.id, knownGroup); }
    }
    if (!branch.forkedFromMessageId || !branch.parentBranchId) continue;
    const parent = branches.find((candidate) => candidate.id === branch.parentBranchId); if (!parent) continue;
    const sourceIndex = parent.messages.findIndex((message) => message.id === branch.forkedFromMessageId); if (sourceIndex < 0) continue;
    const source = parent.messages[sourceIndex]; const revision = branch.messages[sourceIndex];
    if (!revision || revision.id === source.id || revision.role !== source.role) continue;
    const groupId = source.revisionGroupId || groupByMessageId.get(source.id) || source.id;
    revision.revisionGroupId = groupId; groupByMessageId.set(revision.id, groupId);
  }
  return { ...record, branches };
}

async function createThumbnail(file: File) {
  const bitmap = await createImageBitmap(file);
  const maxSide = 360;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d"); if (!context) throw new Error("Canvas is unavailable.");
  context.fillStyle = "#111412"; context.fillRect(0, 0, width, height); context.drawImage(bitmap, 0, 0, width, height); bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Thumbnail creation failed.")), "image/jpeg", .78));
  return { thumbnail: new File([blob], `${file.name}.thumbnail.jpg`, { type: "image/jpeg" }), width: Math.round(width / scale), height: Math.round(height / scale) };
}

export default function Home() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [config, setConfig] = useState<PublicConfig>(emptyConfig);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [selectedPresetId, setSelectedPresetId] = useState("");
  const [aliasBaseSelections, setAliasBaseSelections] = useState<Record<string, string>>({});
  // The alias whose base list is unfolded in the model picker.
  const [expandedAliasId, setExpandedAliasId] = useState("");
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<StoredMessage[]>([]);
  const [histories, setHistories] = useState<ConversationSummary[]>([]);
  const [draft, setDraft] = useState("");
  useEffect(() => setUserPolicies(config.userPolicies), [config.userPolicies]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The account's computer, once one is connected: its place in the sidebar, its dashboard, and the way to its settings.
  const [computer, setComputer] = useState<{ online?: boolean } | null>(null), [computerOpen, setComputerOpen] = useState(false), [settingsTab, setSettingsTab] = useState<"computer" | undefined>();
  const vmConnectionId = config.mcpConnections.find(connection => connection.kind === "vm")?.id;
  // A connection link (…/#computer=<code>) opens Settings > Computer once the person is signed in. The code sits after
  // the # so that no server or proxy on the way writes it to a log.
  const [computerInvite, setComputerInvite] = useState("");
  useEffect(() => {
    const read = () => { const code = /^#computer=([A-Za-z0-9_-]{20,})$/.exec(window.location.hash)?.[1]; if (!code) return; setComputerInvite(code); setSettingsOpen(true); window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search); };
    read(); window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  // Coming back from the SSO server (…/#sso=<result>): the sign-in screen or the settings page it was started from says how it went.
  const [ssoResult, setSsoResult] = useState("");
  useEffect(() => { const code = /^#sso=([a-z-]+)$/.exec(window.location.hash)?.[1]; if (!code) return; setSsoResult(code); window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search); }, []);
  useEffect(() => { if (ssoResult && auth?.authenticated) setSettingsOpen(true); }, [ssoResult, auth?.authenticated]);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [serverStates, setServerStates] = useState<Record<string, ServerState>>({});
  const [serverStatesChecked, setServerStatesChecked] = useState(false);
  const [checkingModelServers, setCheckingModelServers] = useState(false);
  const [serverCheckTick, setServerCheckTick] = useState(0);
  // Model servers are checked only when the workspace loads, when the picker opens and when typing resumes
  // after a minute without keyboard input, so an idle tab never polls the servers' model listings.
  const bumpServerCheck = useCallback(() => setServerCheckTick((tick) => tick + 1), []);
  useKeyboardReturn(60_000, bumpServerCheck, Boolean(auth?.authenticated));
  useEffect(() => { if (modelMenuOpen) { setCheckingModelServers(true); bumpServerCheck(); } }, [modelMenuOpen, bumpServerCheck]);
  // Keyed on what the connections are rather than the config object, which is replaced on every refresh; the
  // placeholder config shown before the workspace loads (it has no account) is never checked.
  const serverCheckKey = config.account ? JSON.stringify(config.connections.map(({ id, driver, baseUrl, backupUrls, disabled }) => [id, driver, baseUrl, backupUrls || [], disabled === true])) : "[]";
  // A refused server is retried for up to seven attempts before it is reported offline, so a check can take a
  // while; messages sent meanwhile are held until the list is current.
  const [serverCheckInFlight, setServerCheckInFlight] = useState(false);
  useEffect(() => {
    if (!auth?.authenticated || serverCheckKey === "[]") { setServerCheckInFlight(false); return; }
    const controller = new AbortController();
    setServerCheckInFlight(true);
    fetch("/api/models/status", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : undefined)
      .then((body: { statuses?: Record<string, ServerState> } | undefined) => { if (body) { setServerStates(body.statuses || {}); setServerStatesChecked(true); } })
      .catch(() => undefined)
      .finally(() => { if (!controller.signal.aborted) { setCheckingModelServers(false); setServerCheckInFlight(false); } });
    return () => controller.abort();
  }, [serverCheckTick, auth?.authenticated, serverCheckKey]);
  const [unloadingModel, setUnloadingModel] = useState(false);
  const [modelControlNotice, setModelControlNotice] = useState<{ message: string; error: boolean } | null>(null);
  const [presetMenuOpen, setPresetMenuOpen] = useState(false);
  // What the export dialog is about: one chat, or every chat ("all").
  const [exportTarget, setExportTarget] = useState<Conversation | "all" | null>(null);
  const [personalizationOpen, setPersonalizationOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [pendingWait, setPendingWait] = useState<{ messageId: string; phase: ChatWaitPhase; progress?: number; startedAt?: number } | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [contextViewOpen, setContextViewOpenState] = useState(false);
  // The chat and the context view share one scroll box. Switching between them keeps the reader on the same message:
  // the message at the top of the view being left is put at the top of the other one; leaving the context view at a
  // place the chat does not show (a summary, a hidden message) returns to where the chat was last read.
  const viewSwitchRef = useRef<{ toContext: boolean; anchor?: ThreadAnchor; chat?: ThreadAnchor & { atBottom: boolean; scrollTop: number } } | undefined>(undefined);
  const chatPlaceRef = useRef<ThreadAnchor & { atBottom: boolean; scrollTop: number } | undefined>(undefined);
  const contextViewOpenRef = useRef(false);
  const setContextViewOpen = (next: boolean | ((value: boolean) => boolean)) => {
    const value = typeof next === "function" ? next(contextViewOpenRef.current) : next;
    if (value === contextViewOpenRef.current) return;
    const element = threadRef.current;
    if (element) {
      if (value) chatPlaceRef.current = { ...(threadAnchor(element, "data-message-id") ?? { id: "", offset: 0 }), atBottom: isNearScrollBottom(element), scrollTop: element.scrollTop };
      viewSwitchRef.current = { toContext: value, anchor: threadAnchor(element, value ? "data-message-id" : "data-context-message-id"), chat: chatPlaceRef.current };
    }
    contextViewOpenRef.current = value;
    setContextViewOpenState(value);
  };
  /**
   * Where the new-chat composer sat when the user left that screen (first send, or opening a chat), so the
   * docked composer can glide down from it. Returning to a new chat docks at once; only the glow rolls up.
   */
  const composerFlipRef = useRef<{ rect: DOMRect; at: number } | null>(null);
  const captureComposer = () => {
    const current = document.querySelector<HTMLElement>(".idle-center form.composer");
    composerFlipRef.current = current ? { rect: current.getBoundingClientRect(), at: performance.now() } : null;
  };
  const chatStarted = messages.length > 0;
  useLayoutEffect(() => {
    const from = composerFlipRef.current;
    if (!chatStarted || !from) return;
    composerFlipRef.current = null;
    // Only a switch the user just made glides; a stale capture (slow load, failed send) is dropped.
    if (performance.now() - from.at > 4000 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const target = document.querySelector<HTMLElement>(".conversation-stage > .composer-wrap form.composer");
    if (!target) return;
    const to = target.getBoundingClientRect();
    const dx = from.rect.left + from.rect.width / 2 - (to.left + to.width / 2);
    const dy = from.rect.top - to.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    target.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 640, easing: "cubic-bezier(.22,.8,.28,1)" });
  }, [chatStarted]);
  // A /compact in progress (or finished without a reply to keep it on), shown below the thread.
  const [manualCompaction, setManualCompaction] = useState<{ key: string; live: boolean; step: Extract<MessageStep, { kind: "compaction" }> }>();
  const [contextSummaryEditing, setContextSummaryEditing] = useState(false);
  const [searching, setSearching] = useState(false);
  const [storageOpen, setStorageOpen] = useState(false);
  // The scheduled task screen, opened at a task or at one chat's tasks; and what the open chat's scheduled work looks like.
  const [schedulesOpen, setSchedulesOpen] = useState<{ focusId?: string; focusConversationId?: string } | null>(null);
  const [schedulePulse, setSchedulePulse] = useState<{ activeTotal: number; chatTasks: number; conversationId?: string }>({ activeTotal: 0, chatTasks: 0 });
  // The Agent tab is a placeholder until the feature is designed: only the sidebar and model picker remain.
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentState, setAgentState] = useState<AgentState | null>(null);
  // Why the agent screen is still waiting, shown under the spinner while the state cannot be read (it keeps retrying).
  const [agentError, setAgentError] = useState("");
  const [agentDialog, setAgentDialog] = useState<{ kind: "settings" | "schedule" | "memory" | "event" | "todo"; runId?: string } | null>(null);
  // The agent screen shows its chat or its task board; on the board, the selected task's thread.
  const [agentView, setAgentView] = useState<"chat" | "tasks">("chat");
  const [agentTaskId, setAgentTaskId] = useState<string>();
  // Set once the person switches between chat and tasks, so the view that comes in slides from its side (not on open).
  const [agentViewMotion, setAgentViewMotion] = useState<"" | "to-tasks" | "to-chat">("");
  const agentViewTabs = useSlidingThumb<HTMLDivElement>();
  function switchAgentView(next: "chat" | "tasks") { setAgentView(current => { if (current !== next) setAgentViewMotion(next === "tasks" ? "to-tasks" : "to-chat"); return next; }); }
  const agentRevisionRef = useRef<number | undefined>(undefined);
  const agentWatchingRef = useRef(false);
  const agentSyncRef = useRef<() => void>(() => undefined);
  const agentOpenRef = useRef(false);
  // The control panel docks beside the chat only when the window takes most of the screen width.
  const [agentDocked, setAgentDocked] = useState(false);
  // The task board shows its list and the selected thread side by side whenever the window is wide enough for both.
  const [agentTasksWide, setAgentTasksWide] = useState(false);
  useEffect(() => {
    const measure = () => { setAgentDocked(window.innerWidth >= Math.max(901, window.screen.availWidth * .75)); setAgentTasksWide(window.innerWidth >= 880); };
    measure(); window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  agentOpenRef.current = agentOpen;
  // Scheduled runs write into chats on the server. The open chat checks for them, so it shows a run as it happens and
  // never saves over messages it has not seen.
  const openScheduledTask = useCallback((id: string) => setSchedulesOpen({ focusId: id }), []);
  useEffect(() => { if (new URLSearchParams(window.location.search).get("schedules") === "1") setSchedulesOpen({}); }, []);
  const scheduleWatchRef = useRef<{ generating: boolean; conversation: Conversation | null; reloading: boolean }>({ generating: false, conversation: null, reloading: false });
  scheduleWatchRef.current.generating = isGenerating; scheduleWatchRef.current.conversation = conversation;
  useEffect(() => {
    if (!config.account?.id) return;
    const id = !agentOpen && conversation && !conversation.temporary ? conversation.id : "";
    let stopped = false;
    const check = async () => {
      if (document.hidden || stopped) return;
      const body = await fetch(`/api/schedules/pulse${id ? `?conversationId=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" }).then(response => response.ok ? response.json() : undefined).catch(() => undefined) as { activeTotal?: number; chatTasks?: number; scheduledSeq?: number; busy?: boolean; scheduledBusy?: boolean; computer?: { online?: boolean } | null } | undefined;
      if (!body || stopped) return;
      setComputer(body.computer ?? null);
      setSchedulePulse({ activeTotal: body.activeTotal || 0, chatTasks: body.chatTasks || 0, conversationId: id || undefined });
      const watch = scheduleWatchRef.current;
      if (!id || watch.generating || watch.reloading || watch.conversation?.id !== id) return;
      if (!body.scheduledBusy && (body.scheduledSeq ?? 0) <= (watch.conversation.scheduledSeq ?? 0)) return;
      watch.reloading = true;
      try {
        const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: "no-store" });
        if (!response.ok || stopped || scheduleWatchRef.current.conversation?.id !== id || scheduleWatchRef.current.generating) return;
        const next = normalizeConversationRevisions(await response.json() as Conversation);
        const branch = next.branches.find(item => item.id === next.activeBranchId) || next.branches[0];
        setConversation(next); setMessages(branch?.messages || []);
        if (body.scheduledBusy || body.busy) void watchChatJob(next, branch?.id || next.activeBranchId, true);
        void refreshHistories().catch(() => undefined);
      } finally { scheduleWatchRef.current.reloading = false; }
    };
    void check();
    const timer = window.setInterval(() => void check(), id ? 10_000 : 60_000);
    const focus = () => void check();
    window.addEventListener("focus", focus);
    return () => { stopped = true; window.clearInterval(timer); window.removeEventListener("focus", focus); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.account?.id, conversation?.id, conversation?.temporary, agentOpen, vmConnectionId]);
  const [drive, setDrive] = useState<{ folder: string | null } | null>(null);
  /** A view of its own (the drive or personalization) covers the chat or the agent. */
  const driveOver = drive !== null || personalizationOpen;
  // While the agent is open: follow its state, and tell the server this device is looking so it does not push here.
  useEffect(() => {
    if (!agentOpen) return;
    // One id per window: closing one must not say that nobody looks while another is open.
    const deviceId = uid("window");
    const report = (visible: boolean) => fetch("/api/agent/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId, visible }), keepalive: true }).catch(() => undefined);
    // Under another view the agent is not being looked at, so its notifications still come.
    const visible = () => document.visibilityState === "visible" && !driveOver;
    const poll = window.setInterval(() => { if (visible()) agentSyncRef.current(); }, 3000);
    const heartbeat = window.setInterval(() => { if (visible()) void report(true); }, 20_000);
    const onVisibility = () => { void report(visible()); if (visible()) agentSyncRef.current(); };
    void report(visible());
    document.addEventListener("visibilitychange", onVisibility);
    return () => { window.clearInterval(poll); window.clearInterval(heartbeat); document.removeEventListener("visibilitychange", onVisibility); void report(false); };
  }, [agentOpen, driveOver]);
  const [storagePickerOpen, setStoragePickerOpen] = useState(false);
  const [chatManagerOpen, setChatManagerOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ConversationSummary | null>(null);
  // A loop the server found in the response streaming now, and the loops the person chose to ignore.
  const [repetitionAlert, setRepetitionAlert] = useState<{ conversationId: string; messageId: string; finding: RepetitionFinding } | null>(null);
  const [dismissedRepetitions, setDismissedRepetitions] = useState<string[]>([]);
  const retryAfterStopRef = useRef("");
  // The history row whose actions a long-press revealed on a touch screen.
  const [duplicating, setDuplicating] = useState(false);
  const [temporaryMode, setTemporaryMode] = useState(false);
  const [hiddenActivityChats, setHiddenActivityChats] = useState<Record<string, boolean>>({});
  const activityHidden = Boolean(conversation?.id && hiddenActivityChats[conversation.id]);
  const [promoting, setPromoting] = useState(false);
  // Names the temporary chat that is still open, so the server keeps it and sweeps any other.
  const temporaryIdRef = useRef("");
  useEffect(() => { setCollapsed(localStorage.getItem("neural-sidebar-collapsed") === "true"); }, []);
  const appearance: AppearancePreferences = config.preferences.appearance || DEFAULT_APPEARANCE;
  const { mounted: modelMenuMounted, closing: modelMenuClosing } = usePopoverPresence(modelMenuOpen);
  const [accentPreview, setAccentPreview] = useState("");
  const signedIn = auth?.authenticated === true;
  useEffect(() => {
    const root = document.documentElement;
    const accent = accentPreview || (signedIn ? accentColorOf(appearance) : auth?.loginAccent || accentColorOf(appearance));
    for (const [name, value] of Object.entries(accentVariables(accent))) root.style.setProperty(name, value);
  }, [accentPreview, signedIn, auth?.loginAccent, appearance.accentPalette, appearance.accentColor]);
  const [systemPromptOpen, setSystemPromptOpen] = useState(false);
  // This chat's own system prompts (model id, then preset id). A new chat keeps them; only a page load starts empty.
  const [sessionPrompts, setSessionPrompts] = useState<SystemPromptOverrides>({});
  const sessionPromptsRef = useRef<SystemPromptOverrides>({});
  sessionPromptsRef.current = sessionPrompts;
  // Personalization: the account's settings with the switches chosen last, and what the open chat keeps for itself.
  const [personal, setPersonal] = useState<{ settings: PersonalizationSettings; switches: PersonalSwitches; agentEnabled: boolean } | null>(null);
  const [chatPersonal, setChatPersonal] = useState<{ chatId: string; switches: PersonalSwitches; prompts: PromptRecord[] }>();
  const [draftAttachments, setDraftAttachments] = useState<StoredAttachment[]>([]);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [toolState, setToolState] = useState<ToolState>(DEFAULT_TOOL_STATE);
  // Built-in tools this account may use, then the account's own MCP connections. The server enforces the same rules.
  const offeredTools = useMemo(() => {
    const environment = { role: config.account?.role, disabledTools: config.planDisabledToolIds, managedTools: config.managedTools };
    // The virtual computer does not depend on the plan's MCP allowance.
    const connections = config.mcpConnections.filter(connection => connection.enabled && (config.mcpEntitlement?.enabled || connection.kind === "vm"));
    // A tool this chat does not set follows the account's toolbox.
    return [...BUILTIN_TOOL_PROVIDERS.filter(manifest => toolRequirementsMet(manifest, environment)), ...connections.map((connection, index) => mcpManifest(connection, index))]
      .map(manifest => config.toolLevels?.[manifest.id] ? { ...manifest, defaultEnabled: config.toolLevels[manifest.id] !== "off" } : manifest);
  }, [config.toolLevels, config.account?.role, config.mcpEntitlement?.enabled, config.mcpConnections, config.planDisabledToolIds, config.managedTools]);
  const pendingToolsRef = useRef<Record<string, unknown>>({});
  const toolSaveTimerRef = useRef<number | undefined>(undefined);
  /** Tool switches and options are account preferences: apply locally, then save the batched change. */
  const changeSavedTool = (next: ToolState, id: string) => {
    setToolState(next);
    const { functions: _functions, folder: _folder, ...saved } = next.providers[id] || { enabled: false };
    pendingToolsRef.current = { ...pendingToolsRef.current, [id]: saved };
    window.clearTimeout(toolSaveTimerRef.current);
    toolSaveTimerRef.current = window.setTimeout(() => {
      const providers = pendingToolsRef.current; pendingToolsRef.current = {};
      void fetch("/api/preferences/tools", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: 2, providers }) }).catch(() => undefined);
    }, 250);
  };
  const toolMenu: ToolMenu = {
    state: toolState, providers: offeredTools,
    setEnabled: (manifest, value) => changeSavedTool(setProviderEnabled(toolState, manifest.id, value), manifest.id),
    setOption: (manifest, key, value) => changeSavedTool(setProviderOption(toolState, manifest, key, value), manifest.id),
    // Narrowing a provider's functions applies to this chat only and is not saved.
    setFunctions: (manifest, names) => setToolState(current => setProviderFunctions(current, manifest.id, names, manifest.defaultEnabled)),
    pickFolder: () => setFolderPickerOpen(true), setFolder: folder => void changeChatFolder(folder),
  };
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  /**
   * The drive (and personalization, at /?personalization=1) covers the chat or the agent, which stay as they are underneath (a running reply, an unsent draft). Its
   * address is /?drive=1, or /?drive=<folder>; `under` is the address of what it covers.
   */
  const driveRef = useRef(drive), personalizationRef = useRef(personalizationOpen), underRef = useRef({ entry: "/", now: "/" });
  driveRef.current = drive; personalizationRef.current = personalizationOpen;
  const covered = () => driveRef.current !== null || personalizationRef.current;
  useEffect(() => { if (!covered() && driveFolder() === undefined && !personalizationAddress()) { const address = window.location.pathname + window.location.search; underRef.current = { entry: address, now: address }; } });
  function showDrive(folder: string | null, history: "push" | "replace" | "none" = "push") {
    driveRef.current = { folder }; setDrive({ folder }); personalizationRef.current = false; setPersonalizationOpen(false); setMobileOpen(false);
    if (history !== "none") window.history[history === "push" ? "pushState" : "replaceState"]({}, "", `/?drive=${folder ? encodeURIComponent(folder) : 1}`);
  }
  function showPersonalization(history: "push" | "replace" | "none" = "push") {
    driveRef.current = null; setDrive(null); personalizationRef.current = true; setPersonalizationOpen(true); setMobileOpen(false);
    if (history !== "none") window.history[history === "push" ? "pushState" : "replaceState"]({}, "", "/?personalization=1");
  }
  function leaveCover() { driveRef.current = null; setDrive(null); personalizationRef.current = false; setPersonalizationOpen(false); }
  /** Back to what is underneath, as a step of its own in the history. */
  function closeCover() { leaveCover(); window.history.pushState({}, "", underRef.current.now); }
  const storageFolder = toolState.providers.storage?.folder;
  /** The storage folder belongs to the open chat. The server keeps it; before the first message it goes along with that. */
  async function changeChatFolder(folder: StorageFolder | undefined, chatId = conversation?.id) {
    const previous = storageFolder;
    setToolState(current => setStorageFolder(current, folder));
    const storage = offeredTools.find(manifest => manifest.id === "storage");
    if (folder && storage && !resolveProviderState(toolState, storage).enabled) changeSavedTool(setStorageFolder(setProviderEnabled(toolState, "storage", true), folder), "storage");
    if (!chatId) return;
    try { await readApiResponse(await fetch("/api/drive/scope", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: chatId, folder: folder ?? null }) }), locale); }
    catch (caught) { if (pendingConversationIdRef.current === chatId) setToolState(current => setStorageFolder(current, previous)); setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  // An opened chat brings its own folder. A chat without one changes nothing here: opening it already cleared the last one.
  useEffect(() => {
    const chatId = conversation?.id; if (!chatId || agentOpen) return;
    const controller = new AbortController();
    void fetch(`/api/drive/scope?conversation=${encodeURIComponent(chatId)}`, { cache: "no-store", signal: controller.signal }).then(response => response.ok ? response.json() : undefined)
      .then((body?: { folder: StorageFolder | null }) => { if (body?.folder) setToolState(current => setStorageFolder(current, body.folder!)); }).catch(() => undefined);
    return () => controller.abort();
  }, [conversation?.id, agentOpen]);
  const [renderedMessageCount, setRenderedMessageCount] = useState(60);
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const abandonRef = useRef(false);
  const queuedPromptsRef = useRef<QueuedPrompt[]>([]);
  const threadRef = useRef<HTMLDivElement>(null);
  // Set when a saved chat is opened: its thread starts with the last request at the top instead of at the bottom.
  const revealLastRequestRef = useRef(false);
  // Set with it when the agent's chat opens: that thread starts at its end instead of at the last request.
  const revealBottomRef = useRef(false);
  const revealHoldRef = useRef<(() => void) | undefined>(undefined);
  const autoFollowThreadRef = useRef(true);
  const [threadAutoFollow, setThreadAutoFollow] = useState(true);
  const selectedModelIdRef = useRef("");
  const pendingConversationIdRef = useRef("");
  const handledLocationCallsRef = useRef(new Set<string>());
  const handledCodeCallsRef = useRef(new Set<string>());

  function replaceQueue(next: QueuedPrompt[]) {
    queuedPromptsRef.current = next;
    setQueuedPrompts(next);
  }

  function removeQueuedPrompt(id: string, deleteAttachments = true) {
    const queued = queuedPromptsRef.current.find((item) => item.id === id);
    replaceQueue(queuedPromptsRef.current.filter((item) => item.id !== id));
    if (deleteAttachments) queued?.attachments.filter(attachment=>!attachment.fromStorage).forEach((attachment) => fetch(`/api/uploads/${attachment.id}`, { method: "DELETE" }).catch(() => undefined));
  }

  function clearQueuedPrompts() {
    const queued = queuedPromptsRef.current;
    replaceQueue([]);
    queued.forEach((prompt) => prompt.attachments.filter(attachment=>!attachment.fromStorage).forEach((attachment) => fetch(`/api/uploads/${attachment.id}`, { method: "DELETE" }).catch(() => undefined)));
  }

  // A focused number field would otherwise step its value while the wheel scrolls the page past it.
  useEffect(() => {
    const guard = (event: globalThis.WheelEvent) => {
      const field = document.activeElement;
      if (field instanceof HTMLInputElement && field.type === "number" && event.target === field) field.blur();
    };
    document.addEventListener("wheel", guard, { passive: true, capture: true });
    return () => document.removeEventListener("wheel", guard, { capture: true });
  }, []);

  useEffect(() => { fetch("/api/auth/status").then((response) => response.json()).then(setAuth).catch(() => setAuth({ setupRequired: false, authenticated: false, user: null })); }, []);

  useEffect(() => {
    if (!auth?.authenticated) return;
    const openedId = decodeURIComponent(window.location.pathname).match(/^\/chat\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
    Promise.all([fetch("/api/config").then((r) => r.json()), fetch(`/api/conversations${openedId ? `?keepTemporary=${encodeURIComponent(openedId)}` : ""}`).then((r) => r.json())])
      .then(async ([next, stored]: [PublicConfig, { conversations: ConversationSummary[] }]) => {
        setConfig(next);
        void showAuditNotices(next.preferences.language === "ko");
        setToolState(current => setStorageFolder(normalizeToolState(next.preferences.enabledTools), current.providers.storage?.folder));
        setHistories(stored.conversations || []);
        const visible = next.models.filter((model) => model.visible !== false&&(next.planModelIds.includes(model.id)||next.planModelIds.includes(model.sourceModel)));
        const first = visible.find((model) => model.id === next.preferences.defaultModelId) || visible[0];
        const firstPreset = first?.reasoningPresets.find((preset) => preset.id === next.preferences.defaultReasoningPresetId) || first?.reasoningPresets[0];
        if (first) { selectedModelIdRef.current = first.id; setSelectedModelId(first.id); setSelectedPresetId(firstPreset?.id || ""); }
        const routeId = decodeURIComponent(window.location.pathname).match(/^\/chat\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
        if (routeId) await loadConversation(routeId, false, true);
        else if (new URLSearchParams(window.location.search).get("agent") === "1") openAgent(true);
        else { const folder = driveFolder(), personalization = personalizationAddress(); newChat(true); if (folder !== undefined) showDrive(folder, "replace"); else if (personalization) showPersonalization("replace"); }
      }).catch(() => setError("설정 또는 대화 기록을 불러오지 못했습니다."));
  }, [auth?.authenticated]);

  useEffect(() => {
    if (!auth?.authenticated) return;
    const navigateHistory = () => {
      const folder = driveFolder(), under = underRef.current;
      if (folder !== undefined) { showDrive(folder, "none"); return; }
      if (personalizationAddress()) { showPersonalization("none"); return; }
      // Back to what the view covers: it is still there, so nothing is loaded again.
      if (covered() && under.entry === window.location.pathname + window.location.search) { leaveCover(); if (under.now !== under.entry) window.history.replaceState({}, "", under.now); return; }
      const routeId = decodeURIComponent(window.location.pathname).match(/^\/chat\/([a-zA-Z0-9_-]+)\/?$/)?.[1];
      if (routeId) void loadConversation(routeId, false, true);
      else if (new URLSearchParams(window.location.search).get("agent") === "1") openAgent(true);
      else newChat(true);
    };
    // A tapped scheduled-task notification names the chat it wrote into (or the task screen).
    const openNotificationUrl = (url: string) => {
      const chat = /\/chat\/([A-Za-z0-9_-]+)/.exec(url)?.[1];
      if (chat) void loadConversation(chat);
      else if (/[?&]schedules=1\b/.test(url)) setSchedulesOpen({});
    };
    // A tapped agent notification asks an open window to show the agent.
    const fromWorker = (event: MessageEvent) => { if (event.data?.type === "open-agent") openAgent(); else if (event.data?.type === "open-url") openNotificationUrl(String(event.data.url || "")); };
    // So does a notification tapped while the mobile app already shows this page.
    const fromApp = (event: Event) => {
      const url = String((event as CustomEvent<{ url?: string }>).detail?.url || "");
      if (/[?&]agent=1\b/.test(url)) openAgent(); else openNotificationUrl(url);
    };
    window.addEventListener("popstate", navigateHistory);
    window.addEventListener("nnui-native-open", fromApp);
    navigator.serviceWorker?.addEventListener("message", fromWorker);
    return () => { window.removeEventListener("popstate", navigateHistory); window.removeEventListener("nnui-native-open", fromApp); navigator.serviceWorker?.removeEventListener("message", fromWorker); };
  }, [auth?.authenticated]);

  // Inside the mobile app with notifications on, the app's current token is registered again after each sign-in or
  // launch: Firebase replaces tokens from time to time, and the account may have changed since it was turned on.
  // The app asks for notification permission on its first launch; when that is answered after the page loaded, it
  // says so with `nnui-native-push-ready` and the token is registered then.
  useEffect(() => {
    if (!auth?.authenticated || !isNativeShell()) return;
    const register = () => nativePush("status").then(reply => {
      if (!reply.enabled || reply.permission !== "granted" || !reply.token) return;
      return fetch("/api/agent/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ native: { token: reply.token, platform: reply.platform, projectId: reply.projectId } }) });
    }).catch(() => undefined);
    void register();
    window.addEventListener("nnui-native-push-ready", register);
    return () => window.removeEventListener("nnui-native-push-ready", register);
  }, [auth?.authenticated]);

  // The app is sized to the visible viewport. Every geometry change lands in one animation frame and
  // only writes what changed, so the keyboard costs a single layout of the shell instead of a height
  // change, a later class change and an animated settle on top of it.
  useEffect(() => {
    const root = document.documentElement;
    const viewport = window.visualViewport;
    let restingHeight = Math.max(window.innerHeight, viewport?.height || 0);
    let frame = 0;
    let last = { height: -1, top: -1, inset: -1, open: false };
    // The Android app keeps its WebView full height and reports the keyboard as it starts to move,
    // with the height it will end at and how long it takes. The shell then shrinks alongside the
    // keyboard on the same curve instead of waiting for a resize that only arrives once it is up.
    const nativeShell = isNativeShell();
    let nativeInset = 0;
    let settle = 0;
    const apply = () => {
      frame = 0;
      const composerFocused = document.activeElement instanceof HTMLTextAreaElement && Boolean(document.activeElement.closest(".composer"));
      let height: number, top: number;
      if (nativeShell) { height = Math.max(0, restingHeight - nativeInset); top = 0; }
      else {
        height = Math.round(viewport?.height || window.innerHeight);
        top = Math.round(viewport?.offsetTop || 0);
        if (!composerFocused) restingHeight = Math.max(restingHeight, window.innerHeight, height + top);
      }
      const inset = Math.max(0, Math.round(restingHeight - height - top));
      const open = composerFocused && inset > 80;
      if (height !== last.height) root.style.setProperty("--app-height", `${height}px`);
      if (top !== last.top) root.style.setProperty("--viewport-top", `${top}px`);
      if (inset !== last.inset) root.style.setProperty("--keyboard-inset", `${inset}px`);
      if (open !== last.open) root.classList.toggle("keyboard-open", open);
      last = { height, top, inset, open };
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(apply); };
    // The app also shrinks the WebView once its keyboard is up and grows it back as the keyboard goes down, so the
    // full height is only read from a resize while no keyboard is reported (a rotation, the WebView growing back).
    const onWindowResize = () => { if (nativeShell && !nativeInset) restingHeight = window.innerHeight; schedule(); };
    // The keyboard-open layout (composer pinned to the bottom, smaller greeting) cannot animate by itself, so it is
    // applied at once and the content is moved back to where it was with a transform; that transform then runs to
    // zero on the keyboard's curve while the shell shrinks or grows. Nothing jumps: it glides from where it stood.
    let flipped: HTMLElement | null = null;
    const onNativeKeyboard = (event: Event) => {
      const detail = (event as CustomEvent<{ height?: number; duration?: number }>).detail || {};
      const duration = Math.max(0, Math.min(600, Math.round(Number(detail.duration) || 0)));
      const curve = "cubic-bezier(.2,0,0,1)";
      window.clearTimeout(settle);
      cancelAnimationFrame(frame);
      if (flipped) { flipped.style.transition = ""; flipped.style.transform = ""; }
      root.classList.remove("native-keyboard-moving");
      const target = document.querySelector<HTMLElement>(".idle-center") ?? document.querySelector<HTMLElement>(".composer-wrap");
      const anchor = document.querySelector<HTMLElement>(".composer");
      const before = anchor?.getBoundingClientRect().top;
      nativeInset = Math.max(0, Math.round(Number(detail.height) || 0));
      const composerFocused = document.activeElement instanceof HTMLTextAreaElement && Boolean(document.activeElement.closest(".composer"));
      const open = composerFocused && nativeInset > 80;
      if (open !== last.open) { root.classList.toggle("keyboard-open", open); last = { ...last, open }; }
      const after = anchor?.getBoundingClientRect().top;
      const offset = before !== undefined && after !== undefined ? Math.round(before - after) : 0;
      flipped = duration > 0 && target && offset ? target : null;
      if (flipped) { flipped.style.transition = "none"; flipped.style.transform = `translateY(${offset}px)`; void flipped.getBoundingClientRect(); }
      root.style.setProperty("--keyboard-duration", `${duration}ms`);
      root.classList.toggle("native-keyboard-moving", duration > 0);
      if (flipped) { flipped.style.transition = `transform ${duration}ms ${curve}`; flipped.style.transform = ""; }
      apply();
      settle = window.setTimeout(() => { root.classList.remove("native-keyboard-moving"); if (flipped) { flipped.style.transition = ""; flipped = null; } }, duration + 60);
    };
    if (nativeShell) { root.classList.add("native-shell"); window.addEventListener("nnui-native-keyboard", onNativeKeyboard); }
    apply();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule);
    window.addEventListener("resize", onWindowResize);
    document.addEventListener("focusin", schedule);
    document.addEventListener("focusout", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      window.removeEventListener("nnui-native-keyboard", onNativeKeyboard);
      root.classList.remove("native-shell", "native-keyboard-moving");
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onWindowResize);
      document.removeEventListener("focusin", schedule);
      document.removeEventListener("focusout", schedule);
      root.classList.remove("keyboard-open");
      root.style.removeProperty("--app-height");
      root.style.removeProperty("--viewport-top");
      root.style.removeProperty("--keyboard-inset");
    };
  }, []);

  useEffect(() => {
    function closeSelectors(event: globalThis.PointerEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest(".model-switcher")) setModelMenuOpen(false);
      if (!target?.closest(".preset-switcher")) setPresetMenuOpen(false);
    }
    function closeSelectorsOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") { setModelMenuOpen(false); setPresetMenuOpen(false); }
    }
    document.addEventListener("pointerdown", closeSelectors);
    document.addEventListener("keydown", closeSelectorsOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeSelectors);
      document.removeEventListener("keydown", closeSelectorsOnEscape);
    };
  }, []);

  // The on-screen keyboard shrinks the app to the visible viewport. A reader at the end of the thread keeps the end
  // in view above the keyboard instead of having it covered, for as long as the shrinking lasts.
  const hasThread = messages.length > 0;
  useEffect(() => {
    const element = threadRef.current;
    if (!element) return;
    let lastHeight = element.clientHeight;
    // Judged from the height before the shrink: a resized page can deliver a scroll event first, after which the
    // reader no longer looks like they were at the end.
    const observer = new ResizeObserver(() => {
      const height = element.clientHeight;
      if (height < lastHeight && isNearScrollBottom({ scrollTop: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: lastHeight })) element.scrollTop = element.scrollHeight;
      lastHeight = height;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasThread]);

  useLayoutEffect(() => {
    const element = threadRef.current;
    if (!revealLastRequestRef.current || !element) return;
    revealLastRequestRef.current = false;
    const toBottom = revealBottomRef.current; revealBottomRef.current = false;
    const lastRequest = toBottom ? undefined : messages.findLast(message => message.role === "user");
    const reveal = () => {
      const target = lastRequest ? element.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(lastRequest.id)}"]`) : null;
      if (target) element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top - 12;
      else element.scrollTop = element.scrollHeight;
      const following = isNearScrollBottom(element);
      autoFollowThreadRef.current = following;
      setThreadAutoFollow(following);
    };
    reveal();
    // Rendered Markdown, code and media keep changing heights above the request for a moment after the first
    // layout, so the alignment is held briefly, until the person scrolls or touches the thread themselves. The
    // hold outlives this effect: the job watcher replaces the messages again right after a chat opens.
    revealHoldRef.current?.();
    const observer = new ResizeObserver(() => { if (element.isConnected) reveal(); });
    [element, ...element.children].forEach(child => observer.observe(child));
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    const release = () => { observer.disconnect(); clearTimeout(timer); events.forEach(name => element.removeEventListener(name, release)); if (revealHoldRef.current === release) revealHoldRef.current = undefined; };
    const timer = setTimeout(release, 5_000);
    events.forEach(name => element.addEventListener(name, release, { passive: true }));
    revealHoldRef.current = release;
  }, [messages]);

  useEffect(() => {
    if (!autoFollowThreadRef.current) return;
    const frame = requestAnimationFrame(() => {
      const element = threadRef.current;
      if (element && autoFollowThreadRef.current) element.scrollTo({ top: element.scrollHeight });
    });
    return () => cancelAnimationFrame(frame);
  }, [messages, manualCompaction]);
  const locale = config.preferences.language || "en";
  const c = copyFor(locale);
  // The document was served as Korean whatever the person had chosen, so an English interface was
  // announced in a Korean voice. The chosen language owns the document's own language too.
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const { dialog: messageDialog, confirm: askConfirm, choose, notify } = useMessageDialog(locale === "ko");
  /** Tells the user about audits an administrator unlocked outside organization mode, then marks them as seen. */
  async function showAuditNotices(ko: boolean) {
    try {
      const response = await fetch("/api/audit-notices", { cache: "no-store" });
      if (!response.ok) return;
      const { notices } = await response.json() as { notices?: Array<{ id: string; reason: string; createdAt: string }> };
      if (!notices?.length) return;
      const when = (value: string) => new Date(value).toLocaleString(ko ? "ko-KR" : "en-US", { dateStyle: "medium", timeStyle: "short" });
      await notify({
        tone: "warning",
        title: ko ? "관리자가 감사를 진행했습니다" : "An administrator audited your account",
        message: ko ? "관리자가 회원님의 채팅 기록과 파일을 열람할 수 있도록 감사를 진행했습니다. 사유는 아래와 같습니다." : "An administrator unlocked your chat records and files for an audit. The reason given is below.",
        detail: notices.map(notice => `${when(notice.createdAt)} — ${notice.reason}`).join("\n"),
        confirmLabel: ko ? "확인" : "OK",
      });
      await fetch("/api/audit-notices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: notices.map(notice => notice.id) }) });
    } catch { /* the notice is shown again on the next visit */ }
  }
  const planAllowsModel=(model:ModelConfig)=>config.planModelIds.includes(model.id)||config.planModelIds.includes(model.sourceModel);
  // Models this account hid for itself (Settings > Models) leave its pickers and agent like ones an administrator hid.
  const personallyHidden = new Set(config.preferences.hiddenModelIds || []);
  const configuredVisibleModels = config.models.filter((model) => model.visible !== false && !personallyHidden.has(model.id) && planAllowsModel(model));
  const configuredBaseModels = configuredVisibleModels.filter(model => !model.isAlias);
  const connectedBaseModels = connectedModels(configuredBaseModels, config.connections, serverStates);
  /**
   * The base an alias runs on: the chat's or account's choice, else the recommendation. When that base's server is
   * unavailable the recommendation is tried, then the next available base, so the alias stays usable; `fallback`
   * marks a base nobody chose, which the composer announces before the next send.
   */
  function resolveAliasBase(alias: ModelConfig) {
    const isConnected = (model?: ModelConfig) => Boolean(model && connectedBaseModels.some(candidate => candidate.id === model.id));
    const intended = aliasBaseModel(alias, configuredVisibleModels, aliasBaseSelections[alias.id] || config.preferences.aliasBaseModelIds?.[alias.id]);
    const recommended = aliasBaseModel(alias, configuredVisibleModels);
    const base = !isConnected(intended) && isConnected(recommended) ? recommended : aliasFallbackBase(intended, configuredBaseModels, connectedBaseModels) || intended;
    return { intended, base, fallback: Boolean(intended && base && base.id !== intended.id) };
  }
  // Alias definitions keep the author's recommendation; only this runtime copy follows the account/chat choice.
  const visibleModels = configuredVisibleModels.map(model => {
    if (!model.isAlias) return model;
    const { base } = resolveAliasBase(model);
    return base ? aliasWithBaseModel(model, base) : model;
  });
  // Disconnected and disabled servers leave the model picker entirely. Servers answering with an
  // API error remain selectable because the host is still reachable and may recover per request.
  const agentModels = visibleModels.filter(model => agentModelAllowed(model, config.models));
  // On the agent screen only the models an administrator made usable by the agent are offered.
  const pickerModels = connectedModels(visibleModels, config.connections, serverStates).filter(model => !agentOpen || agentModelAllowed(model, config.models));
  const onlineModels = pickerModels;
  const serversOffline = serverStatesChecked && config.connections.length > 0 && !pickerModels.length;
  const selectedModel = pickerModels.find((model) => model.id === selectedModelId) || pickerModels[0];
  // A selection whose server is offline or switched off moves to the default model, or else the first online one.
  const replacementModel = selectedModelId ? onlineReplacement(selectedModelId, onlineModels, config.preferences.defaultModelId) : undefined;
  // Remembers a replacement nobody chose, so the composer can announce it before the next send.
  const [modelReplacement, setModelReplacement] = useState<{ from: string; to: string; toId: string } | null>(null);
  useEffect(() => {
    if (!replacementModel) return;
    const previous = visibleModels.find(model => model.id === selectedModelIdRef.current);
    if (previous && !agentOpenRef.current) setModelReplacement({ from: previous.name, to: replacementModel.name, toId: replacementModel.id });
    selectedModelIdRef.current = replacementModel.id; setSelectedModelId(replacementModel.id);
    setSelectedPresetId((current) => replacementModel.reasoningPresets.some((preset) => preset.id === current) ? current : replacementModel.reasoningPresets.find((preset) => preset.id === config.preferences.defaultReasoningPresetId)?.id || replacementModel.reasoningPresets[0]?.id || "");
  }, [replacementModel, config.preferences.defaultReasoningPresetId]);
  const selectedPreset = selectedModel?.reasoningPresets.find((preset) => preset.id === selectedPresetId) || selectedModel?.reasoningPresets.find((preset) => preset.id === config.preferences.defaultReasoningPresetId) || selectedModel?.reasoningPresets[0];
  const selectedAliasDefinition = selectedModel?.isAlias ? configuredVisibleModels.find(model => model.id === selectedModel.id) : undefined;
  const selectedAliasResolution = selectedAliasDefinition ? resolveAliasBase(selectedAliasDefinition) : undefined;
  const selectedAliasBase = selectedAliasResolution?.base && connectedBaseModels.some(model => model.id === selectedAliasResolution.base?.id) ? selectedAliasResolution.base : undefined;
  // LMFuseFramework routing models change provider per request; the picker names the one in use.
  const [routing, setRouting] = useState<{ modelId: string; label: string } | null>(null);
  // Prompt-cache lifetime of the provider this chat's routing session is on, counted down in the context popover.
  const [lmfCache, setLmfCache] = useState<{ modelId: string; conversationId: string; expiresAt: number; totalSeconds?: number; label: string } | null>(null);
  const routingRequestRef = useRef(0);
  async function refreshRouting(modelId: string | undefined, aliasBaseModelId: string | undefined, conversationId: string | undefined, when: "next" | "current") {
    const model = config.models.find((item) => item.id === modelId);
    const base = model?.isAlias ? config.models.find((item) => !item.isAlias && (aliasBaseModelId ? item.id === aliasBaseModelId : item.id === model.sourceModel || item.sourceModel === model.sourceModel)) : model;
    const request = ++routingRequestRef.current;
    if (!modelId || !base?.routerModel) { setRouting(null); setLmfCache(null); return; }
    try {
      const query = new URLSearchParams({ modelId, when, ...(aliasBaseModelId ? { aliasBaseModelId } : {}), ...(conversationId ? { conversationId } : {}) });
      const response = await fetch(`/api/lmf/routing?${query}`, { cache: "no-store" });
      const body = response.ok ? await response.json() as { routing?: { label?: string } | null; cache?: { remainingSeconds: number; totalSeconds?: number; label: string } | null } : undefined;
      if (request !== routingRequestRef.current) return;
      setRouting(body?.routing?.label ? { modelId, label: body.routing.label } : null);
      setLmfCache(body?.cache && conversationId ? { modelId, conversationId, expiresAt: Date.now() + body.cache.remainingSeconds * 1000, totalSeconds: body.cache.totalSeconds, label: body.cache.label } : null);
    } catch { if (request === routingRequestRef.current) { setRouting(null); setLmfCache(null); } }
  }
  useEffect(() => { if (!isGenerating) void refreshRouting(selectedModel?.id, selectedAliasBase?.id, conversation?.id, "next"); // eslint-disable-line react-hooks/exhaustive-deps
  }, [selectedModel?.id, selectedAliasBase?.id, conversation?.id, config.models]);
  // A model or alias base switched because its server went away is announced once above the reasoning button; the
  // next press of send after that goes ahead with the switched model.
  const automaticSwitch = selectedAliasResolution?.fallback && selectedAliasResolution.intended && selectedAliasBase
    ? { from: selectedAliasResolution.intended.name, to: selectedAliasBase.name }
    : modelReplacement && modelReplacement.toId === selectedModel?.id ? { from: modelReplacement.from, to: modelReplacement.to } : undefined;
  const automaticSwitchKey = automaticSwitch ? [selectedModel?.id, selectedAliasBase?.id || "", automaticSwitch.from].join("\n") : "";
  const [switchNoticeKey, setSwitchNoticeKey] = useState("");
  const [acknowledgedSwitchKey, setAcknowledgedSwitchKey] = useState("");
  const [sendHeld, setSendHeld] = useState(false);
  const switchNotice = automaticSwitch && switchNoticeKey === automaticSwitchKey ? c.modelSwitchedNotice.replace("{from}", automaticSwitch.from).replace("{to}", automaticSwitch.to) : "";
  // A held send goes out once the refresh has answered and any replacement it caused has settled, so it is
  // checked against the current model list (and may stop at the switch notice instead).
  useEffect(() => {
    if (!sendHeld || serverCheckInFlight || replacementModel) return;
    setSendHeld(false);
    if (draft.trim() || draftAttachments.length) void sendMessage();
  }, [sendHeld, serverCheckInFlight, replacementModel]);
  // A retry waits for the stopped response to be saved, then regenerates it (or re-sends the request if nothing was kept).
  useEffect(() => {
    const messageId = retryAfterStopRef.current;
    if (!messageId || isGenerating || !conversation) return;
    retryAfterStopRef.current = "";
    const branch = conversation.branches.find(item => item.id === conversation.activeBranchId) || conversation.branches[0];
    if (branch?.messages.some(message => message.id === messageId && message.role === "assistant")) void regenerateAssistantMessage(messageId);
    else { const request = [...(branch?.messages || [])].reverse().find(message => message.role === "user"); if (request) void regenerateUserMessage(request.id); }
  }, [isGenerating, conversation]);
  const visibleRepetition = repetitionAlert && isGenerating && !dismissedRepetitions.includes(`${repetitionAlert.messageId}:${repetitionAlert.finding.id}`) ? repetitionAlert.finding : undefined;
  const isAdmin = config.account?.role === "admin" || config.account?.role === "superadmin";
  const showModelWeights = config.showModelWeights === true;
  const canManageInference = isAdmin;
  const activeBranch = conversation?.branches.find((branch) => branch.id === conversation.activeBranchId);
  const pendingChoice = pendingMultipleChoiceEvent(messages);
  const pendingApproval = useMemo(() => {
    for (let messageIndex = messages.length - 1; messageIndex >= 0; messageIndex -= 1) {
      const events = messages[messageIndex].toolEvents || [];
      for (let eventIndex = events.length - 1; eventIndex >= 0; eventIndex -= 1) {
        const event = events[eventIndex];
        if (event.status === "waiting" && pendingApprovalKind(event)) return event;
      }
    }
    return undefined;
  }, [messages]);
  // Both follow the model: the administrator decides whether reasoning is remembered, and an account's own prompt
  // replaces the composed one where the model allows it.
  const rememberReasoning = (selectedModel?.rememberReasoning ?? selectedAliasBase?.rememberReasoning) === true;
  const canEditSystemPrompt = Boolean(selectedModel && canPersonalizeSystemPrompt(selectedModel, config.account?.role));
  // Role turn markers (experimental) are offered only where the system prompt can be edited and the workspace allows them.
  const roleTurnsAvailable = canEditSystemPrompt && config.harnessSettings?.roleTurnsEnabled === true;
  const personalPrompt = selectedModel ? config.preferences.modelSystemPrompts?.[selectedModel.id] : undefined;
  const ownChatPersonal = !agentOpen && chatPersonal?.chatId === conversation?.id ? chatPersonal : undefined;
  // A chat keeps the prompts it was given (see resolveChatPrompt); ones closed to this account stay on the server.
  const promptRecords = useMemo(() => (ownChatPersonal?.prompts || []).filter(record => !record.hidden), [ownChatPersonal]);
  const promptFor = (preset: ReasoningPreset | undefined, session?: SystemPromptOverrides) => resolveChatPrompt({ model: selectedModel || {}, selectedId: selectedModel?.id || "", preset, allowed: canEditSystemPrompt, personal: personalPrompt, session, records: promptRecords });
  const chatPrompt = promptFor(selectedPreset, sessionPrompts);
  const selectedSystemPrompt = selectedModel ? chatPrompt.prompt : "";
  const hiddenRecord = ownChatPersonal?.prompts.find(record => record.hidden && record.modelId === selectedModel?.id && (record.presetId || "") === (selectedPreset?.id || ""));
  // Until the open chat's own switches are read, a request leaves them out and the server uses the stored ones.
  const personalSwitches = ownChatPersonal?.switches ?? personal?.switches ?? DEFAULT_PERSONAL_SWITCHES;
  const sentSwitchesRef = useRef<PersonalSwitches | undefined>(undefined);
  sentSwitchesRef.current = personal && (!conversation || ownChatPersonal) ? personalSwitches : undefined;
  useEffect(() => {
    if (!config.account?.id) { setPersonal(null); return; }
    const controller = new AbortController();
    void fetch("/api/personalization", { cache: "no-store", signal: controller.signal }).then(response => response.ok ? response.json() : undefined).then(body => { if (body) setPersonal(body); }).catch(() => undefined);
    return () => controller.abort();
  }, [config.account?.id]);
  // Read when a chat opens and after each reply, which may have bound a prompt to it.
  useEffect(() => {
    const chatId = conversation?.id;
    if (!chatId || agentOpen || isGenerating) return;
    const controller = new AbortController();
    void fetch(`/api/conversations/${encodeURIComponent(chatId)}/personal`, { cache: "no-store", signal: controller.signal }).then(response => response.ok ? response.json() : undefined)
      .then(body => { if (body) setChatPersonal({ chatId, ...body }); }).catch(() => undefined);
    return () => controller.abort();
  }, [conversation?.id, agentOpen, isGenerating]);
  const failed = (caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught));
  const sendJson = async <T,>(url: string, method: string, body: unknown) => readApiResponse<T>(await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), locale);
  /** The choice belongs to this chat, and the next new chat starts with it. */
  function switchPersonal(part: PersonalPart, value: boolean) {
    const switches = { ...personalSwitches, [part]: value };
    setPersonal(current => current && { ...current, switches });
    void sendJson("/api/personalization", "PUT", { switches }).catch(failed);
    if (!conversation) return;
    const chatId = conversation.id;
    setChatPersonal(current => ({ chatId, switches, prompts: current?.chatId === chatId ? current.prompts : [] }));
    void sendJson(`/api/conversations/${encodeURIComponent(chatId)}/personal`, "PUT", { switches }).catch(failed);
  }
  async function changeRecord(action: "refresh" | "remove", modelId: string, presetId?: string) {
    if (!conversation) return;
    const chatId = conversation.id;
    try {
      const body = await sendJson<{ prompts: PromptRecord[] }>(`/api/conversations/${encodeURIComponent(chatId)}/personal`, "POST", { action, modelId, presetId });
      setChatPersonal(current => current?.chatId === chatId ? { ...current, prompts: body.prompts } : current);
    } catch (caught) { failed(caught); }
  }
  const usePromptHere = (prompt: string) => { if (selectedModel) void storeSessionPrompts(withSystemPromptOverride(sessionPromptsRef.current, selectedModel.id, selectedPreset?.id, prompt)).catch(failed); };
  const personalMenu: PersonalMenu = {
    settings: personal?.settings ?? DEFAULT_PERSONALIZATION, switches: personalSwitches, temporary: conversation ? conversation.temporary === true : temporaryMode, onSwitch: switchPersonal, onOpen: () => showPersonalization(),
    kept: (() => {
      if (agentOpen || !selectedModel || !canEditSystemPrompt || chatPrompt.own) return undefined;
      const nameOf = (id: string) => config.models.find(model => model.id === id)?.name;
      const own = keptPrompt(sessionPrompts, selectedModel.id, selectedPreset?.id, [ROLE_TURNS_KEY]);
      if (own && own.prompt.trim() !== chatPrompt.prompt) return { kind: "own" as const, modelName: nameOf(own.modelId) || ownChatPersonal?.prompts.find(record => record.modelId === own.modelId)?.modelName || own.modelId, onLoad: () => usePromptHere(own.prompt), onDelete: () => void storeSessionPrompts(withoutKeptPrompt(sessionPromptsRef.current, own.prompt, [ROLE_TURNS_KEY])).catch(failed) };
      const gone = promptRecords.findLast(record => record.available === false && record.prompt.trim() && record.prompt !== chatPrompt.prompt);
      return gone && { kind: "gone" as const, modelName: gone.modelName, onLoad: () => usePromptHere(gone.prompt), onDelete: () => void changeRecord("remove", gone.modelId, gone.presetId) };
    })(),
  };
  // What this branch sends to the model: summary, dropped details and context-view edits.
  const [contextState, setContextState] = useState<{ key: string; state: ContextState }>();
  const contextKey = conversation && activeBranch ? `${conversation.id}:${activeBranch.id}` : "";
  const branchContext = contextState?.key === contextKey ? contextState.state : undefined;
  const refreshContextState = async () => {
    if (!conversation || !activeBranch) return;
    const key = `${conversation.id}:${activeBranch.id}`;
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/context?branchId=${encodeURIComponent(activeBranch.id)}`, { cache: "no-store" }).catch(() => undefined);
    if (!response?.ok) return;
    const body = await response.json().catch(() => undefined) as { state?: unknown } | undefined;
    if (body?.state) setContextState({ key, state: normalizeContextState(body.state) });
  };
  useEffect(() => { if (contextKey && !isGenerating) void refreshContextState(); }, [contextKey, isGenerating]);
  // The context view belongs to one branch; another chat or branch starts on its transcript.
  // Another chat or branch: its own scroll handling takes over, nothing is restored.
  useEffect(() => { contextViewOpenRef.current = false; viewSwitchRef.current = undefined; setContextViewOpenState(false); setContextSummaryEditing(false); }, [contextKey]);
  useLayoutEffect(() => {
    const change = viewSwitchRef.current, element = threadRef.current;
    viewSwitchRef.current = undefined;
    if (!change || !element || change.toContext !== contextViewOpen) return;
    if (change.toContext) {
      if (!alignThreadAnchor(element, "data-context-message-id", change.anchor)) element.scrollTop = 0;
      return;
    }
    // Back in the chat: the message read last in the context view, else the place the chat was left.
    const place = change.chat;
    if (!alignThreadAnchor(element, "data-message-id", change.anchor)) {
      if (!place || place.atBottom) element.scrollTop = element.scrollHeight;
      else if (!alignThreadAnchor(element, "data-message-id", place)) element.scrollTop = place.scrollTop;
    }
    const following = isNearScrollBottom(element);
    autoFollowThreadRef.current = following;
    setThreadAutoFollow(following);
  }, [contextViewOpen]);
  // What follows the system prompt, as the server would send it now.
  const [contextSections, setContextSections] = useState<PersonalSection[]>([]);
  useEffect(() => {
    if (!contextViewOpen || !conversation || isGenerating) return;
    const controller = new AbortController();
    void fetch("/api/personalization/preview", { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: conversation.id, modelId: selectedModel?.id, aliasBaseModelId: selectedModel?.isAlias ? selectedAliasBase?.id : undefined, switches: sentSwitchesRef.current }) })
      .then(response => response.ok ? response.json() : undefined).then(body => { if (body) setContextSections(body.sections); }).catch(() => undefined);
    return () => controller.abort();
  }, [contextViewOpen, conversation?.id, isGenerating, selectedModel?.id, selectedAliasBase?.id, personalSwitches, personal?.settings, personalizationOpen]);
  const saveContextState = async (state: ContextState) => {
    if (!conversation || !activeBranch) return false;
    const key = `${conversation.id}:${activeBranch.id}`;
    setContextState({ key, state });
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/context`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branchId: activeBranch.id, state }) }).catch(() => undefined);
    if (!response?.ok) { setError(locale === "ko" ? "컨텍스트 변경을 저장하지 못했습니다." : "The context change could not be saved."); return false; }
    return true;
  };
  // Tool definitions (and the agent's own prompt) go with every request; the server estimates them for the tools
  // switched on now, so a new chat's donut is not empty. Asked again when the tools, model or chat change, and after
  // each reply (reading on-demand MCP definitions adds them to the list).
  const [requestOverhead, setRequestOverhead] = useState<{ key: string; value: RequestOverhead }>();
  const repliesSoFar = messages.filter(message => message.role === "assistant").length;
  const overheadKey = selectedModel ? JSON.stringify([selectedModel.id, selectedModel.isAlias ? selectedAliasBase?.id : undefined, toolState, conversation?.id ?? "", repliesSoFar, agentOpen ? null : personalSwitches, personal?.settings ?? null, temporaryMode]) : "";
  useEffect(() => {
    if (!overheadKey || isGenerating) return;
    const [modelId, aliasBaseModelId, tools, conversationId, , switches, , temporary] = JSON.parse(overheadKey) as [string, string | undefined, ToolState, string, number, PersonalSwitches | null, unknown, boolean];
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void fetch("/api/chat/overhead", { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelId, aliasBaseModelId, tools, conversationId: conversationId || undefined, personalization: switches ?? undefined, temporary, clientContext: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: navigator.language, language: config.preferences.language } }) })
        .then(response => response.ok ? response.json() as Promise<{ toolDefinitionTokens: number; systemTokens: number }> : undefined)
        .then(body => { if (body) setRequestOverhead({ key: overheadKey, value: { definitions: body.toolDefinitionTokens, system: body.systemTokens } }); })
        .catch(() => undefined);
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [overheadKey, isGenerating, config.preferences.language]);
  // A stale estimate (other tools or chat) is not shown; the last reply's own record stands in until the new one comes.
  const overhead = requestOverhead && requestOverhead.key === overheadKey ? requestOverhead.value : undefined;
  // Agent chat: the subagent run behind each notice (its own link) and behind each reply the agent wrote on its own
  // (the subagent result it answered, which the chat does not show).
  const agentRunOf = useMemo(() => {
    const runs = new Map<string, string>();
    if (!agentOpen) return runs;
    let pending: string | undefined;
    for (const message of messages) {
      if (message.role === "user") pending = message.agentKind === "context" ? message.agentRunId ?? pending : undefined;
      else if (message.agentKind === "notice") { if (message.agentRunId) runs.set(message.id, message.agentRunId); }
      else { if (pending) runs.set(message.id, pending); pending = undefined; }
    }
    return runs;
  }, [agentOpen, messages]);
  const contextBreakdown = useMemo(() => contextUsage(messages, rememberReasoning, draft, selectedSystemPrompt, draftAttachments.length, branchContext, overhead), [messages, rememberReasoning, draft, selectedSystemPrompt, draftAttachments.length, branchContext, overhead]);
  const messageRevisions = useMemo(() => {
    const groups = new Map<string, Map<string, MessageRevision>>();
    for (const branch of conversation?.branches || []) {
      for (const message of branch.messages) {
        const groupId = message.revisionGroupId || message.id;
        const group = groups.get(groupId) || new Map<string, MessageRevision>();
        const existing = group.get(message.id);
        if (!existing || branch.updatedAt.localeCompare(existing.updatedAt) > 0) group.set(message.id, { messageId: message.id, branchId: branch.id, updatedAt: branch.updatedAt });
        groups.set(groupId, group);
      }
    }
    return new Map([...groups].map(([groupId, revisions]) => [groupId, [...revisions.values()]]));
  }, [conversation]);
  const userFirstName = config.profile.name.trim().split(/\s+/)[0];
  const temporaryActive = temporaryMode || conversation?.temporary === true;
  // Animate the greeting only when the mode changes on screen, not on every visit to a new chat.
  const [modeSwapped, setModeSwapped] = useState(false);
  const previousTemporary = useRef(temporaryActive);
  useEffect(() => { if (previousTemporary.current !== temporaryActive) setModeSwapped(true); previousTemporary.current = temporaryActive; }, [temporaryActive]);
  // Generated UI (A2UI skill): every surface the conversation's render_ui calls left, and button presses sent back
  // as the person's next message with the action in a hidden <a2ui-action> block the model reads.
  const a2uiActionRef = useRef<(action: A2uiAction) => void>(undefined);
  a2uiActionRef.current = action => {
    const payload = { ...action.message, ...(action.dataModel !== undefined ? { dataModel: action.dataModel } : {}) };
    void sendMessage(undefined, { text: action.label, contextPrefix: `<a2ui-action>\n${JSON.stringify(payload)}\n</a2ui-action>` });
  };
  const a2uiConversation = useMemo(() => ({
    surfaces: a2uiSurfaces(messages.flatMap(message => message.toolEvents || [])),
    conversationId: conversation?.id || "draft", ko: locale === "ko",
    disabled: isGenerating,
    onAction: (action: A2uiAction) => a2uiActionRef.current?.(action),
  }), [messages, conversation?.id, locale, isGenerating, agentOpen]);
  // The agent chat's links to task threads: live task states, answered suggestion cards, and how to open a task.
  const agentTasks = agentState?.tasks;
  const agentThread = useMemo(() => {
    const index = threadIndex(messages);
    return {
      ko: locale === "ko", tasks: new Map((agentTasks || []).map(task => [task.id, task] as const)), ...index, busy: isGenerating,
      openTask: (runId: string) => { setAgentTaskId(runId); switchAgentView("tasks"); },
      choose: (cardId: string, label: string) => { void sendMessage(undefined, { text: label, contextPrefix: choicePrefix(cardId, label) }); },
      changed: () => { agentRevisionRef.current = undefined; agentSyncRef.current(); },
    };
    // sendMessage is recreated every render; the card calls the latest one through this closure when pressed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, agentTasks, locale, isGenerating]);
  const agentAttention = (agentTasks || []).filter(task => ATTENTION.has(taskPhase(task))).length;
  /** Back to the agent chat at a task's latest notice there. */
  function showTaskInChat(runId: string) {
    switchAgentView("chat");
    const noticeId = agentThread.latestNotice.get(runId);
    window.setTimeout(() => {
      const target = noticeId ? document.querySelector(`[data-message-id="${CSS.escape(noticeId)}"]`) : null;
      if (target) { target.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }); target.classList.add("flash"); window.setTimeout(() => target.classList.remove("flash"), 1400); }
    }, 60);
  }
  const [greeting, setGreeting] = useState("");
  const [mainVisit, setMainVisit] = useState(0);
  const lastGreetings = useRef(new Map<string, string>());
  const mainVisible = messages.length === 0;
  useEffect(() => {
    if (!config.account || !mainVisible || temporaryActive) return;
    const at = new Date();
    const key = `neural-greeting:${config.account.id}:${locale}:${timeBandFor(at.getHours())}`;
    let previous = lastGreetings.current.get(key);
    try { previous = sessionStorage.getItem(key) || previous; } catch { /* Storage can be disabled. */ }
    const next = greetingFor(locale, userFirstName, at, { overrides: appearance.greetings, previous });
    lastGreetings.current.set(key, next);
    try { sessionStorage.setItem(key, next); } catch { /* In-memory rotation still works. */ }
    setGreeting(next);
  }, [config.account?.id, userFirstName, locale, mainVisible, temporaryActive, mainVisit, appearance.greetings]);

  async function refreshHistories() {
    const keep = temporaryIdRef.current ? `?keepTemporary=${encodeURIComponent(temporaryIdRef.current)}` : "";
    const result = await fetch(`/api/conversations${keep}`).then((r) => r.json());
    setHistories(result.conversations || []);
  }

  async function persist(next: Conversation, create = false) {
    try {
      const saved = await saveConversationRequest(next, create);
      temporaryIdRef.current = saved.temporary ? saved.id : "";
      setConversation(saved);
      // The server put back scheduled messages this tab had not seen yet: show them too.
      if (saved.scheduledMerged) setMessages(saved.branches.find(branch => branch.id === saved.activeBranchId)?.messages || []);
      if (create) navigateToChat(saved.id, true);
      await refreshHistories().catch(() => undefined);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to save conversation.");
      const previousBranch = conversation?.branches.find(branch => branch.id === conversation.activeBranchId);
      setMessages(previousBranch?.messages || []);
      return false;
    }
  }

  function chooseModel(model: ModelConfig) {
    setModelReplacement(null);
    selectedModelIdRef.current = model.id; setSelectedModelId(model.id); setSelectedPresetId(model.reasoningPresets[0]?.id || ""); setModelMenuOpen(false);
  }

  async function setDefaultSelection(kind: "model" | "reasoning") {
    if (kind === "model" && !selectedModel) return;
    if (kind === "reasoning" && !selectedPreset) return;
    const preferences = {
      ...config.preferences,
      ...(kind === "model" ? { defaultModelId: selectedModel?.id } : { defaultReasoningPresetId: selectedPreset?.id }),
    };
    const next = { ...config, preferences };
    setConfig(next);
    try {
      const response = await fetch("/api/config?scope=personal", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setConfig(body);
    } catch (caught) {
      setConfig(config);
      setError(caught instanceof Error ? caught.message : "Unable to save the default selection.");
    }
  }

  /** Runs an alias on one base for this chat. Picking a base under an alias that is not selected selects that alias too. */
  function chooseAliasBase(alias: ModelConfig, base: ModelConfig) {
    setAliasBaseSelections(current => ({ ...current, [alias.id]: base.id }));
    const runtime = aliasWithBaseModel(alias, base);
    const fallbackPreset = runtime.reasoningPresets.find(preset => preset.id === config.preferences.defaultReasoningPresetId)?.id || runtime.reasoningPresets[0]?.id || "";
    if (selectedModelIdRef.current !== alias.id) {
      setModelReplacement(null);
      selectedModelIdRef.current = alias.id; setSelectedModelId(alias.id); setSelectedPresetId(fallbackPreset);
      return;
    }
    setSelectedPresetId(current => runtime.reasoningPresets.some(preset => preset.id === current) ? current : fallbackPreset);
  }

  async function setDefaultAliasBase(alias: ModelConfig, base: ModelConfig) {
    const previous = config;
    const aliasBaseModelIds = { ...(config.preferences.aliasBaseModelIds || {}), [alias.id]: base.id };
    setConfig(current => ({ ...current, preferences: { ...current.preferences, aliasBaseModelIds } }));
    try {
      const response = await fetch("/api/preferences/alias-bases", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ aliasId: alias.id, baseModelId: base.id }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setConfig(body);
    } catch (caught) {
      setConfig(previous);
      setError(caught instanceof Error ? caught.message : "Unable to save the alias base model.");
    }
  }


  async function unloadModel() {
    if (unloadingModel) return;
    setUnloadingModel(true); setModelControlNotice(null);
    try {
      const response = await fetch("/api/inference/unload", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ modelId: selectedModel?.id, aliasBaseModelId: selectedAliasBase?.id }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || c.modelUnloadFailed);
      setModelControlNotice({ message: body.unsupported ? c.modelUnloadUnsupported : c.modelUnloaded, error: false });
    } catch (caught) {
      setModelControlNotice({ message: caught instanceof Error ? caught.message : c.modelUnloadFailed, error: true });
    } finally {
      setUnloadingModel(false);
    }
  }

  /** Promotes the open temporary chat, letting the harness title it from the first exchange. */
  async function promoteTemporaryChat() {
    const id = conversation?.id;
    if (!id || conversation?.temporary !== true) { temporaryIdRef.current = ""; setTemporaryMode(false); return; }
    setPromoting(true); setError("");
    try {
      const response = await fetch(`/api/conversations/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ promote: true }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || c.chatSaveFailed);
      temporaryIdRef.current = ""; setTemporaryMode(false);
      setConversation((current) => current && current.id === id ? { ...current, temporary: false, ...(body.title ? { title: body.title } : {}) } : current);
      await refreshHistories();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : c.chatSaveFailed);
    } finally { setPromoting(false); }
  }

  function handleThreadScroll() {
    const element = threadRef.current;
    if (element) {
      const following = isNearScrollBottom(element);
      autoFollowThreadRef.current = following;
      setThreadAutoFollow(following);
    }
  }

  function resumeThreadAutoFollow() {
    autoFollowThreadRef.current = true;
    setThreadAutoFollow(true);
    const element = threadRef.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
  }

  function navigateToChat(id: string, replace = false) {
    const method = replace ? "replaceState" : "pushState";
    // A new chat is saved while the drive covers it: the address on screen stays the drive's.
    if (replace && covered()) { underRef.current.now = `/chat/${encodeURIComponent(id)}`; return; }
    window.history[method]({}, "", `/chat/${encodeURIComponent(id)}`);
  }

  function newChat(replaceUrl = false, temporary = false) {
    leaveCover();
    agentOpenRef.current = false; setAgentOpen(false); setAgentDialog(null);
    setMainVisit(value => value + 1);
    abandonRef.current = true; abortRef.current?.abort();
    clearQueuedPrompts();
    draftAttachments.filter(attachment=>!attachment.fromStorage).forEach((attachment) => fetch(`/api/uploads/${attachment.id}`, { method: "DELETE" }).catch(() => undefined));
    const abandoned = temporaryIdRef.current;
    pendingConversationIdRef.current = uid("conversation");
    window.history[replaceUrl ? "replaceState" : "pushState"]({}, "", "/");
    autoFollowThreadRef.current = true;
    setThreadAutoFollow(true);
    temporaryIdRef.current = ""; setTemporaryMode(temporary); setPromoting(false);
    setDraftAttachments([]); setRenderedMessageCount(60); setIsGenerating(false); setPendingWait(null); setConversation(null); setMessages([]); setToolState(clearFunctionSelections); setDraft(""); setError(""); setMobileOpen(false);
    // Leaving a temporary chat discards it; the refresh tells the server it is no longer open.
    if (abandoned) void refreshHistories();
  }

  /** Opens the agent: its main chat takes the chat surface, with the control panel beside it. */
  function openAgent(replaceUrl = false) {
    newChat(replaceUrl);
    agentOpenRef.current = true; setAgentOpen(true); setAgentState(null); setAgentError(""); agentRevisionRef.current = undefined; agentWatchingRef.current = false;
    setAgentView("chat"); setAgentTaskId(undefined); setAgentViewMotion("");
    window.history.replaceState({}, "", "/?agent=1");
    window.setTimeout(() => agentSyncRef.current(), 0);
  }

  /** Reads the agent's state; reloads its chat when something changed and follows a reply while one is being written. */
  async function syncAgent() {
    try { await readAgent(); setAgentError(""); }
    catch (error) { setAgentError(error instanceof Error ? error.message : String(error)); }
  }
  async function readAgent() {
    const response = await fetch(`/api/agent?language=${locale === "ko" ? "ko" : "en"}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`${response.status} ${(await response.json().catch(() => ({})) as { error?: string }).error || response.statusText}`.trim());
    const next = await response.json() as AgentState;
    setAgentState(next);
    if (!next.access.enabled || !next.conversationId) return;
    if (next.settings?.modelId && agentRevisionRef.current === undefined && visibleModels.some(model => model.id === next.settings!.modelId)) { selectedModelIdRef.current = next.settings.modelId; setSelectedModelId(next.settings.modelId); }
    const changed = agentRevisionRef.current !== next.revision;
    const opening = agentRevisionRef.current === undefined;
    agentRevisionRef.current = next.revision;
    if (agentWatchingRef.current) return;
    if (changed || !conversation) {
      const loaded = await fetch(`/api/conversations/${next.conversationId}`, { cache: "no-store" }).then(item => item.ok ? item.json() as Promise<Conversation> : undefined).catch(() => undefined);
      if (loaded && agentOpenRef.current) {
        // Opening the agent shows the latest exchange: the thread starts at the bottom and stays there while it lays out.
        if (opening) { revealLastRequestRef.current = true; revealBottomRef.current = true; }
        setConversation(loaded); setMessages((loaded.branches.find(item => item.id === loaded.activeBranchId) || loaded.branches[0])?.messages || []);
      }
      if (next.mainBusy && loaded && agentOpenRef.current) {
        agentWatchingRef.current = true;
        void watchChatJob(loaded, loaded.activeBranchId, true).finally(() => { agentWatchingRef.current = false; agentRevisionRef.current = undefined; agentSyncRef.current(); });
      }
    }
  }
  agentSyncRef.current = () => { void syncAgent(); };

  /** The person's message to the agent: sent to the agent, which answers now or right after its current reply. */
  async function sendAgentMessage(text: string, attachments: StoredAttachment[], requestModel: ModelConfig, presetId?: string, contextPrefix?: string) {
    // A generated-UI button press (contextPrefix) leaves what the person is typing alone.
    const userMessage: StoredMessage = { id: uid("user"), role: "user", content: text, attachments, createdAt: now(), ...(contextPrefix ? { contextPrefix } : {}) };
    if (!contextPrefix) { setDraft(""); setDraftAttachments([]); }
    setMessages(current => [...current, userMessage]);
    autoFollowThreadRef.current = true; setThreadAutoFollow(true);
    try {
      const response = await fetch("/api/agent/messages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text, ...(contextPrefix ? { contextPrefix } : {}), attachments: attachments.map(({ id }) => ({ id })), modelId: requestModel.id, aliasBaseModelId: requestModel.isAlias ? selectedAliasBase?.id : undefined, reasoningPresetId: presetId, clientContext: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: navigator.language, language: config.preferences.language } }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || `요청에 실패했습니다 (${response.status})`);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setMessages(current => current.filter(message => message.id !== userMessage.id)); if (!contextPrefix) setDraft(text); return; }
    agentRevisionRef.current = undefined; await syncAgent();
  }

  function resetWorkspaceForAuthChange() {
    abandonRef.current = true; abortRef.current?.abort(); clearQueuedPrompts();
    setConfig(structuredClone(emptyConfig)); selectedModelIdRef.current = ""; setSelectedModelId(""); setSelectedPresetId("");
    setConversation(null); setSessionPrompts({}); setMessages([]); setHistories([]); setDraft(""); setDraftAttachments([]); setIsGenerating(false); setPendingWait(null); setError("");
    // The settings preview holds the departing account's accent; drop it so the sign-in screen shows its own.
    setSearching(false); setStorageOpen(false); setStoragePickerOpen(false); setChatManagerOpen(false); setExportTarget(null); setPersonalizationOpen(false); setMobileOpen(false); setAccentPreview("");
  }

  async function loadConversation(id: string, navigate = true, allowNew = false, selectedBranchId?: string) {
    const abandoned = temporaryIdRef.current;
    // Opening a chat from the new-chat screen glides the composer down like a first send; URL loads dock at once.
    if (navigate && !messages.length) captureComposer();
    leaveCover();
    setAgentOpen(false);
    try {
      abandonRef.current = true; abortRef.current?.abort(); clearQueuedPrompts();
      const response = await fetch(`/api/conversations/${id}`); const body = await response.json();
      if (!response.ok) {
        if (response.status === 404 && allowNew) { newChat(true); return; }
        throw new Error(body.error);
      }
      const next = normalizeConversationRevisions(body as Conversation);
      const branch = next.branches.find((item: ChatBranch) => item.id === next.activeBranchId) || next.branches[0];
      autoFollowThreadRef.current = false;
      revealLastRequestRef.current = true;
      setThreadAutoFollow(true);
      if (selectedBranchId && next.branches.some(item => item.id === selectedBranchId)) { next.activeBranchId = selectedBranchId; await saveConversationRequest(next, false); }
      temporaryIdRef.current = next.temporary ? next.id : ""; setTemporaryMode(next.temporary === true); setPromoting(false);
      setConversation(next); setMessages((selectedBranchId ? next.branches.find(item => item.id === selectedBranchId) : branch)?.messages || []);if(conversation?.id!==next.id)setToolState(clearFunctionSelections); selectedModelIdRef.current = next.modelId; setSelectedModelId(next.modelId);
      setRenderedMessageCount(60);
      setSelectedPresetId(next.reasoningPresetId || ""); setSessionPrompts(next.systemPromptOverrides || {}); setMobileOpen(false); setError("");
      pendingConversationIdRef.current = next.id; if (navigate) navigateToChat(next.id);
      if (abandoned && abandoned !== next.id) void refreshHistories();
      if (!selectedBranchId || selectedBranchId === branch?.id) void watchChatJob(next, branch?.id || next.activeBranchId, true);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "대화를 불러오지 못했습니다."); }
  }

  // The copy is a new chat in every identifier the database keys on, so both chats can be
  // opened, branched and deleted independently of each other.
  /** `quiet`: from the row menu, where the copy appearing in the list says enough. */
  async function duplicateHistory(id: string, title: string, quiet = false) {
    if (duplicating) return;
    setDuplicating(true);
    try {
      const response = await fetch(`/api/conversations/${id}`, { cache: "no-store" });
      if (!response.ok) throw new Error(c.duplicateChatFailed);
      const source: Conversation = await response.json();
      const copy = duplicateConversation(source, { id: uid("conversation"), title, stamp: now(), newId: (kind) => uid(kind) });
      const created = await fetch("/api/conversations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(copy) });
      if (!created.ok) { const body = await created.json().catch(() => ({})); throw new Error(body.error || c.duplicateChatFailed); }
      // Without its source's folder limit the copy would see the whole storage, so it does not stay without it.
      const scoped = await fetch("/api/drive/scope", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ conversationId: copy.id, copyFrom: id }) }).catch(() => undefined);
      if (!scoped?.ok) { await fetch(`/api/conversations/${copy.id}`, { method: "DELETE" }).catch(() => undefined); throw new Error(c.duplicateChatFailed); }
      // Its prompts and switches come along too; a copy without them still works.
      await fetch(`/api/conversations/${copy.id}/personal`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "copy", from: id }) }).catch(() => undefined);
      await refreshHistories();
      setRenameTarget(null);
      if (!quiet) await notify({ tone: "success", title: c.duplicateChat, message: c.duplicatedChat, detail: copy.title });
    } catch (caught) { setError(caught instanceof Error ? caught.message : c.duplicateChatFailed); setRenameTarget(null); }
    finally { setDuplicating(false); }
  }

  async function signOut() {
    resetWorkspaceForAuthChange();
    setSsoResult("");
    await fetch("/api/auth/logout", { method: "POST" }); setSettingsOpen(false); setAuth(await fetch("/api/auth/status").then((response) => response.json()).catch(() => ({ setupRequired: false, authenticated: false, user: null })));
  }

  /** The export dialog for one chat, whichever is open: a chat that is not loaded is fetched first. */
  async function downloadHistory(id: string) {
    if (id === conversation?.id) { setExportTarget(conversation); return; }
    try {
      const { scheduledSeq: _seq, ...saved } = await readApiResponse<Conversation & { scheduledSeq?: number }>(await fetch(`/api/conversations/${id}`, { cache: "no-store" }), locale);
      setExportTarget(saved);
    } catch (caught) { setError(caught instanceof Error ? caught.message : c.exportChat); }
  }

  async function deleteHistory(id: string) {
    if (!await askConfirm({ tone: "danger", title: c.deleteChat, message: c.confirmDeleteChat, confirmLabel: c.confirmDelete })) return;
    try {
      if (id === conversation?.id) { await fetch(`/api/chat/${id}`, { method: "DELETE" }).catch(() => undefined); newChat(); }
      const response = await fetch(`/api/conversations/${id}`, { method: "DELETE" });
      if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || c.deleteChat); }
      // The row folds away before the list closes the gap.
      await animateRemove(document.querySelector(`.history-row[data-history-id="${CSS.escape(id)}"]`));
      setHistories((current) => current.filter((item) => item.id !== id));
    } catch (caught) { setError(caught instanceof Error ? caught.message : c.deleteChat); }
  }

  /** Stops the response that is looping. Retry also asks for the same reply again once the stop has settled. */
  async function stopRepeatingResponse(retry: boolean) {
    const alert = repetitionAlert; if (!alert) return;
    setRepetitionAlert(null);
    if (retry) retryAfterStopRef.current = alert.messageId;
    await fetch(`/api/chat/${alert.conversationId}`, { method: "DELETE" }).catch(() => undefined);
  }

  function ignoreRepetition() {
    const alert = repetitionAlert; if (!alert) return;
    setDismissedRepetitions(current => [...current.slice(-50), `${alert.messageId}:${alert.finding.id}`]);
  }

  async function toggleHistoryPin(item: ConversationSummary) {
    const pinned = !item.pinnedAt;
    try {
      const response = await fetch(`/api/conversations/${item.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned }) });
      if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || (pinned ? c.pinChat : c.unpinChat)); }
      await refreshHistories();
    } catch (caught) { setError(caught instanceof Error ? caught.message : (pinned ? c.pinChat : c.unpinChat)); }
  }

  async function deleteAllHistories() {
    if (!histories.length) return;
    if (!await askConfirm({ tone: "danger", title: c.deleteAllChats, message: c.confirmDeleteAllChats, detail: c.irreversibleAction, confirmLabel: c.confirmDelete })) return;
    try {
      if (conversation?.id) await fetch(`/api/chat/${conversation.id}`, { method: "DELETE" }).catch(() => undefined);
      newChat();
      const response = await fetch("/api/conversations", { method: "DELETE" });
      if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || c.deleteAllChats); }
      setHistories([]);
    } catch (caught) { setError(caught instanceof Error ? caught.message : c.deleteAllChats); }
  }

  async function managedChatsChanged() {
    const activeId=conversation?.id;const response=await fetch("/api/conversations",{cache:"no-store"});const body=await response.json().catch(()=>({}));if(!response.ok)return;
    const next:ConversationSummary[]=body.conversations||[];setHistories(next);
    if(activeId&&!next.some(item=>item.id===activeId)){await fetch(`/api/chat/${activeId}`,{method:"DELETE"}).catch(()=>undefined);newChat();}
  }

  async function switchBranch(branchId: string) {
    if (!conversation) return;
    const branch = conversation.branches.find((item) => item.id === branchId); if (!branch) return;
    const next = { ...conversation, activeBranchId: branchId, updatedAt: now() };
    setMessages(branch.messages); setRenderedMessageCount(60); await persist(next);
  }

  function createConversation(firstMessage: StoredMessage, model: ModelConfig, preset?: ReasoningPreset): Conversation {
    const stamp = now(); const branchId = uid("branch");
    return {
      id: pendingConversationIdRef.current || uid("conversation"), title: firstMessage.content.trim() ? titleFrom(firstMessage.content) : c.imageChat, modelId: model.id,
      reasoningPresetId: preset?.id, systemPromptOverrides: sessionPromptsRef.current, activeBranchId: branchId, temporary: temporaryMode, createdAt: stamp, updatedAt: stamp,
      branches: [{ id: branchId, name: "Main", messages: [firstMessage], createdAt: stamp, updatedAt: stamp }],
    };
  }

  async function refreshModelContextWindow(modelId: string, aliasBaseModelId?: string) {
    try {
      const response = await fetch("/api/models/context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId, aliasBaseModelId }),
      });
      if (!response.ok) return;
      const body = await response.json() as { modelId?: string; apiContextWindowTokens?: number | null };
      if (!body.modelId) return;
      setConfig((current) => ({
        ...current,
        models: current.models.map((model) => model.id === body.modelId
          ? { ...model, apiContextWindowTokens: typeof body.apiContextWindowTokens === "number" ? body.apiContextWindowTokens : undefined }
          : model),
      }));
    } catch { /* context refresh must not interrupt a completed response */ }
  }

  async function submitToolInput(toolCallId: string, value: unknown) {
    if (!conversation?.id && !pendingConversationIdRef.current) return false;
    const conversationId = conversation?.id || pendingConversationIdRef.current;
    try {
      const response = await fetch(`/api/chat/${conversationId}/input`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolCallId, value }) });
      if (!response.ok) { const body = await response.json().catch(() => ({})); setError(body.error || "도구 입력을 전달하지 못했습니다."); return false; }
      return true;
    } catch {
      setError("도구 입력을 전달하지 못했습니다."); return false;
    }
  }

  function provideBrowserLocation(conversationId: string, toolCallId: string) {
    if (handledLocationCallsRef.current.has(toolCallId)) return;
    handledLocationCallsRef.current.add(toolCallId);
    const send = (value: unknown) => fetch(`/api/chat/${conversationId}/input`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolCallId, value }) }).catch(() => undefined);
    if (!navigator.geolocation) { void send({ error: "Geolocation is not supported by this browser." }); return; }
    navigator.geolocation.getCurrentPosition(
      (position) => void send({ latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy }),
      (failure) => void send({ error: failure.message || "Location permission was denied." }),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
    );
  }

  /** Runs a waiting code call in this browser's sandbox and sends the report back; the server never runs it. */
  function runBrowserCode(conversationId: string, event: ToolEvent) {
    if (handledCodeCallsRef.current.has(event.id)) return;
    handledCodeCallsRef.current.add(event.id);
    const send = (value: unknown) => fetch(`/api/chat/${conversationId}/input`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolCallId: event.id, value }) }).catch(() => undefined);
    const request = readCodeRunRequest(event.arguments);
    if (!request) { void send({ error: "The code request could not be read." }); return; }
    void runInBrowserSandbox(request)
      .then(raw => send(normalizeCodeRunResult(raw, request.language)))
      .catch(caught => send({ error: caught instanceof Error ? caught.message : String(caught) }));
  }

  async function watchChatJob(working: Conversation, branchId: string, silent404 = false): Promise<Conversation | null> {
    abandonRef.current = false;
    const controller = new AbortController(); abortRef.current = controller;
    const branch = working.branches.find((item) => item.id === branchId) || working.branches[0];
    let baseMessages = branch?.messages || []; let terminal: ChatJobSnapshot | undefined;
    try {
      while (!controller.signal.aborted && !abandonRef.current && !terminal) {
        try {
          const response = await fetch(`/api/chat/${working.id}`, { signal: controller.signal, cache: "no-store" });
          if (response.status === 404) {
            const savedResponse = await fetch(`/api/conversations/${working.id}`, { signal: controller.signal, cache: "no-store" });
            if (!savedResponse.ok) { if (!silent404) setError("실행 중인 채팅 작업을 찾지 못했습니다."); return null; }
            const recovered = normalizeConversationRevisions(await savedResponse.json() as Conversation);
            setConversation(recovered); setMessages(recovered.branches.find(item => item.id === branchId)?.messages || []);
            return recovered;
          }
          if (!response.ok || !response.body) throw new Error("채팅 작업에 다시 연결하지 못했습니다.");
          setIsGenerating(true);
          const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
          while (!controller.signal.aborted) {
            const { value, done } = await reader.read(); if (done) break;
            buffer += decoder.decode(value, { stream: true }); const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
            for (const record of records) for (const line of record.split(/\r?\n/)) {
              if (!line.startsWith("data:")) continue; const data = line.slice(5).trim(); if (!data || data === "[DONE]") continue;
              const next = JSON.parse(data) as ChatJobSnapshot;
              baseMessages = [...baseMessages.filter((message) => message.id !== next.message.id), next.message];
              setMessages(baseMessages);
              if (next.serverTime) serverClock.offset = Date.now() - next.serverTime;
              setPendingWait(next.waitPhase ? { messageId: next.message.id, phase: next.waitPhase, progress: next.waitProgress, startedAt: next.waitPhaseStartedAt === undefined ? undefined : next.waitPhaseStartedAt + serverClock.offset } : null);
              setRepetitionAlert(next.repetition && ["running", "waiting"].includes(next.status) ? { conversationId: next.conversationId, messageId: next.message.id, finding: next.repetition } : null);
              setConversation((current) => current ? { ...current, branches: current.branches.map((item) => item.id === next.branchId ? { ...item, messages: baseMessages } : item) } : current);
              const waitingLocation = next.message.toolEvents?.find((event) => clientRendererFor(event.name) === "location" && event.status === "waiting");
              if (waitingLocation) provideBrowserLocation(next.conversationId, waitingLocation.id);
              for (const event of next.message.toolEvents || []) if (event.status === "waiting" && clientRendererFor(event.name) === "code-runner") runBrowserCode(next.conversationId, event);
              if (["completed", "stopped", "error"].includes(next.status)) { terminal = next; break; }
            }
            if (terminal) break;
          }
        } catch (caught) {
          if (controller.signal.aborted || abandonRef.current) return null;
          await new Promise((resolve) => window.setTimeout(resolve, 900));
        }
      }
      if (!terminal) return null;
      window.dispatchEvent(new Event(USAGE_REFRESH_EVENT));
      // A routing model whose accounts all failed: the card above the reply already says which and why.
      if (terminal.error && !terminal.errorInCard) setError(terminal.error);
      const response = await fetch(`/api/conversations/${working.id}`, { cache: "no-store" });
      if (!response.ok) return working;
      const latest = normalizeConversationRevisions(await response.json() as Conversation);
      const latestBranch = latest.branches.find((item) => item.id === branchId) || latest.branches[0];
      setConversation(latest); setMessages(latestBranch?.messages || []); await refreshHistories(); return latest;
    } finally {
      if (abortRef.current === controller) { abortRef.current = null; setIsGenerating(false); setPendingWait(null); setRepetitionAlert(null); }
    }
  }

  async function runCompletion(working: Conversation, branchId: string, requestMessages: StoredMessage[], create = false, revisionGroupId?: string, options?: CompletionOptions): Promise<Conversation | null> {
    const requestedModelId = options?.modelId || selectedModelIdRef.current;
    const liveModel = visibleModels.find((model) => model.id === requestedModelId);
    const liveAliasDefinition = liveModel?.isAlias ? configuredVisibleModels.find(model => model.id === liveModel.id) : undefined;
    const liveAliasBase = liveAliasDefinition ? resolveAliasBase(liveAliasDefinition).base : undefined;
    const runtimeAliasBaseModelId = options?.aliasBaseModelId || (liveAliasBase && connectedBaseModels.some(model => model.id === liveAliasBase.id) ? liveAliasBase.id : undefined);
    if (liveModel) {
      const requestedPresetId = options?.reasoningPresetId || selectedPresetId;
      const livePreset = liveModel.reasoningPresets.find((preset) => preset.id === requestedPresetId) || liveModel.reasoningPresets[0];
      working = { ...working, modelId: liveModel.id, reasoningPresetId: livePreset?.id };
    }
    const placeholder: StoredMessage = { id: uid("assistant"), revisionGroupId, role: "assistant", content: "", reasoning: "", createdAt: now() };
    setMessages([...requestMessages, placeholder]); setPendingWait({ messageId: placeholder.id, phase: "preparing-response" }); setIsGenerating(true); setError("");
    try {
      if (!await persist(working, create)) {
        const lastUser = requestMessages.at(-1);
        if (lastUser?.role === "user") {
          setDraft(current => current || lastUser.content);
          setDraftAttachments(current => current.length ? current : lastUser.attachments || []);
        }
        setIsGenerating(false); setPendingWait(null); return null;
      }
      void refreshRouting(working.modelId, runtimeAliasBaseModelId, working.id, "next");
      const response = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId: working.id, branchId, assistantMessageId: placeholder.id, revisionGroupId, modelId: working.modelId, aliasBaseModelId: runtimeAliasBaseModelId, reasoningPresetId: working.reasoningPresetId, systemPromptOverrides: sessionPromptsRef.current, personalization: sentSwitchesRef.current,
          tools: options?.tools || toolState,
          clientContext: { timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, locale: navigator.language, language: config.preferences.language },
          messages: requestMessages.map((message) => ({ id: message.id, role: message.role, content: message.content, ...(message.contextPrefix ? { contextPrefix: message.contextPrefix } : {}), reasoning_content: message.reasoning, toolEvents: message.toolEvents, attachments: message.attachments?.map(({ id }) => ({ id })) })) }),
      });
      if (!response.ok) { const detail = await response.json().catch(() => ({})); throw new Error(detail.error || `요청에 실패했습니다 (${response.status})`); }
      const completed = await watchChatJob(working, branchId); void refreshRouting(working.modelId, runtimeAliasBaseModelId, working.id, "current"); if (completed) void refreshModelContextWindow(working.modelId, runtimeAliasBaseModelId); return completed;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "채팅 요청에 실패했습니다."); setMessages(requestMessages); setIsGenerating(false); setPendingWait(null); return null;
    }
  }

  async function runCompletionAndDrain(working: Conversation, branchId: string, requestMessages: StoredMessage[], create = false, revisionGroupId?: string, options?: CompletionOptions) {
    let latest = await runCompletion(working, branchId, requestMessages, create, revisionGroupId, options);
    while (latest && !abandonRef.current && queuedPromptsRef.current.length) {
      const queued = queuedPromptsRef.current[0];
      removeQueuedPrompt(queued.id, false);
      const model = visibleModels.find((item) => item.id === queued.modelId) || visibleModels[0];
      if (!model) {
        queued.attachments.filter(attachment=>!attachment.fromStorage).forEach((attachment) => fetch(`/api/uploads/${attachment.id}`, { method: "DELETE" }).catch(() => undefined));
        setError(c.noModel);
        continue;
      }
      const preset = model.reasoningPresets.find((item) => item.id === queued.reasoningPresetId) || model.reasoningPresets[0];
      const branch = latest.branches.find((item) => item.id === latest?.activeBranchId) || latest.branches[0];
      if (!branch) break;
      const stamp = now();
      const userMessage: StoredMessage = { id: queued.id, role: "user", content: queued.content, attachments: queued.attachments, createdAt: stamp };
      const nextMessages = [...branch.messages, userMessage];
      const next: Conversation = { ...latest, modelId: model.id, reasoningPresetId: preset?.id, updatedAt: stamp,
        branches: latest.branches.map((item) => item.id === branch.id ? { ...item, messages: nextMessages, updatedAt: stamp } : item) };
      latest = await runCompletion(next, branch.id, nextMessages, false, undefined, { ...queued, modelId: model.id, reasoningPresetId: preset?.id });
    }
    return latest;
  }

  /**
   * /compact and /compact summarize: compact this branch's context now instead of sending a message. The work streams
   * into a compaction block at the end of the thread (thinking and summary as they are written, then the time and
   * the tokens saved), and the finished block is kept on the last reply.
   */
  async function runCompactCommand(mode: CompactCommand) {
    const ko = locale === "ko";
    if (isGenerating || manualCompaction?.live) { setError(ko ? "응답을 생성하거나 압축하는 동안에는 컨텍스트를 압축할 수 없습니다." : "The context cannot be compacted while a reply or another compaction is running."); return; }
    if (!conversation || !activeBranch || !messages.length) { setError(ko ? "압축할 대화가 없습니다." : "There is no conversation to compact."); return; }
    const key = `${conversation.id}:${activeBranch.id}`;
    setDraft(""); setError(""); setNotice("");
    autoFollowThreadRef.current = true; setThreadAutoFollow(true);
    setManualCompaction({ key, live: true, step: { kind: "compaction", startedAt: Date.now() - serverClock.offset } });
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}/compact`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branchId: activeBranch.id, mode, modelId: selectedModel?.id, aliasBaseModelId: selectedModel?.isAlias ? selectedAliasBase?.id : undefined }) });
      if (!response.ok || !response.body) await readApiResponse(response, locale);
      type Done = { state: unknown; method: "drop" | "summary" | "none"; savedTokens: number; seconds: number; startedAt: number; summary?: string; reasoning?: string };
      let done: Done | undefined;
      const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = "";
      for (;;) {
        const { value, done: ended } = await reader.read(); if (ended) break;
        buffer += decoder.decode(value, { stream: true });
        const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
        for (const record of records) {
          const event = /^event: (\w+)/m.exec(record)?.[1]; const data = /^data: (.*)$/m.exec(record)?.[1];
          if (!event || !data) continue;
          const payload = JSON.parse(data);
          if (event === "update") setManualCompaction(current => current?.key === key ? { ...current, step: { ...current.step, ...(payload.summary ? { summary: payload.summary } : {}), ...(payload.reasoning ? { reasoning: payload.reasoning } : {}) } } : current);
          else if (event === "error") throw new Error(payload.error || (ko ? "컨텍스트를 압축하지 못했습니다." : "The context could not be compacted."));
          else if (event === "done") done = payload as Done;
        }
      }
      if (!done) throw new Error(ko ? "압축 결과를 받지 못했습니다." : "The compaction result did not arrive.");
      setContextState({ key, state: normalizeContextState(done.state) });
      if (done.method === "none") { setManualCompaction(undefined); setNotice(ko ? "더 줄일 내용이 없습니다." : "There was nothing left to reduce."); return; }
      const step: Extract<MessageStep, { kind: "compaction" }> = { kind: "compaction", seconds: done.seconds, startedAt: done.startedAt, savedTokens: done.savedTokens,
        ...(done.method === "drop" ? { method: "drop" as const } : {}), ...(done.summary ? { summary: done.summary } : {}), ...(done.reasoning ? { reasoning: done.reasoning } : {}) };
      // Keep the finished block on the last reply so it stays in the transcript; without a reply it stays below the thread.
      const lastAssistant = activeBranch.messages.findLast(message => message.role === "assistant");
      if (lastAssistant && conversation) {
        const withStep = (message: StoredMessage) => message.id === lastAssistant.id ? { ...message, steps: [...(message.steps || []), step] } : message;
        const stamp = now();
        const next: Conversation = { ...conversation, updatedAt: stamp, branches: conversation.branches.map(branch => branch.messages.some(message => message.id === lastAssistant.id) ? { ...branch, messages: branch.messages.map(withStep), updatedAt: stamp } : branch) };
        setMessages(activeBranch.messages.map(withStep)); setManualCompaction(undefined); await persist(next);
      } else setManualCompaction({ key, live: false, step });
    } catch (caught) { setManualCompaction(undefined); setError(caught instanceof Error ? caught.message : String(caught)); }
  }

  /** `override` sends a message that is not the composer draft (a generated UI's button), leaving the draft alone. */
  async function sendMessage(event?: FormEvent, override?: { text: string; contextPrefix?: string }) {
    event?.preventDefault();
    const requestModel = visibleModels.find((model) => model.id === selectedModelIdRef.current) || selectedModel;
    const requestPreset = requestModel?.reasoningPresets.find((preset) => preset.id === selectedPresetId) || requestModel?.reasoningPresets[0];
    const text = override ? override.text : draft.trim();
    const sendAttachments = override ? [] : draftAttachments;
    const compactCommand = sendAttachments.length ? undefined : parseCompactCommand(text);
    if (compactCommand) { await runCompactCommand(compactCommand); return; }
    if (text || sendAttachments.length) setContextViewOpen(false);
    const hasMessage = Boolean(text || sendAttachments.length);
    if (hasMessage && !messages.length) captureComposer();
    if(requestModel&&sendAttachments.some(attachment=>!attachmentAllowedForModel(requestModel,attachment))){setError(c.modelAttachmentUnsupported);return;}
    if (hasMessage && !pendingChoice) {
      // A model list refresh still in flight may be retrying a server; the send waits for its answer.
      if (serverCheckInFlight) { setSendHeld(true); return; }
      if (automaticSwitchKey && automaticSwitchKey !== acknowledgedSwitchKey) {
        if (switchNoticeKey !== automaticSwitchKey) { setPresetMenuOpen(false); setSwitchNoticeKey(automaticSwitchKey); return; }
        setAcknowledgedSwitchKey(automaticSwitchKey);
      }
      setSwitchNoticeKey("");
    }
    if (agentOpen) {
      if (isGenerating && (!hasMessage || pendingChoice)) { await fetch("/api/agent/stop", { method: "POST" }).catch(() => undefined); return; }
      if (!hasMessage || uploadingImages) return;
      if (!requestModel) { setError(c.noModel); return; }
      await sendAgentMessage(text, sendAttachments, requestModel, requestPreset?.id, override?.contextPrefix); return;
    }
    if (isGenerating) {
      if (!hasMessage || pendingChoice) {
        const id = conversation?.id || pendingConversationIdRef.current;
        if (id) await fetch(`/api/chat/${id}`, { method: "DELETE" }).catch(() => undefined);
        return;
      }
      if (!requestModel) { setError(c.noModel); return; }
      if (uploadingImages) return;
      const queued: QueuedPrompt = { id: uid("user"), content: text, attachments: sendAttachments, modelId: requestModel.id, aliasBaseModelId: requestModel.isAlias ? selectedAliasBase?.id : undefined, reasoningPresetId: requestPreset?.id,
        tools: toolState };
      replaceQueue([...queuedPromptsRef.current, queued]); if (!override) { setDraft(""); setDraftAttachments([]); } return;
    }
    if (!hasMessage || uploadingImages) return;
    if (!requestModel) { setError(c.noModel); return; }
    // A reopened chat starts at its last request rather than following the bottom; a new request follows again.
    revealHoldRef.current?.(); autoFollowThreadRef.current = true; setThreadAutoFollow(true);
    const attachments = sendAttachments;
    const userMessage: StoredMessage = { id: uid("user"), role: "user", content: text, attachments, createdAt: now(), ...(override?.contextPrefix ? { contextPrefix: override.contextPrefix } : {}) }; if (!override) { setDraft(""); setDraftAttachments([]); }
    const options: CompletionOptions = { modelId: requestModel.id, aliasBaseModelId: requestModel.isAlias ? selectedAliasBase?.id : undefined, reasoningPresetId: requestPreset?.id,
      tools: toolState };
    if (!conversation) {
      const next = createConversation(userMessage, requestModel, requestPreset); await runCompletionAndDrain(next, next.activeBranchId, [userMessage], true, undefined, options); return;
    }
    const branch = activeBranch || conversation.branches[0]; if (!branch) return;
    const requestMessages = [...branch.messages, userMessage]; const stamp = now();
    const next: Conversation = { ...conversation, modelId: requestModel.id, reasoningPresetId: requestPreset?.id, updatedAt: stamp,
      branches: conversation.branches.map((item) => item.id === branch.id ? { ...item, messages: requestMessages, updatedAt: stamp } : item) };
    await runCompletionAndDrain(next, branch.id, requestMessages, false, undefined, options);
  }

  /**
   * Editing a message that has later messages: remove what follows (a new branch from the edited message, the old
   * behavior) or change it where it is. The personal setting decides, or the person is asked.
   */
  async function chooseEditBehavior(role: "user" | "assistant", hasFollowing: boolean): Promise<"truncate" | "in_place" | undefined> {
    if (!hasFollowing) return "truncate";
    const mode = config.preferences.messageEditMode || "ask";
    if (mode !== "ask") return mode;
    const ko = locale === "ko";
    const picked = await choose({ title: ko ? "메시지 수정" : "Edit message",
      message: ko ? "이 메시지 뒤에 이어진 대화를 어떻게 할까요?" : "What should happen to the conversation after this message?",
      detail: ko ? "기본 동작은 설정 > 일반 > 메시지 수정에서 정할 수 있습니다." : "Set the default in Settings > General > Editing messages.",
      choices: [{ id: "truncate", label: role === "user" ? (ko ? "뒷부분 삭제 후 다시 생성" : "Remove what follows and regenerate") : (ko ? "뒷부분 삭제" : "Remove what follows"), quiet: true }, { id: "in_place", label: ko ? "수정만 적용" : "Apply edit only" }] });
    return picked === "in_place" || picked === "truncate" ? picked : undefined;
  }

  /** Changes one message where it is, in every branch that shares it, keeping everything after it. */
  async function applyInPlaceEdit(messageId: string, content: string) {
    if (!conversation || isGenerating || !content) return;
    const source = activeBranch || conversation.branches[0]; if (!source) return;
    const stamp = now();
    const update = (message: StoredMessage) => message.id !== messageId ? message : message.role === "assistant" ? replaceAssistantContent(message, content) : { ...message, content };
    const next: Conversation = { ...conversation, updatedAt: stamp, branches: conversation.branches.map(branch => branch.messages.some(message => message.id === messageId) ? { ...branch, messages: branch.messages.map(update), updatedAt: stamp } : branch) };
    setMessages(source.messages.map(update)); await persist(next);
    // The model's context follows the transcript again for this message's text.
    if (branchContext?.overrides[messageId]?.content !== undefined) await saveContextState(withoutContentOverride(branchContext, messageId));
    if (!branchContext || !isSummarized(source.messages, branchContext, messageId)) return;
    const mode = config.preferences.compactedEditMode || "ask";
    if (mode === "ignore") return;
    const ko = locale === "ko";
    const open = mode === "edit_summary" || await choose({ title: ko ? "압축된 메시지 수정" : "Edited a compacted message",
      message: ko ? "압축된 영역에 있는 메시지를 수정했습니다. 직접 압축 내용을 수정 하시겠습니까?" : "You edited a message inside the compacted part of the context. Edit the compaction summary yourself?",
      detail: ko ? "모델은 이 메시지 대신 압축 요약을 받습니다. 기본 동작은 설정 > 일반에서 정할 수 있습니다." : "The model receives the summary instead of this message. Set the default in Settings > General.",
      choices: [{ id: "ignore", label: ko ? "그대로 두기" : "Leave it", quiet: true }, { id: "edit", label: ko ? "압축 내용 편집" : "Edit summary" }] }) === "edit";
    if (open) { setContextViewOpen(true); setContextSummaryEditing(true); }
  }

  async function editUserRequest(messageId: string, editedText: string) {
    const source = activeBranch || conversation?.branches[0]; const index = source?.messages.findIndex(message => message.id === messageId) ?? -1;
    if (!source || index < 0) return;
    const choice = await chooseEditBehavior("user", index < source.messages.length - 1);
    if (choice === "truncate") await forkFromMessage(messageId, editedText);
    else if (choice === "in_place") await applyInPlaceEdit(messageId, editedText.trim());
  }

  async function editAssistantResponse(messageId: string, editedText: string) {
    const source = activeBranch || conversation?.branches[0]; const index = source?.messages.findIndex(message => message.id === messageId) ?? -1;
    if (!source || index < 0) return;
    const choice = await chooseEditBehavior("assistant", index < source.messages.length - 1);
    if (choice === "truncate") await editAssistantMessage(messageId, editedText);
    else if (choice === "in_place") await applyInPlaceEdit(messageId, editedText.trim());
  }

  async function forkFromMessage(messageId: string, editedText: string) {
    if (!conversation || isGenerating) return;
    const source = activeBranch || conversation.branches[0]; const index = source.messages.findIndex((message) => message.id === messageId);
    if (index < 0 || source.messages[index].role !== "user") return;
    const stamp = now(); const newBranchId = uid("branch");
    const original = source.messages[index]; const revisionGroupId = original.revisionGroupId || original.id;
    const edited: StoredMessage = { id: uid("user"), revisionGroupId, role: "user", content: editedText.trim(), attachments: original.attachments, createdAt: stamp };
    const path = [...source.messages.slice(0, index), edited];
    const branch: ChatBranch = { id: newBranchId, name: `${locale === "ko" ? "요청 수정" : "Request edit"} ${conversation.branches.length + 1}`, parentBranchId: source.id,
      forkedFromMessageId: messageId, messages: path, createdAt: stamp, updatedAt: stamp };
    const next: Conversation = { ...conversation, activeBranchId: newBranchId, updatedAt: stamp, branches: [...conversation.branches, branch] };
    setMessages(path); await runCompletionAndDrain(next, newBranchId, path);
  }

  async function editAssistantMessage(messageId: string, editedText: string) {
    if (!conversation || isGenerating) return;
    const source = activeBranch || conversation.branches[0]; if (!source) return;
    const content = editedText.trim(); if (!content) return;
    const index = source.messages.findIndex((message) => message.id === messageId); if (index < 0 || source.messages[index].role !== "assistant") return;
    const stamp = now(); const newBranchId = uid("branch"); const original = source.messages[index]; const revisionGroupId = original.revisionGroupId || original.id;
    const edited: StoredMessage = { ...replaceAssistantContent(original, content), id: uid("assistant"), revisionGroupId, createdAt: stamp };
    const path = [...source.messages.slice(0, index), edited];
    const branch: ChatBranch = { id: newBranchId, name: `${locale === "ko" ? "응답 수정" : "Response edit"} ${conversation.branches.length + 1}`, parentBranchId: source.id,
      forkedFromMessageId: messageId, messages: path, createdAt: stamp, updatedAt: stamp };
    const next: Conversation = { ...conversation, activeBranchId: newBranchId, updatedAt: stamp, branches: [...conversation.branches, branch] };
    setMessages(path); await persist(next);
  }

  async function editArtifact(messageId:string,eventId:string,artifact:ArtifactDocument){
    if(!conversation||isGenerating)return;const source=activeBranch||conversation.branches[0];if(!source)return;
    const nextMessages=source.messages.map(message=>message.id!==messageId?message:{...message,toolEvents:message.toolEvents?.map(tool=>tool.id!==eventId?tool:{...tool,result:{...(tool.result&&typeof tool.result==="object"?tool.result as Record<string,unknown>:{}),artifact}})});
    const stamp=now(),next:Conversation={...conversation,updatedAt:stamp,branches:conversation.branches.map(branch=>branch.id===source.id?{...branch,messages:nextMessages,updatedAt:stamp}:branch)};
    setMessages(nextMessages);await persist(next);
  }

  async function regenerateAssistantMessage(messageId: string) {
    if (!conversation || isGenerating) return;
    const source = activeBranch || conversation.branches[0]; if (!source) return;
    const index = source.messages.findIndex((message) => message.id === messageId); if (index < 0 || source.messages[index].role !== "assistant") return;
    const stamp = now(); const newBranchId = uid("branch"); const original = source.messages[index]; const revisionGroupId = original.revisionGroupId || original.id;
    const path = source.messages.slice(0, index);
    const branch: ChatBranch = { id: newBranchId, name: `${locale === "ko" ? "응답 재생성" : "Regenerated response"} ${conversation.branches.length + 1}`, parentBranchId: source.id,
      forkedFromMessageId: messageId, messages: path, createdAt: stamp, updatedAt: stamp };
    const next: Conversation = { ...conversation, activeBranchId: newBranchId, updatedAt: stamp, branches: [...conversation.branches, branch] };
    setMessages(path); await runCompletionAndDrain(next, newBranchId, path, false, revisionGroupId);
  }

  async function regenerateUserMessage(messageId: string) {
    if (!conversation || isGenerating) return;
    const source = activeBranch || conversation.branches[0]; if (!source) return;
    const index = source.messages.findIndex((message) => message.id === messageId); if (index < 0 || source.messages[index].role !== "user") return;
    const following = source.messages[index + 1]?.role === "assistant" ? source.messages[index + 1] : undefined;
    const stamp = now(); const newBranchId = uid("branch"); const path = source.messages.slice(0, index + 1);
    const branch: ChatBranch = { id: newBranchId, name: `${locale === "ko" ? "요청 재생성" : "Regenerated request"} ${conversation.branches.length + 1}`, parentBranchId: source.id,
      forkedFromMessageId: following?.id || messageId, messages: path, createdAt: stamp, updatedAt: stamp };
    const next: Conversation = { ...conversation, activeBranchId: newBranchId, updatedAt: stamp, branches: [...conversation.branches, branch] };
    setMessages(path); await runCompletionAndDrain(next, newBranchId, path, false, following?.revisionGroupId || following?.id);
  }

  async function deleteUserMessage(messageId: string) {
    if (!conversation) return;
    if (isGenerating) { await notify({ tone: "info", title: c.deleteMessage, message: c.deleteWhileGenerating }); return; }
    const source = activeBranch || conversation.branches[0]; if (!source) return;
    const message = source.messages.find((item) => item.id === messageId); if (message?.role !== "user") return;
    // The same request can exist as several revisions. Deleting one of them is not the same act as
    // deleting the request itself, so the person says which they meant.
    const groupId = revisionGroupOf(conversation, messageId);
    const shared = branchesHoldingRevision(conversation, groupId).length > 1;
    const scope = shared
      ? await choose({ tone: "danger", title: c.deleteMessage, message: c.confirmDeleteMessage, detail: c.deleteScopeHelp, choices: [{ id: "branch", label: c.deleteThisBranch, quiet: true }, { id: "all", label: c.deleteEveryBranch }] })
      : await askConfirm({ tone: "danger", title: c.deleteMessage, message: c.confirmDeleteMessage, confirmLabel: c.confirmDelete }) ? "branch" : "";
    if (!scope) return;
    const stamp = now();
    const next = scope === "all" ? deleteMessageEverywhere(conversation, groupId, stamp) : deleteMessageFromBranch(conversation, source.id, messageId, stamp);
    const nextBranch = next.branches.find((branch) => branch.id === next.activeBranchId) || next.branches[0];
    setMessages(nextBranch?.messages || []); await persist(next);
  }

  /** Applies prompts edited from the reasoning menu to this chat only, and stores them with a chat that is already saved. */
  async function saveSystemPrompts(changes: Array<{ presetId?: string; prompt: string | null }>, roleTurns?: RoleTurns) {
    if (!selectedModel) return;
    const prompts = changes.reduce((current, change) => withSystemPromptOverride(current, selectedModel.id, change.presetId, change.prompt), sessionPromptsRef.current);
    await storeSessionPrompts(roleTurns ? withRoleTurns(prompts, selectedModel.id, roleTurns) : prompts);
  }

  /** Switches this chat's role turn markers for the selected model, keeping the marker text it already has. */
  async function toggleRoleTurns() {
    if (!selectedModel) return;
    const current = readRoleTurns(sessionPromptsRef.current, selectedModel.id);
    try { await storeSessionPrompts(withRoleTurns(sessionPromptsRef.current, selectedModel.id, { ...current, enabled: !current.enabled })); }
    catch (caught) { setError(caught instanceof Error ? caught.message : c.systemPromptSaveFailed); }
  }

  async function storeSessionPrompts(next: SystemPromptOverrides) {
    setSessionPrompts(next); sessionPromptsRef.current = next;
    if (!conversation) return;
    setConversation(current => current ? { ...current, systemPromptOverrides: next } : current);
    const response = await fetch(`/api/conversations/${encodeURIComponent(conversation.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ systemPromptOverrides: next }) });
    // A chat the server has not stored yet picks the prompts up with its first message.
    if (!response.ok && response.status !== 404) throw new Error((await response.json().catch(() => ({}))).error || c.systemPromptSaveFailed);
  }

  async function uploadImages(files: File[]) {
    const remaining = config.toolSettings.maxAttachmentsPerMessage - draftAttachments.length;
    if (remaining <= 0) { setError(c.maxImages); return; }
    const imageTypes = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);
    const selected = files.filter((file) => {
      const mimeType=file.type==="application/pdf"||file.name.toLowerCase().endsWith(".pdf")?"application/pdf":imageTypes.has(file.type)?file.type:textAttachmentMimeType(file.name,file.type)||file.type;
      return (mimeType==="application/pdf"||imageTypes.has(mimeType)||isTextAttachmentType(mimeType))&&attachmentAllowedForModel(selectedModel,{mimeType});
    }).slice(0, remaining);
    if (!selected.length) { if(files.length)setError(c.modelAttachmentUnsupported); return; }
    setUploadingImages(true); setError("");
    try {
      const prepared = await Promise.all(selected.map(async (file) => file.type.startsWith("image/") ? { file, ...(await createThumbnail(file)) } : { file }));
      const form = new FormData();
      form.append("retained", "true");
      prepared.forEach((item, index) => {
        form.append("files", item.file);
        if ("thumbnail" in item && item.thumbnail) form.append(`thumbnail-${index}`, item.thumbnail);
        if ("width" in item) form.append(`dimensions-${index}`, JSON.stringify({ width: item.width, height: item.height }));
      });
      const response = await fetch("/api/uploads", { method: "POST", body: form }); const body = await response.json();
      if (!response.ok) throw new Error(body.error || c.imageUploadFailed);
      setDraftAttachments((current) => [...current, ...body.attachments.map((attachment:StoredAttachment)=>({...attachment,fromStorage:true}))].slice(0, config.toolSettings.maxAttachmentsPerMessage));
    } catch (caught) { setError(caught instanceof Error ? caught.message : c.imageUploadFailed); }
    finally { setUploadingImages(false); }
  }

  async function removeDraftAttachment(attachment: StoredAttachment) {
    setDraftAttachments((current) => current.filter((item) => item.id !== attachment.id));
    if(!attachment.fromStorage)await fetch(`/api/uploads/${attachment.id}`, { method: "DELETE" }).catch(() => undefined);
  }

  function attachStoredFiles(files:StorageFile[]){
    const supported=files.filter(file=>attachmentAllowedForModel(selectedModel,file));
    if(supported.length!==files.length)setError(c.modelAttachmentUnsupported);
    setDraftAttachments(current=>{const ids=new Set(current.map(file=>file.id));const available=config.toolSettings.maxAttachmentsPerMessage-current.length;return[...current,...supported.filter(file=>!ids.has(file.id)).slice(0,available).map(file=>({...file,fromStorage:true}))];});
    setStoragePickerOpen(false);
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const mobileInput = typeof window !== "undefined" && hasMobileComposerInput(window, navigator.userAgent);
    if (shouldSubmitComposerOnEnter({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing, mobileInput })) {
      event.preventDefault();
      void sendMessage();
    }
  }

  if (!auth) return <div className="auth-shell"><LoaderCircle className="spin" size={28} /></div>;
  if (!auth.authenticated) return <AuthScreen setup={auth.setupRequired} signup={auth.signup || "blocked"} sso={auth.sso === true} result={ssoResult} back={computerInvite ? `/#computer=${computerInvite}` : undefined} onAuthenticated={async () => { setSsoResult(""); setAuth(await fetch("/api/auth/status").then((response) => response.json())); }} />;

  const visibleHistory = histories;
  // In the agent chat, results only the model reads stay out of the transcript.
  const visibleTranscript = agentOpen ? messages.filter(message => message.agentKind !== "context") : messages;
  const hiddenMessageCount = Math.max(0, visibleTranscript.length - renderedMessageCount);
  const renderedMessages = hiddenMessageCount ? visibleTranscript.slice(-renderedMessageCount) : visibleTranscript;
  function loadEarlierMessages() {
    const element = threadRef.current; const previousHeight = element?.scrollHeight || 0;
    setRenderedMessageCount((count) => Math.min(messages.length, count + 60));
    requestAnimationFrame(() => { if (element) element.scrollTop += element.scrollHeight - previousHeight; });
  }
  // Bases answering normally; an alias with one of these to fall back on is not flagged for its chosen base's trouble.
  const healthyBaseModels = connectedBaseModels.filter(model => modelServerState(model, config.connections, serverStates) === "online");
  function pickerDescription(model: ModelConfig, alias?: { definition: ModelConfig; base?: ModelConfig }) {
    const connectionName = config.showModelConnectionNames ? connectionForModel(config.connections as ConnectionConfig[], model)?.name : undefined;
    const description = alias
      ? [alias.definition.description?.trim(), alias.base ? c.aliasBasedOn.replace("{name}", alias.base.name) : ""].filter(Boolean).join(" · ")
      : model.description;
    return [connectionName, description].filter(Boolean).join(" · ");
  }
  function renderPickerModel(model: ModelConfig) {
    const weight = showModelWeights ? config.modelWeights?.[model.id] : undefined;
    const weightHint = weight ? c.modelWeightHint.replace("{weight}", formatModelWeight(weight)) : "";
    const definition = model.isAlias ? configuredVisibleModels.find(item => item.id === model.id) : undefined;
    const aliasBase = definition ? resolveAliasBase(definition).base : undefined;
    let state = modelServerState(model, config.connections, serverStates);
    if (definition && state !== "online" && healthyBaseModels.some(base => base.id !== aliasBase?.id)) state = "online";
    const offline = state === "offline";
    const stateHint = offline ? c.modelServerOffline : state === "error" ? c.modelServerError : undefined;
    const location = pickerDescription(model, definition ? { definition, base: aliasBase } : undefined);
    const expanded = Boolean(definition) && expandedAliasId === model.id;
    const choose = () => { if (!offline) chooseModel(model); };
    const defaultBaseId = definition ? config.preferences.aliasBaseModelIds?.[definition.id] : undefined;
    return <div className={`model-option-group ${expanded ? "expanded" : ""}`} key={model.id}>
      <div role="button" tabIndex={offline ? -1 : 0} className={`model-option ${offline ? "offline" : state === "error" ? "server-error" : ""}`} aria-disabled={offline || undefined} aria-pressed={model.id === selectedModel?.id} data-tooltip={stateHint} aria-description={stateHint} onClick={choose} onKeyDown={(event) => { if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); choose(); } }}>
        <span className="selection-dot">{model.id === selectedModel?.id && <Check size={13} />}</span>
        <span><strong>{model.name}</strong>{config.preferences.showModelIdentifiers !== false && <small>{model.sourceModel}</small>}{location && <MarqueeText text={location} />}</span>
        {(model.isAlias || model.imageGeneration || weight) && <span className="model-option-badges">{definition && connectedBaseModels.length > 0 && <button type="button" className="alias-base-toggle" aria-expanded={expanded} aria-label={`${c.aliasBaseModel}: ${model.name}`} title={c.aliasBaseModel} onClick={(event) => { event.stopPropagation(); setExpandedAliasId(expanded ? "" : model.id); }}><ChevronDown size={13} /></button>}{model.isAlias && <b>ALIAS</b>}<ModelImageBadge model={model} c={c}/>{weight && <b className="model-weight-badge" data-tooltip={weightHint} aria-label={weightHint}>x{formatModelWeight(weight)}</b>}</span>}
      </div>
      {expanded && definition && <div className="alias-base-list" role="group" aria-label={`${c.aliasBaseModel}: ${model.name}`}>
        {connectedBaseModels.map(base => { const baseState = modelServerState(base, config.connections, serverStates); const baseWeight = showModelWeights ? config.modelWeights?.[base.id] : undefined; const baseLocation = pickerDescription(base); const baseHint = baseState === "error" ? c.modelServerError : undefined; return <button type="button" key={base.id} className={`alias-base-option ${baseState === "error" ? "server-error" : ""}`} aria-pressed={base.id === aliasBase?.id} title={baseHint} onClick={() => { chooseAliasBase(definition, base); setExpandedAliasId(""); }}>
          <span className="selection-dot">{base.id === aliasBase?.id && <Check size={11} />}</span>
          <span><strong>{base.name}{base.id === defaultBaseId && <i className="alias-base-default-mark">{c.defaultMark}</i>}</strong>{baseLocation && <MarqueeText text={baseLocation} />}</span>
          {(base.imageGeneration || baseWeight) && <span className="model-option-badges"><ModelImageBadge model={base} c={c}/>{baseWeight && <b className="model-weight-badge">x{formatModelWeight(baseWeight)}</b>}</span>}
        </button>; })}
        {aliasBase && <button type="button" className="alias-base-set-default" disabled={defaultBaseId === aliasBase.id} onClick={() => void setDefaultAliasBase(definition, aliasBase)}><Check size={12} />{defaultBaseId === aliasBase.id ? c.defaultAliasBaseActive : c.useAliasBaseAsDefault.replace("{name}", aliasBase.name)}</button>}
      </div>}
    </div>;
  }
  return (
    <ToolCancelContext.Provider value={(toolCallId) => { const id = conversation?.id || pendingConversationIdRef.current; if (id) void fetch(`/api/chat/${id}/tool-cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolCallId }) }).catch(() => undefined); }}>
    <ToolMenuContext.Provider value={toolMenu}>
    <PersonalMenuContext.Provider value={personalMenu}>
    <ToolWrapContext.Provider value={appearance.wrapToolLines === true}>
    <main className={`app-shell ${messages.length ? "chat-active" : "chat-idle"} ${temporaryActive ? "temporary-chat" : ""} ${contextViewOpen && messages.length ? "context-view-active" : ""} ${appearance.chatBackgroundGlow !== false ? "chat-glow" : ""}`}>
      <button className="mobile-menu" aria-label={locale === "ko" ? "메뉴 열기" : "Open menu"} onClick={() => setMobileOpen(true)}><Menu size={20} /></button>
      <aside className={`sidebar ${collapsed ? "collapsed" : ""} ${mobileOpen ? "mobile-visible" : ""}`}>
        <section className="side-panel">
          <div className="sidebar-head">
            <button className="sidebar-toggle" title={collapsed ? (locale === "ko" ? "사이드바 펼치기" : "Expand sidebar") : (locale === "ko" ? "사이드바 접기" : "Collapse sidebar")} aria-label={collapsed ? (locale === "ko" ? "사이드바 펼치기" : "Expand sidebar") : (locale === "ko" ? "사이드바 접기" : "Collapse sidebar")} onClick={() => { setCollapsed(!collapsed); localStorage.setItem("neural-sidebar-collapsed", String(!collapsed)); }}>{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</button>
            <button className="sidebar-close" title={locale === "ko" ? "메뉴 닫기" : "Close menu"} aria-label={locale === "ko" ? "메뉴 닫기" : "Close menu"} onClick={() => setMobileOpen(false)}><X size={18} /></button>
          </div>
          <SidebarNav ko={locale === "ko"} pinned={appearance.sidebarPinned} newChat={{ label: c.newChat, onOpen: () => newChat() }} entries={{
            search: { onOpen: () => setSearching(true) },
            agent: { active: agentOpen && !driveOver, attention: agentAttention > 0, onOpen: () => { openAgent(); setMobileOpen(false); } },
            schedules: { active: Boolean(schedulesOpen), badge: schedulePulse.activeTotal, onOpen: () => { setSchedulesOpen({}); setMobileOpen(false); } },
            drive: { active: Boolean(drive), onOpen: () => { if (drive?.folder === null) setMobileOpen(false); else showDrive(null); } },
            computer: computer ? { active: computerOpen, online: computer.online, onOpen: () => { setComputerOpen(true); setMobileOpen(false); } } : undefined,
            storage: { active: storageOpen, onOpen: () => { setStorageOpen(true); setMobileOpen(false); } },
          }} />
          <div className="history-heading"><p className="section-label">{c.histories}</p></div>
          <div className="history-list">
            {visibleHistory.map((item, index) => <HistoryRow key={item.id} item={item} active={!driveOver && item.id === conversation?.id} afterPinned={!item.pinnedAt && index > 0 && Boolean(visibleHistory[index - 1].pinnedAt)} c={c} locale={locale} onOpen={() => loadConversation(item.id)} onPin={() => void toggleHistoryPin(item)} onRename={() => setRenameTarget(item)} onDelete={() => void deleteHistory(item.id)} onDuplicate={() => void duplicateHistory(item.id, copyTitle(item.title, histories.map(chat => chat.title)), true)} onDownload={config.userPolicies?.allowChatExport !== false ? () => void downloadHistory(item.id) : undefined} />)}
            {!visibleHistory.length && <p className="history-empty">{c.historyEmpty}</p>}
            <button className="chat-manager-launch" onClick={()=>{setChatManagerOpen(true);setMobileOpen(false);}}><span>{locale==="ko"?"채팅 관리하기":"Manage chats"}</span></button>
          </div>
        </section>
        <ProfileCard ko={locale === "ko"} name={config.profile.name} settingsLabel={c.settings} onSettings={() => { setSettingsOpen(true); setMobileOpen(false); }} onPersonalization={() => { if (personalizationOpen) setMobileOpen(false); else showPersonalization(); }} onSignOut={() => void signOut()}><UsageDonut ko={locale==="ko"} collapsed={collapsed} showAllQuotaWindows={appearance.lmfShowAllWindows===true}/></ProfileCard>
      </aside>
      {mobileOpen && <button className="mobile-scrim" aria-label={c.closeMenu} onClick={() => setMobileOpen(false)} />}

      <section className={`chat-surface ${agentOpen && agentState?.access.enabled ? `agent-mode ${agentDocked ? "agent-docked" : ""}` : ""} ${drive ? "drive-open" : personalizationOpen ? "personal-open" : ""}`} data-view-motion={agentOpen ? agentViewMotion || undefined : undefined}>
        <div className="ambient-glow" />
        <div className="model-switcher">
          <button className="model-trigger" onClick={() => { if (!modelMenuOpen) setModelControlNotice(null); setModelMenuOpen((value) => !value); }}><span>{serversOffline ? c.serverOffline : selectedModel?.name || c.selectModel}</span><ChevronDown size={16} className={modelMenuOpen ? "rotate" : ""} /></button>
          {routing && routing.modelId === selectedModel?.id && !serversOffline && <small className="routing-indicator" aria-live="polite" title={locale === "ko" ? "라우팅 중인 모델" : "Routed model"}>{routing.label}</small>}
          {modelMenuMounted && <div className={`popover model-popover ${modelMenuClosing ? "closing" : ""}`}><div className="popover-heading"><span>{c.availableModels}</span>{checkingModelServers ? <LoaderCircle className="spin" size={13} aria-label={c.checkingModelServers} /> : <small>{onlineModels.length}</small>}</div>{!checkingModelServers && serversOffline && <p className="model-popover-empty">{c.noOnlineModels}</p>}{pickerModels.map(renderPickerModel)}<div className="model-popover-actions"><button className="default-choice-action" disabled={!selectedModel || config.preferences.defaultModelId === selectedModel.id} onClick={() => void setDefaultSelection("model")}><Check size={14} />{config.preferences.defaultModelId === selectedModel?.id ? c.defaultModelActive : c.useAsDefault}</button>{canManageInference && <button className="unload-model-action" disabled={unloadingModel} title={c.unloadModel} onClick={() => void unloadModel()}>{unloadingModel ? <LoaderCircle className="spin" size={14} /> : <Power size={14} />}{unloadingModel ? c.unloadingModel : c.unloadModel}</button>}</div>{canManageInference && modelControlNotice && <p className={`model-control-notice ${modelControlNotice.error ? "error" : ""}`} role="status">{modelControlNotice.message}</p>}</div>}
        </div>

        {agentOpen && !agentState?.access.enabled ? <div className="conversation-stage agent-stage"><div className="idle-center"><div className="welcome">{agentState ? <><h1>{locale === "ko" ? "에이전트를 쓸 수 없습니다" : "The agent is not available"}</h1><p>{locale === "ko" ? "지금 플랜에서는 에이전트가 꺼져 있습니다. 관리자에게 문의해 주세요." : "Your plan does not include the agent. Ask an administrator."}</p></> : <><LoaderCircle className="spin" size={22} />{agentError && <p className="agent-load-error">{locale === "ko" ? `에이전트를 불러오지 못했습니다: ${agentError}. 다시 시도하는 중입니다.` : `Could not load the agent: ${agentError}. Retrying.`}</p>}</>}</div></div></div> : <>
        {agentOpen && agentState && <div className="agent-view-switch sliding-tabs" ref={agentViewTabs} role="tablist" aria-label={locale === "ko" ? "에이전트 보기" : "Agent view"}>
          <button type="button" role="tab" aria-selected={agentView === "chat"} className={agentView === "chat" ? "active" : ""} onClick={() => switchAgentView("chat")}><MessageCircle size={15} /><span>{locale === "ko" ? "채팅" : "Chat"}</span></button>
          <button type="button" role="tab" aria-selected={agentView === "tasks"} className={agentView === "tasks" ? "active" : ""} onClick={() => switchAgentView("tasks")}><ListChecks size={15} /><span>{locale === "ko" ? "작업" : "Tasks"}</span>{agentAttention > 0 && <em aria-label={locale === "ko" ? `확인 필요 ${agentAttention}개` : `${agentAttention} need you`}>{agentAttention}</em>}</button>
        </div>}
        {agentOpen && agentState && agentView === "tasks" && <div className="conversation-stage agent-tasks-stage"><AgentTasksView ko={locale === "ko"} wide={agentTasksWide} tasks={agentState.tasks || []} schedules={[...(agentState.reminders || []), ...(agentState.recurring || [])]} selectedId={agentTaskId} onSelect={setAgentTaskId} onOpenChat={showTaskInChat} onOpenSchedule={id => setSchedulesOpen({ focusId: id })} onChanged={() => { agentRevisionRef.current = undefined; agentSyncRef.current(); }} /></div>}
        {agentOpen && agentState && <AgentControlPanel docked={agentDocked && agentView === "chat"} ko={locale === "ko"} state={agentState} cache={lmfCache && lmfCache.conversationId === conversation?.id ? lmfCache : undefined} onChanged={() => { agentRevisionRef.current = undefined; agentSyncRef.current(); }} onOpen={(target, runId) => { if (target === "context") { switchAgentView("chat"); setContextViewOpen(true); void refreshContextState(); } else if (target === "runs") { setAgentTaskId(runId); switchAgentView("tasks"); } else if (target === "schedule") setSchedulesOpen({ focusId: runId }); else setAgentDialog({ kind: target, runId }); }} />}
        {!agentOpen && <div className="surface-actions">
          {temporaryActive
            ? conversation?.temporary !== true && messages.length === 0
              ? <button className="surface-action active icon-only" title={c.returnToRegularChat} aria-label={c.returnToRegularChat} onClick={() => setTemporaryMode(false)}><MessageSquareDashed size={16} /></button>
              : <button className="surface-action active" disabled={promoting || conversation?.temporary !== true} title={c.saveChat} aria-label={c.saveChat} onClick={() => void promoteTemporaryChat()}><Save size={16} /><span>{promoting ? c.savingChat : c.saveChat}</span></button>
            : messages.length > 0 && conversation && !conversation.temporary
              ? <button type="button" className={`surface-action icon-only ${contextViewOpen ? "active" : ""}`} title={locale === "ko" ? "모델에게 전달될 컨텍스트" : "Model context"} aria-label={locale === "ko" ? "모델에게 전달될 컨텍스트" : "Model context"} aria-pressed={contextViewOpen} onClick={() => { setContextViewOpen(value => !value); if (!contextViewOpen) void refreshContextState(); }}><Layers size={16} /></button>
              : <button className="surface-action icon-only" title={c.temporaryChat} aria-label={c.temporaryChat} onClick={() => newChat(false, true)}><MessageSquareDashed size={16} /></button>}
          {!agentOpen && conversation && schedulePulse.conversationId === conversation.id && schedulePulse.chatTasks > 0 && <button type="button" className="surface-action schedule-chip" title={locale === "ko" ? "이 채팅의 예약 작업" : "This chat's scheduled tasks"} aria-label={locale === "ko" ? `이 채팅의 예약 작업 ${schedulePulse.chatTasks}개` : `${schedulePulse.chatTasks} scheduled tasks in this chat`} onClick={() => setSchedulesOpen({ focusConversationId: conversation.id })}><AlarmClock size={16} /><span>{schedulePulse.chatTasks}</span></button>}
          {messages.length > 0 && conversation && <button type="button" className={`surface-action icon-only ${activityHidden ? "active" : ""}`} title={activityHidden ? c.showActivity : c.hideActivity} aria-label={activityHidden ? c.showActivity : c.hideActivity} aria-pressed={activityHidden} onClick={() => setHiddenActivityChats((current) => ({ ...current, [conversation.id]: !current[conversation.id] }))}>{activityHidden ? <EyeOff size={16} /> : <Eye size={16} />}</button>}
        </div>}

        <div className="conversation-stage" hidden={agentOpen && agentView === "tasks"}>
          {!messages.length && !agentOpen ? <div className="idle-center"><div key={temporaryActive ? "temporary" : "regular"} className={`welcome ${modeSwapped ? "mode-swap" : ""}`}><h1>{agentOpen ? (locale === "ko" ? "무엇을 맡길까요?" : "What should I take care of?") : temporaryActive ? c.temporaryGreeting : greeting}</h1><p>{agentOpen ? (locale === "ko" ? "일정·메일 확인, 알림 예약, 사이트·채널 추적처럼 계속 돌봐야 하는 일을 맡겨 보세요." : "Hand over ongoing work: checking schedules and mail, reminders, watching sites and channels.") : temporaryActive ? c.temporaryChatHint : c.welcome}</p></div><Composer hideTools={agentOpen} c={c} organizationNotice={config.organizationMode === true && !temporaryActive} appearance={appearance} draft={draft} setDraft={setDraft} sendMessage={sendMessage} keyDown={handleComposerKeyDown} isGenerating={isGenerating} repetition={visibleRepetition} onRepetitionStop={() => void stopRepeatingResponse(false)} onRepetitionRetry={() => void stopRepeatingResponse(true)} onRepetitionIgnore={ignoreRepetition} queuedPrompts={queuedPrompts} onRemoveQueuedPrompt={removeQueuedPrompt} selectedModel={selectedModel} models={config.models} selectedPreset={selectedPreset} contextBreakdown={contextBreakdown} lmfCache={lmfCache && lmfCache.modelId === selectedModel?.id && lmfCache.conversationId === conversation?.id ? lmfCache : undefined} onContextOpen={() => { if (!isGenerating) void refreshRouting(selectedModel?.id, selectedAliasBase?.id, conversation?.id, "next"); }} harnessSettings={config.harnessSettings} presetOpen={presetMenuOpen} setPresetOpen={setPresetMenuOpen} setPreset={setSelectedPresetId} defaultReasoningPresetId={config.preferences.defaultReasoningPresetId} setDefaultReasoning={() => void setDefaultSelection("reasoning")} rememberReasoning={rememberReasoning} onEditSystemPrompt={canEditSystemPrompt ? () => { setPresetMenuOpen(false); setSystemPromptOpen(true); } : undefined} roleTurns={roleTurnsAvailable && selectedModel ? readRoleTurns(sessionPrompts, selectedModel.id).enabled : undefined} onToggleRoleTurns={() => void toggleRoleTurns()} error={error} clearError={() => setError("")} notice={notice} clearNotice={() => setNotice("")} attachments={draftAttachments} maxAttachments={config.toolSettings.maxAttachmentsPerMessage} uploadingImages={uploadingImages} onFiles={uploadImages} onOpenStorage={()=>setStoragePickerOpen(true)} onRemoveAttachment={removeDraftAttachment} pendingChoice={pendingChoice} pendingApproval={pendingApproval} onChoiceSubmit={submitToolInput} sendHeld={sendHeld} switchNotice={presetMenuOpen ? "" : switchNotice} /></div> : <>
            <div className="thread-shell">
              <div className={`thread ${activityHidden ? "activity-hidden" : ""}`} ref={threadRef} onScroll={handleThreadScroll} aria-live="polite">
                {contextViewOpen ? <ContextView ko={locale === "ko"} messages={messages} state={branchContext} includeReasoning={rememberReasoning} systemPrompt={selectedSystemPrompt} own={chatPrompt.own} hidden={Boolean(hiddenRecord)} outdated={!chatPrompt.own && (chatPrompt.outdated || hiddenRecord?.outdated === true)} onRefresh={() => void changeRecord("refresh", selectedModel?.id || "", selectedPreset?.id)} records={promptRecords.filter(record => record !== chatPrompt.record)} onUseRecord={canEditSystemPrompt ? record => usePromptHere(record.prompt) : undefined} sections={contextSections} onPersonalization={() => showPersonalization()} summaryEditing={contextSummaryEditing} setSummaryEditing={setContextSummaryEditing} onSave={saveContextState} confirm={askConfirm} onClose={() => setContextViewOpen(false)} /> : <>
                {agentOpen && !visibleTranscript.length && <div className="agent-empty welcome"><h1>{locale === "ko" ? "무엇을 맡길까요?" : "What should I take care of?"}</h1><p>{locale === "ko" ? "일정·메일 확인, 알림 예약, 사이트·채널 추적처럼 계속 돌봐야 하는 일을 맡겨 보세요." : "Hand over ongoing work: checking schedules and mail, reminders, watching sites and channels."}</p></div>}
                {hiddenMessageCount > 0 && <button className="load-earlier" onClick={loadEarlierMessages}>{c.loadEarlier} · {hiddenMessageCount}</button>}
                <ScheduledTaskOpener.Provider value={openScheduledTask}><AgentThreadProvider value={agentOpen ? agentThread : null}><A2uiConversation value={a2uiConversation}>{renderedMessages.map((message) => <Message onToolInput={submitToolInput} agentMode={agentOpen} agentRunId={agentRunOf.get(message.id)} c={c} locale={locale} key={message.id} message={message} waitProgress={pendingWait?.messageId === message.id ? pendingWait.progress : undefined} waitPhase={isGenerating && pendingWait?.messageId === message.id ? pendingWait.phase : undefined} waitStartedAt={pendingWait?.messageId === message.id ? pendingWait.startedAt : undefined} renderStrikethrough={config.preferences.renderStrikethrough !== false} appearance={appearance} pending={isGenerating && message.id === messages[messages.length - 1]?.id} revisions={messageRevisions.get(message.revisionGroupId || message.id) || []} onFork={editUserRequest} onEditAssistant={editAssistantResponse} onEditArtifact={(eventId,artifact)=>void editArtifact(message.id,eventId,artifact)} onRegenerate={regenerateAssistantMessage} onRegenerateUser={regenerateUserMessage} onDeleteUser={deleteUserMessage} onRevision={(branchId) => void switchBranch(branchId)} />)}</A2uiConversation></AgentThreadProvider></ScheduledTaskOpener.Provider>
                {manualCompaction && manualCompaction.key === `${conversation?.id}:${activeBranch?.id}` && <div className="message-row assistant-message manual-compaction"><CompactionStep c={c} locale={locale} step={manualCompaction.step} live={manualCompaction.live} /></div>}
                </>}
              </div>
              {!threadAutoFollow && <button type="button" className="scroll-resume thread-scroll-resume" title={c.scrollToBottom} aria-label={c.scrollToBottom} onClick={resumeThreadAutoFollow}><ArrowDown size={18} /></button>}
            </div>
            <Composer hideTools={agentOpen} c={c} organizationNotice={config.organizationMode === true && !temporaryActive} appearance={appearance} draft={draft} setDraft={setDraft} sendMessage={sendMessage} keyDown={handleComposerKeyDown} isGenerating={isGenerating} repetition={visibleRepetition} onRepetitionStop={() => void stopRepeatingResponse(false)} onRepetitionRetry={() => void stopRepeatingResponse(true)} onRepetitionIgnore={ignoreRepetition} queuedPrompts={queuedPrompts} onRemoveQueuedPrompt={removeQueuedPrompt} selectedModel={selectedModel} models={config.models} selectedPreset={selectedPreset} contextBreakdown={contextBreakdown} lmfCache={lmfCache && lmfCache.modelId === selectedModel?.id && lmfCache.conversationId === conversation?.id ? lmfCache : undefined} onContextOpen={() => { if (!isGenerating) void refreshRouting(selectedModel?.id, selectedAliasBase?.id, conversation?.id, "next"); }} harnessSettings={config.harnessSettings} presetOpen={presetMenuOpen} setPresetOpen={setPresetMenuOpen} setPreset={setSelectedPresetId} defaultReasoningPresetId={config.preferences.defaultReasoningPresetId} setDefaultReasoning={() => void setDefaultSelection("reasoning")} rememberReasoning={rememberReasoning} onEditSystemPrompt={canEditSystemPrompt ? () => { setPresetMenuOpen(false); setSystemPromptOpen(true); } : undefined} roleTurns={roleTurnsAvailable && selectedModel ? readRoleTurns(sessionPrompts, selectedModel.id).enabled : undefined} onToggleRoleTurns={() => void toggleRoleTurns()} error={error} clearError={() => setError("")} notice={notice} clearNotice={() => setNotice("")} attachments={draftAttachments} maxAttachments={config.toolSettings.maxAttachmentsPerMessage} uploadingImages={uploadingImages} onFiles={uploadImages} onOpenStorage={()=>setStoragePickerOpen(true)} onRemoveAttachment={removeDraftAttachment} pendingChoice={pendingChoice} pendingApproval={pendingApproval} onChoiceSubmit={submitToolInput} sendHeld={sendHeld} switchNotice={presetMenuOpen ? "" : switchNotice} />
          </>}
        </div></>}
        {personalizationOpen && personal && <PersonalizationView ko={locale === "ko"} initial={personal.settings} agentEnabled={personal.agentEnabled} models={configuredVisibleModels.filter(model => model.imageGeneration !== true)} onSaved={settings => setPersonal(current => current && { ...current, settings })} onClose={closeCover} />}
        {drive && <DriveView ko={locale === "ko"} folderId={drive.folder} onFolder={(folder, replace) => showDrive(folder, replace ? "replace" : "push")} refreshKey={`${storageOpen}:${isGenerating}`} onOpenConversation={id => void loadConversation(id)} onConversationsChanged={() => void managedChatsChanged()} onUseInChat={folder => {
          if (agentOpen) newChat(); else closeCover();
          void changeChatFolder({ id: folder.id, access: "write" }, agentOpen ? "" : conversation?.id);
        }} />}
      </section>


      {searching && <HistorySearch ko={locale === "ko"} onClose={() => setSearching(false)} onSelect={(id, branchId) => { setSearching(false); void loadConversation(id, true, false, branchId); }} />}
      {agentDialog && agentState?.settings && (agentDialog.kind === "settings"
        ? <AgentSettingsDialog ko={locale === "ko"} state={agentState} models={agentModels} onClose={() => setAgentDialog(null)} onSaved={() => { agentRevisionRef.current = undefined; agentSyncRef.current(); }} />
        : agentDialog.kind === "schedule" ? null
            : <WorkboardDialog ko={locale === "ko"} initialKind={agentDialog.kind} onClose={() => setAgentDialog(null)} onChanged={() => agentSyncRef.current()} />)}
      {schedulesOpen && <ScheduledTasksManager ko={locale === "ko"} onClose={() => setSchedulesOpen(null)} chats={histories} models={configuredVisibleModels} currentConversationId={conversation && !conversation.temporary && !agentOpen ? conversation.id : undefined} currentModelId={selectedModel?.id} focusId={schedulesOpen.focusId} focusConversationId={schedulesOpen.focusConversationId} onOpenConversation={id => void loadConversation(id)} onCountChange={active => setSchedulePulse(current => ({ ...current, activeTotal: active }))} />}
      {computerOpen && <ComputerDashboard ko={locale === "ko"} onClose={() => setComputerOpen(false)} onSettings={() => { setComputerOpen(false); setSettingsTab("computer"); setSettingsOpen(true); }} />}
      {storageOpen && <StorageManager ko={locale === "ko"} onClose={() => setStorageOpen(false)} onOpenConversation={id=>void loadConversation(id)} onConversationsChanged={()=>void managedChatsChanged()} />}
      {folderPickerOpen && <FolderScopeDialog ko={locale === "ko"} value={storageFolder} onChange={folder => void changeChatFolder(folder)} onClose={() => setFolderPickerOpen(false)} />}
      {storagePickerOpen && <StorageManager ko={locale === "ko"} selectMode maxSelectable={Math.max(0,config.toolSettings.maxAttachmentsPerMessage-draftAttachments.length)} onSelect={attachStoredFiles} onClose={() => setStoragePickerOpen(false)} />}
      {chatManagerOpen&&<ChatManager
        ko={locale==="ko"}
        onClose={()=>setChatManagerOpen(false)}
        onOpenConversation={id=>{setChatManagerOpen(false);void loadConversation(id);}}
        onDeleted={()=>void managedChatsChanged()}
      />}
      {renameTarget && <TextDialog ko={locale === "ko"} title={locale === "ko" ? "채팅 제목 변경" : "Rename chat"} value={renameTarget.title} saveLabel={c.saveEdit} cancelLabel={c.cancel} secondary={{ label: c.duplicateChat, icon: <Copy size={15} />, busy: duplicating, onAction: (title) => { const target = renameTarget; void duplicateHistory(target.id, title); } }} onClose={() => setRenameTarget(null)} onSave={title => { const target = renameTarget; void (async () => { try { const response = await fetch(`/api/conversations/${target.id}`, {method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({title})}); if (!response.ok) throw new Error(locale === "ko" ? "제목 변경 실패" : "Rename failed"); setConversation(current => current?.id === target.id ? {...current,title} : current); await refreshHistories(); setRenameTarget(null); } catch (caught) { setError(caught instanceof Error ? caught.message : "Rename failed"); setRenameTarget(null); } })(); }} />}
      {systemPromptOpen && selectedModel && <SystemPromptDialog ko={locale === "ko"} model={selectedModel} initialPresetId={selectedPreset?.id} overrides={sessionPrompts} defaultFor={id => promptFor(selectedModel.reasoningPresets.find(preset => preset.id === id))} onRefresh={id => changeRecord("refresh", selectedModel.id, id)} roleTurns={roleTurnsAvailable ? readRoleTurns(sessionPrompts, selectedModel.id) : undefined} onSave={saveSystemPrompts} onClose={() => setSystemPromptOpen(false)} />}
      {settingsOpen && (!(computerInvite || ssoResult) || config.account) && <SettingsPanel key={computerInvite} chatData={<ChatDataSettings c={c} ko={locale === "ko"} count={histories.length} onDownload={config.userPolicies?.allowChatExport !== false ? () => setExportTarget("all") : undefined} onDelete={() => void deleteAllHistories()} />} initialTab={settingsTab} computerInvite={computerInvite} ssoResult={ssoResult} initial={config} serverStates={serverStates} onAccentPreview={setAccentPreview} onClose={() => { setSettingsOpen(false); setSettingsTab(undefined); setAccentPreview(""); setComputerInvite(""); setSsoResult(""); }} onLogout={signOut} onSaved={(next) => { setConfig(next); const visible = next.models.filter((item) => item.visible !== false); const model = visible.find((item) => item.id === selectedModelIdRef.current) || visible.find((item) => item.id === next.preferences.defaultModelId) || visible[0]; const preset = model?.reasoningPresets.find((item) => item.id === selectedPresetId) || model?.reasoningPresets.find((item) => item.id === next.preferences.defaultReasoningPresetId) || model?.reasoningPresets[0]; selectedModelIdRef.current = model?.id || ""; setSelectedModelId(model?.id || ""); setSelectedPresetId(preset?.id || ""); }} />}
      {exportTarget && <ExportDialog c={c} conversation={exportTarget === "all" ? undefined : exportTarget} initialIncludeReasoning={config.preferences.exportReasoning} onClose={() => setExportTarget(null)} onPreference={(value) => { const next = { ...config, preferences: { ...config.preferences, exportReasoning: value } }; setConfig(next); fetch("/api/config?scope=personal", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) }); }} />}
      {messageDialog}
    </main>
    </ToolWrapContext.Provider>
    </PersonalMenuContext.Provider>
    </ToolMenuContext.Provider>
    </ToolCancelContext.Provider>
  );
}
