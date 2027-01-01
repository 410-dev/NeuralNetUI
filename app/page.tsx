"use client";

import { contextUsage, type ContextUsage, type RequestOverhead } from "../lib/context-usage";
import { HarnessSettingsPanel, StorageSettingsPanel } from "./harness-settings";
import { BrowserHarnessSection, YoutubeHarnessSection } from "./managed-tools-settings";
import { TextDialog } from "./text-dialog";
import { useMessageDialog } from "./message-dialog";
import { HistorySearch } from "./history-search";
import { StorageManager } from "./storage-manager";
import { DriveView } from "./drive";
import { ChatFolderChip, FolderScopeDialog, FolderScopeRow } from "./folder-scope";
import { ChatManager } from "./chat-manager";
import { AdminConversationsDialog, AdminFilesDialog } from "./admin-user-audit";
import { ImageLightbox } from "./image-lightbox";
import { StorageUsageMeter } from "./storage-usage-meter";
import { AccountBackupSettings, DataManagementSettings } from "./backup-settings";
import { PlanSettings, WeightInput } from "./plan-settings";
import { AgentControlPanel, AgentSettingsDialog, WorkboardDialog, type AgentState } from "./agent-panel";
import { ComputerDashboard } from "./computer-dashboard";
import { ScheduledMessageMark, ScheduledTaskOpener, ScheduledTasksManager } from "./scheduled-tasks";
import { ATTENTION, AgentTasksView, AgentThreadProvider, SuggestionEventCard, TaskNotice, ThreadChip, taskPhase, threadIndex, type AgentTaskView } from "./agent-tasks";
import { choicePrefix, readThreadNotice } from "@/lib/agent/choice";
import { animateIn, animateOut, animateRemove, Collapse, usePresence, useSlidingThumb } from "./motion";
import { useMediaQuery, useMobileSubpages } from "./settings-subpages";
import { McpSettings } from "./mcp-settings";
import { ComputerSettings } from "./computer-settings";
import { ToolboxSettings } from "./toolbox-settings";
import { PolicySettings } from "./policy-settings";
import { AccountSso, type SsoAccount } from "./account-sso";
import { SsoButton } from "./sso-button";
import { isGoodSsoResult, ssoMessage, ssoResultPlace } from "@/lib/sso-messages";
import type { UsagePlan } from "@/lib/types";
import { DiskUsageSection } from "./disk-usage";
import { ProviderFailureCard } from "./provider-failure-card";
import { ResetCreditForm } from "./reset-credit-form";
import { PlanUsersDialog } from "./user-directory";
import { setUserPolicies } from "@/lib/client-policies";
import { DEFAULT_POLICIES, type SignupMode } from "@/lib/policies";
import { ArtifactCard } from "./artifact-viewer";
import { SyntaxHighlightedCode } from "./syntax-highlighted-code";
import { UsageDonut } from "./usage-donut";
import { USAGE_REFRESH_EVENT } from "@/lib/usage-popover";
import { formatModelWeight } from "@/lib/plan-usage";
import { BUILTIN_TOOL_PROVIDERS, builtinToolProvider, clientRendererFor, isSkillProvider, mcpManifest, pendingApprovalKind, TOOL_SECTION_LABELS, TOOL_SECTION_ORDER, toolIconFor, toolRequirementsMet, transcriptCardFor, type ToolIcon, type ToolOptionField, type ToolProviderManifest } from "@/lib/tools/catalog";
import { normalizeCodeRunResult, readCodeRunRequest } from "@/lib/tools/code-runner";
import { runInBrowserSandbox } from "@/lib/code-runner-client";
import { readApiResponse } from "@/lib/client-response";
import { formatTokenCount } from "@/lib/harness";
import { applyContextState, isSummarized, normalizeContextState, withoutContentOverride, type ContextState } from "@/lib/context-state";
import { parseCompactCommand, slashSuggestions, type CompactCommand } from "@/lib/compact-command";
import { ContextView } from "./context-view";
import { clearFunctionSelections, DEFAULT_TOOL_STATE, enabledProviderCount, normalizeToolState, resolveProviderState, setProviderEnabled, setProviderFunctions, setProviderOption, setStorageFolder, type StorageFolder, type ToolState } from "@/lib/tools/state";
import { SectionTitle } from "./section-title";
import { FloatingMenu } from "./floating-menu";
import { SelectMenu, usePopoverPresence } from "./select-menu";
import { SidebarNav, SidebarPinnedCard } from "./sidebar-nav";
import { NeuralMark } from "./neural-mark";
import { ACCENT_PALETTES, accentColorOf, accentVariables, DEFAULT_APPEARANCE, DEFAULT_LOGIN_APPEARANCE, defaultReasoningNote, normalizeHexColor, reasoningNote, REASONING_NOTE_KEYS } from "@/lib/appearance";
import { capabilitySummary, driverCapabilities } from "@/lib/driver-capabilities";
import { displaySteps, lastContentStep, reasoningStepIsWhole, replaceAssistantContent, stepToolEvents, transcriptSteps } from "@/lib/transcript";
import { greetingFor, greetingsFor, BAND_STARTS, timeBandFor } from "@/lib/greetings";
import { chatWaitLabel } from "@/lib/chat-progress";
import type { RepetitionFinding } from "@/lib/repetition";
import { isTextAttachmentType, TEXT_ATTACHMENT_ACCEPT, textAttachmentMimeType } from "@/lib/text-attachments";
import { normalizeReasoning, reasoningOptionName, isReasoningToggle, needsDefaultReasoningTemplates, defaultReasoningTemplates } from "@/lib/reasoning-capabilities";

import { ScrollText, Globe, UserPlus,
  ArrowDown, ArrowUp, Lightbulb, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CirclePlus, Copy, Download, FileJson,
  FileText, GitBranch, GripVertical, Image as ImageIcon, ImageOff, ImagePlus, KeyRound, LoaderCircle, Menu, MessageSquarePlus, Pencil, Plus, RefreshCw,
  Search, Server, Settings2, SlidersHorizontal, Square, Trash2, UserRound, X, Globe2, Link2,
  Braces, Layers, LogOut, Users, ShieldCheck, Clock3, MapPin, ListChecks, MessageCircle, Wrench, LocateFixed, Power, Upload, HardDrive,
  Palette, PanelLeftClose, PanelLeftOpen, Pin, PinOff, Repeat2, Settings, Type, Zap, MessageSquareDashed, Save, Minimize2, Eye, EyeOff, Keyboard, DatabaseBackup, Gauge, Cable, Code2, Unlock,
  RotateCcw, FolderOpen, Video, LockKeyhole, ShieldAlert, Bot, BellRing, Monitor , LayoutTemplate, Sparkles, MessagesSquare, AlarmClock, CalendarClock, EllipsisVertical, Puzzle, History, Brain, UserRoundCog } from "lucide-react";
import { Children, cloneElement, Fragment, createContext, CSSProperties, FormEvent, isValidElement, KeyboardEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode, WheelEvent as ReactWheelEvent, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type {
  ChatWaitPhase, ChatBranch, ConnectionConfig, Conversation, ConversationSummary, MessageStep, ModelConfig, PublicConfig,
  ReasoningPreset, MessageEditMode, CompactedEditMode, StoredAttachment, StoredMessage, StorageFile, Locale, AccountInfo, UserSummary, ToolEvent, MultipleChoiceQuestion, ToolSettings, AccentPaletteId, AppearancePreferences, LoginAppearance, ConnectionDriver, McpConnection, McpToolInfo, ArtifactDocument, HarnessSettings,
} from "@/lib/types";
import { advertisedContextWindowTokens, contextUsageDisplayLimitTokens, effectiveContextWindowTokens } from "@/lib/model-context";
import { nextComposerExpanded } from "@/lib/composer-layout";
import { createClientId } from "@/lib/client-id";
import { multipleChoiceAnswers, pendingMultipleChoiceEvent } from "@/lib/conversation-messages";
import { secureInputTool } from "@/lib/secure-input-names";
import { SecureInputCard } from "./secure-input-card";
import { McpElicitationComposer } from "./mcp-elicitation-card";
import { formatReasoningForDisplay, formatToolCallMarkers, getToolGroupLabel, getToolGroupState, getToolStatusLabel } from "@/lib/tool-presentation";
import { APP_RELEASE_NAME } from "@/lib/version";
import { followAfterScroll, isNearScrollBottom, SCROLL_INTENT_MS } from "@/lib/chat-scroll";
import { parseModelSettings, serializeModelSettings } from "@/lib/model-settings";
import { copyTextToClipboard, clipboardImages } from "@/lib/client-clipboard";
import { hasMobileComposerInput, shouldSubmitComposerOnEnter } from "@/lib/composer-keyboard";
import { literalStrikethroughSource } from "@/lib/markdown-rendering";
import { saveConversationRequest } from "@/lib/client-persistence";
import { useModalFocus, useModalTransition } from "@/lib/use-modal-focus";
import { connectionForModel, DRIVER_DEFAULT_URLS, isCloudDriver, resolveConnectionModels, reconcileConnectionEdits } from "@/lib/connection-drivers";
import { connectedModels, modelServerState, onlineReplacement, type ServerState } from "@/lib/model-availability";
import { aliasBaseModel, aliasFallbackBase, aliasWithBaseModel } from "@/lib/alias-base-model";
import { DEFAULT_THINKING_TAGS, type ThinkingTag } from "@/lib/thinking-tags";
import { InferenceParamsDialog, type InferenceParamsResult } from "@/app/inference-params-dialog";
import { refreshSamplingDefaults } from "@/lib/sampling-params";
import { readRoleTurns, ROLE_TURNS_KEY, withRoleTurns, type RoleTurns } from "@/lib/role-turns";
import { canPersonalizeSystemPrompt, keptPrompt, resolveChatPrompt, systemPromptEditable, withoutKeptPrompt, withSystemPromptOverride, type PromptRecord, type SystemPromptOverrides } from "@/lib/system-prompt";
import { SystemPromptDialog } from "@/app/system-prompt-dialog";
import { KeptPromptBanner, PersonalizationView, PersonalMenuContext, PersonalMenuRows, type PersonalMenu } from "@/app/personalization";
import { DEFAULT_PERSONALIZATION, DEFAULT_PERSONAL_SWITCHES, type PersonalizationSettings, type PersonalPart, type PersonalSection, type PersonalSwitches } from "@/lib/personalization";
import { useKeyboardReturn } from "@/lib/use-keyboard-return";
import { A2uiConversation, A2uiDrawing, A2uiEventCard, type A2uiAction } from "./a2ui-surface";
import { a2uiSurfaces } from "@/lib/a2ui/runtime";
import { agentModelAllowed } from "@/lib/agent/models";
import { isNativeShell, nativePush } from "@/lib/native-bridge";
import { describeConnectionFailure, isConnectionFailureCode } from "@/lib/connection-errors";
import { moveItemById, moveItemsById, nudgeItemById } from "@/lib/ordered-list";
import { copyTitle, duplicateConversation } from "@/lib/conversation-duplicate";
import { branchesHoldingRevision, deleteMessageEverywhere, deleteMessageFromBranch, revisionGroupOf } from "@/lib/branch-deletion";

type SettingsTab = "general" | "appearance" | "connection" | "computer" | "mcp" | "toolbox" | "tools" | "models" | "reasoning" | "policies" | "users" | "plans" | "data" | "account";
type AuthStatus = { setupRequired: boolean; authenticated: boolean; user: AccountInfo | null; loginAccent?: string; signup?: SignupMode; sso?: boolean };
type MessageRevision = { messageId: string; branchId: string; updatedAt: string };
type QueuedPrompt = {
  id: string;
  content: string;
  attachments: StoredAttachment[];
  modelId: string;
  aliasBaseModelId?: string;
  reasoningPresetId?: string;
  tools: ToolState;
};
type CompletionOptions = Omit<QueuedPrompt, "id" | "content" | "attachments">;
type ChatJobSnapshot = { conversationId: string; branchId: string; status: "running" | "waiting" | "completed" | "stopped" | "error"; message: StoredMessage; error?: string; errorInCard?: boolean; waitPhase?: ChatWaitPhase; waitProgress?: number; repetition?: RepetitionFinding; waitPhaseStartedAt?: number; serverTime?: number };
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
/** The composer's tool menu: every provider offered to this account and this chat's switches for them. */
type ToolMenu = { state: ToolState; providers: ToolProviderManifest[]; setEnabled: (manifest: ToolProviderManifest, value: boolean) => void; setOption: (manifest: ToolProviderManifest, key: string, value: boolean | number) => void; setFunctions: (manifest: ToolProviderManifest, names: string[]) => void; pickFolder: () => void; setFolder: (folder: StorageFolder | undefined) => void };
/** Cancels one running tool call in the open chat (the reply continues without its result). */
/** Whether tool records wrap long lines unless one is switched on its own (Settings > Appearance). */
const ToolWrapContext = createContext(false);
const ToolCancelContext = createContext<((toolCallId: string) => void) | undefined>(undefined);
const ToolMenuContext = createContext<ToolMenu>({ state: DEFAULT_TOOL_STATE, providers: [], setEnabled: () => undefined, setOption: () => undefined, setFunctions: () => undefined, pickFolder: () => undefined, setFolder: () => undefined });
/** On a phone a settings list and its editor take turns on screen; choosing an item opens its editor. */
/** Phones: opens (or closes) one list item's editor as its own screen, titled with the item's name. */
const SettingsDetailContext = createContext<(open: boolean, title?: string) => void>(() => undefined);

const translations = {
  en: {
    newChat: "New Chat", search: "Search", storageManager: "Storage manager", agent: "Agent", searchChats: "Search chats…", histories: "Chat histories", pinChat: "Pin chat", unpinChat: "Unpin chat", pinnedChat: "Pinned", exportChat: "Export chat", deleteChat: "Delete chat", deleteAllChats: "Delete all chats", confirmDeleteChat: "Delete this chat?", confirmDeleteAllChats: "Delete all chat histories?",
    historyEmpty: "Your conversations will appear here.", selectModel: "Select a model",
    availableModels: "Available models", checkingModelServers: "Checking model servers", noOnlineModels: "No model server is online.", modelServerOffline: "The server serving this model is offline", modelServerError: "The server serving this model is answering with an error", serverOffline: "Server offline", modelWeightHint: "Uses tokens {weight}x faster", showModelWeights: "Show model weights", showModelWeightsDesc: "Show every account, including administrators, a weight badge on models whose plan weight is not 1. This is a workspace setting.", showModelConnectionNames:"Show model server names", showModelConnectionNamesDesc:"Show connection server names in the model picker for every account. This workspace setting is off by default.", unloadModel: "Unload loaded model", unloadingModel: "Unloading…", modelUnloaded: "The model was unloaded.", modelUnloadUnsupported: "This server does not support unloading models.", modelUnloadFailed: "Unable to unload the model.", welcome: "What would you like to explore?",
    messagePlaceholder: "Message to send", reasoningPreset: "Reasoning preset", native: "Native", template: "Template", default: "default",
    sendPriorReasoning: "Remember its train of thought", roleTurns: "Role turn markers", roleTurnsDesc: "Mark where your messages start and end (experimental)", sendPriorReasoningDesc: "Send the earlier reasoning back with the next request", rememberReasoningModelDesc: "Earlier responses' reasoning is sent back to this model with each request. Only administrators can change this.", aliasInheritsBase: "Follows the base model until set", systemPromptEditableModel: "Allow system prompt editing", systemPromptEditableModelDesc: "Every account may set its own system prompt for this model in Settings > Models and per chat from the reasoning menu. While off, standard accounts do not see the system prompt at all. Custom models always allow it.", editSystemPrompt: "Edit system prompt", editSystemPromptDesc: "View and rewrite the whole prompt for yourself", systemPromptSaveFailed: "Unable to save the system prompt.",
    disclaimer: "Responses may be inaccurate. Verify important information.", organizationNotice: "Your organization's administrators can see this.", organizationMode: "Organization mode", organizationModeDesc: "For deployments run by an organization. Applies to the whole server. While on, the main and chat screens tell everyone that their organization's administrators can see conversations (temporary chats excepted). While off, an auditor must unlock each user's records with a reason, and the user is shown that reason on their next visit.", stop: "Stop generating", send: "Send message", addToQueue: "Add to queue", sendHeld: "Waiting for the model list to refresh before sending", modelSwitchedNotice: "{from} is unavailable, so this message will go to {to}. Press send again to continue.", queuedMessages: "Queued messages", removeQueuedMessage: "Remove queued message",
    cancel: "Cancel", close: "Close", closeMenu: "Close menu", forkSend: "Fork & send", editBranch: "Edit and branch", reasoning: "Reasoning", copy: "Copy", regenerate: "Regenerate response", regenerateRequest: "Regenerate from this message", deleteMessage: "Delete message", confirmDeleteMessage: "Delete this message and its connected model response?", previousRevision: "Previous revision", nextRevision: "Next revision",
    confirmDelete: "Delete", irreversibleAction: "This action cannot be undone.", deleteWhileGenerating: "Wait for the response to finish before deleting this message.", editPrompt: "Edit prompt", editMessage: "Edit message",
    exportConversation: "Export conversation", exportDescription: "Export every branch as JSON, or the selected branch as Markdown.",
    exportAllChats: "Export every chat", exportAllDescription: "Package every saved chat, with all of its branches, as one ZIP archive.", exportAllChatsAction: "ZIP · every chat", exportingAllChats: "Packaging…", exportAllFailed: "The chats could not be exported.",
    duplicateChat: "Duplicate", duplicateChatFailed: "The chat could not be duplicated.", duplicatedChat: "The chat was duplicated with every branch.",
    deleteThisBranch: "This branch only", deleteEveryBranch: "Every branch", deleteScopeHelp: "This request also exists in another branch. Delete only the version in the branch you are reading, or every version of it.",
    includeReasoning: "Include reasoning", includeReasoningDesc: "Include model reasoning content in the export.", allBranches: "all branches",
    workspace: "Workspace", settings: "Settings", connection: "Connection", models: "Models", reasoningLevel: "Reasoning level", saveChanges: "Save changes", saving: "Saving…",
    serverTitle: "Model connections", serverDesc: "Add servers and drag them into priority order. The first server wins duplicate model identifiers.", baseUrl: "Base URL", connectionName: "Connection name", driver: "Driver", addConnection: "Add connection", removeConnection: "Remove connection", confirmRemoveConnection: "Remove this connection?", removeConnectionDetail: "Its models leave the picker once the settings are saved.", connectionEnabled: "Use this connection", serverStateOnline: "Online", serverStateOffline: "Offline", serverStateError: "Online, but answering with an error", serverStateDisabled: "Disabled", detectFailedTitle: "Model detection failed", detectFailedNotice: "Model detection failed.", detectFailedDetail: "Server response", priorityHelp: "Highest priority", moveUp: "Move up", moveDown: "Move down",
    baseUrlHelp: "Include the API version path, usually /v1.", apiKey: "API key", savedKey: "Saved key ••••••••", requiredKey: "Required by the current server",
    apiKeyHelp: "The key is stored only on this server and is never returned to the browser.", displayName: "Display name",
    discover: "Discover models & capabilities", discoverDesc: "Calls GET /models and keeps every model returned by the server.", detecting: "Detecting…", detectModels: "Detect models",
    modelsTitle: "Models & aliases", modelsDesc: "All served models stay here. Choose which ones appear in the chat interface.", newAlias: "New alias",
    customAlias: "CUSTOM ALIAS", servedModel: "SERVED MODEL", modelId: "Model ID", baseModel: "Recommended base model", servedIdentifier: "Served model identifier", aliasBaseModel: "Alias base model", aliasBaseModelDesc: "Choose the served model used by this alias for the current chat.", defaultAliasBaseActive: "Default alias base model", aliasBasedOn: "Based on {name}", useAliasBaseAsDefault: "Always use {name}", defaultMark: "Default",
    description: "Description", systemPrompt: "System prompt", systemPromptPlaceholder: "Applied to every conversation with this model…", serverSystemPrompt: "Server default system prompt", serverSystemPromptDesc: "Applies to everyone who uses this model unless they set their own.", personalSystemPrompt: "My system prompt", personalSystemPromptDesc: "Applies to your account only and replaces the server default. Leave it empty to use the server default. A prompt edited from a chat's reasoning menu applies to that chat on top of this.", personalSystemPromptPlaceholder: "Empty: the server default is used", thinkingTags: "Thinking tags", thinkingTagsDesc: "Start and end tags this model writes around its reasoning. When the server does not split reasoning from the answer, or puts the whole reply in reasoning, these pairs separate them. Tags need no surrounding spaces.", thinkingTagStart: "Start tag", thinkingTagEnd: "End tag", addThinkingTag: "Add tag pair", removeThinkingTag: "Remove tag pair", resetThinkingTags: "Restore defaults", noThinkingTags: "No tags: the text is used as the server sent it.", aliasThinkingTags: "Aliases use the thinking tags of the base model they run on.", inferenceParams: "Inference parameters", inferenceParamsDescAdmin: "Top K, repeat and presence penalties, Top P, Min P per model and reasoning template, plus thinking tags.", inferenceParamsDescUser: "Your own Top K, penalties, Top P and Min P for this model. Not shared with anyone.", inferenceParamsOpen: "Open", thinkingTagsCross: "Allow crossed pairs", thinkingTagsCrossDesc: "Any end tag closes reasoning opened by any start tag, so a model that opens with one format and closes with another is still split.", deleteAlias: "Delete alias",
    showMain: "Show in main interface", hideModel: "Hide model", hideModelDesc: "Only for your account: the model leaves your model picker and agent, and requests to it are refused.", showMainDesc: "Also show this model in the Reasoning section and model picker.", noModel: "No model selected.", imageGenerationModel:"Image generation model", imageGenerationModelDesc:"Use the OpenAI-compatible Images API and save generated images to private storage.", imageInputModel:"Image input model", imageInputModelDesc:"Allow image attachments to be sent to this model.", imageGenerationBadge:"Image generation model", imageGenerationNoInputBadge:"Image generation model without image input", modelAttachmentUnsupported:"The selected model does not support one or more attached files.",
    reasoningTitle: "Reasoning effort", reasoningDesc: "Configure native effort levels and prompt templates separately for each visible model.", addTemplate: "Add template", fillTemplates: "Fill templates from API values", fillTemplatesTitle: "Fill reasoning templates", fillTemplatesMessage: "Create templates from the values each model's API advertises?", fillTemplatesDetail: "Applies only to API-mode models with no templates yet ({count}): {models}. Templates are shared with every account; save the settings to keep them.", fillTemplatesConfirm: "Fill", fillTemplatesNone: "Every API-mode model with advertised values already has templates.",
    nativeSupport: "Reasoning delivery", noEffortMetadata: "No native reasoning controls advertised. Custom prompt templates remain available.", reasoningApiMode: "API", reasoningPromptMode: "System prompt", reasoningApiModeDesc: "Reasoning values are sent as reasoning_effort", reasoningForcedDesc: "The server advertises no options. Each template's typed value is sent through the API anyway, and only templates are offered in chat.", reasoningPromptModeDesc: "No reasoning value is sent; templates shape reasoning through the system prompt.", builtIn: "Built-in",
    customTemplate: "Custom template", nativeEffort: "Value sent to the API", effortValuePlaceholder: "e.g. high — leave empty to send nothing", effortValueHint: "Sent exactly as typed as reasoning_effort. Known values", effortValueForcedHint: "Sent exactly as typed as reasoning_effort. The server advertises no values, so only these templates are offered in chat.", doNotSend: "Do not send", additionalPrompt: "Additional system prompt",
    promptHandling: "System prompt handling", replace: "Replace", prepend: "Prepend", append: "Append", noPresets: "No templates yet. Until one is added, this model runs at its own default reasoning.", noAliasPresets: "No templates yet. Until one is added, this alias offers the reasoning templates of the base model it runs on, and the list changes with the base.", noReasoningTemplates: "No reasoning templates for this model yet.", presetDescription: "Description", presetDescriptionPlaceholder: "A short line under the name", presetDescriptionHint: "Shown under the name in the chat reasoning picker. Leave empty to use the reasoning description for its API value.", presetVisibility: "Visibility", presetGlobal: "Global", presetPrivate: "Private", presetVisibilityHint: "Global templates appear for every account that can use this model. Private ones only for you.",
    language: "Language", general: "General", generalTitle: "General settings", generalDesc: "Choose interface and inference behavior.", appearance: "Appearance", appearanceTitle: "Appearance", appearanceDesc: "Customize colors, greetings, and response display.", interfaceLanguage: "Interface language", languageHelp: "The selected language is saved for future visits.", english: "English", korean: "Korean", onDemand: "On demand", onDemandHelp: "Load the selected model through /api/inference/load before each inference request.", showModelIdentifiers: "Show model identifiers", showModelIdentifiersHelp: "Show served identifiers below model names in model lists.", renderStrikethrough: "Render strikethrough", renderStrikethroughHelp: "Render text surrounded by one or two tildes as strikethrough. When off, the tildes remain visible.", appVersion: "Version", saved: "Saved.", detectSaved: "models and capabilities detected. Save changes to apply.", detectFirst: "Detect a server model first.", useAsDefault: "Use as default", defaultModelActive: "Default model", defaultReasoningActive: "Default reasoning", modelSettingsTransfer: "Model and reasoning settings", modelSettingsTransferDesc: "Export these settings as two-space JSON, or import a compatible file and apply it immediately.", exportModelSettings: "Export JSON", importModelSettings: "Import JSON", importedModelSettings: "Imported and applied model settings.", invalidModelSettings: "This is not a valid NeuralNetUI model settings file.",
    attachImages: "Upload files", loadFromStorage: "Load files", uploadingImages: "Preparing and uploading files…", removeImage: "Remove attachment", loadEarlier: "Load earlier messages",
    imagesAttached: "files attached", imageChat: "File chat", imageUploadFailed: "File upload failed.", maxImages: "You have reached the configured attachment limit.",
    thinking: "Thinking…", compactingNow: "Compacting context…", detailsDropped: "Dropped tool details and reasoning", turnsRolled: "Removed the oldest turns from the context", compactionThought: "Compaction reasoning", compactionSummary: "Summary kept in context", editResponse: "Edit response", saveEdit: "Save", thoughtFor: "Thought for", useWrapping: "Use wrapping", wrapToolLines: "Wrap lines in tool records", wrapToolLinesHelp: "Long lines in every tool call and result continue on the next line instead of scrolling sideways. Each record has its own switch at its top left.", wrapLines: "Wrap lines", copied: "Copied",
    addMenu: "Add", tools: "Tools", skills: "Skills", noSkills: "No skills available.", internetGroup: "Internet", awarenessGroup: "Ambient awareness", agentGroup: "Agent", interactionGroup: "Interaction", internetSearch: "Internet search", internetSearchDesc: "Let the model search DuckDuckGo", pageVisit: "Visit pages", pageVisitDesc: "Let the model read public web pages", storageAccess: "Storage access", storageAccessDesc: "Let the model privately access your stored files", storageRead:"Read", storageReadDesc:"Search and load files", storageWrite:"Write", storageWriteDesc:"Create text files and save URL files", storageWriteLimit:"files per session", currentTime: "Current time", currentTimeDesc: "Provide local time and time zone to the model", locationTool: "Current location", locationToolDesc: "Use browser location and detailed reverse geocoding", multipleChoice: "Multiple choice", multipleChoiceDesc: "Let the model ask selectable questions", artifact: "Artifact", artifactDesc: "Render HTML, CSV, JSON, XML, or Markdown in an interactive viewer", usingTool: "Using a tool…", toolCall: "Tool call", toolResult: "Tool result", submitChoices: "Submit answers", otherChoice: "Or type a direct answer…", choiceNext: "Next", choiceBack: "Previous question", choiceProgress: "Question", choiceWaiting: "Answer the request above to continue", locationPermission: "Waiting for browser location permission…", codeRunning: "Running in this browser's sandbox…", mcpApprovalTitle:"MCP tool approval", approve: "Allow", reject: "Deny", repetitionTitle: "Repetitive output detected", repetitionMessage: "The model has produced the same {kind} {count} times in a row in its {segment}.", repetitionInReasoning: "reasoning", repetitionInResponse: "response", repetitionInTool: "tool calls", repetitionWord: "word", repetitionSentence: "sentence", repetitionParagraph: "paragraph", repetitionGroup: "group of paragraphs", repetitionToolCall: "tool call", repetitionToolCalls: "sequence of tool calls", repetitionSample: "Repeated content", repetitionStop: "Stop", repetitionRetry: "Retry", repetitionIgnore: "Ignore",
    account: "Account", users: "Users", signOut: "Sign out", changePassword: "Change password", currentPassword: "Current password", newPassword: "New password", passwordChanged: "Password changed. Please sign in again.",
    toolsSettings: "Harness settings", toolsSettingsTitle: "Tool and file limits", toolsSettingsDesc: "Control tool iterations, interactive tools, downloads, PDF processing, and temporary upload cleanup.", maxToolRounds: "Maximum tool rounds", maxMultipleChoiceQuestions: "Questions per multiple-choice call", maxAttachments: "Attachments per message", textDownloadLimit: "Text download limit (MB)", textCharacterLimit: "Text characters sent to model", imageDownloadLimit: "Image URL limit (MB)", imageUploadLimit: "Image upload limit (MB)", pdfSizeLimit: "PDF limit (MB)", pdfPageLimit: "PDF pages processed", pdfTextLimit: "PDF characters sent to model", pdfVisionPages: "Scanned PDF vision pages", pdfTimeout: "PDF processing timeout (seconds)", temporaryFileTtl: "Temporary file cleanup (minutes)", orphanTtl: "Unattached upload retention (hours)", toolLoopGroup: "Tool loop", interactiveToolGroup: "Interactive tools", attachmentGroup: "Attachments and downloads", pdfGroup: "PDF processing", cleanupGroup: "Temporary file cleanup", toolsSafetyHelp: "Tool and file limit values are validated against server safety boundaries when saved.",
    userManagement: "User management", userManagementDesc: "Administrators can create accounts, change display names and roles, and delete accounts.", username: "Username", password: "Password", role: "Role", standardUser: "User", administrator: "Administrator", addUser: "Add user", saveDisplayName: "Save user changes", deleteUser: "Delete user", confirmDeleteUser: "Permanently delete this user and all of their data?", userDeleted: "User deleted.", publicModel: "Public custom model", publicModelDesc: "Allow every user to use this custom model.",
    contextWindow: "Context window", contextWindowHelp: "Set a per-model fallback limit. When the API also advertises a limit, the smaller value is used.", aliasContextWindowHelp: "Leave empty to inherit the base model. A value here overrides the base model setting while respecting the server limit.", inheritedContextWindow: "Inherited from base model", apiContextWindow: "API-detected context", effectiveContextWindow: "Effective maximum", contextUsed: "context tokens used", contextUnavailable: "Set this model's context window in Settings.",
    visionSettings: "Image input", visionSettingsDesc: "Limit the image copy sent to this model. Stored originals are never changed.", visionUseOriginal: "Limit image resolution", visionUseOriginalDesc: "Turn on to proportionally reduce images before inference; turn off to use originals.", visionMaxResolution: "Maximum long edge (px)", visionMaxResolutionHelp: "Images are proportionally reduced to this long-edge limit before inference.",
    loginAccentTitle: "Sign-in screen accent", loginAccentHelp: "Accent for the sign-in screen, shared by everyone. Each account's own accent applies once they are signed in.",
    servedReasoningLocked: "Reasoning templates for served models are an administrator's to change. Add a custom model to keep templates of your own.",
    accentTitle: "Accent colour", accentHelp: "Buttons, switches and selected states use this colour. Text and input fields stay white and grey.", accentBlue: "Blue", accentViolet: "Violet", accentTeal: "Teal", accentAmber: "Amber", accentRose: "Rose", accentGraphite: "Graphite", accentCustom: "Custom", accentHex: "Hex value",
    streamRevealTitle: "Response appearance", streamRevealHelp: "Choose whether each newly received text fragment appears immediately or fades in.", streamInstant: "Plain", streamInstantDesc: "Every token appears immediately with a fixed 0 ms duration.", streamFade: "Soft fade", streamFadeDesc: "Each incoming token fades in independently without flashing existing content.", streamFadeDuration: "Fade duration per token", streamFadeDurationHelp: "Longer durations make each incoming token settle more gently.",
    hideActivity: "Hide tool and thinking history", showActivity: "Show tool and thinking history", scrollToBottom: "Resume automatic scrolling",
    temporaryChat: "Temporary chat", saveChat: "Save this chat", savingChat: "Saving…", chatSaved: "Saved to your history.", chatSaveFailed: "This chat could not be saved.",
    returnToRegularChat: "Return to regular chat", temporaryGreeting: "Hello, traveler", temporaryChatHint: "Chats are not saved",
    reasoningNotesTitle: "Reasoning descriptions", reasoningNotesHelp: "Show a short line under each reasoning choice in the chat picker, and word it however you like.", reasoningNotesReset: "Leave a field empty to use the built-in wording.",
   
    outputTokens: "output tokens", reasoningTokens: "reasoning", tokensPerSecond: "tok/s", timeToFirstToken: "Time to first token", promptProcessingTime: "Prompt processing", reasoningTime: "Thinking", toolTime: "Tool use", totalResponseTime: "Whole response", lmfShowAllWindows: "Show every LMF usage window", lmfShowAllWindowsHelp: "In the plan usage popover, list every window of each LMF routing target without unfolding it, instead of only the one closest to its limit.", chatBackgroundGlow: "Show background color in chats", chatBackgroundGlowHelp: "Carries the accent glow from the new chat screen into open chats as a dim wash along the bottom.", thinkingTimingTitle: "Thinking time", thinkingTimingHelp: "Choose how prompt processing shows up next to the time a model spent thinking.", thinkingIncludesPrompt: "Count prompt processing as thinking time", thinkingIncludesPromptDesc: "While a later prompt stage runs, the thinking time above it keeps rising too, and the finished time includes prompt processing.", thinkingShowsPrompt: "Show prompt processing time alongside", thinkingShowsPromptDesc: "Shows e.g. “Thought for 12 sec (prompt processed for 3 sec)”.",
  },
  ko: {
    newChat: "새 채팅", search: "검색", agent: "에이전트", storageManager: "저장소 관리", searchChats: "채팅 검색…", histories: "채팅 기록", pinChat: "상단 고정", unpinChat: "고정 해제", pinnedChat: "고정됨", exportChat: "채팅 내보내기", deleteChat: "대화 삭제", deleteAllChats: "전체 대화 삭제", confirmDeleteChat: "이 대화를 삭제할까요?", confirmDeleteAllChats: "모든 대화 기록을 삭제할까요?",
    historyEmpty: "대화를 시작하면 여기에 표시됩니다.", selectModel: "모델 선택",
    availableModels: "사용 가능한 모델", checkingModelServers: "모델 서버 확인 중", noOnlineModels: "온라인 상태인 모델 서버가 없습니다.", modelServerOffline: "모델을 서빙하는 서버가 오프라인입니다", modelServerError: "모델을 서빙하는 서버에서 오류가 발생했습니다", serverOffline: "서버 오프라인", modelWeightHint: "토큰을 {weight}배 더 빨리 소모합니다", showModelWeights: "모델 가중치 표시", showModelWeightsDesc: "플랜 가중치가 1이 아닌 모델에 가중치 딱지를 표시합니다. 전역 설정이며 관리자를 포함한 모든 사용자에게 적용됩니다.", showModelConnectionNames:"모델 서버 이름 표시", showModelConnectionNamesDesc:"모델 선택 드롭다운에 연결 서버 이름을 표시합니다. 기본값은 꺼짐이며 모든 사용자에게 적용되는 전역 설정입니다.", unloadModel: "로드된 모델 언로드", unloadingModel: "언로드 중…", modelUnloaded: "모델을 언로드했습니다.", modelUnloadUnsupported: "이 서버는 모델 언로드를 지원하지 않습니다.", modelUnloadFailed: "모델을 언로드하지 못했습니다.", welcome: "무엇을 함께 살펴볼까요?",
    messagePlaceholder: "보낼 메시지", reasoningPreset: "Reasoning 프리셋", native: "내장", template: "템플릿", default: "기본값",
    sendPriorReasoning: "생각 기록 기억하기", roleTurns: "역할 턴 구분", roleTurnsDesc: "사용자와 모델의 메시지를 구분합니다 (실험적)", sendPriorReasoningDesc: "다음 요청에 이전 생각 기록을 함께 보냅니다", rememberReasoningModelDesc: "요청마다 이전 응답의 생각 기록을 이 모델에 함께 보냅니다. 관리자만 변경할 수 있습니다.", aliasInheritsBase: "설정하기 전까지 기반 모델을 따릅니다", systemPromptEditableModel: "시스템 프롬프트 편집 허용", systemPromptEditableModelDesc: "모든 사용자가 설정 > 모델에서 이 모델의 내 시스템 프롬프트를, 추론 메뉴에서 채팅별 시스템 프롬프트를 정할 수 있습니다. 끄면 일반 사용자에게는 시스템 프롬프트가 보이지 않습니다. 커스텀 모델은 항상 허용됩니다.", editSystemPrompt: "시스템 프롬프트 편집하기", editSystemPromptDesc: "전체 프롬프트를 보고 나에게 맞게 고칩니다", systemPromptSaveFailed: "시스템 프롬프트를 저장하지 못했습니다.",
    disclaimer: "응답이 부정확할 수 있습니다. 중요한 정보는 확인해 주세요.", organizationNotice: "소속 조직 관리자가 볼 수 있습니다.", organizationMode: "조직 모드 활성화", organizationModeDesc: "조직용으로 배포할 때 켭니다. 서버 전체에 적용되며, 켜 두면 메인 화면과 채팅 화면에 소속 조직 관리자가 대화를 볼 수 있다는 안내가 표시됩니다(임시 채팅 제외). 꺼져 있으면 감사 권한이 있는 관리자도 사유를 입력해 사용자별로 잠금을 해제해야 열람할 수 있고, 그 사유는 사용자가 다음에 접속할 때 표시됩니다.", stop: "생성 중단", send: "메시지 전송", addToQueue: "대기열에 추가", sendHeld: "모델 목록을 갱신한 뒤 전송합니다", modelSwitchedNotice: "{from}을(를) 사용할 수 없어 {to}(으)로 변경되었습니다. 계속하려면 전송을 다시 누르세요.", queuedMessages: "대기 중인 메시지", removeQueuedMessage: "대기열에서 제거",
    cancel: "취소", close: "닫기", closeMenu: "메뉴 닫기", forkSend: "분기 후 전송", editBranch: "편집 후 분기", reasoning: "Reasoning", copy: "복사", regenerate: "응답 재생성", regenerateRequest: "이 메시지부터 재생성", deleteMessage: "메시지 삭제", confirmDeleteMessage: "이 메시지와 연결된 모델 응답을 함께 삭제할까요?", previousRevision: "이전 수정본", nextRevision: "다음 수정본",
    confirmDelete: "삭제", irreversibleAction: "이 작업은 되돌릴 수 없습니다.", deleteWhileGenerating: "응답 생성이 끝난 뒤에 메시지를 삭제할 수 있습니다.", editPrompt: "프롬프트 편집", editMessage: "메시지 편집",
    exportConversation: "대화 내보내기", exportDescription: "모든 브랜치를 JSON으로, 선택한 브랜치를 Markdown으로 내보냅니다.",
    exportAllChats: "전체 채팅 내보내기", exportAllDescription: "저장된 모든 채팅을 분기까지 포함해 하나의 ZIP 파일로 내려받습니다.", exportAllChatsAction: "ZIP · 전체 채팅", exportingAllChats: "압축하는 중…", exportAllFailed: "채팅을 내보내지 못했습니다.",
    duplicateChat: "복제하기", duplicateChatFailed: "채팅을 복제하지 못했습니다.", duplicatedChat: "모든 분기를 포함해 채팅을 복제했습니다.",
    deleteThisBranch: "이 분기만", deleteEveryBranch: "모든 분기", deleteScopeHelp: "이 요청은 다른 분기에도 있습니다. 지금 보고 있는 분기의 내용만 지울지, 모든 분기의 같은 요청을 지울지 선택하세요.",
    includeReasoning: "Reasoning 포함", includeReasoningDesc: "내보내기에 모델의 reasoning 내용을 포함합니다.", allBranches: "모든 브랜치",
    workspace: "워크스페이스", settings: "설정", connection: "연결", models: "모델", reasoningLevel: "추론 수준", saveChanges: "변경사항 저장", saving: "저장 중…",
    serverTitle: "모델 서버 연결", serverDesc: "서버를 추가하고 드래그해 우선순위를 정합니다. 중복 모델 identifier는 가장 위 서버를 사용합니다.", baseUrl: "기본 URL", connectionName: "연결 이름", driver: "드라이버", addConnection: "연결 추가", removeConnection: "연결 삭제", confirmRemoveConnection: "이 연결을 삭제할까요?", removeConnectionDetail: "설정을 저장하면 이 서버의 모델이 모델 선택 메뉴에서 사라집니다.", connectionEnabled: "연결 사용", serverStateOnline: "온라인", serverStateOffline: "오프라인", serverStateError: "온라인이지만 오류 발생", serverStateDisabled: "비활성화", detectFailedTitle: "모델 감지 실패", detectFailedNotice: "모델 감지에 실패했습니다.", detectFailedDetail: "서버 응답", priorityHelp: "최우선", moveUp: "위로 이동", moveDown: "아래로 이동",
    baseUrlHelp: "일반적으로 /v1을 포함한 API 버전 경로를 입력합니다.", apiKey: "API 키", savedKey: "저장된 키 ••••••••", requiredKey: "현재 서버에 API 키가 필요합니다",
    apiKeyHelp: "키는 이 서버에만 저장되며 브라우저로 다시 전송되지 않습니다.", displayName: "표시 이름",
    discover: "모델 및 기능 감지", discoverDesc: "GET /models를 호출하고 서버가 반환한 모든 모델을 보존합니다.", detecting: "감지 중…", detectModels: "모델 감지",
    modelsTitle: "모델 및 별칭", modelsDesc: "서빙되는 모든 모델을 보존하고 채팅 화면에 표시할 모델만 선택합니다.", newAlias: "새 별칭",
    customAlias: "커스텀 별칭", servedModel: "서빙 모델", modelId: "모델 ID", baseModel: "권고 기반 모델", servedIdentifier: "서빙 모델 식별자", aliasBaseModel: "Alias 기반 모델", aliasBaseModelDesc: "현재 채팅에서 이 Alias가 사용할 서빙 모델을 선택합니다.", defaultAliasBaseActive: "기본 Alias 기반 모델", aliasBasedOn: "{name} 기반", useAliasBaseAsDefault: "{name}을(를) 기본으로 사용", defaultMark: "기본",
    description: "설명", systemPrompt: "시스템 프롬프트", systemPromptPlaceholder: "이 모델의 모든 대화에 적용됩니다…", serverSystemPrompt: "서버 기본 시스템 프롬프트", serverSystemPromptDesc: "직접 설정하지 않은 모든 사용자에게 적용되는 기본값입니다.", personalSystemPrompt: "내 시스템 프롬프트", personalSystemPromptDesc: "내 계정에만 적용되며 서버 기본값을 덮어씁니다. 비우면 서버 기본값을 사용합니다. 채팅의 추론 메뉴에서 편집한 프롬프트는 그 채팅에 한해 이 값보다 우선합니다.", personalSystemPromptPlaceholder: "비어 있음: 서버 기본값을 사용합니다", thinkingTags: "생각 태그", thinkingTagsDesc: "이 모델이 생각 앞뒤에 쓰는 시작·끝 태그입니다. 서버가 생각과 답변을 나누지 못하거나 답변까지 생각으로 보낼 때 이 쌍으로 나눕니다. 태그 앞뒤에 공백이 없어도 인식합니다.", thinkingTagStart: "시작 태그", thinkingTagEnd: "끝 태그", addThinkingTag: "태그 쌍 추가", removeThinkingTag: "태그 쌍 삭제", resetThinkingTags: "기본값으로", noThinkingTags: "태그 없음: 서버가 보낸 그대로 사용합니다.", aliasThinkingTags: "Alias는 실행 중인 기반 모델의 생각 태그를 사용합니다.", inferenceParams: "추론 파라미터 설정", inferenceParamsDescAdmin: "모델과 추론 강도별 Top K, 반복·존재 페널티, Top P, Min P와 생각 태그를 설정합니다.", inferenceParamsDescUser: "이 모델에 쓸 내 Top K, 페널티, Top P, Min P입니다. 다른 사용자와 공유되지 않습니다.", inferenceParamsOpen: "열기", thinkingTagsCross: "크로스로 허용하기", thinkingTagsCrossDesc: "어느 시작 태그로 연 생각이든 목록의 어느 끝 태그로도 닫습니다. 시작과 끝 태그의 형식이 서로 달라도 생각과 답변을 나눌 수 있습니다.", deleteAlias: "별칭 삭제",
    showMain: "메인 인터페이스에 표시", hideModel: "모델 가리기", hideModelDesc: "내 계정에서만 적용됩니다. 모델 선택기와 에이전트에서 빠지고, 이 모델로 보내는 요청은 차단됩니다.", showMainDesc: "모델 선택기와 추론 수준 섹션에도 이 모델을 표시합니다.", noModel: "선택된 모델이 없습니다.", imageGenerationModel:"이미지 생성 모델", imageGenerationModelDesc:"OpenAI 호환 Images API를 사용하고 생성 이미지를 개인 저장소에 저장합니다.", imageInputModel:"이미지 입력 모델", imageInputModelDesc:"이 모델에 이미지 파일을 첨부해 전송할 수 있습니다.", imageGenerationBadge:"이미지 생성 모델", imageGenerationNoInputBadge:"이미지 입력을 지원하지 않는 이미지 생성 모델", modelAttachmentUnsupported:"선택한 모델이 첨부된 파일 형식 일부를 지원하지 않습니다.",
    reasoningTitle: "추론 수준", reasoningDesc: "표시된 모델별로 내장 effort와 프롬프트 템플릿을 설정하고 채팅 메뉴에 표시할 순서를 정합니다.", addTemplate: "템플릿 추가", fillTemplates: "API 값으로 템플릿 채우기", fillTemplatesTitle: "추론 템플릿 채우기", fillTemplatesMessage: "각 모델의 API가 제공하는 값으로 템플릿을 만들까요?", fillTemplatesDetail: "템플릿이 하나도 없는 API 모드 모델에만 적용됩니다 ({count}개): {models}. 템플릿은 모든 계정에 공유되며, 설정을 저장해야 유지됩니다.", fillTemplatesConfirm: "채우기", fillTemplatesNone: "API 값이 있는 모든 API 모드 모델에 이미 템플릿이 있습니다.",
    nativeSupport: "추론 전달 방식", noEffortMetadata: "서버가 내장 추론 제어를 제공하지 않습니다. 커스텀 프롬프트 템플릿은 사용할 수 있습니다.", reasoningApiMode: "API", reasoningPromptMode: "시스템 프롬프트", reasoningApiModeDesc: "추론 값을 reasoning_effort로 전송합니다", reasoningForcedDesc: "서버가 옵션을 제공하지 않습니다. 각 템플릿에 입력한 값을 API로 강제로 전송하며, 채팅에서는 템플릿만 표시됩니다.", reasoningPromptModeDesc: "추론 값을 전송하지 않고, 템플릿의 시스템 프롬프트로 추론을 조절합니다.", builtIn: "내장",
    customTemplate: "커스텀 템플릿", nativeEffort: "API로 전송할 값", effortValuePlaceholder: "예: high — 비워 두면 전송하지 않음", effortValueHint: "입력한 그대로 reasoning_effort로 전송합니다. 알려진 값", effortValueForcedHint: "입력한 그대로 reasoning_effort로 전송합니다. 서버가 값을 알려 주지 않으므로 채팅에서는 이 템플릿들만 표시됩니다.", doNotSend: "전송하지 않음", additionalPrompt: "추가 시스템 프롬프트",
    promptHandling: "시스템 프롬프트 처리", replace: "대체", prepend: "앞에 추가", append: "뒤에 추가", noPresets: "아직 템플릿이 없습니다. 템플릿을 추가하기 전까지 이 모델은 자체 기본 추론으로 동작합니다.", noAliasPresets: "아직 템플릿이 없습니다. 템플릿을 추가하기 전까지 이 Alias는 현재 기반 모델의 추론 강도 목록을 그대로 사용하며, 기반 모델을 바꾸면 목록도 함께 바뀝니다.", noReasoningTemplates: "이 모델에 설정된 추론 템플릿이 없습니다.", presetDescription: "설명", presetDescriptionPlaceholder: "이름 아래에 표시할 짧은 설명", presetDescriptionHint: "채팅의 추론 선택 창에서 이름 아래에 표시됩니다. 비워 두면 API 값에 맞는 추론 강도 설명을 씁니다.", presetVisibility: "공개 범위", presetGlobal: "Global", presetPrivate: "Private", presetVisibilityHint: "Global 템플릿은 이 모델을 쓸 수 있는 모든 사용자에게 보이고, Private 템플릿은 나에게만 보입니다.",
    language: "언어", general: "일반", generalTitle: "일반 설정", generalDesc: "인터페이스와 추론 동작을 설정합니다.", appearance: "모양", appearanceTitle: "모양", appearanceDesc: "색상, 환영 메시지, 응답 표시 방식을 설정합니다.", interfaceLanguage: "인터페이스 언어", languageHelp: "선택한 언어는 저장되어 다음 접속에도 유지됩니다.", english: "영어", korean: "한국어", onDemand: "On demand", onDemandHelp: "추론 요청 전에 /api/inference/load를 호출해 선택한 모델을 로드합니다.", showModelIdentifiers: "모델 identifier 표시", showModelIdentifiersHelp: "모델 목록에서 모델 이름 아래에 서빙 identifier를 표시합니다.", renderStrikethrough: "취소선 렌더링", renderStrikethroughHelp: "물결표 한 개 또는 두 개로 감싼 텍스트를 취소선으로 표시합니다. 끄면 물결표를 그대로 표시합니다.", appVersion: "버전", saved: "저장했습니다.", detectSaved: "개 모델과 기능을 감지했습니다. 저장을 눌러 적용하세요.", detectFirst: "먼저 서버 모델을 감지해 주세요.", useAsDefault: "기본으로 사용", defaultModelActive: "기본 모델", defaultReasoningActive: "기본 추론 강도", modelSettingsTransfer: "모델 및 추론 강도 설정", modelSettingsTransferDesc: "2칸 들여쓰기 JSON으로 내보내거나 호환 파일을 가져와 즉시 적용합니다.", exportModelSettings: "JSON 내보내기", importModelSettings: "JSON 가져오기", importedModelSettings: "모델 설정을 가져와 적용했습니다.", invalidModelSettings: "올바른 NeuralNetUI 모델 설정 파일이 아닙니다.",
    attachImages: "파일 업로드", loadFromStorage: "파일 불러오기", uploadingImages: "파일 준비 및 업로드 중…", removeImage: "첨부 제거", loadEarlier: "이전 메시지 불러오기",
    imagesAttached: "개 파일 첨부", imageChat: "파일 대화", imageUploadFailed: "파일 업로드에 실패했습니다.", maxImages: "설정된 첨부 개수 제한에 도달했습니다.",
    thinking: "생각 중…", compactingNow: "컨텍스트 압축 중…", detailsDropped: "도구 세부 내용과 추론을 버림", turnsRolled: "오래된 턴을 컨텍스트에서 뺌", compactionThought: "압축 모델의 사고", compactionSummary: "맥락으로 유지되는 요약", editResponse: "응답 편집", saveEdit: "저장", thoughtFor: "동안 생각함", useWrapping: "줄 바꿈 사용", wrapToolLines: "도구 기록 줄 바꿈", wrapToolLinesHelp: "모든 도구 호출과 결과의 긴 줄을 가로로 스크롤하지 않고 다음 줄로 넘깁니다. 기록마다 좌측 상단의 스위치로 따로 바꿀 수 있습니다.", wrapLines: "줄 바꿈", copied: "복사됨",
    addMenu: "추가", tools: "도구", skills: "스킬", noSkills: "사용할 수 있는 스킬이 없습니다.", internetGroup: "인터넷", awarenessGroup: "주변 인식", agentGroup: "에이전트", interactionGroup: "상호 작용", internetSearch: "인터넷 검색", internetSearchDesc: "모델이 DuckDuckGo를 검색하도록 허용", pageVisit: "페이지 방문", pageVisitDesc: "모델이 공개 웹 페이지를 읽도록 허용", storageAccess: "저장소 접근", storageAccessDesc: "모델의 개인 저장소 접근 권한", storageRead:"읽기", storageReadDesc:"파일 검색 및 불러오기", storageWrite:"쓰기", storageWriteDesc:"텍스트 파일 생성 및 URL 파일 저장", storageWriteLimit:"세션당 파일", currentTime: "현재 시간", currentTimeDesc: "현지 시간과 시간대를 모델에 제공", locationTool: "현재 위치", locationToolDesc: "브라우저 위치와 상세 역지오코딩 사용", multipleChoice: "다중 선택", multipleChoiceDesc: "모델이 설정된 개수만큼 선택형 질문을 요청", artifact: "아티팩트", artifactDesc: "HTML·CSV·JSON·XML·Markdown을 전용 뷰어로 렌더링", usingTool: "도구 사용 중…", toolCall: "도구 호출", toolResult: "도구 결과", submitChoices: "답변 제출", otherChoice: "또는 직접 답변…", choiceNext: "다음", choiceBack: "이전 질문", choiceProgress: "질문", choiceWaiting: "위 요청에 응답하면 모델이 계속 작업합니다", locationPermission: "브라우저 위치 권한을 기다리는 중…", codeRunning: "이 브라우저의 샌드박스에서 실행하는 중…", mcpApprovalTitle:"MCP 도구 승인", approve: "허용", reject: "거부", repetitionTitle: "반복 출력 감지", repetitionMessage: "모델이 {segment}에서 같은 {kind} {count}번 연속으로 출력하고 있습니다.", repetitionInReasoning: "추론", repetitionInResponse: "응답", repetitionInTool: "도구 호출", repetitionWord: "단어를", repetitionSentence: "문장을", repetitionParagraph: "문단을", repetitionGroup: "문단 묶음을", repetitionToolCall: "도구 호출을", repetitionToolCalls: "도구 호출 묶음을", repetitionSample: "반복된 내용", repetitionStop: "정지하기", repetitionRetry: "다시 시도하기", repetitionIgnore: "무시하기",
    account: "계정", users: "사용자", signOut: "로그아웃", changePassword: "비밀번호 변경", currentPassword: "현재 비밀번호", newPassword: "새 비밀번호", passwordChanged: "비밀번호를 변경했습니다. 다시 로그인해 주세요.",
    toolsSettings: "하네스 설정", toolsSettingsTitle: "도구 및 파일 제한", toolsSettingsDesc: "도구 반복, 인터랙티브 도구, 다운로드, PDF 처리 및 임시 업로드 정리 기준을 설정합니다.", maxToolRounds: "최대 도구 호출 라운드", maxMultipleChoiceQuestions: "다중 선택 호출당 질문 수", maxAttachments: "메시지당 첨부 개수", textDownloadLimit: "텍스트 다운로드 제한 (MB)", textCharacterLimit: "모델에 전달할 텍스트 글자 수", imageDownloadLimit: "이미지 URL 제한 (MB)", imageUploadLimit: "이미지 업로드 제한 (MB)", pdfSizeLimit: "PDF 제한 (MB)", pdfPageLimit: "처리할 PDF 페이지 수", pdfTextLimit: "모델에 전달할 PDF 글자 수", pdfVisionPages: "스캔 PDF 비전 페이지 수", pdfTimeout: "PDF 처리 제한 시간 (초)", temporaryFileTtl: "임시 파일 정리 시간 (분)", orphanTtl: "미첨부 업로드 보관 시간", toolLoopGroup: "도구 반복", interactiveToolGroup: "인터랙티브 도구", attachmentGroup: "첨부 및 다운로드", pdfGroup: "PDF 처리", cleanupGroup: "임시 파일 정리", toolsSafetyHelp: "도구 및 파일 제한 값은 저장 시 서버의 안전 범위 안에서 검증됩니다.",
    userManagement: "사용자 관리", userManagementDesc: "관리자는 계정을 만들고, 다른 사용자의 표시 이름과 권한을 변경하거나 계정을 삭제할 수 있습니다.", username: "사용자 이름", password: "비밀번호", role: "역할", standardUser: "일반 사용자", administrator: "관리자", addUser: "사용자 추가", saveDisplayName: "사용자 변경 저장", deleteUser: "사용자 삭제", confirmDeleteUser: "이 사용자와 모든 데이터를 영구적으로 삭제할까요?", userDeleted: "사용자를 삭제했습니다.", publicModel: "커스텀 모델 공개", publicModelDesc: "모든 사용자가 이 커스텀 모델을 사용할 수 있습니다.",
    contextWindow: "컨텍스트 윈도우", contextWindowHelp: "모델별 대체 한도를 설정합니다. API도 한도를 반환하면 둘 중 작은 값을 사용합니다.", aliasContextWindowHelp: "비워 두면 기반 모델 값을 상속합니다. 값을 입력하면 서버 한도 안에서 기반 모델 설정을 오버라이드합니다.", inheritedContextWindow: "기반 모델에서 상속", apiContextWindow: "API 감지 컨텍스트", effectiveContextWindow: "적용 최대값", contextUsed: "컨텍스트 토큰 사용", contextUnavailable: "설정에서 이 모델의 컨텍스트 윈도우를 지정해 주세요.",
    visionSettings: "이미지 입력", visionSettingsDesc: "이 모델에 전달되는 이미지 사본의 해상도만 제한합니다. 저장된 원본은 변경하지 않습니다.", visionUseOriginal: "이미지 해상도 제한", visionUseOriginalDesc: "켜면 추론 전에 이미지를 비율에 맞춰 축소하고, 끄면 원본을 사용합니다.", visionMaxResolution: "긴 변 최대 해상도 (px)", visionMaxResolutionHelp: "추론 전에 비율을 유지한 채 이 긴 변 한도까지 축소합니다.",
    loginAccentTitle: "로그인 화면 액센트 색상", loginAccentHelp: "로그인 화면에 모두에게 같이 적용되는 색상입니다. 계정별 액센트 색상은 로그인 후에 적용됩니다.",
    servedReasoningLocked: "서빙 모델의 추론 템플릿은 관리자만 변경할 수 있습니다. 직접 관리하려면 커스텀 모델을 추가하세요.",
    accentTitle: "액센트 색상", accentHelp: "버튼, 스위치, 선택 상태에 이 색을 사용합니다. 텍스트와 입력 필드는 흰색과 회색을 유지합니다.", accentBlue: "블루", accentViolet: "바이올렛", accentTeal: "틸", accentAmber: "앰버", accentRose: "로즈", accentGraphite: "그라파이트", accentCustom: "커스텀", accentHex: "HEX 값",
    streamRevealTitle: "응답 표시 방식", streamRevealHelp: "새로 들어오는 각 토큰을 즉시 표시하거나 개별적으로 페이드 인합니다.", streamInstant: "기본", streamInstantDesc: "모든 토큰을 0ms 고정으로 즉시 표시합니다.", streamFade: "부드러운 페이드", streamFadeDesc: "기존 내용은 그대로 두고 새 토큰만 각각 부드럽게 나타납니다.", streamFadeDuration: "토큰별 페이드 시간", streamFadeDurationHelp: "값이 클수록 새 토큰이 더 천천히 선명해집니다.",
    hideActivity: "도구 / 사고 기록 숨기기", showActivity: "도구 / 사고 기록 표시", scrollToBottom: "자동 스크롤 다시 시작",
    temporaryChat: "임시 채팅", saveChat: "이 채팅 저장", savingChat: "저장 중…", chatSaved: "채팅 기록에 저장했습니다.", chatSaveFailed: "채팅을 저장하지 못했습니다.",
    returnToRegularChat: "일반 채팅으로 돌아가기", temporaryGreeting: "안녕하세요, 여행자", temporaryChatHint: "채팅이 저장되지 않습니다",
    reasoningNotesTitle: "추론 강도 설명", reasoningNotesHelp: "채팅의 추론 선택 창에서 각 항목 아래에 짧은 설명을 표시하고, 문구를 직접 바꿉니다.", reasoningNotesReset: "비워 두면 기본 문구를 사용합니다.",
   
    outputTokens: "출력 토큰", reasoningTokens: "reasoning", tokensPerSecond: "토큰/초", timeToFirstToken: "첫 토큰 도착 시간", promptProcessingTime: "프롬프트 처리", reasoningTime: "생각", toolTime: "도구 사용", totalResponseTime: "최종 응답까지", lmfShowAllWindows: "모든 구간을 바로 보기", lmfShowAllWindowsHelp: "플랜 사용량 창의 LMF 라우팅 대상마다 한도에 가장 가까운 구간만 보이는 대신, 펼치지 않아도 모든 구간을 보여 줍니다.", chatBackgroundGlow: "채팅에 배경 색 표시", chatBackgroundGlowHelp: "새 채팅 화면의 액센트 글로우를 채팅 중에도 화면 아래쪽에 어둡게 깔아 둡니다.", thinkingTimingTitle: "생각 시간 표시", thinkingTimingHelp: "모델이 생각한 시간 옆에 프롬프트 처리 시간을 어떻게 보여 줄지 정합니다.", thinkingIncludesPrompt: "생각 시간에 프롬프트 처리 시간 합산해서 보이기", thinkingIncludesPromptDesc: "다음 프롬프트를 처리하는 동안 위의 생각 시간도 함께 늘어나고, 끝난 뒤에도 프롬프트 처리 시간을 더한 값으로 표시합니다.", thinkingShowsPrompt: "프롬프트 처리 시간 같이 보이기", thinkingShowsPromptDesc: "“12초 동안 생각함 (3초 동안 프롬프트 처리함)”처럼 함께 표시하며, 프롬프트를 처리하는 동안 괄호 안의 시간이 늘어납니다.",
  },
} as const;
type CopySet = typeof translations.en | typeof translations.ko;
const copyFor = (locale: Locale): CopySet => translations[locale];

function attachmentAllowedForModel(model:ModelConfig|undefined,attachment:Pick<StoredAttachment,"mimeType">){
  if(!model)return false;
  if(attachment.mimeType.startsWith("image/"))return model.imageInput!==false&&(!model.imageGeneration||["image/png","image/jpeg","image/webp"].includes(attachment.mimeType));
  if(attachment.mimeType==="application/pdf"||isTextAttachmentType(attachment.mimeType))return model.imageGeneration!==true;
  return false;
}

/**
 * One line of secondary text that, when wider than its row, flows right-to-left without end: a second copy follows
 * the first after a gap of about eight spaces, so the loop never jumps back. Short text sits still; reduced motion
 * wraps it instead.
 */
function MarqueeText({ text }: { text: string }) {
  const outerRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const [loop, setLoop] = useState<{ gap: number; distance: number } | null>(null);
  useLayoutEffect(() => {
    const outer = outerRef.current, inner = innerRef.current;
    if (!outer || !inner) return;
    const measure = () => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setLoop(null); return; }
      const style = getComputedStyle(inner);
      const textWidth = inner.offsetWidth - (parseFloat(style.paddingRight) || 0);
      if (textWidth <= outer.clientWidth + 1) { setLoop(null); return; }
      const gap = Math.round((parseFloat(getComputedStyle(outer).fontSize) || 11) * 2.5);
      const distance = Math.ceil(textWidth) + gap;
      setLoop(current => current?.gap === gap && current.distance === distance ? current : { gap, distance });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(outer);
    return () => observer?.disconnect();
  }, [text]);
  const trackStyle = loop ? { "--marquee-distance": `-${loop.distance}px`, "--marquee-duration": `${(loop.distance / 32).toFixed(2)}s` } as CSSProperties : undefined;
  const copyStyle = loop ? { paddingRight: loop.gap } : undefined;
  return <em ref={outerRef} className={`marquee-text ${loop ? "overflowing" : ""}`} title={loop ? text : undefined}>
    <span className="marquee-track" style={trackStyle}><span ref={innerRef} style={copyStyle}>{text}</span>{loop && <span style={copyStyle} aria-hidden="true">{text}</span>}</span>
  </em>;
}

function ModelImageBadge({model,c}:{model:ModelConfig;c:CopySet}){
  if(model.imageGeneration!==true)return null;
  const input=model.imageInput!==false,label=input?c.imageGenerationBadge:c.imageGenerationNoInputBadge;
  return <b className={`model-image-badge ${input?"":"no-input"}`} title={label} aria-label={label}>{input?<ImageIcon size={12}/>:<ImageOff size={12}/>}</b>;
}

function formatCompactionDuration(totalSeconds: number, locale: Locale) {
  const total = Math.max(1, Math.round(totalSeconds)); const minutes = Math.floor(total / 60); const seconds = total % 60;
  if (locale === "ko") return `${minutes ? `${minutes}분 ` : ""}${seconds}초 동안 컨텍스트 압축함`;
  return `Compacted context for ${minutes ? `${minutes} min ` : ""}${seconds} sec`;
}

type TokenUsage = { inputTokens?: number; outputTokens?: number; reasoningTokens?: number; totalTokens?: number };

function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
}

function readTokenUsage(payload: Record<string, unknown>): TokenUsage | undefined {
  const usage = payload.usage;
  if (!usage || typeof usage !== "object") return undefined;
  const record = usage as Record<string, unknown>;
  const completionDetails = record.completion_tokens_details && typeof record.completion_tokens_details === "object" ? record.completion_tokens_details as Record<string, unknown> : undefined;
  const outputDetails = record.output_tokens_details && typeof record.output_tokens_details === "object" ? record.output_tokens_details as Record<string, unknown> : undefined;
  return {
    inputTokens: tokenCount(record.prompt_tokens ?? record.input_tokens),
    outputTokens: tokenCount(record.completion_tokens ?? record.output_tokens),
    reasoningTokens: tokenCount(completionDetails?.reasoning_tokens ?? outputDetails?.reasoning_tokens),
    totalTokens: tokenCount(record.total_tokens),
  };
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

function formatTokens(value: number, locale: Locale) {
  return new Intl.NumberFormat(locale === "ko" ? "ko-KR" : "en-US").format(value);
}

function formatLatency(seconds: number) {
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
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
    const deviceId = (() => { try { const saved = localStorage.getItem("neural-device-id"); if (saved) return saved; const created = uid("device"); localStorage.setItem("neural-device-id", created); return created; } catch { return "browser"; } })();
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
              if (next.serverTime) serverClockOffset = Date.now() - next.serverTime;
              setPendingWait(next.waitPhase ? { messageId: next.message.id, phase: next.waitPhase, progress: next.waitProgress, startedAt: next.waitPhaseStartedAt === undefined ? undefined : next.waitPhaseStartedAt + serverClockOffset } : null);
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
    setManualCompaction({ key, live: true, step: { kind: "compaction", startedAt: Date.now() - serverClockOffset } });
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

function AuthScreen({ setup, signup, sso, result, back, onAuthenticated }: { setup: boolean; signup: SignupMode; sso: boolean; result: string; back?: string; onAuthenticated: () => Promise<void> }) {
  const [username, setUsername] = useState(""); const [displayName, setDisplayName] = useState(""); const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  // Making an account of one's own, when the workspace allows it (Settings > Policies).
  const [joining, setJoining] = useState(false);
  useEffect(() => { if (result) (isGoodSsoResult(result) ? setNotice : setError)(ssoMessage(result, true)); }, [result]);
  const creating = setup || joining;
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(setup ? "/api/auth/setup" : joining ? "/api/auth/signup" : "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, displayName: displayName || username, password }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || "로그인하지 못했습니다.");
      if (joining && body.status === "requested") { setJoining(false); setPassword(""); setNotice("가입을 신청했습니다. 관리자가 허용하면 로그인할 수 있습니다."); return; }
      await onAuthenticated();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "요청에 실패했습니다."); }
    finally { setBusy(false); }
  }
  return <main className="auth-shell"><section className="auth-card"><div className="auth-mark"><ShieldCheck size={25} /></div><span>NEURAL CHAT</span><h1>{setup ? "최고 관리자 계정 만들기" : joining ? (signup === "request" ? "가입 신청" : "계정 만들기") : "로그인"}</h1><p>{setup ? "처음 생성한 계정은 최고 관리자가 되며 기존 대화와 업로드를 인계받습니다." : joining ? (signup === "request" ? "신청하면 관리자가 확인한 뒤 로그인할 수 있습니다." : "만들면 바로 사용할 수 있습니다.") : "계속하려면 계정에 로그인하세요."}</p><form key={joining ? "join" : "login"} onSubmit={submit}>{creating && <label><span>표시 이름</span><input autoFocus value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" /></label>}<label><span>사용자 이름</span><input autoFocus={!creating} value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></label><label><span>비밀번호</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={creating ? "new-password" : "current-password"} minLength={8} required /></label>{error && <div className="auth-error" role="alert">{error}</div>}{notice && <div className="auth-notice" role="status">{notice}</div>}<button disabled={busy}>{busy && <LoaderCircle className="spin" size={16} />}{setup ? "계정 생성" : joining ? (signup === "request" ? "가입 신청" : "계정 만들기") : "로그인"}</button></form>{!setup && !joining && sso && <><div className="auth-or"><span>또는</span></div><SsoButton start={{ kind: "login", back: back || window.location.pathname + window.location.search }} label="SSO로 로그인" ko className="auth-sso" onDone={() => void onAuthenticated()} onError={setError} /></>}{!setup && signup !== "blocked" && <button type="button" className="auth-switch" onClick={() => { setJoining(value => !value); setError(""); setNotice(""); }}>{joining ? "이미 계정이 있어요" : signup === "request" ? "계정이 없으신가요? 가입 신청" : "계정이 없으신가요? 계정 만들기"}</button>}</section></main>;
}

function ContextWindowIndicator({ c, locale, model, models, usage, includeReasoning, harnessSettings, cache, onOpen }: { c: CopySet; locale: Locale; model?: ModelConfig; models: ModelConfig[]; usage: ContextUsage; includeReasoning: boolean; harnessSettings?: HarnessSettings; cache?: { expiresAt: number; totalSeconds?: number; label: string }; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  // The cache countdown is shown in whole minutes and re-rendered every few seconds while the popover is open.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { if (!open || !cache) return; setClock(Date.now()); const timer = window.setInterval(() => setClock(Date.now()), 5_000); return () => window.clearInterval(timer); }, [open, cache]);
  const cacheLeftMs = cache ? Math.max(0, cache.expiresAt - clock) : 0;
  const cacheMinutes = Math.ceil(cacheLeftMs / 60_000);
  const maximum = contextUsageDisplayLimitTokens(model, models, harnessSettings);
  const percentage = maximum ? usage.total / maximum * 100 : 0;
  const percentageLabel = percentage > 0 && percentage < .1 ? "<0.1%" : `${percentage.toFixed(1)}%`;
  const estimateLabel = usage.calibration ? (locale === "ko" ? "컨텍스트 사용량" : "Context usage") : (locale === "ko" ? "컨텍스트 사용량 추정" : "Estimated context usage");
  const detail = maximum ? `${estimateLabel}: ${formatTokens(usage.total, locale)} / ${formatTokens(maximum, locale)} · ${percentageLabel}` : `${estimateLabel}: ${formatTokens(usage.total, locale)} · ${c.contextUnavailable}`;
  return <div className={`context-indicator ${open ? "open" : ""}`}>
    <button type="button" className="context-trigger" aria-label={detail} aria-expanded={open} onClick={() => { if (!open) onOpen?.(); setOpen(!open); }} onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }} onBlur={() => setOpen(false)}>
      <span className="context-donut" style={{ "--context-fill": `${Math.min(100, percentage) * 3.6}deg` } as React.CSSProperties} />
    </button>
    <span className="context-tooltip" role="tooltip">
      <strong>{formatTokens(usage.total, locale)}{maximum ? ` / ${formatTokens(maximum, locale)}` : ""}</strong>
      <small>{maximum ? `${percentageLabel} · ${estimateLabel}` : c.contextUnavailable}</small>
      {open && <span className="context-breakdown">{([
        [locale === "ko" ? "입력" : "Input", usage.input],
        [locale === "ko" ? "응답" : "Response", usage.response],
        [locale === "ko" ? "추론" : "Reasoning", usage.reasoning],
        [locale === "ko" ? "도구" : "Tools", usage.tools],
        ...(usage.definitions ? [[locale === "ko" ? "도구 정의" : "Tool definitions", usage.definitions] as const] : []),
        ...(usage.summary ? [[locale === "ko" ? "압축 요약" : "Compacted", usage.summary] as const] : []),
      ] as const).map(([label, value]) => <span key={label}><span>{label}</span><b>{formatTokens(value, locale)}</b></span>)}<small>{locale === "ko" ? `${usage.calibration ? "마지막 응답의 실제 토큰 수로 보정한 값" : "대화·작성 중 입력 기준 추정치"} · 추론 ${includeReasoning ? "포함" : "제외"}. ${usage.summary ? "압축된 요약이 이전 대화를 대신하고 있습니다." : "실제 전송 시 컨텍스트 정리가 적용될 수 있습니다."}` : `${usage.calibration ? "Calibrated with the last reply's real token count" : "History and draft estimate"} · reasoning ${includeReasoning ? "included" : "excluded"}. ${usage.summary ? "A compacted summary now stands in for the earlier turns." : "Context handling may reduce the actual request."}`}</small></span>}
      {open && cache && <span className="context-cache" aria-live="polite"><span><span>{locale === "ko" ? "캐시 유지 시간" : "Prompt cache"}</span><b>{cacheLeftMs <= 0 ? (locale === "ko" ? "만료됨" : "Expired") : cacheMinutes <= 1 && cacheLeftMs < 60_000 ? (locale === "ko" ? "1분 미만" : "Under 1 min") : (locale === "ko" ? `${cacheMinutes}분 남음` : `${cacheMinutes} min left`)}</b></span><small>{cacheLeftMs <= 0 ? (locale === "ko" ? `${cache.label}의 캐시가 만료되었습니다. 다음 요청은 캐시 없이 처리되거나 다른 공급자로 갈 수 있습니다.` : `The cache on ${cache.label} has expired. The next request may run without it or go to another provider.`) : (locale === "ko" ? `${cache.label} · 캐시 TTL ${cache.totalSeconds ? Math.round(cache.totalSeconds / 60) + "분" : "알 수 없음"} · 요청마다 처음부터 다시 셉니다` : `${cache.label} · cache TTL ${cache.totalSeconds ? Math.round(cache.totalSeconds / 60) + " min" : "unknown"} · restarts with each request`)}</small></span>}
    </span>
  </div>;
}

/** Inline padding plus the gaps between the composer's three cells. */
const INLINE_COMPOSER_CHROME = 26;
/** The lists that open beside the composer's + menu. */
type MenuFlyout = "personal" | "tools" | "skills";

function Composer(props: { hideTools?: boolean; lmfCache?: { expiresAt: number; totalSeconds?: number; label: string }; onContextOpen?: () => void; c: CopySet; organizationNotice?: boolean; appearance: AppearancePreferences; draft: string; setDraft: (value: string) => void; sendMessage: (event?: FormEvent) => Promise<void>; keyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void; repetition?: RepetitionFinding; onRepetitionStop: () => void; onRepetitionRetry: () => void; onRepetitionIgnore: () => void; isGenerating: boolean; queuedPrompts: QueuedPrompt[]; onRemoveQueuedPrompt: (id: string) => void; selectedModel?: ModelConfig; models: ModelConfig[]; selectedPreset?: ReasoningPreset; contextBreakdown: ContextUsage; harnessSettings?: HarnessSettings; presetOpen: boolean; setPresetOpen: (value: boolean) => void; setPreset: (id: string) => void; defaultReasoningPresetId?: string; setDefaultReasoning: () => void; rememberReasoning: boolean; onEditSystemPrompt?: () => void; roleTurns?: boolean; onToggleRoleTurns?: () => void; error: string; clearError: () => void; notice?: string; clearNotice?: () => void; attachments: StoredAttachment[]; maxAttachments: number; uploadingImages: boolean; onFiles: (files: File[]) => void; onOpenStorage: () => void; onRemoveAttachment: (attachment: StoredAttachment) => void; pendingChoice?: ToolEvent; pendingApproval?: ToolEvent; onChoiceSubmit: (id: string, value: unknown) => Promise<boolean>; sendHeld: boolean; switchNotice: string }) {
  const { c, appearance, draft, setDraft, sendMessage, keyDown, repetition, onRepetitionStop, onRepetitionRetry, onRepetitionIgnore, isGenerating, queuedPrompts, onRemoveQueuedPrompt, selectedModel, models, selectedPreset, contextBreakdown, harnessSettings, presetOpen, setPresetOpen, setPreset, defaultReasoningPresetId, setDefaultReasoning, rememberReasoning, onEditSystemPrompt, roleTurns, onToggleRoleTurns, error, clearError, notice, clearNotice, attachments, maxAttachments, uploadingImages, onFiles, onOpenStorage, onRemoveAttachment, pendingChoice, pendingApproval, onChoiceSubmit, sendHeld, switchNotice } = props;
  const toolMenu = useContext(ToolMenuContext);
  const fileRef = useRef<HTMLInputElement>(null);
  const addMenuRef = useRef<HTMLDivElement>(null);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  useEffect(() => {
    if (!addMenuOpen) return;
    const closeOnOutsidePress = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !addMenuRef.current?.contains(event.target)) setAddMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [addMenuOpen]);
  const hasDraftMessage = Boolean(draft.trim() || attachments.length);
  // Slash commands: suggestions as soon as the draft starts with "/", narrowing as it is typed. A draft that is
  // exactly a command shows in the command color; anything more is an ordinary message.
  const isCommand = !attachments.length && parseCompactCommand(draft) !== undefined;
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [dismissedSuggestionsFor, setDismissedSuggestionsFor] = useState<string>();
  const suggestions = attachments.length || pendingChoice || pendingApproval || dismissedSuggestionsFor === draft ? [] : slashSuggestions(draft);
  useEffect(() => { setSuggestionIndex(0); }, [suggestions.length, draft.length === 0]);
  const acceptSuggestion = (command: string) => { setDraft(command); setDismissedSuggestionsFor(undefined); window.requestAnimationFrame(() => { const field = textRef.current; if (field) { field.focus(); field.setSelectionRange(command.length, command.length); } }); };
  const composerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (suggestions.length && !event.nativeEvent.isComposing) {
      const exact = suggestions.some(item => item.command === draft.trim().replace(/\s+/g, " ").toLowerCase());
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setSuggestionIndex(index => (index + (event.key === "ArrowDown" ? 1 : suggestions.length - 1)) % suggestions.length); return; }
      if (event.key === "Tab" && !event.shiftKey) { event.preventDefault(); acceptSuggestion(suggestions[suggestionIndex]?.command || suggestions[0].command); return; }
      if (event.key === "Escape") { event.preventDefault(); setDismissedSuggestionsFor(draft); return; }
      // Enter completes a partial command; on an exact command it sends (runs) as usual.
      if (event.key === "Enter" && !event.shiftKey && !exact) { event.preventDefault(); acceptSuggestion(suggestions[suggestionIndex]?.command || suggestions[0].command); return; }
    }
    keyDown(event);
  };
  const pendingInput = pendingChoice || pendingApproval;
  const showStop = isGenerating && (!hasDraftMessage || Boolean(pendingInput));
  const attachmentControlsDisabled = selectedModel?.imageGeneration === true && selectedModel.imageInput === false;
  const formRef = useRef<HTMLFormElement>(null);
  const leadRef = useRef<HTMLDivElement>(null);
  const trailRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const switchNoticeRef = useRef<HTMLParagraphElement>(null);
  const presetTriggerRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [shellWidth, setShellWidth] = useState(0);
  // On narrow screens the notice is placed against the whole trail, so its pointer is moved under the reasoning button.
  useLayoutEffect(() => {
    const notice = switchNoticeRef.current; const trigger = presetTriggerRef.current;
    if (!notice || !trigger) return;
    const box = notice.getBoundingClientRect(); const target = trigger.getBoundingClientRect();
    notice.style.setProperty("--switch-arrow-right", `${Math.max(12, Math.round(box.right - (target.left + target.right) / 2 - 5))}px`);
  }, [switchNotice, selectedPreset?.name, shellWidth]);
  const locale: Locale = c === translations.ko ? "ko" : "en";
  const { mounted: addMenuMounted, closing: addMenuClosing } = usePopoverPresence(addMenuOpen);
  const { mounted: presetMounted, closing: presetClosing } = usePopoverPresence(presetOpen);
  // Skills are listed apart from tools: each has its own flyout beside the menu (hover on a mouse, tap on touch).
  const menuTools = useMemo(() => toolMenu.providers.filter(manifest => !isSkillProvider(manifest)), [toolMenu.providers]);
  const menuSkills = useMemo(() => toolMenu.providers.filter(isSkillProvider).sort((left, right) => left.order - right.order), [toolMenu.providers]);
  const activeToolCount = enabledProviderCount(toolMenu.state, menuTools);
  const activeSkillCount = enabledProviderCount(toolMenu.state, menuSkills);
  const [menuFlyout, setMenuFlyout] = useState<MenuFlyout | null>(null);
  // A submenu that closes on its own plays its exit before it goes.
  const flyout = usePresence(menuFlyout, 150);
  const shownFlyout = flyout.value;
  const personalLabel = locale === "ko" ? "개인화" : "Personalization", flyoutTitle = shownFlyout === "personal" ? personalLabel : shownFlyout === "tools" ? c.tools : c.skills;
  useEffect(() => { if (!addMenuOpen) setMenuFlyout(null); }, [addMenuOpen]);
  const hoverFlyout = (event: React.PointerEvent, value: MenuFlyout | null) => { if (event.pointerType === "mouse") setMenuFlyout(value); };
  const[toolGroups,setToolGroups]=useState<Record<string,boolean>>({internet:true,awareness:true,agent:true,interaction:true,workspace:true,mcp:true});
  const toggleToolGroup=(key:string)=>setToolGroups(current=>({...current,[key]:!current[key]}));
  useEffect(() => {
    const measureShell = () => setShellWidth(formRef.current?.clientWidth || 0);
    measureShell();
    window.addEventListener("resize", measureShell);
    return () => window.removeEventListener("resize", measureShell);
  }, []);
  // The composer holds its pill shape only while everything still fits on one row: nothing may
  // take a row of its own, and the leftover space has to stay wide enough to type in. Both the
  // control widths and the chrome allowance are layout-independent, so the comparison cannot
  // oscillate between the two states.
  const stackedRows = queuedPrompts.length > 0 || attachments.length > 0 || uploadingImages;
  useLayoutEffect(() => {
    const shell = formRef.current; const measure = measureRef.current;
    if (!shell || !measure) return;
    const controls = (leadRef.current?.offsetWidth || 0) + (trailRef.current?.offsetWidth || 0);
    const available = shell.clientWidth - controls - INLINE_COMPOSER_CHROME;
    setExpanded(current => nextComposerExpanded(current, stackedRows, draft, available, measure.scrollWidth));
  }, [draft, shellWidth, stackedRows, activeToolCount + activeSkillCount]);
  useLayoutEffect(() => {
    const element = textRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(190, Math.max(30, element.scrollHeight))}px`;
  }, [draft, expanded, shellWidth]);
  const shownError = usePresence(error || null, 180);
  const shownNotice = usePresence(notice || null, 180);
  return <div className="composer-wrap">
    {shownError.value && <div className={`error-toast ${shownError.closing ? "closing" : ""}`}><span>{shownError.value}</span><button aria-label={c.cancel} onClick={clearError}><X size={15} /></button></div>}
    {shownNotice.value && !shownError.value && <div className={`error-toast info-toast ${shownNotice.closing ? "closing" : ""}`} role="status"><span>{shownNotice.value}</span><button aria-label={c.cancel} onClick={clearNotice}><X size={15} /></button></div>}
    {repetition && <RepetitionAlertCard key={repetition.id} c={c} finding={repetition} onStop={onRepetitionStop} onRetry={onRepetitionRetry} onIgnore={onRepetitionIgnore} />}
    {pendingChoice && <MultipleChoiceComposer key={pendingChoice.id} c={c} event={pendingChoice} onSubmit={(value) => onChoiceSubmit(pendingChoice.id, value)} />}
    {pendingApproval && (pendingApprovalKind(pendingApproval)==="mcp"?<McpApprovalComposer key={pendingApproval.id} c={c} event={pendingApproval} onSubmit={(value)=>onChoiceSubmit(pendingApproval.id,value)}/>:pendingApprovalKind(pendingApproval)==="elicitation"?<McpElicitationComposer key={pendingApproval.id} ko={c===translations.ko} event={pendingApproval} onSubmit={(value)=>onChoiceSubmit(pendingApproval.id,value)}/>:null)}
    <form ref={formRef} className={`composer ${expanded ? "expanded" : ""}`} onSubmit={sendMessage}>
      <input ref={fileRef} className="visually-hidden" type="file" accept={`image/jpeg,image/png,image/gif,image/webp,image/avif,application/pdf,${TEXT_ATTACHMENT_ACCEPT}`} multiple onChange={(event) => { onFiles(Array.from(event.target.files || [])); event.target.value = ""; }} />
      {queuedPrompts.length > 0 && <div className="queued-prompts"><p><span>{c.queuedMessages}</span><b>{queuedPrompts.length}</b></p>{queuedPrompts.map((prompt, index) => <div key={prompt.id}><b>{index + 1}</b><span><strong>{prompt.content || c.imageChat}</strong>{prompt.attachments.length > 0 && <small>{prompt.attachments.length} {c.imagesAttached}</small>}</span><button type="button" title={c.removeQueuedMessage} aria-label={c.removeQueuedMessage} onClick={event => animateOut(event.currentTarget.parentElement, () => onRemoveQueuedPrompt(prompt.id))}><X size={13} /></button></div>)}</div>}
      {attachments.length > 0 && <div className="draft-attachments">{attachments.map((attachment) => <div className={`draft-image ${attachment.mimeType.startsWith("image/") ? "" : "pdf"}`} key={attachment.id}>{attachment.thumbnailUrl ? <img src={attachment.thumbnailUrl} alt={attachment.name} loading="lazy" decoding="async" /> : <span><FileText size={23} /><small>{attachment.name}</small></span>}<button type="button" title={c.removeImage} onClick={event => animateOut(event.currentTarget.parentElement, () => onRemoveAttachment(attachment))}><X size={13} /></button></div>)}</div>}
      {uploadingImages && <div className="uploading-images"><LoaderCircle size={14} />{c.uploadingImages}</div>}
      <div className="composer-lead" ref={leadRef}>
        <div className="add-menu-wrap" ref={addMenuRef}>
          <button type="button" className={`icon-button ${addMenuOpen ? "active" : ""}`} title={c.addMenu} onClick={() => setAddMenuOpen((value) => !value)}><Plus size={20} /></button>
          {addMenuMounted && <div className={`popover add-menu-popover ${addMenuClosing ? "closing" : ""}`}>
            <button type="button" className="add-menu-action" onPointerEnter={event => hoverFlyout(event, null)} onClick={() => { fileRef.current?.click(); setAddMenuOpen(false); }} disabled={attachmentControlsDisabled || uploadingImages || attachments.length >= maxAttachments}><ImagePlus size={17} /><span><strong>{c.attachImages}</strong></span></button>
            <button type="button" className="add-menu-action" onPointerEnter={event => hoverFlyout(event, null)} onClick={() => { onOpenStorage(); setAddMenuOpen(false); }} disabled={attachmentControlsDisabled || attachments.length >= maxAttachments}><HardDrive size={17}/><span><strong>{c.loadFromStorage}</strong></span></button>
            {/* The agent's tools are set in its own settings, not from the chat's menu. */}
            {!props.hideTools && <>
              <hr className="add-menu-divider" />
              <button type="button" className={`add-menu-action add-menu-branch ${menuFlyout === "personal" ? "open" : ""}`} aria-expanded={menuFlyout === "personal"} onPointerEnter={event => hoverFlyout(event, "personal")} onClick={() => setMenuFlyout(current => current === "personal" ? null : "personal")}><UserRoundCog size={17} /><span><strong>{personalLabel}</strong></span><ChevronRight size={15} /></button>
              <button type="button" className={`add-menu-action add-menu-branch ${menuFlyout === "tools" ? "open" : ""}`} aria-expanded={menuFlyout === "tools"} onPointerEnter={event => hoverFlyout(event, "tools")} onClick={() => setMenuFlyout(current => current === "tools" ? null : "tools")}><Wrench size={17} /><span><strong>{c.tools}</strong></span>{activeToolCount > 0 && <em>{activeToolCount}</em>}<ChevronRight size={15} /></button>
              <button type="button" className={`add-menu-action add-menu-branch ${menuFlyout === "skills" ? "open" : ""}`} aria-expanded={menuFlyout === "skills"} onPointerEnter={event => hoverFlyout(event, "skills")} onClick={() => setMenuFlyout(current => current === "skills" ? null : "skills")}><Sparkles size={17} /><span><strong>{c.skills}</strong></span>{activeSkillCount > 0 && <em>{activeSkillCount}</em>}<ChevronRight size={15} /></button>
            </>}
          </div>}
          {addMenuMounted && !props.hideTools && shownFlyout && <div key={shownFlyout} className={`popover add-menu-popover add-menu-flyout ${addMenuClosing || flyout.closing ? "closing" : ""}`} role="group" aria-label={flyoutTitle}>
            <p>{flyoutTitle}</p>
            {/* On a phone the list covers the menu: its title goes back to it. */}
            <button type="button" className="add-menu-back" onClick={() => setMenuFlyout(null)}><ChevronLeft size={16} /><span>{flyoutTitle}</span></button>
            {shownFlyout === "personal" ? <PersonalMenuRows ko={locale === "ko"} /> : shownFlyout === "tools" ? TOOL_SECTION_ORDER.map(section => {
              const providers = menuTools.filter(manifest => manifest.section === section).sort((left, right) => left.order - right.order);
              if (!providers.length) return null;
              return <section key={section} className={`composer-tool-group ${section === "mcp" ? "mcp-tool-group" : ""}`}><button type="button" aria-expanded={toolGroups[section]} onClick={() => toggleToolGroup(section)}><span>{TOOL_SECTION_LABELS[section][locale]}</span><ChevronDown size={14} /></button><Collapse open={Boolean(toolGroups[section])} lazy><div>{providers.map(manifest => <ToolProviderEntry key={manifest.id} manifest={manifest} c={c} locale={locale} />)}</div></Collapse></section>;
            }) : menuSkills.length ? menuSkills.map(manifest => <ToolProviderEntry key={manifest.id} manifest={manifest} c={c} locale={locale} />) : <small className="add-menu-empty">{c.noSkills}</small>}
          </div>}
        </div>
        {attachments.length > 0 && <small className="attachment-count">{attachments.length} {c.imagesAttached}</small>}
        {!props.hideTools && activeToolCount + activeSkillCount > 0 && <small className="enabled-tools" title={`${c.tools} ${activeToolCount} · ${c.skills} ${activeSkillCount}`}><Puzzle size={12} />{activeToolCount + activeSkillCount}</small>}
        {!props.hideTools && toolMenu.state.providers.storage?.folder && <ChatFolderChip ko={locale === "ko"} value={toolMenu.state.providers.storage.folder} onOpen={toolMenu.pickFolder} onClear={() => toolMenu.setFolder(undefined)} />}
      </div>
      <div className="composer-field">
        {suggestions.length > 0 && <div className="slash-suggestions" role="listbox" aria-label={locale === "ko" ? "명령어" : "Commands"}>
          {suggestions.map((item, index) => <button key={item.command} type="button" role="option" aria-selected={index === suggestionIndex} className={index === suggestionIndex ? "active" : ""} onMouseDown={event => event.preventDefault()} onMouseEnter={() => setSuggestionIndex(index)} onClick={() => acceptSuggestion(item.command)}><code>{item.command}</code><small>{item.description[locale]}</small></button>)}
        </div>}
        <span className="composer-measure" ref={measureRef} aria-hidden="true">{draft || " "}</span>
        <textarea ref={textRef} className={isCommand ? "command-text" : ""} aria-label={pendingInput ? c.choiceWaiting : c.messagePlaceholder} enterKeyHint="enter" rows={1} value={draft} onChange={(event) => setDraft(event.target.value)} onKeyDown={composerKeyDown} onPaste={(event) => {
          const images = clipboardImages(event.clipboardData);
          if (!images.length) return;
          event.preventDefault();
          if (!uploadingImages && !pendingInput && selectedModel?.imageInput !== false) onFiles(images);
        }} placeholder={pendingInput ? c.choiceWaiting : c.messagePlaceholder} disabled={Boolean(pendingInput)} />
      </div>
      <div className="composer-trail" ref={trailRef}>
        <ContextWindowIndicator c={c} locale={locale} model={selectedModel} models={models} usage={contextBreakdown} includeReasoning={rememberReasoning} harnessSettings={harnessSettings} cache={props.lmfCache} onOpen={props.onContextOpen} />
        <div className="preset-switcher">
          {switchNotice && <p ref={switchNoticeRef} className="model-switch-notice" role="status">{switchNotice}</p>}
          <button ref={presetTriggerRef} type="button" className="preset-trigger" disabled={!selectedModel} onClick={() => setPresetOpen(!presetOpen)}><Lightbulb size={16} /><span>{selectedPreset?.name || c.default}</span><ChevronDown size={14} className={presetOpen ? "rotate" : ""} /></button>
          {presetMounted && <div className={`popover preset-popover ${presetClosing ? "closing" : ""}`}>
            <p>{c.reasoningPreset}</p>
            {!selectedModel?.reasoningPresets.length && <small className="preset-empty">{c.noReasoningTemplates}</small>}
            {selectedModel?.reasoningPresets.map((preset) => { const note = preset.description?.trim() || (appearance.showReasoningNotes ? reasoningNote(preset.effort, appearance, locale) : ""); return <button type="button" key={preset.id} onClick={() => { setPreset(preset.id); setPresetOpen(false); }}><span className="selection-dot">{preset.id === selectedPreset?.id && <Check size={12} />}</span><span>{preset.name}<small>{note || (preset.kind === "builtin" ? `${c.native} · ${preset.effort || c.default}` : `${c.template}${preset.effort ? ` · ${preset.effort}` : ""}`)}</small></span></button>; })}
            {onEditSystemPrompt && <button type="button" className="system-prompt-action" onClick={onEditSystemPrompt}><FileText size={15} /><span><strong>{c.editSystemPrompt}</strong><small>{c.editSystemPromptDesc}</small></span><ChevronRight size={15} /></button>}
            {onEditSystemPrompt && roleTurns !== undefined && <button type="button" role="switch" aria-checked={roleTurns} className="role-turns-action" onClick={onToggleRoleTurns}><MessagesSquare size={15} /><span><strong>{c.roleTurns}</strong><small>{c.roleTurnsDesc}</small></span><span className={`toggle ${roleTurns ? "on" : ""}`} aria-hidden="true"><i /></span></button>}
            <button type="button" className="default-choice-action" disabled={!selectedPreset || defaultReasoningPresetId === selectedPreset.id} onClick={setDefaultReasoning}><Check size={14} />{defaultReasoningPresetId === selectedPreset?.id ? c.defaultReasoningActive : c.useAsDefault}</button>
          </div>}
        </div>
        <button className={`send-button ${showStop ? "stopping" : ""} ${sendHeld ? "held" : ""}`} type="submit" disabled={!showStop && (uploadingImages || Boolean(pendingInput))} aria-busy={sendHeld || undefined} title={sendHeld ? c.sendHeld : undefined} aria-label={sendHeld ? c.sendHeld : showStop ? c.stop : pendingInput ? c.choiceWaiting : isGenerating ? c.addToQueue : c.send}>{sendHeld ? <LoaderCircle className="spin" size={18} /> : showStop ? <Square size={14} fill="currentColor" /> : <ArrowUp size={20} />}</button>
      </div>
    </form>
    <KeptPromptBanner ko={locale === "ko"} />
    <p className="composer-note">{c.disclaimer}{props.organizationNotice && <><br />{c.organizationNotice}</>}</p>
  </div>;
}

function CodeSnippet({ c, children, fadeDurationMs = 0 }: { c: CopySet; children: ReactNode; fadeDurationMs?: number }) {
  const [wrapping, setWrapping] = useState(false);
  const [copied, setCopied] = useState(false);
  const previousCode = useRef("");
  const codeElement = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null;
  const code = String(codeElement?.props.children ?? children).replace(/\n$/, "");
  const language = codeElement?.props.className?.match(/language-([^\s]+)/)?.[1];
  const fadeFrom = fadeDurationMs > 0 && code.startsWith(previousCode.current) ? previousCode.current.length : code.length;
  useLayoutEffect(() => { previousCode.current = code; }, [code]);

  async function copySnippet() {
    if (await copyTextToClipboard(code)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  return <div className={`code-snippet ${wrapping ? "wrap" : ""}`}>
    <div className="code-snippet-toolbar">
      <span className="code-language">{language || "code"}</span>
      <div className="code-snippet-actions">
        <label><span>{c.useWrapping}</span><button type="button" role="switch" aria-label={c.useWrapping} aria-checked={wrapping} className={`toggle code-wrap-toggle ${wrapping ? "on" : ""}`} onClick={() => setWrapping((value) => !value)}><i /></button></label>
        <button type="button" className="copy-snippet" onClick={() => void copySnippet()} aria-label={c.copy} title={c.copy}>{copied ? <Check size={13} /> : <Copy size={13} />}<span>{copied ? c.copied : c.copy}</span></button>
      </div>
    </div>
    <pre className={fadeFrom < code.length ? "syntax-streaming" : undefined} style={{ "--stream-fade-duration": `${fadeDurationMs}ms` } as CSSProperties}><SyntaxHighlightedCode code={code} language={language} className={codeElement?.props.className} /></pre>
  </div>;
}

const MENU_TOOL_ICONS: Record<ToolIcon, typeof Wrench> = { search: Globe2, link: Link2, braces: Braces, clock: Clock3, alarm: AlarmClock, "map-pin": MapPin, "hard-drive": HardDrive, "list-checks": ListChecks, code: Code2, cable: Cable, wrench: Wrench, globe: Globe2, video: Video, monitor: Monitor, layout: LayoutTemplate, brain: Brain, history: History };

/** A bounded number option. Typing stays free; the value is clamped and saved when the field loses focus or on Enter. */
function OptionNumber({ field, value, locale, onChange }: { field: Extract<ToolOptionField, { kind: "integer" }>; value: number; locale: Locale; onChange: (value: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => { const next = Math.max(field.min, Math.min(field.max, Math.floor(Number(draft)) || field.default)); setDraft(String(next)); if (next !== value) onChange(next); };
  return <label className="tool-option-limit"><input type="number" min={field.min} max={field.max} value={draft} aria-label={field.label[locale]} onChange={event => setDraft(event.target.value)} onBlur={commit} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); commit(); } }} />{field.pairedWith && <small>{field.label[locale]}</small>}</label>;
}

/**
 * One tool provider in the composer menu. Built-in tools and installed MCP connections share this row: a switch for the
 * provider and a fold with its options and functions. MCP functions are listed from the server when first unfolded.
 */
function ToolProviderEntry({ manifest, c, locale }: { manifest: ToolProviderManifest; c: CopySet; locale: Locale }) {
  const { state, setEnabled, setOption, setFunctions, pickFolder, setFolder } = useContext(ToolMenuContext);
  const { enabled, options, functions: selectedNames, folder } = resolveProviderState(state, manifest);
  const connectionId = manifest.origin === "user" && manifest.id.startsWith("mcp:") ? manifest.id.slice(4) : undefined;
  const [open, setOpen] = useState(false), [remote, setRemote] = useState<McpToolInfo[]>(), [loading, setLoading] = useState(false), [error, setError] = useState("");
  useEffect(() => {
    if (!open || !connectionId || remote || loading) return;
    setLoading(true);
    void fetch(`/api/mcp-connections/${connectionId}/tools`, { cache: "no-store" }).then(async response => { const body = await readApiResponse<{ tools: McpToolInfo[] }>(response, locale); setRemote(body.tools); })
      .catch(caught => setError(caught instanceof Error ? caught.message : String(caught))).finally(() => setLoading(false));
  }, [open, connectionId, remote, loading]);
  const listed = connectionId
    ? (remote || []).map(tool => ({ name: tool.name, title: tool.name, description: tool.policy === "blocked" ? (locale === "ko" ? "설정에서 차단됨" : "Blocked in settings") : tool.description || "MCP", blocked: tool.policy === "blocked" }))
    : manifest.functions.map(fn => ({ name: fn.name, title: fn.label[locale], description: fn.description[locale], blocked: false }));
  const selectable = listed.filter(item => !item.blocked).map(item => item.name);
  const selected = selectedNames || selectable;
  // A provider with one function is switched by its row alone; per-function switches appear once there are several.
  const functionSwitches = Boolean(connectionId) || manifest.functions.length > 1;
  const Icon = MENU_TOOL_ICONS[manifest.icon] || Wrench;
  const label = manifest.label[locale];
  // With a folder, the folder's own access replaces the switches for the whole storage.
  const booleanOptions = (manifest.options || []).filter(field => field.kind === "boolean").filter(() => !folder);
  return <div className={`mcp-composer-entry tool-provider-entry ${open ? "open" : ""}`}>
    <div className="tool-toggle-row"><Icon size={17} /><span><strong>{label}</strong><small>{manifest.description[locale]}</small></span><button className="mcp-session-fold" type="button" aria-label={locale === "ko" ? `${label} 세부 항목 펼치기` : `Expand ${label} details`} aria-expanded={open} onClick={() => setOpen(value => !value)}><ChevronDown size={15} /></button><button type="button" role="switch" aria-label={label} aria-checked={enabled} className={`toggle ${enabled ? "on" : ""}`} onClick={() => setEnabled(manifest, !enabled)}><i /></button></div>
    <Collapse open={open} lazy><div className="mcp-session-tools">
      {manifest.id === "storage" && <FolderScopeRow ko={locale === "ko"} value={folder} onOpen={pickFolder} onClear={() => setFolder(undefined)} />}
      {booleanOptions.map(field => {
        const value = options[field.key] === true;
        const paired = manifest.options?.find(other => other.kind === "integer" && other.pairedWith === field.key);
        return <div className="tool-option-row" key={field.key}><span><strong>{field.label[locale]}</strong>{field.description && <small>{field.description[locale]}</small>}</span>
          {paired?.kind === "integer" ? <OptionNumber field={paired} value={Number(options[paired.key])} locale={locale} onChange={value => setOption(manifest, paired.key, value)} /> : <span />}
          <button type="button" role="switch" aria-label={field.label[locale]} aria-checked={value} className={`toggle ${value ? "on" : ""}`} onClick={() => setOption(manifest, field.key, !value)}><i /></button></div>;
      })}
      {(manifest.options || []).flatMap(field => field.kind === "integer" && (!field.pairedWith || folder?.access === "write") ? [field] : []).map(field =>
        <div className="tool-option-row" key={field.key}><span><strong>{field.pairedWith ? (locale === "ko" ? "새 파일 한도" : "New file limit") : field.label[locale]}</strong><small>{field.min}–{field.max}</small></span><OptionNumber field={field} value={Number(options[field.key])} locale={locale} onChange={value => setOption(manifest, field.key, value)} /><span /></div>)}
      {loading && <p><LoaderCircle className="spin" size={14} />{locale === "ko" ? "도구를 불러오는 중" : "Loading tools"}</p>}
      {error && <p className="error">{error}</p>}
      {listed.map(item => {
        const active = enabled && !item.blocked && selected.includes(item.name);
        return <div className="mcp-session-tool" key={item.name}><span><strong>{functionSwitches ? item.title : item.name}</strong><small>{item.description}</small></span>
          {functionSwitches && <button type="button" role="switch" disabled={!enabled || item.blocked} aria-label={item.title} aria-checked={active} className={`toggle ${active ? "on" : ""}`} onClick={() => setFunctions(manifest, active ? selected.filter(name => name !== item.name) : [...selected, item.name])}><i /></button>}</div>;
      })}
    </div></Collapse>
  </div>;
}

/**
 * One chat in the history list. Its actions float over the right end of the title on a blurred plate, so the title
 * keeps the full row until a pointer hovers it or, on touch screens, a long-press reveals them.
 */
function HistoryRow({ item, active, afterPinned, c, locale, onOpen, onPin, onRename, onDelete, onDuplicate, onDownload }: { item: ConversationSummary; active: boolean; afterPinned: boolean; c: CopySet; locale: Locale; onOpen: () => void; onPin: () => void; onRename: () => void; onDelete: () => void; onDuplicate: () => void; onDownload?: () => void }) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const suppressClick = useRef(false);
  const [open, setOpen] = useState(false);
  const menu = usePresence(open ? true : null, 140);
  const longPress = useLongPress(() => { suppressClick.current = true; setOpen(true); });
  const ko = locale === "ko", label = ko ? `${item.title} 메뉴` : `Menu for ${item.title}`;
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) moreRef.current?.focus({ preventScroll: true }); };
  return <div data-history-id={item.id} className={`history-row long-press-target ${active ? "active" : ""} ${item.pinnedAt ? "pinned" : ""} ${afterPinned ? "after-pinned" : ""} ${open ? "menu-open" : ""}`} {...longPress}>
    <button className="history-item" onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } onOpen(); }}>{item.pinnedAt && <Pin className="history-pin-mark" size={12} aria-label={c.pinnedChat} />}<span>{item.title}</span></button>
    <button ref={moreRef} type="button" className="history-more" title={ko ? "더보기" : "More"} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => { suppressClick.current = false; setOpen(value => !value); }}><EllipsisVertical size={16} /></button>
    {menu.value && moreRef.current && <FloatingMenu label={label} anchor={moreRef.current} placement="row" closing={menu.closing} onClose={close} items={[
      { id: "rename", label: ko ? "이름 바꾸기" : "Rename", icon: <Pencil size={16} />, onSelect: onRename },
      { id: "pin", label: item.pinnedAt ? (ko ? "고정 해제" : "Unpin") : (ko ? "고정하기" : "Pin"), icon: item.pinnedAt ? <PinOff size={16} /> : <Pin size={16} />, onSelect: onPin },
      { id: "duplicate", label: ko ? "복제하기" : "Duplicate", icon: <Copy size={16} />, onSelect: onDuplicate },
      ...(onDownload ? [{ id: "download", label: ko ? "다운로드" : "Download", icon: <Download size={16} />, onSelect: onDownload }] : []),
      { id: "delete", label: ko ? "삭제" : "Delete", icon: <Trash2 size={16} />, danger: true, onSelect: onDelete },
    ]} />}
  </div>;
}

/** The account at the foot of the sidebar. The gear opens the settings; the name opens the account's own menu above it. */
function ProfileCard({ ko, name, settingsLabel, onSettings, onPersonalization, onSignOut, children }: { ko: boolean; name: string; settingsLabel: string; onSettings: () => void; onPersonalization: () => void; onSignOut: () => void; children: React.ReactNode }) {
  const cardRef = useRef<HTMLDivElement>(null), nameRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const menu = usePresence(open ? true : null, 140), label = ko ? "계정 메뉴" : "Account menu";
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) nameRef.current?.focus({ preventScroll: true }); };
  return <div ref={cardRef} className={`profile-card ${open ? "menu-open" : ""}`}>
    <button ref={nameRef} type="button" className="profile-card-main" title={name} aria-label={`${name} · ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}><span className="avatar"><UserRound size={19} /></span><span><strong>{name}</strong></span></button>
    {children}
    <button type="button" className="profile-settings-button" title={settingsLabel} aria-label={settingsLabel} onClick={onSettings}><Settings size={18} /></button>
    {menu.value && cardRef.current && <FloatingMenu label={label} anchor={cardRef.current} placement="over" closing={menu.closing} onClose={close} items={[
      { id: "personalization", label: ko ? "개인화" : "Personalization", icon: <SlidersHorizontal size={16} />, onSelect: onPersonalization },
      { id: "sign-out", label: ko ? "로그아웃" : "Sign out", icon: <LogOut size={16} />, onSelect: onSignOut },
    ]} />}
  </div>;
}

/** Settings > Account: every chat at once, downloaded or deleted. */
function ChatDataSettings({ c, ko, count, onDownload, onDelete }: { c: CopySet; ko: boolean; count: number; onDownload?: () => void; onDelete: () => void }) {
  return <section className="settings-section chat-data-settings"><SectionTitle icon={<MessagesSquare size={19} />} title={ko ? "채팅 기록" : "Chat history"} description={ko ? `저장된 채팅 ${count}개를 한꺼번에 내려받거나 삭제합니다.` : `Download or delete all ${count} saved chats at once.`} />
    <div className="chat-data-actions">{onDownload && <button type="button" className="secondary-button" disabled={!count} onClick={onDownload}><Download size={15} />{ko ? "전체 다운로드" : "Download all"}</button>}<button type="button" className="danger-action" disabled={!count} onClick={onDelete}><Trash2 size={15} />{ko ? "전체 삭제" : "Delete all"}</button></div></section>;
}

function useLongPress(onLongPress: () => void, disabled = false) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (disabled || event.pointerType === "mouse") return;
      origin.current = { x: event.clientX, y: event.clientY };
      cancel();
      timer.current = setTimeout(() => { navigator.vibrate?.(20); onLongPress(); timer.current = null; }, 520);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 12) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => event.preventDefault(),
  };
}

function MobileMessageActions({ c, locale, role, canCopy, onClose, onRegenerate, onEdit, onCopy, onDelete }: { c: CopySet; locale: Locale; role: StoredMessage["role"]; canCopy: boolean; onClose: () => void; onRegenerate: () => void; onEdit: () => void; onCopy: () => void; onDelete?: () => void }) {
  // The sheet announced itself as a modal dialog without behaving like one. It takes the same
  // trap, Escape and inert background as every other dialog in the app.
  const { ref, close, closing } = useModalTransition(onClose);
  return <div ref={ref} tabIndex={-1} className={`mobile-message-action-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={locale === "ko" ? "메시지 작업" : "Message actions"}>
    <button className="mobile-message-action-scrim" tabIndex={-1} aria-label={c.cancel} onClick={() => close()} />
    <section className="mobile-message-action-sheet">
      <header><span>{role === "user" ? (locale === "ko" ? "내 메시지" : "Your message") : (locale === "ko" ? "모델 응답" : "Model response")}</span><button onClick={() => close()} aria-label={c.cancel}><X size={18} /></button></header>
      <button onClick={onRegenerate}><RefreshCw size={18} /><span>{role === "user" ? c.regenerateRequest : c.regenerate}</span></button>
      <button onClick={onEdit}><Pencil size={18} /><span>{role === "user" ? c.editBranch : c.editResponse}</span></button>
      {canCopy && <button onClick={onCopy}><Copy size={18} /><span>{c.copy}</span></button>}
      {onDelete && <button className="danger" onClick={onDelete}><Trash2 size={18} /><span>{c.deleteMessage}</span></button>}
    </section>
  </div>;
}

/** Seconds spent in each part of a response: prompt processing, reasoning, tool calls, and the whole response. */
function responseTimings(message: StoredMessage) {
  const reasoning = (message.steps || []).reduce((sum, step) => sum + (step.kind === "reasoning" ? step.seconds || 0 : 0), 0) || message.reasoningDurationSeconds || 0;
  const tools = (message.toolEvents || []).reduce((sum, event) => {
    const start = Date.parse(event.startedAt), end = event.completedAt ? Date.parse(event.completedAt) : NaN;
    return Number.isFinite(start) && Number.isFinite(end) && end >= start ? sum + (end - start) / 1000 : sum;
  }, 0);
  return { prompt: message.promptProcessingSeconds || 0, reasoning, tools, total: message.totalDurationSeconds || 0 };
}

/** When an agent message reached the person: a reply when it finished, a notice when it was posted. */
function AgentMessageTime({ locale, message }: { locale: Locale; message: StoredMessage }) {
  const started = Date.parse(message.createdAt);
  if (!Number.isFinite(started)) return null;
  const at = new Date(started + (message.agentKind === "notice" ? 0 : (message.totalDurationSeconds || 0) * 1000));
  const today = new Date().toDateString() === at.toDateString();
  const time = at.toLocaleTimeString(locale === "ko" ? "ko-KR" : "en-US", { hour: "numeric", minute: "2-digit" });
  const label = today ? time : `${at.toLocaleDateString(locale === "ko" ? "ko-KR" : "en-US", { month: "short", day: "numeric" })} ${time}`;
  return <time className="agent-message-time" dateTime={at.toISOString()} title={at.toLocaleString(locale === "ko" ? "ko-KR" : "en-US", { dateStyle: "full", timeStyle: "medium" })}>{label}</time>;
}

function runDuration(seconds: number, ko: boolean) {
  if (seconds < 60) return ko ? `${Math.round(seconds)}초` : `${Math.round(seconds)} s`;
  const minutes = Math.floor(seconds / 60), rest = Math.round(seconds % 60);
  if (minutes < 60) return ko ? `${minutes}분 ${rest}초` : `${minutes} min ${rest} s`;
  return ko ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

type AgentRunSummary = { title: string; status: string; modelName?: string; inputTokens?: number; outputTokens?: number; startedAt?: string; finishedAt?: string };
const agentRunSummaries = new Map<string, Promise<AgentRunSummary | undefined>>();

/** The subagent behind an agent message the person did not ask for: its model, how long it worked, its tokens. */
function AgentRunStats({ locale, runId }: { locale: Locale; runId: string }) {
  const [run, setRun] = useState<AgentRunSummary | null>();
  // Touch screens have no hover, and iOS does not focus a tapped label: a tap opens and closes the card.
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const ko = locale === "ko";
  const load = () => {
    if (run) return;
    // A run that is still going is asked again next time; a finished one is kept for the session.
    let request = agentRunSummaries.get(runId);
    if (!request) {
      request = fetch(`/api/agent/runs/${encodeURIComponent(runId)}?summary=1`, { cache: "no-store" }).then(response => response.ok ? response.json() as Promise<{ run: AgentRunSummary }> : undefined).then(body => body?.run).catch(() => undefined);
      agentRunSummaries.set(runId, request);
    }
    void request.then(value => { setRun(value ?? null); if (!value?.finishedAt) agentRunSummaries.delete(runId); });
  };
  const seconds = run?.startedAt ? ((run.finishedAt ? Date.parse(run.finishedAt) : Date.now()) - Date.parse(run.startedAt)) / 1000 : undefined;
  const tokens = run && (run.inputTokens !== undefined || run.outputTokens !== undefined)
    ? `${formatTokens((run.inputTokens || 0) + (run.outputTokens || 0), locale)} (${ko ? "입력" : "in"} ${formatTokens(run.inputTokens || 0, locale)} · ${ko ? "출력" : "out"} ${formatTokens(run.outputTokens || 0, locale)})` : undefined;
  return <small className="message-token-stats agent-run-stats" ref={box} onMouseEnter={load} onFocus={load}>
    <span className={`token-rate ${open ? "open" : ""}`} tabIndex={0} role="button" aria-expanded={open} aria-label={ko ? "서브에이전트 작업 내역" : "Subagent work"} onClick={() => { load(); setOpen(value => !value); }} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); load(); setOpen(value => !value); } else if (event.key === "Escape") setOpen(false); }}><span><Bot size={12} /> {ko ? "서브에이전트" : "Subagent"}</span>
      <span className="token-rate-tooltip" role="tooltip">
        {run === undefined ? <small>{ko ? "불러오는 중…" : "Loading…"}</small> : run === null ? <small>{ko ? "작업 기록을 찾을 수 없습니다" : "The run could not be found"}</small> : <>
          <strong>{run.title}</strong>
          <small className="token-model"><span>{ko ? "모델" : "Model"}</span><b>{run.modelName || (ko ? "기록 없음" : "Not recorded")}</b></small>
          <small><span>{ko ? "소요 시간" : "Time"}</span><b>{seconds !== undefined && Number.isFinite(seconds) ? `${runDuration(Math.max(0, seconds), ko)}${run.finishedAt ? "" : (ko ? " (진행 중)" : " (running)")}` : "—"}</b></small>
          <small><span>{ko ? "토큰" : "Tokens"}</span><b>{tokens || (ko ? "기록 없음" : "Not recorded")}</b></small>
        </>}
      </span></span>
  </small>;
}

function MessageTokenStats({ c, locale, message }: { c: CopySet; locale: Locale; message: StoredMessage }) {
  const rate = message.outputTokens !== undefined && message.completionDurationSeconds && message.completionDurationSeconds > 0
    ? message.outputTokens / message.completionDurationSeconds
    : undefined;
  const timings = responseTimings(message);
  const rows: Array<[string, number]> = [
    ...(message.timeToFirstTokenSeconds !== undefined ? [[c.timeToFirstToken, message.timeToFirstTokenSeconds] as [string, number]] : []),
    ...(timings.prompt > 0 ? [[c.promptProcessingTime, timings.prompt] as [string, number]] : []),
    ...(timings.reasoning > 0 ? [[c.reasoningTime, timings.reasoning] as [string, number]] : []),
    ...(timings.tools > 0 ? [[c.toolTime, timings.tools] as [string, number]] : []),
    ...(timings.total > 0 ? [[c.totalResponseTime, timings.total] as [string, number]] : []),
  ];
  const summary = rows.map(([label, seconds]) => `${label}: ${formatLatency(seconds)}`).join(", ");
  if (message.outputTokens === undefined && !rows.length) return null;
  return <small className="message-token-stats">
    {message.outputTokens !== undefined && <span>{formatTokens(message.outputTokens, locale)} {c.outputTokens}</span>}
    {message.reasoningTokens ? <span>({formatTokens(message.reasoningTokens, locale)} {c.reasoningTokens})</span> : null}
    {rate !== undefined || rows.length ? <>{message.outputTokens !== undefined && <i>·</i>}<span className="token-rate" tabIndex={0} aria-label={[rate !== undefined ? `${rate.toFixed(1)} ${c.tokensPerSecond}` : "", summary].filter(Boolean).join(", ")}><span>{rate !== undefined ? `${rate.toFixed(1)} ${c.tokensPerSecond}` : formatLatency(timings.total || rows[0][1])}</span><span className="token-rate-tooltip" role="tooltip">{rate !== undefined && <strong>{rate.toFixed(1)} {c.tokensPerSecond}</strong>}{message.modelName && <small className="token-model"><span>{locale === "ko" ? "모델" : "Model"}</span><b>{message.modelName}{message.routedModel ? ` (${message.routedModel})` : ""}</b></small>}{rows.map(([label, seconds]) => <small key={label}><span>{label}</span><b>{formatLatency(seconds)}</b></small>)}</span></span></> : null}
  </small>;
}

function StructuredJson({ value }: { value: unknown }) {
  return <pre className="structured-json"><code>{JSON.stringify(value ?? {}, null, 2)}</code></pre>;
}

function MultipleChoiceComposer({ c, event, onSubmit }: { c: CopySet; event: ToolEvent; onSubmit: (value: unknown) => Promise<boolean> }) {
  const args = event.arguments && typeof event.arguments === "object" ? event.arguments as { questions?: MultipleChoiceQuestion[] } : {};
  const questions = args.questions || [];
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const [currentIndex, setCurrentIndex] = useState(0);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [advancing, setAdvancing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const keyFor = (question: MultipleChoiceQuestion, index: number) => question.id || `question-${index + 1}`;
  const question = questions[currentIndex];
  if (!question) return null;
  const currentKey = keyFor(question, currentIndex);
  const selected = answers[currentKey] || [];
  const directAnswer = other[currentKey] || "";
  const hasAnswer = selected.length > 0 || Boolean(directAnswer.trim());

  function payload(answerValues = answers, otherValues = other) {
    return { answers: questions.map((item, index) => { const key = keyFor(item, index); return { question: item.question, type: item.type, selections: answerValues[key] || [], ...(otherValues[key]?.trim() ? { other: otherValues[key].trim() } : {}) }; }) };
  }
  async function submit(answerValues = answers, otherValues = other) {
    setSubmitting(true);
    if (!await onSubmit(payload(answerValues, otherValues))) setSubmitting(false);
  }
  function moveForward(answerValues = answers, otherValues = other) {
    const values = answerValues[currentKey] || [];
    if (!values.length && !otherValues[currentKey]?.trim()) return;
    if (currentIndex === questions.length - 1) { void submit(answerValues, otherValues); return; }
    setDirection("forward"); setCurrentIndex((value) => value + 1);
  }
  function choose(option: string) {
    const current = answers[currentKey] || [];
    const nextSelections = question.type === "single_select" ? [option] : current.includes(option) ? current.filter((item) => item !== option) : [...current, option];
    const nextAnswers = { ...answers, [currentKey]: nextSelections };
    setAnswers(nextAnswers);
    if (question.type === "single_select") {
      if (currentIndex === questions.length - 1) { void submit(nextAnswers, other); return; }
      setAdvancing(true);
      window.setTimeout(() => { setDirection("forward"); setCurrentIndex((value) => value + 1); setAdvancing(false); }, 160);
    }
  }
  return <section className="choice-composer-card" aria-label={c.multipleChoice}>
    <header>
      <button type="button" aria-label={c.choiceBack} disabled={currentIndex === 0 || submitting} onClick={() => { setDirection("back"); setCurrentIndex((value) => Math.max(0, value - 1)); }}><ChevronLeft size={18} /></button>
      <span>{c.choiceProgress} {currentIndex + 1} / {questions.length}</span>
      <div className="choice-progress" aria-hidden="true">{questions.map((_, index) => <i className={index === currentIndex ? "active" : index < currentIndex ? "done" : ""} key={index} />)}</div>
    </header>
    <fieldset className={`choice-slide slide-${direction}`} key={currentKey} disabled={submitting || advancing}>
      <legend>{question.question}</legend>
      <div className="choice-options">{question.options.map((option, optionIndex) => { const rank = selected.indexOf(option); return <button type="button" key={option} className={rank >= 0 ? "selected" : ""} onClick={() => choose(option)}><i>{rank >= 0 ? question.type === "rank_priorities" ? rank + 1 : <Check size={14} /> : optionIndex + 1}</i><span>{option}</span>{question.type === "single_select" && <ChevronRight size={16} />}</button>; })}</div>
      <label className="choice-other"><Pencil size={15} /><input value={directAnswer} onChange={(changeEvent) => setOther((value) => ({ ...value, [currentKey]: changeEvent.target.value }))} onKeyDown={(keyEvent) => { if (keyEvent.key === "Enter" && !keyEvent.shiftKey) { keyEvent.preventDefault(); moveForward(); } }} placeholder={c.otherChoice} /></label>
    </fieldset>
    <footer><button type="button" className="choice-submit" disabled={!hasAnswer || submitting || advancing} onClick={() => moveForward()}>{submitting ? <LoaderCircle className="spin" size={15} /> : currentIndex === questions.length - 1 ? <Check size={15} /> : <ChevronRight size={16} />}{currentIndex === questions.length - 1 ? c.submitChoices : c.choiceNext}</button></footer>
  </section>;
}

function MultipleChoiceResponse({ event }: { event: ToolEvent }) {
  const answers = multipleChoiceAnswers(event);
  if (!answers.length) return null;
  return <div className="choice-response-row"><div className="choice-response-bubble">{answers.map((answer, index) => {
    const selections = answer.type === "rank_priorities" ? answer.selections.map((selection, rank) => `${rank + 1}. ${selection}`) : answer.selections;
    const response = [...selections, ...(answer.other ? [answer.other] : [])].join(" · ") || "—";
    return <div key={`${answer.question}-${index}`}><small>{answer.question}</small><strong>{response}</strong></div>;
  })}</div></div>;
}

const EVENT_TOOL_ICONS: Record<ToolIcon, typeof Wrench> = { search: Search, link: Link2, braces: Braces, clock: Clock3, alarm: AlarmClock, "map-pin": LocateFixed, "hard-drive": HardDrive, "list-checks": ListChecks, code: Code2, cable: Cable, wrench: Wrench, globe: Globe2, video: Video, monitor: Monitor, layout: LayoutTemplate, brain: Brain, history: History };

function ToolEventIcon({ name, size = 15 }: { name: string; size?: number }) {
  const Icon = EVENT_TOOL_ICONS[toolIconFor(name)] || Wrench;
  return <Icon size={size} />;
}

function ToolActivity({ c, locale, event }: { c: CopySet; locale: Locale; event: ToolEvent }) {
  const active = event.status === "calling" || event.status === "waiting";
  const cancelTool = useContext(ToolCancelContext);
  const [cancelling, setCancelling] = useState(false);
  const wrapAll = useContext(ToolWrapContext), [ownWrap, setOwnWrap] = useState<boolean>();
  const wrapping = ownWrap ?? wrapAll;
  const resultRecord=event.result&&typeof event.result==="object"?event.result as Record<string,unknown>:undefined;
  const candidate=resultRecord?.attachment&&typeof resultRecord.attachment==="object"?resultRecord.attachment as Partial<StoredAttachment>:undefined;
  const attachment=candidate?.id&&candidate.url&&candidate.name&&candidate.mimeType&&typeof candidate.size==="number"?candidate as StoredAttachment:undefined;
  return <details className={`tool-activity ${event.status}`} open={active}>
    <summary className="tool-activity-summary">
      <ChevronRight size={14} className="tool-chevron" />
      <span className="tool-event-icon"><ToolEventIcon name={event.name} /></span>
      <strong>{getToolStatusLabel(event.name, event.status, locale)}</strong>
      <span className="tool-status-dot" aria-hidden="true" />
      {active && cancelTool && <button type="button" className="tool-cancel" disabled={cancelling} title={locale === "ko" ? "이 도구 실행 취소 (응답은 계속됩니다)" : "Cancel this tool call (the reply continues)"} onClick={(clickEvent) => { clickEvent.preventDefault(); clickEvent.stopPropagation(); setCancelling(true); cancelTool(event.id); }}><X size={12} />{cancelling ? (locale === "ko" ? "취소 중" : "Cancelling") : (locale === "ko" ? "취소" : "Cancel")}</button>}
    </summary>
    <div className={`tool-activity-body ${wrapping ? "wrap" : ""}`}>
      <div className="tool-activity-options"><button type="button" role="switch" aria-checked={wrapping} aria-label={c.wrapLines} className={`toggle code-wrap-toggle ${wrapping ? "on" : ""}`} onClick={() => setOwnWrap(!wrapping)}><i /></button><span>{c.wrapLines}</span></div>
      <details open><summary>{c.toolCall}</summary><StructuredJson value={event.arguments} /></details>
      {event.status === "waiting" && clientRendererFor(event.name) === "location" && <p className="location-wait"><LoaderCircle className="spin" size={14} />{c.locationPermission}</p>}
      {event.status === "waiting" && clientRendererFor(event.name) === "code-runner" && <p className="location-wait"><LoaderCircle className="spin" size={14} />{c.codeRunning}</p>}
      {attachment && <AttachmentGrid attachments={[attachment]} />}
      {event.result !== undefined && <details open><summary>{c.toolResult}</summary><StructuredJson value={event.result} /></details>}
    </div>
  </details>;
}

function ToolActivityGroup({ c, locale, events }: { c: CopySet; locale: Locale; events: ToolEvent[] }) {
  const state = getToolGroupState(events);
  const cancelTool = useContext(ToolCancelContext);
  const running = events.filter(event => event.status === "calling");
  const label = getToolGroupLabel(events, locale);
  return <details className={`tool-activity-group ${state}`}>
    <summary aria-label={label}>
      <span className="tool-group-icon"><Wrench size={16} /></span>
      <strong>{label}</strong>
      {running.length > 0 && cancelTool && <button type="button" className="tool-cancel" title={locale === "ko" ? "실행 중인 도구 취소 (응답은 계속됩니다)" : "Cancel the running tool call (the reply continues)"} onClick={(clickEvent) => { clickEvent.preventDefault(); clickEvent.stopPropagation(); for (const event of running) cancelTool(event.id); }}><X size={12} />{locale === "ko" ? "도구 취소" : "Cancel tool"}</button>}
      <ChevronDown size={14} className="tool-group-chevron" />
    </summary>
    <div className="tool-activity-list" aria-label={locale === "ko" ? "도구 호출 목록" : "Tool call list"}>
      {events.map((event) => <ToolActivity key={event.id} c={c} locale={locale} event={event} />)}
    </div>
  </details>;
}

function renderedText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return renderedText(node.props.children);
  return "";
}

/** Same card as an MCP approval: the response is looping, and the person decides whether to stop it, retry it or ignore it. */
function RepetitionAlertCard({ c, finding, onStop, onRetry, onIgnore }: { c: CopySet; finding: RepetitionFinding; onStop: () => void; onRetry: () => void; onIgnore: () => void }) {
  const [busy, setBusy] = useState(false);
  const segment = finding.segment === "reasoning" ? c.repetitionInReasoning : finding.segment === "tool" ? c.repetitionInTool : c.repetitionInResponse;
  const kind = finding.kind === "word" ? c.repetitionWord : finding.kind === "sentence" ? c.repetitionSentence : finding.kind === "paragraph" ? (finding.segment === "tool" ? c.repetitionToolCall : c.repetitionParagraph) : (finding.segment === "tool" ? c.repetitionToolCalls : c.repetitionGroup);
  const message = c.repetitionMessage.replace("{segment}", segment).replace("{kind}", kind).replace("{count}", String(finding.count));
  const act = (action: () => void) => () => { setBusy(true); action(); };
  return <section className="choice-composer-card mcp-approval-card repetition-alert-card" role="alert" aria-label={c.repetitionTitle}>
    <header className="mcp-approval-head"><span className="mcp-approval-title"><Repeat2 size={15}/><strong>{c.repetitionTitle}</strong></span><small>{segment}</small></header>
    <div className="host-approval-body"><p>{message}</p><details><summary>{c.repetitionSample}</summary><p className="mcp-approval-explanation">{finding.sample}</p></details></div>
    <footer className="host-approval-actions"><button type="button" disabled={busy} onClick={act(onStop)}><Square size={13} fill="currentColor"/>{c.repetitionStop}</button><button type="button" disabled={busy} onClick={act(onRetry)}><RefreshCw size={14}/>{c.repetitionRetry}</button><button type="button" disabled={busy} onClick={onIgnore}><X size={15}/>{c.repetitionIgnore}</button></footer>
  </section>;
}

function McpApprovalComposer({c,event,onSubmit}:{c:CopySet;event:ToolEvent;onSubmit:(value:unknown)=>Promise<boolean>}){
  const args=event.arguments&&typeof event.arguments==="object"?event.arguments as Record<string,unknown>:{};
  const approval=args._mcpApproval&&typeof args._mcpApproval==="object"?args._mcpApproval as Record<string,unknown>:{};
  const[submitting,setSubmitting]=useState(false);const submit=async(decision:"approve"|"reject")=>{setSubmitting(true);if(!await onSubmit({decision}))setSubmitting(false);};
  return <section className="choice-composer-card mcp-approval-card" aria-label={c.mcpApprovalTitle}><header className="mcp-approval-head"><span className="mcp-approval-title"><Cable size={15}/><strong>{c.mcpApprovalTitle}</strong></span><small>{String(approval.connectionName||"MCP")}</small></header><div className="host-approval-body"><p>{c===translations.ko?`“${String(approval.toolName||"")}” 도구 실행을 허용할까요?`:`Allow the “${String(approval.toolName||"")}” tool to run?`}</p>{typeof approval.explanation==="string"&&approval.explanation&&<p className="mcp-approval-explanation">{approval.explanation}</p>}<details><summary>{c.toolCall}</summary><StructuredJson value={Object.fromEntries(Object.entries(args).filter(([key])=>key!=="_mcpApproval"))}/></details></div><footer className="host-approval-actions"><button type="button" disabled={submitting} onClick={()=>void submit("approve")}><Check size={15}/>{c.approve}</button><button type="button" disabled={submitting} onClick={()=>void submit("reject")}><X size={15}/>{c.reject}</button></footer></section>;
}

/** Wrap only the appended part of a rendered Markdown block, leaving every settled token alone. */
function fadeAfterOffset(node: ReactNode, offset: number, cursor: { value: number }, durationMs: number, key: { value: number }): ReactNode {
  if (typeof node === "string" || typeof node === "number") {
    const text = String(node), start = cursor.value, end = start + text.length;
    cursor.value = end;
    if (end <= offset || !text) return node;
    const split = Math.max(0, offset - start), prefix = text.slice(0, split), suffix = text.slice(split);
    return <>{prefix}<span key={`stream-${key.value++}`} className="stream-token" style={{ "--stream-fade-duration": `${durationMs}ms` } as CSSProperties}>{suffix}</span></>;
  }
  if (Array.isArray(node)) return Children.map(node, child => fadeAfterOffset(child, offset, cursor, durationMs, key));
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined) {
    return cloneElement(node, undefined, fadeAfterOffset(node.props.children, offset, cursor, durationMs, key));
  }
  return node;
}

function StreamingTextElement({ as, children, fadeDurationMs, ...props }: { as: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "blockquote" | "td" | "th"; children?: ReactNode; fadeDurationMs: number; [key: string]: unknown }) {
  const previous = useRef("");
  const current = renderedText(children);
  const fadeFrom = fadeDurationMs > 0 && current.startsWith(previous.current) ? previous.current.length : current.length;
  useLayoutEffect(() => { previous.current = current; }, [current]);
  const Tag = as;
  const decorated = fadeFrom < current.length ? fadeAfterOffset(children, fadeFrom, { value: 0 }, fadeDurationMs, { value: 0 }) : children;
  return <Tag {...props}>{decorated}</Tag>;
}

/**
 * Keeps react-markdown's custom element types stable across parent scroll-state renders. Replacing
 * the renderer functions would remount large images; authenticated no-store sources would then be
 * downloaded again, which is especially visible under mobile memory pressure.
 */
function ChatMarkdown({ text, c, renderStrikethrough, onImagePreview, fadeDurationMs = 0 }: { text: string; c: CopySet; renderStrikethrough: boolean; onImagePreview: (value: { src: string; alt: string }) => void; fadeDurationMs?: number }) {
  const sourceRef = useRef(text);
  sourceRef.current = text;
  const components = useMemo(() => ({
    a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
    img: ({ src, alt, ...props }) => {
      const source = typeof src === "string" ? src : "";
      const open = () => source && onImagePreview({ src: source, alt: alt || "" });
      return <img {...props} src={source} alt={alt || ""} role="button" tabIndex={0} className="chat-expandable-image" onClick={open} onKeyDown={event => { if (source && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); open(); } }} />;
    },
    pre: ({ children }) => <CodeSnippet c={c} fadeDurationMs={fadeDurationMs}>{children}</CodeSnippet>,
    p: ({ node: _node, children, ...props }) => <StreamingTextElement as="p" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h1: ({ node: _node, children, ...props }) => <StreamingTextElement as="h1" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h2: ({ node: _node, children, ...props }) => <StreamingTextElement as="h2" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h3: ({ node: _node, children, ...props }) => <StreamingTextElement as="h3" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h4: ({ node: _node, children, ...props }) => <StreamingTextElement as="h4" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h5: ({ node: _node, children, ...props }) => <StreamingTextElement as="h5" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h6: ({ node: _node, children, ...props }) => <StreamingTextElement as="h6" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    li: ({ node: _node, children, ...props }) => <StreamingTextElement as="li" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    blockquote: ({ node: _node, children, ...props }) => <StreamingTextElement as="blockquote" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    td: ({ node: _node, children, ...props }) => <StreamingTextElement as="td" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    th: ({ node: _node, children, ...props }) => <StreamingTextElement as="th" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    del: ({ node, children, ...props }) => renderStrikethrough ? <del {...props}>{children}</del> : <>{literalStrikethroughSource(sourceRef.current, node, String(children))}</>,
  } satisfies Components), [c, fadeDurationMs, onImagePreview, renderStrikethrough]);
  return <ReactMarkdown remarkPlugins={[[remarkGfm, { singleTilde: true }], remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>{text}</ReactMarkdown>;
}

function Message({ c, locale, message, waitPhase, waitStartedAt, waitProgress, renderStrikethrough, appearance, pending, revisions, onFork, onEditAssistant,onEditArtifact, onRegenerate, onRegenerateUser, onDeleteUser, onRevision, onToolInput, agentMode = false, agentRunId }: { onToolInput?: (toolCallId: string, value: unknown) => Promise<boolean>; agentMode?: boolean; agentRunId?: string; c: CopySet; locale: Locale; message: StoredMessage; waitPhase?: ChatWaitPhase; waitStartedAt?: number; waitProgress?: number; renderStrikethrough: boolean; appearance: AppearancePreferences; pending: boolean; revisions: MessageRevision[]; onFork: (id: string, text: string) => void; onEditAssistant: (id: string, text: string) => void;onEditArtifact:(eventId:string,artifact:ArtifactDocument)=>void; onRegenerate: (id: string) => void; onRegenerateUser: (id: string) => void; onDeleteUser: (id: string) => void; onRevision: (branchId: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [imagePreview,setImagePreview]=useState<{src:string;alt:string}>();
  const displayedReasoning = formatReasoningForDisplay(message.reasoning || "", message.toolEvents || [], locale);
  const waitingForChoice = (message.toolEvents || []).some((event) => event.status === "waiting" && (clientRendererFor(event.name) === "multiple-choice" || Boolean(pendingApprovalKind(event))));
  const longPress = useLongPress(() => setMobileActionsOpen(true), pending || editing);
  const copyMessage = async () => { await copyTextToClipboard(message.content); setMobileActionsOpen(false); };
  const editMessage = () => { setMobileActionsOpen(false); setEditing(true); };
  const regenerateMessage = () => { setMobileActionsOpen(false); message.role === "user" ? onRegenerateUser(message.id) : onRegenerate(message.id); };
  const actions = mobileActionsOpen && typeof document !== "undefined"
    ? createPortal(<MobileMessageActions c={c} locale={locale} role={message.role} canCopy={Boolean(message.content)} onClose={() => setMobileActionsOpen(false)} onRegenerate={regenerateMessage} onEdit={editMessage} onCopy={() => void copyMessage()} onDelete={message.role === "user" ? () => { setMobileActionsOpen(false); onDeleteUser(message.id); } : undefined} />, document.body)
    : null;

  if (message.role === "user") return <div className={`message-row user-message ${message.scheduledTask ? `scheduled-message ${message.scheduledTask.mode === "wake" ? "scheduled-wake" : ""}` : ""}`} data-message-id={message.id}><div className="user-message-actions"><div className="user-message-toolbar">{!agentMode && <button title={c.regenerateRequest} aria-label={c.regenerateRequest} onClick={() => onRegenerateUser(message.id)}><RefreshCw size={13} /></button>}{message.content && <button title={c.copy} aria-label={c.copy} onClick={() => void copyTextToClipboard(message.content)}><Copy size={13} /></button>}{!agentMode && <><button title={c.editBranch} aria-label={c.editBranch} onClick={() => setEditing(true)}><Pencil size={13} /></button><button className="delete" title={c.deleteMessage} aria-label={c.deleteMessage} onClick={() => onDeleteUser(message.id)}><Trash2 size={13} /></button></>}</div><div className="user-message-stack long-press-target" {...longPress}><div className="user-message-content">{message.scheduledTask && <ScheduledMessageMark ko={locale === "ko"} mark={message.scheduledTask} />}{message.attachments?.length ? <AttachmentGrid attachments={message.attachments} /> : null}{message.content && <div className="message-bubble">{message.content}</div>}</div><RevisionNavigator c={c} messageId={message.id} revisions={revisions} onRevision={onRevision} /></div></div>{editing && <TextDialog ko={locale === "ko"} title={c.editMessage} value={message.content} multiline saveLabel={c.forkSend} saveIcon={<GitBranch size={14} />} cancelLabel={c.cancel} preface={message.attachments?.length ? <AttachmentGrid attachments={message.attachments} /> : null} onClose={() => setEditing(false)} onSave={(value) => { if (value !== message.content) onFork(message.id, value); setEditing(false); }} />}{actions}</div>;
  const steps = displaySteps(transcriptSteps(message), (ids) => formatToolCallMarkers(stepToolEvents(ids, message.toolEvents), locale));
  const liveContentIndex = lastContentStep(steps);
  // A prompt stage running now belongs to the last thinking block when no answer text has come after it, since the
  // next round's reasoning will be merged into that same block.
  const lastReasoningIndex = steps.findLastIndex(step => step.kind === "reasoning");
  const promptStageStartedAt = pending && waitPhase === "processing-prompt" && lastReasoningIndex >= 0 && !steps.slice(lastReasoningIndex + 1).some(step => step.kind === "content") ? waitStartedAt ?? Date.now() : undefined;
  const wholeReasoning = reasoningStepIsWhole(message);
  // While a generated UI is written the grid animation stands in for the status line; once the call is made, its own card shows it.
  const uiCallShown = (message.toolEvents || []).some(event => transcriptCardFor(event.name) === "a2ui" && (event.status === "calling" || event.status === "waiting"));
  const waitStatus = pending && waitPhase === "creating-ui" ? (uiCallShown ? null : <A2uiDrawing ko={locale === "ko"} />) : pending && waitPhase ? <div className="chat-wait-status" role="status" aria-live="polite">{waitProgress !== undefined && ["donut", "both"].includes(appearance.lmStudioProgress) ? <svg className="status-donut" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8" /><circle cx="10" cy="10" r="8" pathLength="100" strokeDasharray={`${waitProgress} 100`} /></svg> : <LoaderCircle className="spin" size={16} />}<span>{waitPhase === "processing-prompt" ? <PromptWaitLabel locale={locale} startedAt={waitStartedAt} /> : chatWaitLabel(waitPhase, locale)}{waitProgress !== undefined && ["percent", "both"].includes(appearance.lmStudioProgress) && <span className="status-percent"> {waitProgress}%</span>}</span></div> : null;
  // Holding a model reply on a touch screen selects its text; the footer already carries every action the old sheet offered.
  // A task's notice in the agent chat: its thread header in place of the bold title line.
  const threadNotice = agentMode && message.agentKind === "notice" && message.agentRunId && readThreadNotice(message.content) ? true : false;
  return <div className={`message-row assistant-message ${threadNotice ? "agent-thread-notice" : ""}`} data-message-id={message.id}>
    {message.attachments?.length ? <AssistantAttachmentGallery attachments={message.attachments} /> : null}
    <ProviderFailureCard failures={message.providerFailures} locale={locale} answered={Boolean(message.content || message.toolEvents?.length)} />
    {threadNotice ? <TaskNotice message={message}>{body => body ? <div className="assistant-copy markdown-body"><ChatMarkdown text={body} c={c} renderStrikethrough={renderStrikethrough} onImagePreview={setImagePreview} fadeDurationMs={0} /></div> : null}</TaskNotice> : steps.map((step, index) => {
      if (step.kind === "reasoning") return <ReasoningStep key={index} c={c} locale={locale} text={wholeReasoning ? displayedReasoning : step.text} seconds={step.seconds} startedAt={step.startedAt} promptSeconds={step.promptSeconds} promptStageStartedAt={index === lastReasoningIndex ? promptStageStartedAt : undefined} appearance={appearance} live={pending && Boolean(step.live)} />;
      if (step.kind === "compaction") return <CompactionStep key={index} c={c} locale={locale} step={step} live={pending && Boolean(step.live) && step.seconds === undefined} />;
      if (step.kind === "tools") {
        const events = stepToolEvents(step.ids, message.toolEvents);
        // In the agent chat a started subagent shows as a link to its task's thread, and a suggestion as its card.
        const agentCards = agentMode ? events.filter(event => event.name === "spawn_subagent" || event.name === "suggest_action") : [];
        const tools = events.filter((event) => !transcriptCardFor(event.name) && secureInputTool(event.name) !== "request" && !agentCards.includes(event));
        const inputs = events.filter(event => secureInputTool(event.name) === "request");
        const answered = events.filter((event) => transcriptCardFor(event.name) === "multiple-choice" && event.status === "completed");
        const artifacts=events.filter(event=>transcriptCardFor(event.name)==="artifact"&&event.status==="completed");
        const creatingArtifacts=pending?events.filter(event=>transcriptCardFor(event.name)==="artifact"&&["calling","waiting"].includes(event.status)):[];
        const generatedUi = events.filter(event => transcriptCardFor(event.name) === "a2ui");
        return <div key={index} className="transcript-tools">{generatedUi.map(event => <A2uiEventCard key={event.id} event={event} />)}{tools.length ? <ToolActivityGroup c={c} locale={locale} events={tools} /> : null}{agentCards.map(event => event.name === "suggest_action" ? <SuggestionEventCard key={event.id} event={event} /> : <ThreadChip key={event.id} runId={(event.result as { id?: string } | undefined)?.id} title={String((event.arguments as { title?: unknown } | undefined)?.title || "")} />)}{inputs.map(event => <SecureInputCard key={event.id} event={event} ko={locale === "ko"} onSubmit={pending && onToolInput ? value => onToolInput(event.id, value) : undefined} />)}{answered.map((event) => <MultipleChoiceResponse key={event.id} event={event} />)}{artifacts.map(event=><ArtifactCard key={event.id} event={event} locale={locale} onSave={artifact=>onEditArtifact(event.id,artifact)}/>)}{creatingArtifacts.map(event=><div key={event.id} className="artifact-card artifact-card-pending" role="status" aria-live="polite"><LoaderCircle className="spin" size={20}/><div className="artifact-card-label"><strong>{chatWaitLabel("creating-artifact", locale)}</strong><small>{typeof (event.arguments as {title?:unknown}|undefined)?.title==="string"?String((event.arguments as {title:string}).title):"…"}</small></div></div>)}</div>;
      }
      const live = index === liveContentIndex && pending;
      const body = step.text;
      const fadeDurationMs = live && appearance.streamReveal === "fade" ? appearance.streamFadeDurationMs : 0;
      return <div key={index} className="assistant-copy markdown-body">{body ? <ChatMarkdown text={body} c={c} renderStrikethrough={renderStrikethrough} onImagePreview={setImagePreview} fadeDurationMs={fadeDurationMs} /> : null}</div>;
    })}
    {waitStatus}
    {!steps.length && (pending && !waitingForChoice && !waitPhase ? <div className="assistant-copy markdown-body"><span className="typing"><i /><i /><i /></span></div> : null)}
    {editing && <TextDialog ko={locale === "ko"} title={c.editResponse} value={message.content} multiline saveLabel={c.saveEdit} saveIcon={<Check size={14} />} cancelLabel={c.cancel} onClose={() => setEditing(false)} onSave={(value) => { onEditAssistant(message.id, value); setEditing(false); }} />}
    {!pending && <div className="assistant-footer"><div className="assistant-actions">{agentMode && <AgentMessageTime locale={locale} message={message} />}{!agentMode && <button className="message-action-button" title={c.regenerate} aria-label={c.regenerate} onClick={() => onRegenerate(message.id)}><RefreshCw size={14} /></button>}{message.content && <button className="message-action-button" title={c.copy} aria-label={c.copy} onClick={() => void copyTextToClipboard(message.content)}><Copy size={14} /></button>}{!agentMode && <button className="message-action-button" title={c.editResponse} aria-label={c.editResponse} onClick={() => setEditing(true)}><Pencil size={14} /></button>}{agentMode && message.agentKind === "notice" && !threadNotice && <span className="agent-notice-badge"><BellRing size={12} />{locale === "ko" ? "에이전트 알림" : "Agent notice"}</span>}</div><RevisionNavigator c={c} messageId={message.id} revisions={revisions} onRevision={onRevision} />{agentMode && agentRunId && <AgentRunStats locale={locale} runId={agentRunId} />}<MessageTokenStats c={c} locale={locale} message={message} /></div>}
    {actions}{imagePreview&&<ImageLightbox src={imagePreview.src} alt={imagePreview.alt} onClose={()=>setImagePreview(undefined)}/>}
  </div>;
}

/** Browser clock minus server clock, refreshed from every job snapshot so live timers count from the server's start times. */
let serverClockOffset = 0;

/** The current time, re-read a few times a second while `active`. */
function useTicker(active: boolean, intervalMs = 250) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [active, intervalMs]);
  return now;
}

/** One digit that rolls in from below, with a light rubber-band settle, whenever it changes (9 to 0 included). */
function RollingDigit({ char, animateMount }: { char: string; animateMount: boolean }) {
  const [previous, setPrevious] = useState<string | null>(null);
  const [rolled, setRolled] = useState(animateMount);
  const last = useRef(char);
  useLayoutEffect(() => {
    if (last.current === char) return;
    setPrevious(last.current); setRolled(true); last.current = char;
    const timer = window.setTimeout(() => setPrevious(null), 420);
    return () => window.clearTimeout(timer);
  }, [char]);
  return <span className="rolling-digit"><span key={char} className={rolled ? "roll-in" : ""}>{char}</span>{previous !== null && <span key={`out-${previous}`} className="roll-out">{previous}</span>}</span>;
}

/** A whole number whose digits roll independently. Slots are keyed from the right, so the ones digit keeps its slot as the number grows. */
function RollingNumber({ value, live, fresh = false }: { value: number; live: boolean; fresh?: boolean }) {
  const chars = String(Math.max(0, Math.floor(value))).split("");
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; }, []);
  return <span className="rolling-number">{chars.map((char, index) => <RollingDigit key={chars.length - 1 - index} char={char} animateMount={live && (mounted.current || fresh)} />)}</span>;
}

function durationText(seconds: number, locale: Locale) {
  const total = Math.max(0, Math.floor(seconds)); const minutes = Math.floor(total / 60); const rest = total % 60;
  return locale === "ko" ? `${minutes ? `${minutes}분 ` : ""}${rest}초` : `${minutes ? `${minutes} min ` : ""}${rest} sec`;
}

function RollingDuration({ seconds, locale, live }: { seconds: number; locale: Locale; live: boolean }) {
  const total = Math.max(0, Math.floor(seconds)); const minutes = Math.floor(total / 60); const rest = total % 60;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; }, []);
  return <span className="rolling-duration" aria-hidden="true">{minutes > 0 && <><RollingNumber value={minutes} live={live} fresh={mounted.current} />{locale === "ko" ? "분 " : " min "}</>}<RollingNumber value={rest} live={live} />{locale === "ko" ? "초" : " sec"}</span>;
}

/** "12초 동안 생각 중", "1분 3초 동안 생각함", with an optional "(3초 동안 프롬프트 처리함)". Each part says 중 or 함 by its own state. */
function ThinkingLabel({ locale, seconds, live, promptSeconds, promptLive }: { locale: Locale; seconds: number; live: boolean; promptSeconds?: number; promptLive: boolean }) {
  const ko = locale === "ko";
  const thinking = ko ? `${durationText(seconds, locale)} 동안 ${live ? "생각 중" : "생각함"}` : `${live ? "Thinking for" : "Thought for"} ${durationText(seconds, locale)}`;
  const prompt = promptSeconds === undefined ? "" : ko ? ` (${durationText(promptSeconds, locale)} 동안 프롬프트 ${promptLive ? "처리 중" : "처리함"})` : ` (${promptLive ? "processing prompt for" : "prompt processed for"} ${durationText(promptSeconds, locale)})`;
  const time = <RollingDuration seconds={seconds} locale={locale} live={live} />;
  const promptTime = promptSeconds === undefined ? null : <RollingDuration seconds={promptSeconds} locale={locale} live={promptLive} />;
  return <span className="timed-label"><span className="visually-hidden">{thinking}{prompt}</span>
    {ko ? <span aria-hidden="true">{time} 동안 {live ? "생각 중" : "생각함"}</span> : <span aria-hidden="true">{live ? "Thinking for" : "Thought for"} {time}</span>}
    {promptTime && <span className="timed-label-aside" aria-hidden="true">{ko ? <>({promptTime} 동안 프롬프트 {promptLive ? "처리 중" : "처리함"})</> : <>({promptLive ? "processing prompt for" : "prompt processed for"} {promptTime})</>}</span>}
  </span>;
}

/** The live prompt-processing line: "12초 동안 프롬프트 처리 중". Each stage counts from its own start; stages are not added together. */
function PromptWaitLabel({ locale, startedAt }: { locale: Locale; startedAt?: number }) {
  const mountedAt = useRef(Date.now());
  const now = useTicker(true);
  const seconds = Math.floor(Math.max(0, now - (startedAt ?? mountedAt.current)) / 1000);
  const text = locale === "ko" ? `${durationText(seconds, locale)} 동안 프롬프트 처리 중` : `Processing prompt for ${durationText(seconds, locale)}`;
  const time = <RollingDuration seconds={seconds} locale={locale} live />;
  return <span className="timed-label"><span className="visually-hidden">{text}</span><span aria-hidden="true">{locale === "ko" ? <>{time} 동안 프롬프트 처리 중</> : <>Processing prompt for {time}</>}</span></span>;
}

function ReasoningStep({ c, locale, text, seconds, startedAt, promptSeconds, promptStageStartedAt, appearance, live }: { c: CopySet; locale: Locale; text: string; seconds?: number; startedAt?: number; promptSeconds?: number; promptStageStartedAt?: number; appearance: AppearancePreferences; live: boolean }) {
  const [open, setOpen] = useState(false);
  const mountedAt = useRef(Date.now());
  const stageLive = promptStageStartedAt !== undefined;
  const now = useTicker(live || stageLive);
  // Whole seconds throughout, so the prompt time added to thinking matches the prompt time shown beside it.
  const stageSeconds = stageLive ? Math.floor(Math.max(0, now - promptStageStartedAt) / 1000) : 0;
  const prompt = Math.floor(promptSeconds || 0) + stageSeconds;
  const thought = live ? (seconds || 0) + Math.max(0, (now - (startedAt !== undefined ? startedAt + serverClockOffset : mountedAt.current)) / 1000) : Math.max(1, seconds || 1);
  const summed = appearance.thinkingIncludesPromptTime;
  // Shown numbers only ever go up while this block is on screen, even when a round closes or a prompt stage hands over.
  const peak = useRef({ thought: 0, prompt: 0, summed });
  if (peak.current.summed !== summed) peak.current = { thought: 0, prompt: 0, summed };
  const rawThought = summed ? thought + prompt : thought;
  const thoughtValue = live ? Math.floor(rawThought) : Math.max(1, Math.round(rawThought));
  const shownThought = Math.max(peak.current.thought, thoughtValue);
  const shownPrompt = Math.max(peak.current.prompt, prompt);
  peak.current = { thought: shownThought, prompt: shownPrompt, summed };
  // The thinking number is counting whenever the model reasons, or, with prompt time added in, while a prompt stage runs.
  const thinkingLive = live || summed && stageLive;
  const follow = useLiveFollow(live, text);
  const shown = live || open;
  return <div className={`thinking-block ${live ? "streaming" : ""}`}>
    <button onClick={() => !live && setOpen((value) => !value)} aria-expanded={shown}><Lightbulb size={15} /> <ThinkingLabel locale={locale} seconds={shownThought} live={thinkingLive} promptSeconds={appearance.thinkingShowsPromptTime && (shownPrompt >= 1 || stageLive) ? shownPrompt : undefined} promptLive={stageLive} /> {!live && <ChevronRight size={14} className={open ? "disclosure-open" : ""} />}</button>
    <Collapse open={shown} lazy><LivePreview c={c} live={live} follow={follow}>{text}</LivePreview></Collapse>
  </div>;
}

/**
 * Keeps a live text box at its newest line. Text that grows faster than a programmatic scroll lands must not read as
 * the person scrolling away, so only their own wheel, touch, drag or keys stop the follow, and auto-scroll pauses
 * briefly after such input.
 */
function useLiveFollow(live: boolean, text: string) {
  const [autoFollow, setAutoFollow] = useState(true);
  const autoFollowRef = useRef(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const userIntentAt = useRef(0);
  const markUserIntent = () => { userIntentAt.current = Date.now(); };
  useLayoutEffect(() => {
    if (live && autoFollowRef.current && bodyRef.current && Date.now() - userIntentAt.current > SCROLL_INTENT_MS) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [live, text]);
  const handleScroll = () => {
    const body = bodyRef.current;
    if (!live || !body) return;
    const nearBottom = isNearScrollBottom(body, 24);
    const following = followAfterScroll(nearBottom, autoFollowRef.current, userIntentAt.current, Date.now(), SCROLL_INTENT_MS);
    if (following && !nearBottom) body.scrollTop = body.scrollHeight;
    if (following !== autoFollowRef.current) { autoFollowRef.current = following; setAutoFollow(following); }
  };
  const resume = () => {
    autoFollowRef.current = true; setAutoFollow(true);
    if (bodyRef.current) bodyRef.current.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" });
  };
  return { bodyRef, autoFollow, handleScroll, markUserIntent, resume };
}

function LivePreview({ c, live, follow, children }: { c: CopySet; live: boolean; follow: ReturnType<typeof useLiveFollow>; children: ReactNode }) {
  return <div className="thinking-preview-shell"><div ref={follow.bodyRef} className={`thinking-preview ${live ? "live" : ""}`} onScroll={follow.handleScroll} onWheel={follow.markUserIntent} onTouchStart={follow.markUserIntent} onTouchMove={follow.markUserIntent} onPointerDown={follow.markUserIntent} onKeyDown={follow.markUserIntent}>{children}</div>
    {live && !follow.autoFollow && <button type="button" className="scroll-resume reasoning-scroll-resume" title={c.scrollToBottom} aria-label={c.scrollToBottom} onClick={follow.resume}><ArrowDown size={16} /></button>}</div>;
}

/** "12초 동안 압축 중" while it runs; "12초 동안 압축 완료 (3.7k 토큰 절약됨)" when done. */
function CompactionLabel({ locale, seconds, live, savedTokens }: { locale: Locale; seconds: number; live: boolean; savedTokens?: number }) {
  const ko = locale === "ko";
  const saved = !live && savedTokens !== undefined ? (ko ? ` (${formatTokenCount(savedTokens)} 토큰 절약됨)` : ` (${formatTokenCount(savedTokens)} tokens saved)`) : "";
  const text = ko ? `${durationText(seconds, locale)} 동안 압축 ${live ? "중" : "완료"}${saved}` : `${live ? "Compacting for" : "Compacted in"} ${durationText(seconds, locale)}${saved}`;
  const time = <RollingDuration seconds={seconds} locale={locale} live={live} />;
  return <span className="timed-label"><span className="visually-hidden">{text}</span>
    <span aria-hidden="true">{ko ? <>{time} 동안 압축 {live ? "중" : "완료"}</> : <>{live ? "Compacting for" : "Compacted in"} {time}</>}{saved}</span></span>;
}

/**
 * A compaction stage, shown like a reasoning block: while it runs the compaction model's thinking and the summary it
 * writes stream into the box under a running timer; when done the label gives the time and the tokens saved.
 * Stages without text (dropped details, removed turns) are just the finished label.
 */
function CompactionStep({ c, locale, step, live }: { c: CopySet; locale: Locale; step: Extract<MessageStep, { kind: "compaction" }>; live: boolean }) {
  const [open, setOpen] = useState(false);
  const mountedAt = useRef(Date.now());
  const now = useTicker(live);
  const started = step.startedAt !== undefined ? step.startedAt + serverClockOffset : mountedAt.current;
  const seconds = live ? Math.floor(Math.max(0, now - started) / 1000) : Math.max(1, Math.round(step.seconds || 1));
  const text = [step.reasoning, step.summary].filter(Boolean).join("\n\n");
  const follow = useLiveFollow(live, text);
  const hasOutput = Boolean(text);
  const shown = live || open && hasOutput;
  return <div className={`thinking-block compaction-block ${live ? "streaming" : ""}`}>
    <button onClick={() => !live && hasOutput && setOpen(value => !value)} aria-expanded={shown} disabled={!live && !hasOutput}><Minimize2 size={15} /> <CompactionLabel locale={locale} seconds={seconds} live={live} savedTokens={step.savedTokens} /> {!live && hasOutput && <ChevronRight size={14} className={open ? "disclosure-open" : ""} />}</button>
    <Collapse open={shown} lazy><LivePreview c={c} live={live} follow={follow}>
      {step.reasoning && <span className="compaction-thought">{step.reasoning}</span>}
      {step.reasoning && step.summary && "\n\n"}
      {step.summary && <span className="compaction-summary">{step.summary}</span>}
      {live && !hasOutput && <span className="typing"><i /><i /><i /></span>}
    </LivePreview></Collapse>
  </div>;
}

function RevisionNavigator({ c, messageId, revisions, onRevision }: { c: CopySet; messageId: string; revisions: MessageRevision[]; onRevision: (branchId: string) => void }) {
  if (revisions.length < 2) return null;
  const index = Math.max(0, revisions.findIndex((revision) => revision.messageId === messageId));
  return <div className="revision-navigator" aria-label={`${index + 1} / ${revisions.length}`}><button title={c.previousRevision} aria-label={c.previousRevision} disabled={index === 0} onClick={() => onRevision(revisions[index - 1].branchId)}><ChevronLeft size={14} /></button><span>{index + 1} / {revisions.length}</span><button title={c.nextRevision} aria-label={c.nextRevision} disabled={index === revisions.length - 1} onClick={() => onRevision(revisions[index + 1].branchId)}><ChevronRight size={14} /></button></div>;
}

function AttachmentGrid({ attachments }: { attachments: StoredAttachment[] }) {
  const[preview,setPreview]=useState<StoredAttachment>();
  return <><div className={`message-attachments count-${Math.min(attachments.length, 4)}`}>{attachments.map((attachment) => <a className={attachment.mimeType.startsWith("image/") ? "" : "pdf-attachment"} href={attachment.url} target="_blank" rel="noreferrer" key={attachment.id} title={attachment.name} onClick={event=>{if(attachment.thumbnailUrl){event.preventDefault();setPreview(attachment);}}}>{attachment.thumbnailUrl ? <img src={attachment.thumbnailUrl} alt={attachment.name} loading="lazy" decoding="async" width={attachment.width} height={attachment.height} /> : <span><FileText size={28} /><strong>{attachment.name}</strong><small>{Math.max(.01, attachment.size / 1024 / 1024).toFixed(2)} MB</small></span>}</a>)}</div>{preview&&<ImageLightbox src={preview.url} alt={preview.name} onClose={()=>setPreview(undefined)}/>}</>;
}

function ExportDialog({ c, conversation, initialIncludeReasoning, onClose, onPreference }: { c: CopySet; conversation?: Conversation; initialIncludeReasoning: boolean; onClose: () => void; onPreference: (value: boolean) => void }) {
  const { ref, close, closing } = useModalTransition(onClose);
  const [includeReasoning, setIncludeReasoning] = useState(initialIncludeReasoning);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  function save(content: BlobPart, type: string, filename: string) {
    const url = URL.createObjectURL(new Blob([content], { type })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
  }
  // With no chat open the whole history is the subject, and one archive is the only shape that
  // keeps every chat separable afterwards.
  async function downloadArchive() {
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      const response = await fetch(`/api/conversations?download=archive&reasoning=${includeReasoning ? "1" : "0"}`, { cache: "no-store" });
      if (!response.ok) { const body = await response.json().catch(() => ({})); throw new Error(body.error || c.exportAllFailed); }
      save(await response.blob(), "application/zip", `neuralnetui-chats-${new Date().toISOString().slice(0, 10)}.zip`);
      onPreference(includeReasoning); close();
    } catch (error) { setNotice(error instanceof Error ? error.message : c.exportAllFailed); }
    finally { setBusy(false); }
  }
  function download(format: "json" | "markdown") {
    if (!conversation) return;
    const active = conversation.branches.find((branch) => branch.id === conversation.activeBranchId) || conversation.branches[0];
    let content: string; let type: string; let extension: string;
    if (format === "json") {
      const exported = { ...conversation, branches: conversation.branches.map((branch) => ({ ...branch, messages: branch.messages.map((message) => includeReasoning ? message : (({ reasoning: _, ...rest }) => rest)(message)) })) };
      content = JSON.stringify(exported, null, 2); type = "application/json"; extension = "json";
    } else {
      content = `# ${conversation.title}\n\nBranch: ${active.name}\n\n` + active.messages.map((message) => `${message.role === "user" ? "## User" : "## Assistant"}\n\n${includeReasoning && message.reasoning ? `> Reasoning\n> ${message.reasoning.replaceAll("\n", "\n> ")}\n\n` : ""}${message.content}`).join("\n\n---\n\n");
      type = "text/markdown"; extension = "md";
    }
    save(content, type, `${conversation.title.replace(/[^a-z0-9가-힣_-]+/gi, "-")}.${extension}`); onPreference(includeReasoning); close();
  }
  return createPortal(<div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={conversation ? c.exportConversation : c.exportAllChats} className={`mini-dialog-layer ${closing ? "modal-closing" : ""}`}><button className="settings-backdrop" tabIndex={-1} onClick={() => close()} aria-label={c.close} /><section className="export-dialog"><header><div><Download size={18} /><h3>{conversation ? c.exportConversation : c.exportAllChats}</h3></div><button onClick={() => close()} aria-label={c.close}><X size={18} /></button></header><p>{conversation ? c.exportDescription : c.exportAllDescription}</p><label className="export-reasoning"><span><strong>{c.includeReasoning}</strong><small>{c.includeReasoningDesc}</small></span><button role="switch" aria-checked={includeReasoning} className={`toggle ${includeReasoning ? "on" : ""}`} onClick={() => setIncludeReasoning(!includeReasoning)}><i /></button></label>{notice && <p className="settings-notice" role="alert">{notice}</p>}<div className="export-actions">{conversation
    ? <><button onClick={() => download("markdown")}><FileText size={17} /> Markdown</button><button onClick={() => download("json")}><FileJson size={17} /> JSON · {c.allBranches}</button></>
    : <button disabled={busy} onClick={() => void downloadArchive()}>{busy ? <LoaderCircle className="spin" size={17} /> : <FileJson size={17} />} {busy ? c.exportingAllChats : c.exportAllChatsAction}</button>}</div></section></div>, document.body);
}

function SettingsPanel({ chatData, initialTab, computerInvite: initialInvite, ssoResult, initial, serverStates, onClose, onSaved, onLogout, onAccentPreview }: { chatData?: React.ReactNode; initialTab?: SettingsTab; computerInvite: string; ssoResult: string; initial: PublicConfig; serverStates: Record<string, ServerState>; onClose: () => void; onSaved: (config: PublicConfig) => void; onLogout: () => Promise<void>; onAccentPreview: (hex: string) => void }) {
  const { ref: modalRef, close: closeSettings, closing } = useModalTransition(onClose);
  const administrator = initial.account?.role === "admin" || initial.account?.role === "superadmin";
  // Off: an administrator sees and changes their own settings, as anyone else does. On: the workspace's defaults and
  // enforced values, and the pages that manage it.
  const [globalMode, setGlobalMode] = useState(false), [switching, setSwitching] = useState(false);
  const admin = administrator && globalMode;
  const account = initial.account && administrator && !globalMode ? { ...initial.account, role: "user" as const } : initial.account;
  const initialConnectedModels = ((connected) => initial.models.filter(model => model.isAlias || connected.has(model)))(new Set(connectedModels(initial.models, initial.connections, serverStates)));
  const firstEditableModel = initialConnectedModels.find((model) => !model.isAlias || model.ownerId === initial.account?.id) || initialConnectedModels[0];
  const [draft, setDraft] = useState<PublicConfig>(structuredClone(initial)); const [tab, setTab] = useState<SettingsTab>(initialInvite ? "computer" : ssoResult ? "account" : initialTab || "general"); const [activeModelId, setActiveModelId] = useState(firstEditableModel?.id || ""); const [saving, setSaving] = useState(false); const [detectingConnectionId, setDetectingConnectionId] = useState(""); const [notice, setNotice] = useState(""); const [statusNonce, setStatusNonce] = useState(0);
  const [draftServerStates, setDraftServerStates] = useState(serverStates);
  useEffect(() => setDraftServerStates(serverStates), [serverStates]);
  // Phones show the section list first, then one section, then (in list-and-editor sections) one item's editor.
  const [mobileSection, setMobileSection] = useState(Boolean(initialInvite || ssoResult || initialTab));
  const [computerInvite, setComputerInvite] = useState(initialInvite);
  const [mobileDetail, setMobileDetail] = useState(false);
  // The editor's screen is titled with the item it edits; a long section's part is titled with the part.
  const [mobileDetailTitle, setMobileDetailTitle] = useState("");
  const [mobileSub, setMobileSub] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const phone = useMediaQuery("(max-width: 720px)");
  const openDetail = useCallback((open: boolean, title?: string) => { setMobileDetail(open); if (title !== undefined) setMobileDetailTitle(title); }, []);
  // Aliases are not tied to a connection: they stay listed (and editable) whatever happens to their base's server.
  const availableDraftModels = useMemo(() => { const connected = new Set(connectedModels(draft.models, draft.connections, draftServerStates)); return draft.models.filter(model => model.isAlias || connected.has(model)); }, [draft.models, draft.connections, draftServerStates]);
  const activeModel = availableDraftModels.find((model) => model.id === activeModelId);
  const c = copyFor(draft.preferences.language || "en");
  const { dialog: detectDialog, notify: notifyDetect, confirm: confirmSwitch } = useMessageDialog(draft.preferences.language === "ko");
  // The footer only offers a save while something actually differs from the saved configuration.
  const [saved, setSaved] = useState(() => JSON.stringify(initial));
  const dirty = JSON.stringify(draft) !== saved;
  const draftAppearance = draft.preferences.appearance || DEFAULT_APPEARANCE;
  useEffect(() => { onAccentPreview(accentColorOf(draftAppearance)); }, [draftAppearance.accentPalette, draftAppearance.accentColor]);
  useEffect(() => {
    if (!availableDraftModels.some(model => model.id === activeModelId)) setActiveModelId(availableDraftModels[0]?.id || "");
  }, [activeModelId, availableDraftModels]);
  const ko = draft.preferences.language === "ko";
  const sections: Array<{ id: SettingsTab; icon: React.ReactNode; label: string }> = [
    { id: "general", icon: <Settings2 size={17}/>, label: c.general },
    { id: "appearance", icon: <Palette size={17}/>, label: c.appearance },
    ...(admin ? [{ id: "policies" as const, icon: <ScrollText size={17}/>, label: ko ? "정책" : "Policies" }, { id: "connection" as const, icon: <Server size={17}/>, label: c.connection }, { id: "tools" as const, icon: <Wrench size={17}/>, label: c.toolsSettings }]
      : [{ id: "computer" as const, icon: <Monitor size={17}/>, label: ko ? "컴퓨터" : "Computer" }, { id: "mcp" as const, icon: <Cable size={17}/>, label: ko ? "MCP 연결" : "MCP connections" }, { id: "toolbox" as const, icon: <Wrench size={17}/>, label: ko ? "도구함" : "Toolbox" }]),
    { id: "models", icon: <NeuralMark size={18}/>, label: c.models },
    { id: "reasoning", icon: <Lightbulb size={17}/>, label: c.reasoningLevel },
    ...(admin ? [{ id: "users" as const, icon: <Users size={17}/>, label: c.users }, { id: "plans" as const, icon: <Gauge size={17}/>, label: ko ? "플랜" : "Plans" }, { id: "data" as const, icon: <DatabaseBackup size={17}/>, label: ko ? "데이터 관리" : "Data" }]
      : [{ id: "account" as const, icon: <UserRound size={17}/>, label: c.account }]),
  ];
  // Back from connecting the SSO server: straight to where that was started.
  useEffect(() => { if (ssoResult && administrator && ssoResultPlace(ssoResult) === "policies") void switchMode("policies"); }, []);
  async function switchMode(open?: SettingsTab) {
    const next = !globalMode;
    if (dirty && !await confirmSwitch({ title: ko ? "저장하지 않은 변경" : "Unsaved changes", message: ko ? "저장하지 않은 변경 사항을 버리고 전환할까요?" : "Switch and discard the changes you have not saved?", confirmLabel: ko ? "버리고 전환" : "Discard and switch" })) return;
    setSwitching(true); setNotice("");
    try {
      const response = await fetch(`/api/config?scope=${next ? "global" : "personal"}`, { cache: "no-store" }), body = await response.json();
      if (!response.ok) throw new Error(body.error);
      setDraft(body); setSaved(JSON.stringify(body)); setGlobalMode(next);
      const shared: SettingsTab[] = ["general", "appearance", "models", "reasoning"];
      if (open) { setTab(open); setMobileSection(true); } else if (!shared.includes(tab)) { setTab("general"); setMobileSection(false); }
      setMobileDetail(false); setMobileSub(null); contentRef.current?.scrollTo({ top: 0 });
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); } finally { setSwitching(false); }
  }
  const scopeQuery = `?scope=${admin ? "global" : "personal"}`;
  /** After a global save the app itself goes on with this account's own view of the new workspace values. */
  async function applied(body: PublicConfig) {
    setDraft(body); setSaved(JSON.stringify(body));
    if (!admin) { onSaved(body); return; }
    const own = await fetch("/api/config", { cache: "no-store" }).then(response => response.ok ? response.json() : undefined).catch(() => undefined);
    if (own) onSaved(own);
  }
  const currentSection = sections.find(section => section.id === tab);
  function openSection(id: SettingsTab) {
    if (id === "reasoning") openReasoning(); else setTab(id);
    setMobileSection(true); setMobileDetail(false); setMobileSub(null);
    contentRef.current?.scrollTo({ top: 0 });
  }
  function mobileBack() {
    if (mobileDetail) setMobileDetail(false); else if (mobileSub !== null) setMobileSub(null); else setMobileSection(false);
    contentRef.current?.scrollTo({ top: 0 });
  }
  const subpages = useMobileSubpages(contentRef, phone && mobileSection, tab, mobileSub);
  // On a phone the policies are a list of pages: back from the SSO server, the one about it (the last) opens.
  const ssoPage = useRef(Boolean(ssoResult) && ssoResultPlace(ssoResult) === "policies");
  useEffect(() => { if (ssoPage.current && tab === "policies" && subpages.length) { ssoPage.current = false; setMobileSub(subpages.length - 1); } }, [tab, subpages.length]);
  const mobileTitle = mobileDetail && mobileDetailTitle ? mobileDetailTitle : mobileSub !== null && subpages[mobileSub] ? subpages[mobileSub].title : currentSection?.label;
  // Every move between screens slides: deeper screens come from the right, going back from the left. On a wide
  // window a new section fades in.
  const depth = !mobileSection ? 0 : mobileDetail ? 3 : mobileSub !== null ? 2 : 1;
  const lastNav = useRef({ depth, tab });
  useLayoutEffect(() => {
    const previous = lastNav.current; lastNav.current = { depth, tab };
    if (phone) {
      if (previous.depth === depth && previous.tab === tab) return;
      animateIn(depth === 0 ? navRef.current : contentRef.current, depth > previous.depth ? "forward" : depth < previous.depth ? "back" : "fade");
    } else if (previous.tab !== tab) animateIn(contentRef.current, "fade", 260);
  }, [depth, tab, phone]);
  function updateModel(patch: Partial<ModelConfig>) { setDraft((current) => {
    const models = current.models.map(model => model.id === activeModelId ? normalizeReasoning({ ...model, ...patch }) : model);
    const connections = reconcileConnectionEdits(current.connections, models);
    return { ...current, connections, models: resolveConnectionModels(connections as ConnectionConfig[], models.filter(model => model.isAlias), models.map(model => model.id)) };
  }); }
  async function save() { setSaving(true); setNotice(""); try { const response = await fetch(`/api/config${scopeQuery}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) }); const body = await response.json(); if (!response.ok) throw new Error(body.error); await applied(body); setNotice(c.saved); } catch (error) { setNotice(error instanceof Error ? error.message : "Save failed."); } finally { setSaving(false); } }
  async function detect(connectionId: string) {
    const target = draft.connections.find((connection) => connection.id === connectionId); if (!target) return;
    setDetectingConnectionId(connectionId); setNotice("");
    try {
      const response = await fetch("/api/models/detect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target) });
      // A failure arrives as a classified code; an unreadable reply from this app itself is reported the same way.
      const body = await response.json().catch(() => undefined) as { models?: ModelConfig[]; error?: string; code?: unknown; status?: number } | undefined;
      if (!response.ok || !Array.isArray(body?.models)) throw { code: isConnectionFailureCode(body?.code) ? body.code : response.ok ? "invalid-json" : "unexpected", status: body?.status, detail: body?.error || `HTTP ${response.status}` };
      const aliases = draft.models.filter((model) => model.isAlias);
      const detected: ModelConfig[] = body!.models!.map((model: ModelConfig) => {
        const baseIdentifier = model.sourceModel.split(":")[0];
        const previous = reconcileConnectionEdits([target], draft.models)[0].models.find((item) => !item.isAlias && item.sourceModel.split(":")[0] === baseIdentifier);
        return previous ? normalizeReasoning({ ...model, name: previous.name, visible: previous.visible, description: previous.description, systemPrompt: previous.systemPrompt, reasoningPresets: previous.reasoningPresets, reasoningForceApi: previous.reasoningForceApi, contextWindowTokens: previous.contextWindowTokens, visionImageMode: previous.visionImageMode, visionMaxEdgePixels: previous.visionMaxEdgePixels, imageGeneration: previous.imageGeneration, imageInput: previous.imageInput, rememberReasoning: previous.rememberReasoning, systemPromptEditable: previous.systemPromptEditable, agentEnabled: previous.agentEnabled, thinkingTags: previous.thinkingTags, thinkingTagsCross: previous.thinkingTagsCross, usageWeight: previous.usageWeight, routerModel: previous.routerModel ?? model.routerModel, routeDisplayNames: previous.routeDisplayNames, samplingDefaults: model.samplingDefaults ?? previous.samplingDefaults, samplingParams: refreshSamplingDefaults(previous.samplingParams, previous.samplingDefaults, model.samplingDefaults) }) : model;
      });
      setDraft((current) => { const connections = current.connections.map((connection) => connection.id === connectionId ? { ...connection, models: detected } : connection); return { ...current, connections, models: resolveConnectionModels(connections as ConnectionConfig[], current.models.filter((model) => model.isAlias), current.models.map((model) => model.id)) }; });
      setActiveModelId(detected[0]?.id || aliases[0]?.id || "");
      setNotice(`${detected.length}${c.detectSaved}`);
    } catch (error) {
      const failure = error && typeof error === "object" && "code" in error ? error as { code: Parameters<typeof describeConnectionFailure>[0]; status?: number; detail?: string } : { code: "unreachable" as const, detail: error instanceof Error ? error.message : String(error) };
      setNotice(c.detectFailedNotice);
      void notifyDetect({ tone: "danger", title: c.detectFailedTitle, message: describeConnectionFailure(failure.code, draft.preferences.language === "ko" ? "ko" : "en"), detail: `${target.name} · ${target.baseUrl}${failure.detail ? `
${c.detectFailedDetail}: ${failure.detail}` : ""}` });
    } finally { setDetectingConnectionId(""); setStatusNonce((value) => value + 1); }
  }
  function addAlias() { const base = availableDraftModels.find((model) => !model.isAlias && model.visible !== false); if (!base) { setNotice(c.detectFirst); return; } const alias: ModelConfig = { ...structuredClone(base), id: uid("alias"), name: draft.preferences.language === "ko" ? "새 커스텀 모델" : "New custom model", isAlias: true, visible: true, systemPrompt: "", contextWindowTokens: undefined, apiContextWindowTokens: undefined, samplingParams: undefined, samplingDefaults: undefined, ownerId: initial.account?.id, isPublic: false }; setDraft((current) => ({ ...current, models: [...current.models, alias] })); setActiveModelId(alias.id); setTab("models"); }
  function addPreset() { if (!activeModel) return ""; const preset: ReasoningPreset = { id: uid("preset"), name: draft.preferences.language === "ko" ? "새 템플릿" : "New template", kind: "custom", effort: "", systemPrompt: "", systemPromptMode: "append", ownerId: initial.account?.id }; updateModel({ reasoningPresets: [...activeModel.reasoningPresets, preset] }); return preset.id; }
  function openReasoning() { const visible = availableDraftModels.filter((model) => model.visible !== false); if (!activeModel?.visible) setActiveModelId(visible[0]?.id || ""); setTab("reasoning"); }
  function exportSettings() {
    const content = serializeModelSettings(draft.models, { modelId: draft.preferences.defaultModelId, reasoningPresetId: draft.preferences.defaultReasoningPresetId });
    const url = URL.createObjectURL(new Blob([content], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "neuralnetui-model-settings.json"; anchor.click(); URL.revokeObjectURL(url);
  }
  async function importSettings(file: File) {
    setSaving(true); setNotice("");
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error(c.invalidModelSettings);
      let imported: ReturnType<typeof parseModelSettings>;
      try { imported = parseModelSettings(await file.text()); }
      catch { throw new Error(c.invalidModelSettings); }
      const importedModels = imported.models.map((model) => model.isAlias ? model : { ...model, connectionId: draft.models.find((current) => !current.isAlias && (current.id === model.id || current.sourceModel === model.sourceModel))?.connectionId });
      const next: PublicConfig = { ...draft, models: importedModels, preferences: { ...draft.preferences, defaultModelId: imported.defaults.modelId, defaultReasoningPresetId: imported.defaults.reasoningPresetId } };
      const response = await fetch(`/api/config${scopeQuery}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || c.invalidModelSettings);
      await applied(body);
      const visible = body.models.filter((model: ModelConfig) => model.visible !== false);
      setActiveModelId(visible.find((model: ModelConfig) => model.id === body.preferences.defaultModelId)?.id || visible[0]?.id || "");
      setNotice(c.importedModelSettings);
    } catch (error) { setNotice(error instanceof Error ? error.message : c.invalidModelSettings); }
    finally { setSaving(false); }
  }
  return createPortal(<div ref={modalRef} tabIndex={-1} className={`settings-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={c.settings}>
    <button tabIndex={-1} className="settings-backdrop" onClick={() => closeSettings()} aria-label={c.cancel}/>
    <section style={admin ? { "--scope-default": `"${ko ? "기본값" : "Default"}"`, "--scope-forced": `"${ko ? "모두에게 강제" : "For everyone"}"` } as React.CSSProperties : undefined} className={`settings-panel ${admin ? "global-mode" : ""} ${mobileSection ? "mobile-section" : "mobile-root"} ${mobileDetail ? "mobile-detail" : ""} ${dirty ? "dirty" : ""}`}>
      <header><button className="settings-back" onClick={mobileBack} aria-label={mobileDetail || mobileSub !== null ? currentSection?.label : ko ? "설정 목록" : "All settings"}><ChevronLeft size={22}/></button><div><span>{admin ? (ko ? "전역 설정 · 모든 사용자" : "Global · every account") : c.workspace}</span><h2><b className="settings-title-root">{admin ? (ko ? "전역 설정" : "Global settings") : c.settings}</b><b key={mobileTitle} className="settings-title-section">{mobileTitle}</b></h2></div><button aria-label={c.cancel} onClick={() => closeSettings()}><X size={20}/></button></header>
      <SettingsDetailContext.Provider value={openDetail}>
      <div className="settings-body">
        <nav aria-label={c.settings} ref={navRef}>
          {sections.map(section => <button key={section.id} className={tab===section.id?"active":""} onClick={()=>openSection(section.id)}><span className="settings-nav-icon">{section.icon}</span><span className="settings-nav-label">{section.label}</span><ChevronRight size={17} className="settings-nav-chevron" aria-hidden="true"/></button>)}
        </nav>
        <div className={`settings-content ${subpages.length ? mobileSub === null ? "subpage-menu-open" : "subpage-open" : ""}`} ref={contentRef}>
          {admin && ["general","appearance","policies","connection","tools","models","reasoning"].includes(tab) && <p className="scope-banner" data-subpage-keep><Globe size={15}/>{["general","appearance"].includes(tab) ? (ko ? "‘기본값’은 사용자가 그 설정을 직접 바꾸기 전까지 적용되고, ‘모두에게 강제’는 사용자가 바꿀 수 없습니다. 내 계정의 설정은 바뀌지 않습니다." : "A default applies until someone changes that setting themselves; a value for everyone cannot be changed by them. Your own account's settings stay as they are.") : (ko ? "이 화면의 설정은 모든 사용자에게 적용됩니다." : "What you set here applies to every account.")}</p>}
          {tab==="general"&&<GeneralSettings c={c} draft={draft} setDraft={setDraft} admin={admin} onExport={exportSettings} onImport={importSettings} importing={saving}/>}
          {tab==="appearance"&&<AppearanceSettings c={c} draft={draft} setDraft={setDraft} admin={admin}/>}
          {tab==="policies"&&admin&&<PolicySettings ko={ko} draft={draft} setDraft={setDraft} ssoResult={ssoResult}/>}
          {tab==="connection"&&admin&&<ConnectionSettings c={c} draft={draft} setDraft={setDraft} onDetect={detect} detectingConnectionId={detectingConnectionId} statusNonce={statusNonce} initialServerStates={serverStates} onServerStates={setDraftServerStates}/>}
          {tab==="computer"&&<ComputerSettings ko={ko} connections={draft.mcpConnections} invite={computerInvite} onInviteDone={()=>setComputerInvite("")} onChanged={(connections,entitlement)=>{setDraft(current=>({...current,mcpConnections:connections,mcpEntitlement:entitlement}));onSaved({...initial,mcpConnections:connections,mcpEntitlement:entitlement});}}/>}
          {tab==="mcp"&&<McpSettings ko={draft.preferences.language==="ko"} connections={draft.mcpConnections} entitlement={draft.mcpEntitlement} onChanged={(connections,entitlement)=>{setDraft(current=>({...current,mcpConnections:connections,mcpEntitlement:entitlement}));onSaved({...initial,mcpConnections:connections,mcpEntitlement:entitlement});}}/>}
          {tab==="toolbox"&&<ToolboxSettings ko={ko} disabledToolIds={draft.planDisabledToolIds} onLevels={toolLevels=>{setDraft(current=>({...current,toolLevels}));onSaved({...initial,toolLevels});}} onReplaced={async()=>{const response=await fetch("/api/config",{cache:"no-store"});if(response.ok){const next=await response.json();setDraft(current=>({...current,mcpConnections:next.mcpConnections}));onSaved(next);}}}/>}
          {tab==="tools"&&admin&&<><HarnessSettingsPanel draft={draft} setDraft={setDraft}/><div className="harness-settings"><BrowserHarnessSection draft={draft} setDraft={setDraft}/><YoutubeHarnessSection draft={draft} setDraft={setDraft}/></div><ToolsSettings c={c} draft={draft} setDraft={setDraft}/><StorageSettingsPanel draft={draft} setDraft={setDraft} superadmin={initial.account?.role==="superadmin"}/></>}
          {tab==="models"&&<ModelSettings c={c} draft={draft} availableModels={availableDraftModels} setDraft={setDraft} activeModelId={activeModelId} setActiveModelId={setActiveModelId} activeModel={activeModel} updateModel={updateModel} addAlias={addAlias} account={account} workspace={admin}/>}
          {tab==="reasoning"&&<ReasoningSettings c={c} draft={draft} availableModels={availableDraftModels} setDraft={setDraft} activeModelId={activeModelId} setActiveModelId={setActiveModelId} activeModel={activeModel} updateModel={updateModel} addPreset={addPreset} account={account}/>}
          {tab==="users"&&admin&&<UsersSettings c={c}/>} {tab==="plans"&&admin&&<PlanSettings models={draft.models} ko={draft.preferences.language==="ko"}/>} {tab==="data"&&admin&&<DataManagementSettings ko={draft.preferences.language==="ko"} superadmin={initial.account?.role==="superadmin"}/>} {tab==="account"&&!admin&&<><AccountSettings c={c} account={initial.account} draft={draft} setDraft={setDraft} onLogout={onLogout} ssoResult={ssoResult}/>{chatData}<AccountBackupSettings ko={draft.preferences.language==="ko"}/></>}
          {subpages.length > 0 && mobileSub === null && <div className="settings-subpage-menu" role="navigation" data-subpage-keep aria-label={currentSection?.label}>{subpages.map((page, index) => <button key={`${index}-${page.title}`} type="button" onClick={() => { setMobileSub(index); contentRef.current?.scrollTo({ top: 0 }); }}><span><strong>{page.title}</strong>{page.description && <small>{page.description}</small>}</span><ChevronRight size={17} /></button>)}</div>}
        </div>
      </div>
      </SettingsDetailContext.Provider>
      <footer><span>{notice}</span><div>{administrator && <button type="button" role="switch" aria-checked={globalMode} className="scope-switch" disabled={switching || saving} onClick={() => void switchMode()}><Globe size={15}/><span>{ko ? "전역 설정 모드" : "Global settings"}</span><b className={`toggle ${globalMode ? "on" : ""}`}><i /></b></button>}<button className="secondary-button" onClick={() => closeSettings()}>{dirty?c.cancel:c.close}</button>{!["users","plans","data","mcp","computer"].includes(tab)&&<button className="save-button" onClick={save} disabled={saving||!dirty}>{saving?c.saving:c.saveChanges}</button>}</div></footer>
    </section>{detectDialog}
  </div>,document.body);
}

function AssistantAttachmentGallery({attachments}:{attachments:StoredAttachment[]}){
  const[preview,setPreview]=useState<StoredAttachment>();
  const images=attachments.filter(attachment=>attachment.mimeType.startsWith("image/"));
  if(!images.length)return null;
  return <><div className={`assistant-generated-images count-${Math.min(images.length,4)}`}>{images.map(attachment=><button type="button" key={attachment.id} onClick={()=>setPreview(attachment)} aria-label={attachment.name}><img src={attachment.url} alt={attachment.name} loading="lazy" decoding="async" width={attachment.width} height={attachment.height}/></button>)}</div>{preview&&<ImageLightbox src={preview.url} alt={preview.name} onClose={()=>setPreview(undefined)}/>}</>;
}

function ToolsSettings({ c, draft, setDraft }: { c: CopySet; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>> }) {
  const setValue = (key: keyof ToolSettings, value: number) => setDraft((current) => ({ ...current, toolSettings: { ...current.toolSettings, [key]: value } }));
  // Related limits stay together so the tab reads as four short topics instead of one long grid.
  const groups: Array<{ title: string; fields: Array<{ key: keyof ToolSettings; label: string; min: number; max: number; step?: number }> }> = [
    { title: c.toolLoopGroup, fields: [
      { key: "maxToolRounds", label: c.maxToolRounds, min: 1, max: 10_000 },
    ] },
    { title: c.interactiveToolGroup, fields: [
      { key: "maxMultipleChoiceQuestions", label: c.maxMultipleChoiceQuestions, min: 1, max: 10 },
    ] },
    { title: c.attachmentGroup, fields: [
      { key: "maxAttachmentsPerMessage", label: c.maxAttachments, min: 1, max: 50 },
      { key: "imageUploadLimitMb", label: c.imageUploadLimit, min: 1, max: 50 },
      { key: "imageDownloadLimitMb", label: c.imageDownloadLimit, min: 1, max: 50 },
      { key: "textDownloadLimitMb", label: c.textDownloadLimit, min: .0625, max: 10, step: .0625 },
      { key: "textCharacterLimit", label: c.textCharacterLimit, min: 1_000, max: 1_000_000 },
    ] },
    { title: c.pdfGroup, fields: [
      { key: "pdfSizeLimitMb", label: c.pdfSizeLimit, min: 1, max: 100 },
      { key: "pdfPageLimit", label: c.pdfPageLimit, min: 1, max: 500 },
      { key: "pdfTextCharacterLimit", label: c.pdfTextLimit, min: 1_000, max: 1_000_000 },
      { key: "pdfVisionPageLimit", label: c.pdfVisionPages, min: 0, max: 20 },
      { key: "pdfProcessingTimeoutSeconds", label: c.pdfTimeout, min: 5, max: 120 },
    ] },
    { title: c.cleanupGroup, fields: [
      { key: "temporaryFileTtlMinutes", label: c.temporaryFileTtl, min: 5, max: 1_440 },
      { key: "orphanUploadTtlHours", label: c.orphanTtl, min: 1, max: 168 },
    ] },
  ];
  return <div className="settings-section wide tools-settings-section"><SectionTitle icon={<Wrench size={19} />} title={c.toolsSettingsTitle} description={c.toolsSettingsDesc} />{groups.map((group) => <div className="settings-group" key={group.title}><h4>{group.title}</h4><div className="tool-settings-grid">{group.fields.map((field) => <label className="field" key={field.key}><span>{field.label}</span><input type="number" min={field.min} max={field.max} step={field.step || 1} value={draft.toolSettings[field.key]} onChange={(event) => setValue(field.key, Number(event.target.value))} /></label>)}</div></div>)}<p className="settings-help tool-settings-help">{c.toolsSafetyHelp}</p></div>;
}

function GeneralSettings({ c, draft, setDraft, admin, onExport, onImport, importing }: { c: CopySet; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; admin: boolean; onExport: () => void; onImport: (file: File) => Promise<void>; importing: boolean }) {
  const importInputRef = useRef<HTMLInputElement>(null);
  function selectLanguage(language: Locale) { setDraft((current) => ({ ...current, preferences: { ...current.preferences, language } })); }
  function toggleOnDemand() { setDraft((current) => ({ ...current, preferences: { ...current.preferences, onDemand: !current.preferences.onDemand } })); }
  return <div className="settings-section scoped-settings"><SectionTitle icon={<Settings2 size={19} />} title={c.generalTitle} description={c.generalDesc} /><div className="general-setting-card"><div><strong>{c.interfaceLanguage}</strong><small>{c.languageHelp}</small></div><div className="language-options" role="radiogroup" aria-label={c.interfaceLanguage}><button role="radio" aria-checked={draft.preferences.language === "en"} className={draft.preferences.language === "en" ? "active" : ""} onClick={() => selectLanguage("en")}><span>EN</span><div><strong>{c.english}</strong><small>English</small></div>{draft.preferences.language === "en" && <Check size={16} />}</button><button role="radio" aria-checked={draft.preferences.language === "ko"} className={draft.preferences.language === "ko" ? "active" : ""} onClick={() => selectLanguage("ko")}><span>한</span><div><strong>{c.korean}</strong><small>한국어</small></div>{draft.preferences.language === "ko" && <Check size={16} />}</button></div></div>{admin && <div className="general-setting-card general-toggle-card" data-forced><div><strong>{c.onDemand}</strong><small>{c.onDemandHelp}</small></div><button role="switch" aria-checked={draft.preferences.onDemand} aria-label={c.onDemand} className={`toggle ${draft.preferences.onDemand ? "on" : ""}`} onClick={toggleOnDemand}><i /></button></div>}<div className="general-setting-card settings-transfer-card"><div><strong>{c.modelSettingsTransfer}</strong><small>{c.modelSettingsTransferDesc}</small></div><div className="settings-transfer-actions"><button type="button" onClick={onExport}><Download size={15} />{c.exportModelSettings}</button><button type="button" disabled={importing} onClick={() => importInputRef.current?.click()}><Upload size={15} />{c.importModelSettings}</button><input ref={importInputRef} type="file" accept="application/json,.json" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void onImport(file); }} /></div></div>{!admin && <><SegmentedSetting label={draft.preferences.language === "ko" ? "메시지 수정" : "Editing messages"} help={draft.preferences.language === "ko" ? "뒤에 대화가 이어진 메시지를 수정할 때의 동작입니다. 수정만 적용하면 뒤의 대화가 그대로 남습니다." : "What happens when you edit a message that has later messages. Apply edit only keeps them."} value={draft.preferences.messageEditMode || "ask"} onChange={value => setDraft(current => ({ ...current, preferences: { ...current.preferences, messageEditMode: value as MessageEditMode } }))} options={draft.preferences.language === "ko" ? [{ id: "truncate", label: "전부 삭제" }, { id: "in_place", label: "수정만 적용" }, { id: "ask", label: "항상 묻기" }] : [{ id: "truncate", label: "Remove what follows" }, { id: "in_place", label: "Apply edit only" }, { id: "ask", label: "Always ask" }]} /><SegmentedSetting label={draft.preferences.language === "ko" ? "압축된 메시지를 수정했을 때" : "Editing a compacted message"} help={draft.preferences.language === "ko" ? "모델이 압축 요약으로 받는 메시지를 수정했을 때, 압축 내용을 직접 고칠지 정합니다." : "When you edit a message the model only sees through the compaction summary, whether to edit the summary yourself."} value={draft.preferences.compactedEditMode || "ask"} onChange={value => setDraft(current => ({ ...current, preferences: { ...current.preferences, compactedEditMode: value as CompactedEditMode } }))} options={draft.preferences.language === "ko" ? [{ id: "edit_summary", label: "항상 편집으로 넘어가기" }, { id: "ignore", label: "항상 무시하기" }, { id: "ask", label: "항상 묻기" }] : [{ id: "edit_summary", label: "Always open the summary" }, { id: "ignore", label: "Always leave it" }, { id: "ask", label: "Always ask" }]} /></>}<div className="general-setting-card app-version-card"><div><strong>{c.appVersion}</strong><small>NeuralNetUI</small></div><b>{APP_RELEASE_NAME}</b></div></div>;
}

/** A setting with a few exclusive choices, shown as a segmented control. */
function SegmentedSetting({ label, help, value, options, onChange }: { label: string; help: string; value: string; options: Array<{ id: string; label: string }>; onChange: (value: string) => void }) {
  return <div className="general-setting-card segmented-setting"><div><strong>{label}</strong><small>{help}</small></div>
    <div className="segmented-control" role="radiogroup" aria-label={label}>{options.map(option => <button key={option.id} type="button" role="radio" aria-checked={value === option.id} className={value === option.id ? "active" : ""} onClick={() => onChange(option.id)}>{option.label}</button>)}</div>
  </div>;
}

/** One accent chooser: six named swatches, a custom entry, and the hex field the custom entry needs. */
function AccentPicker({ forced, c, label, help, palette, color, onChange }: { forced?: boolean; c: CopySet; label: string; help: string; palette: AccentPaletteId; color: string; onChange: (value: { accentPalette?: AccentPaletteId; accentColor?: string }) => void }) {
  const [hexText, setHexText] = useState(color);
  useEffect(() => { setHexText(color); }, [color]);
  const paletteName: Record<AccentPaletteId, string> = { blue: c.accentBlue, violet: c.accentViolet, teal: c.accentTeal, amber: c.accentAmber, rose: c.accentRose, graphite: c.accentGraphite, custom: c.accentCustom };
  return <div className="general-setting-card" data-forced={forced || undefined}>
    <div><strong>{label}</strong><small>{help}</small></div>
    <div className="accent-swatches" role="radiogroup" aria-label={label}>
      {ACCENT_PALETTES.map((entry) => <button key={entry.id} type="button" role="radio" aria-checked={palette === entry.id} aria-label={`${label}: ${paletteName[entry.id]}`} title={paletteName[entry.id]} className={palette === entry.id ? "active" : ""} style={{ "--swatch": entry.hex } as React.CSSProperties} onClick={() => onChange({ accentPalette: entry.id })}><i /></button>)}
      <button type="button" role="radio" aria-checked={palette === "custom"} aria-label={`${label}: ${c.accentCustom}`} title={c.accentCustom} className={`custom ${palette === "custom" ? "active" : ""}`} style={{ "--swatch": color } as React.CSSProperties} onClick={() => onChange({ accentPalette: "custom" })}><i /></button>
    </div>
    {palette === "custom" && <div className="accent-custom-row">
      <input type="color" aria-label={`${label}: ${c.accentCustom}`} value={color} onChange={(event) => onChange({ accentColor: normalizeHexColor(event.target.value) })} />
      <input type="text" aria-label={`${label}: ${c.accentHex}`} maxLength={7} spellCheck={false} value={hexText} onChange={(event) => { setHexText(event.target.value); const valid = normalizeHexColor(event.target.value, ""); if (valid) onChange({ accentColor: valid }); }} onBlur={() => setHexText(color)} />
    </div>}
  </div>;
}

function AppearanceSettings({ c, draft, setDraft, admin }: { c: CopySet; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; admin: boolean }) {
  const appearance = draft.preferences.appearance || DEFAULT_APPEARANCE;
  const locale: Locale = draft.preferences.language === "ko" ? "ko" : "en";
  const loginAppearance = draft.loginAppearance || DEFAULT_LOGIN_APPEARANCE;
  const patchLogin = (value: Partial<LoginAppearance>) => setDraft((current) => ({ ...current, loginAppearance: { ...(current.loginAppearance || DEFAULT_LOGIN_APPEARANCE), ...value } }));
  const togglePreference = (key: "showModelIdentifiers" | "renderStrikethrough") => setDraft((current) => ({
    ...current,
    preferences: { ...current.preferences, [key]: current.preferences[key] === false },
  }));
  const patch = (value: Partial<AppearancePreferences>) => setDraft((current) => ({
    ...current,
    preferences: { ...current.preferences, appearance: { ...(current.preferences.appearance || DEFAULT_APPEARANCE), ...value } },
  }));
  const cards = (label: string, value: string, options: Array<{ id: string; icon: React.ReactNode; title: string; description: string }>, onSelect: (id: string) => void) =>
    <div className="option-cards appearance-cards" role="radiogroup" aria-label={label}>{options.map((option) => <button key={option.id} type="button" role="radio" aria-checked={value === option.id} className={value === option.id ? "active" : ""} onClick={() => onSelect(option.id)}>
      <span className="option-card-icon">{option.icon}</span>
      <div><strong>{option.title}</strong><small>{option.description}</small></div>
      {value === option.id && <Check size={16} />}
    </button>)}</div>;
  return <div className="settings-section scoped-settings">
    <SectionTitle icon={<Palette size={19} />} title={c.appearanceTitle} description={c.appearanceDesc} />
    {/* Parts of this long section; on a phone each is its own screen (settings-subpages). */}
    <div className="subpage-group" data-subpage={locale === "ko" ? "목록과 텍스트" : "Lists and text"} data-subpage-desc={locale === "ko" ? "모델 이름·식별자, 취소선, 가중치, 서버 이름 표시" : "Model identifiers, strikethrough, weights, server names"}>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.showModelIdentifiers}</strong><small>{c.showModelIdentifiersHelp}</small></div><button role="switch" aria-checked={draft.preferences.showModelIdentifiers !== false} aria-label={c.showModelIdentifiers} className={`toggle ${draft.preferences.showModelIdentifiers !== false ? "on" : ""}`} onClick={() => togglePreference("showModelIdentifiers")}><i /></button></div>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.renderStrikethrough}</strong><small>{c.renderStrikethroughHelp}</small></div><button role="switch" aria-checked={draft.preferences.renderStrikethrough !== false} aria-label={c.renderStrikethrough} className={`toggle ${draft.preferences.renderStrikethrough !== false ? "on" : ""}`} onClick={() => togglePreference("renderStrikethrough")}><i /></button></div>
    {admin && <div className="general-setting-card general-toggle-card" data-forced><div><strong>{c.showModelWeights}</strong><small>{c.showModelWeightsDesc}</small></div><button role="switch" aria-checked={draft.showModelWeights === true} aria-label={c.showModelWeights} className={`toggle ${draft.showModelWeights ? "on" : ""}`} onClick={() => setDraft((current) => ({ ...current, showModelWeights: !current.showModelWeights }))}><i /></button></div>}
    {admin && <div className="general-setting-card general-toggle-card" data-forced><div><strong>{c.showModelConnectionNames}</strong><small>{c.showModelConnectionNamesDesc}</small></div><button role="switch" aria-checked={draft.showModelConnectionNames === true} aria-label={c.showModelConnectionNames} className={`toggle ${draft.showModelConnectionNames ? "on" : ""}`} onClick={() => setDraft((current) => ({ ...current, showModelConnectionNames: !current.showModelConnectionNames }))}><i /></button></div>}
    {draft.models.some((model) => model.routerModel) && <div className="general-setting-card general-toggle-card"><div><strong>{c.lmfShowAllWindows}</strong><small>{c.lmfShowAllWindowsHelp}</small></div><button type="button" role="switch" aria-checked={appearance.lmfShowAllWindows === true} aria-label={c.lmfShowAllWindows} className={`toggle ${appearance.lmfShowAllWindows === true ? "on" : ""}`} onClick={() => patch({ lmfShowAllWindows: appearance.lmfShowAllWindows !== true })}><i /></button></div>}
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "색상" : "Colours"} data-subpage-desc={locale === "ko" ? "강조 색상, 배경 색, 로그인 화면 색상" : "Accent, background glow, sign-in colour"}>
    <AccentPicker c={c} label={c.accentTitle} help={c.accentHelp} palette={appearance.accentPalette} color={appearance.accentColor} onChange={patch} />
    <div className="general-setting-card general-toggle-card"><div><strong>{c.chatBackgroundGlow}</strong><small>{c.chatBackgroundGlowHelp}</small></div><button type="button" role="switch" aria-checked={appearance.chatBackgroundGlow !== false} aria-label={c.chatBackgroundGlow} className={`toggle ${appearance.chatBackgroundGlow !== false ? "on" : ""}`} onClick={() => patch({ chatBackgroundGlow: appearance.chatBackgroundGlow === false })}><i /></button></div>
    {admin && <AccentPicker forced c={c} label={c.loginAccentTitle} help={c.loginAccentHelp} palette={loginAppearance.accentPalette} color={loginAppearance.accentColor} onChange={patchLogin} />}
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "환영 메시지" : "Greetings"} data-subpage-desc={locale === "ko" ? "시간대별 메인 화면 문구" : "Main screen greetings by time of day"}>
    <div className="general-setting-card greeting-settings">
      <div><strong>{locale === "ko" ? "환영 메시지" : "Greetings"}</strong><small>{locale === "ko" ? "메인 화면을 열 때마다 시간대에 맞는 문구를 무작위로 표시합니다." : "Show a random greeting for the time of day whenever the home screen opens."}</small></div>
      <p className="settings-help">{locale === "ko" ? "현재 언어의 문구를 편집합니다. {name}은 이름으로 바뀌며, 비워 두면 기본 문구를 사용합니다." : "Edit greetings for the current language. {name} becomes your name; leave blank to use the default."}</p>
      {BAND_STARTS.map(([band, start], bandIndex) => {
        const names = locale === "ko" ? ["이른 새벽", "아침", "점심", "오후", "저녁", "밤", "늦은 밤"] : ["Early dawn", "Morning", "Midday", "Afternoon", "Evening", "Night", "Late night"];
        const end = BAND_STARTS[(bandIndex + 1) % BAND_STARTS.length][1];
        return <details key={band}><summary>{names[bandIndex]} <span>{String(start).padStart(2, "0")}:00–{String(end).padStart(2, "0")}:00</span></summary>
          <div className="greeting-fields">{greetingsFor(locale, band).map((fallback, index) => <label className="field" key={index}><span>{locale === "ko" ? "문구" : "Greeting"} {index + 1}</span><input maxLength={200} value={appearance.greetings?.[locale]?.[band]?.[index] ?? fallback} onChange={(event) => {
            const lines = [...(appearance.greetings?.[locale]?.[band] || greetingsFor(locale, band))];
            lines[index] = event.target.value;
            patch({ greetings: { ...appearance.greetings, [locale]: { ...appearance.greetings?.[locale], [band]: lines } } });
          }} placeholder={fallback} /></label>)}</div>
        </details>;
      })}
    </div>
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "사이드바" : "Sidebar"} data-subpage-desc={locale === "ko" ? "사이드바에 고정할 항목과 순서" : "Pinned items and their order"}>
    <SidebarPinnedCard ko={locale === "ko"} value={appearance.sidebarPinned} onChange={sidebarPinned => patch({ sidebarPinned })} />
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "응답 표시" : "Responses"} data-subpage-desc={locale === "ko" ? "도구 기록 줄 바꿈, 추론 설명, 생각 시간, 진행률, 스트리밍 표시" : "Tool record wrapping, reasoning notes, thinking time, progress, streaming"}>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.wrapToolLines}</strong><small>{c.wrapToolLinesHelp}</small></div><button type="button" role="switch" aria-checked={appearance.wrapToolLines === true} aria-label={c.wrapToolLines} className={`toggle ${appearance.wrapToolLines === true ? "on" : ""}`} onClick={() => patch({ wrapToolLines: appearance.wrapToolLines !== true })}><i /></button></div>
    <div className="general-setting-card">
      <div><strong>{c.reasoningNotesTitle}</strong><small>{c.reasoningNotesHelp}</small></div>
      <div className="reasoning-notes-head">
        <button role="switch" aria-checked={appearance.showReasoningNotes} aria-label={c.reasoningNotesTitle} className={`toggle ${appearance.showReasoningNotes ? "on" : ""}`} onClick={() => patch({ showReasoningNotes: !appearance.showReasoningNotes })}><i /></button>
      </div>
      {appearance.showReasoningNotes && <><div className="reasoning-notes">
        {REASONING_NOTE_KEYS.map((key) => <label className="field" key={key}>
          <span>{reasoningOptionName(key === "off" ? "off" : key)}</span>
          <input value={appearance.reasoningNotes?.[key] || ""} maxLength={200} placeholder={defaultReasoningNote(key, locale)} onChange={(event) => {
            const notes = { ...(appearance.reasoningNotes || {}) };
            if (event.target.value.trim()) notes[key] = event.target.value; else delete notes[key];
            patch({ reasoningNotes: notes });
          }} />
        </label>)}
      </div><p className="settings-help">{c.reasoningNotesReset}</p></>}
    </div>
    <div className="general-setting-card thinking-timing-settings">
      <div><strong>{c.thinkingTimingTitle}</strong><small>{c.thinkingTimingHelp}</small></div>
      <div className="thinking-timing-toggle"><span><strong>{c.thinkingIncludesPrompt}</strong><small>{c.thinkingIncludesPromptDesc}</small></span><button type="button" role="switch" aria-checked={appearance.thinkingIncludesPromptTime} aria-label={c.thinkingIncludesPrompt} className={`toggle ${appearance.thinkingIncludesPromptTime ? "on" : ""}`} onClick={() => patch({ thinkingIncludesPromptTime: !appearance.thinkingIncludesPromptTime })}><i /></button></div>
      <div className="thinking-timing-toggle"><span><strong>{c.thinkingShowsPrompt}</strong><small>{c.thinkingShowsPromptDesc}</small></span><button type="button" role="switch" aria-checked={appearance.thinkingShowsPromptTime} aria-label={c.thinkingShowsPrompt} className={`toggle ${appearance.thinkingShowsPromptTime ? "on" : ""}`} onClick={() => patch({ thinkingShowsPromptTime: !appearance.thinkingShowsPromptTime })}><i /></button></div>
    </div>
    <div className="general-setting-card">
      <div><strong>{locale === "ko" ? "모델 서버 진행률" : "Model server progress"}</strong><small>{locale === "ko" ? "모델 로드와 프롬프트 처리 상태의 표시 방식입니다. 서버에서 진행률을 제공하지 않으면 로딩 표시를 사용합니다." : "Display model loading and prompt processing progress. Loading indicators are used when the server provides no percentage."}</small></div>
      <SelectMenu label={locale === "ko" ? "진행률 표시" : "Progress display"} value={appearance.lmStudioProgress} options={[
        { value: "text", label: locale === "ko" ? "상태 메시지" : "Status message" },
        { value: "percent", label: locale === "ko" ? "퍼센트" : "Percentage" },
        { value: "donut", label: locale === "ko" ? "도넛" : "Donut" },
        { value: "both", label: locale === "ko" ? "퍼센트와 도넛" : "Percentage and donut" },
      ]} onChange={(value) => patch({ lmStudioProgress: value as AppearancePreferences["lmStudioProgress"] })} />
    </div>
    <div className="general-setting-card">
      <div><strong>{c.streamRevealTitle}</strong><small>{c.streamRevealHelp}</small></div>
      {cards(c.streamRevealTitle, appearance.streamReveal, [
        { id: "instant", icon: <Zap size={17} />, title: c.streamInstant, description: c.streamInstantDesc },
        { id: "fade", icon: <Type size={17} />, title: c.streamFade, description: c.streamFadeDesc },
      ], (id) => patch({ streamReveal: id as AppearancePreferences["streamReveal"] }))}
      {appearance.streamReveal === "fade" && <><p className="settings-help">{c.streamFadeDurationHelp}</p><div className="appearance-slider"><input type="range" min={80} max={800} step={20} aria-label={c.streamFadeDuration} value={appearance.streamFadeDurationMs} onChange={(event) => patch({ streamFadeDurationMs: Number(event.target.value) })} /><b>{appearance.streamFadeDurationMs} ms</b></div></>}
    </div>
  </div>
  </div>;
}

function ConnectionSettings({ c, draft, setDraft, onDetect, detectingConnectionId, statusNonce, initialServerStates, onServerStates }: { c: CopySet; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; onDetect: (connectionId: string) => void; detectingConnectionId: string; statusNonce: number; initialServerStates: Record<string, ServerState>; onServerStates: (states: Record<string, ServerState>) => void }) {
  const [activeConnectionId, setActiveConnectionId] = useState(draft.connections[0]?.id || "");
  const activeConnection = draft.connections.find((connection) => connection.id === activeConnectionId) || draft.connections[0];
  const activeIndex = activeConnection ? draft.connections.findIndex((connection) => connection.id === activeConnection.id) : -1;
  function replaceConnections(connections: PublicConfig["connections"]) { setDraft(current => { const merged = reconcileConnectionEdits(connections, current.models); return { ...current, connections: merged, models: resolveConnectionModels(merged, current.models.filter(model => model.isAlias), current.models.map(model => model.id)) }; }); }
  function patchConnection(id: string, patch: Partial<PublicConfig["connections"][number]>) { replaceConnections(draft.connections.map((connection) => connection.id === id ? { ...connection, ...patch } : connection)); }
  function addConnection() { const connection = { id: uid("connection"), name: "LM Studio", driver: "lmstudio" as const, baseUrl: "http://localhost:1234", apiKey: "", hasApiKey: false, models: [] }; replaceConnections([...draft.connections, connection]); setActiveConnectionId(connection.id); }
  const { dialog: messageDialog, confirm: askConfirm } = useMessageDialog(draft.preferences.language === "ko");
  const [serverStates, setServerStates] = useState<Record<string, ServerState>>(initialServerStates);
  const [statusTick, setStatusTick] = useState(0);
  // Probe what the draft describes, so an edited address or a new server shows its state before saving. Beyond
  // edits, servers are rechecked after model detection and when typing resumes after a minute, never on a timer.
  const probeKey = JSON.stringify(draft.connections.map(({ id, driver, baseUrl, backupUrls, apiKey, clearApiKey, disabled }) => ({ id, driver, baseUrl, backupUrls, apiKey, clearApiKey, disabled })));
  useKeyboardReturn(60_000, useCallback(() => setStatusTick((tick) => tick + 1), []));
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch("/api/models/status", { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ connections: JSON.parse(probeKey) }), signal: controller.signal })
        .then((response) => response.ok ? response.json() : undefined)
        .then((body: { statuses?: Record<string, ServerState> } | undefined) => { if (body?.statuses) { setServerStates(body.statuses); onServerStates(body.statuses); } })
        .catch(() => undefined);
    }, 500);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [probeKey, statusTick, statusNonce, onServerStates]);
  const stateOf = (connection: PublicConfig["connections"][number]): ServerState | undefined => connection.disabled ? "disabled" : serverStates[connection.id] === "disabled" ? undefined : serverStates[connection.id];
  const stateLabel = (state?: ServerState) => state === "online" ? c.serverStateOnline : state === "offline" ? c.serverStateOffline : state === "error" ? c.serverStateError : state === "disabled" ? c.serverStateDisabled : undefined;
  async function confirmRemoveConnection(connection: PublicConfig["connections"][number]) {
    if (draft.connections.length < 2) return;
    if (await askConfirm({ tone: "danger", title: c.removeConnection, message: c.confirmRemoveConnection, detail: `${connection.name} · ${c.removeConnectionDetail}`, confirmLabel: c.confirmDelete })) removeConnection(connection.id);
  }
  function removeConnection(id: string) {
    if (draft.connections.length < 2) return;
    const index = draft.connections.findIndex((connection) => connection.id === id);
    const next = draft.connections.filter((connection) => connection.id !== id);
    const merged = reconcileConnectionEdits(next, draft.models);
    const models = resolveConnectionModels(merged, draft.models.filter(model => model.isAlias), draft.models.map(model => model.id));
    setDraft(current => ({ ...current, connections: merged, models }));
    setActiveConnectionId(next[Math.min(Math.max(index, 0), next.length - 1)]?.id || "");
  }
  function moveConnection(sourceIds: string[], targetId: string) { replaceConnections(moveItemsById(draft.connections, sourceIds, targetId)); if (sourceIds.length === 1) setActiveConnectionId(sourceIds[0]); }
  function nudgeConnection(offset: -1 | 1) { if (!activeConnection) return; replaceConnections(nudgeItemById(draft.connections, activeConnection.id, offset)); }
  const actions = <OrderActions c={c} onAdd={addConnection} addLabel={c.addConnection} onUp={() => nudgeConnection(-1)} onDown={() => nudgeConnection(1)} disableUp={activeIndex <= 0} disableDown={activeIndex < 0 || activeIndex === draft.connections.length - 1} />;
  // Each driver carries its own capability table, revealed from the info marker in the picker.
  const locale: Locale = draft.preferences.language === "ko" ? "ko" : "en";
  const driverOptions = ([["openai", "OpenAI API"], ["lmstudio", "LM Studio"], ["google", "Google Gemini"], ["anthropic", "Anthropic Claude"], ["lmf", "LMFuseFramework"], ["basalt", "Basalt"], ["strata", "Strata"]] as Array<[ConnectionDriver, string]>).map(([driver, name]) => {
    const rows = driverCapabilities(driver, locale);
    return { value: driver, label: name, info: { title: name, rows, summary: `${name} — ${capabilitySummary(rows, locale)}` } };
  });
  return <div className="settings-section wide"><SectionTitle icon={<Server size={19} />} title={c.serverTitle} description={c.serverDesc} />
    <div className="split-model-editor connection-editor">
      <ModelColumn c={c} label={c.connection} items={draft.connections.map((connection) => { const state = stateOf(connection); return { id: connection.id, name: connection.name, detail: `${connection.models.length} ${c.models}`, icon: <Server size={13} />, status: state, statusLabel: stateLabel(state) }; })} active={activeConnection?.id || ""} onChange={setActiveConnectionId} onMove={moveConnection} action={actions} />
      <div className="model-editor-pane">{activeConnection ? <div className="editor-card connection-card">{(() => { const detecting = detectingConnectionId === activeConnection.id; return <>
        <div className="connection-card-head"><strong>{activeIndex + 1}. {activeConnection.name}</strong>{activeIndex === 0 && <em>{c.priorityHelp}</em>}<button role="switch" aria-checked={!activeConnection.disabled} aria-label={c.connectionEnabled} title={c.connectionEnabled} className={`toggle ${activeConnection.disabled ? "" : "on"}`} onClick={() => patchConnection(activeConnection.id, { disabled: !activeConnection.disabled })}><i /></button><button className="connection-remove" aria-label={c.removeConnection} title={c.removeConnection} disabled={draft.connections.length < 2} onClick={() => void confirmRemoveConnection(activeConnection)}><Trash2 size={15} /></button></div>
        <div className="form-grid"><label className="field"><span>{c.connectionName}</span><input value={activeConnection.name} onChange={(event) => patchConnection(activeConnection.id, { name: event.target.value })} /></label><label className="field"><span>{c.driver}</span><SelectMenu label={c.driver} value={activeConnection.driver} options={driverOptions} onChange={(value) => { const driver = value as ConnectionDriver; const defaults = DRIVER_DEFAULT_URLS; const knownDefault = !activeConnection.baseUrl.trim() || Object.values(defaults).includes(activeConnection.baseUrl); const names: Record<ConnectionDriver, string> = { openai: "OpenAI API", lmstudio: "LM Studio", google: "Google Gemini", anthropic: "Anthropic Claude", lmf: "LMFuseFramework", basalt: "Basalt", strata: "Strata" }; const knownName = Object.values(names).includes(activeConnection.name); patchConnection(activeConnection.id, { driver, ...(knownDefault ? { baseUrl: defaults[driver] } : {}), ...(knownName ? { name: names[driver] } : {}) }); }} /></label></div>
        <label className="field"><span>{c.baseUrl}</span><input value={activeConnection.baseUrl} onChange={(event) => patchConnection(activeConnection.id, { baseUrl: event.target.value })} placeholder={DRIVER_DEFAULT_URLS[activeConnection.driver]} /><small>{activeConnection.driver === "lmstudio" ? "LM Studio REST API /api/v1" : activeConnection.driver === "google" ? (locale === "ko" ? "Gemini API의 OpenAI 호환 주소 (…/v1beta/openai)" : "Gemini API OpenAI-compatible address (…/v1beta/openai)") : activeConnection.driver === "anthropic" ? (locale === "ko" ? "Anthropic API 주소 (…/v1). 요청은 Messages API로 변환되어 전송됩니다" : "Anthropic API address (…/v1). Requests are sent through the Messages API") : activeConnection.driver === "lmf" ? (locale === "ko" ? "LMFuseFramework의 OpenAI 호환 주소 (…:8700/v1). 세션·라우팅 확장 API(/v1/lmf)도 같은 주소를 씁니다" : "LMFuseFramework OpenAI-compatible address (…:8700/v1). The session and routing extensions (/v1/lmf) use the same address") : activeConnection.driver === "basalt" ? (locale === "ko" ? "Basalt 서버 주소 (…:8080/v1). 모델 목록·로드·언로드는 같은 서버의 /v1/models·/v1/load·/v1/unload를 씁니다" : "Basalt server address (…:8080/v1). Model list, load and unload use /v1/models, /v1/load and /v1/unload on the same server") : activeConnection.driver === "strata" ? (locale === "ko" ? "Strata 서버 주소 (…:8095/v1). 모델 로드·언로드는 같은 서버의 /v1/load·/v1/unload를 씁니다" : "Strata server address (…:8095/v1). Model load and unload use /v1/load and /v1/unload on the same server") : c.baseUrlHelp}</small></label>
        <div className="field backup-urls"><span>{locale === "ko" ? "보조 서버 URL" : "Backup server URLs"}</span>
          {(activeConnection.backupUrls || []).map((url, index) => <div className="backup-url-row" key={index}><input value={url} onChange={(event) => patchConnection(activeConnection.id, { backupUrls: (activeConnection.backupUrls || []).map((item, at) => at === index ? event.target.value : item) })} placeholder={activeConnection.driver === "lmstudio" ? "http://192.168.0.2:1234" : "http://192.168.0.2:8888/v1"} aria-label={`${locale === "ko" ? "보조 서버" : "Backup server"} ${index + 2}`} /><button type="button" className="backup-url-remove" aria-label={locale === "ko" ? "보조 서버 삭제" : "Remove backup server"} title={locale === "ko" ? "보조 서버 삭제" : "Remove backup server"} onClick={() => patchConnection(activeConnection.id, { backupUrls: (activeConnection.backupUrls || []).filter((_, at) => at !== index) })}><Trash2 size={14} /></button></div>)}
          <button type="button" className="backup-url-add" disabled={(activeConnection.backupUrls || []).length >= 16} onClick={() => patchConnection(activeConnection.id, { backupUrls: [...(activeConnection.backupUrls || []), ""] })}>{locale === "ko" ? "+ 보조 서버 추가" : "+ Add backup server"}</button>
          <small>{locale === "ko" ? "같은 모델을 서빙하는 서버를 추가합니다. 모두 온라인이면 작업 중이 아니고 처리한 입출력 토큰이 가장 적은 서버로 보내고, 그렇지 않으면 기본 URL부터 순서대로 온라인인 첫 서버로 보냅니다." : "Add servers that serve the same models. When all are online, requests go to the one that is idle and has handled the fewest input and output tokens; otherwise to the first online server, starting with the base URL."}</small>
        </div>
        <label className="field"><span>{draft.preferences.language === "ko" ? "동시 요청 수" : "Concurrent requests"}</span><input type="number" min={0} max={64} step={1} inputMode="numeric" value={activeConnection.maxConcurrentRequests ?? 1} onChange={(event) => patchConnection(activeConnection.id, { maxConcurrentRequests: Math.min(64, Math.max(0, Math.floor(Number(event.target.value) || 0))) })} /><small>{draft.preferences.language === "ko" ? "이 서버가 한 번에 처리할 수 있는 요청 수입니다. 0은 제한 없음으로, 에이전트가 서브에이전트를 병렬로 실행합니다. 1 이상이면 그 수만큼만 동시에 실행합니다." : "How many requests this server handles at once. 0 means no limit, and the agent runs subagents in parallel; a positive number runs at most that many at once."}</small></label>
        {activeConnection.driver !== "lmf" && <><label className="field"><span>{draft.preferences.language === "ko" ? "최대 모델 상주 한도" : "Maximum resident models"}</span><input type="number" min={0} max={128} step={1} inputMode="numeric" value={activeConnection.maxResidentModels || 0} onChange={(event) => patchConnection(activeConnection.id, { maxResidentModels: Math.min(128, Math.max(0, Math.floor(Number(event.target.value) || 0))) })} /><small>{draft.preferences.language === "ko" ? "0은 제한 없음입니다. 한도를 설정하면 필요할 때 모델을 로드하고, 사용 중이지 않은 모델 중 사용 횟수가 가장 적은 모델부터 교체합니다. 모델 관리 API가 필요합니다." : "0 means unlimited. A positive limit loads models as needed and replaces the least-used idle model. Requires a model-management API."}</small></label>
        <label className="field"><span>{draft.preferences.language === "ko" ? "다른 세션 실행 중 대기 방식" : "Wait policy while other sessions are running"}</span><SelectMenu label={draft.preferences.language === "ko" ? "다른 세션 실행 중 대기 방식" : "Wait policy while other sessions are running"} value={activeConnection.modelWaitPolicy || "capacity"} options={[{ value: "capacity", label: draft.preferences.language === "ko" ? "교체 후보가 모두 사용 중일 때만 대기" : "Wait only when all eviction candidates are busy" }, { value: "serial", label: draft.preferences.language === "ko" ? "다른 세션이 실행 중이면 항상 대기" : "Always wait for other sessions to finish" }]} onChange={(value) => patchConnection(activeConnection.id, { modelWaitPolicy: value as "capacity" | "serial" })} /><small>{draft.preferences.language === "ko" ? "이 앱의 모든 사용자와 대화에 적용됩니다. Alias는 기반 모델과 상주 공간을 공유합니다." : "Applies across all users and conversations in this app. Aliases share residency with their base model."}</small></label></>}
        {activeConnection.driver === "lmf" && (() => { const discountOn = activeConnection.lmfCacheDiscount !== false; return <><div className="model-visibility-row"><div><strong>{draft.preferences.language === "ko" ? "세션·캐시 사용량 할인" : "Session and cache usage discount"}</strong><small>{draft.preferences.language === "ko" ? "채팅마다 LMFuseFramework 세션을 이어 쓰고, 서버가 캐시에서 읽었다고 알린 입력 토큰은 플랜 사용량에서 아래 비율만큼 할인합니다. 끄면 모든 입력 토큰을 그대로 계산합니다." : "Each chat continues an LMFuseFramework session. Input tokens the server reports as read from cache are discounted in plan usage by the rate below. When off, every input token counts in full."}</small></div><button role="switch" aria-label={draft.preferences.language === "ko" ? "세션·캐시 사용량 할인" : "Session and cache usage discount"} aria-checked={discountOn} className={`toggle ${discountOn ? "on" : ""}`} onClick={() => patchConnection(activeConnection.id, { lmfCacheDiscount: !discountOn })}><i /></button></div><label className="field"><span>{draft.preferences.language === "ko" ? "캐시 토큰 할인율 (%)" : "Cached token discount (%)"}</span><input type="number" min={0} max={100} step={1} inputMode="numeric" disabled={!discountOn} value={activeConnection.lmfCacheDiscountPercent ?? 90} onChange={(event) => patchConnection(activeConnection.id, { lmfCacheDiscountPercent: Math.min(100, Math.max(0, Math.round(Number(event.target.value) || 0))) })} /><small>{draft.preferences.language === "ko" ? "캐시에서 읽은 입력 토큰 하나를 몇 % 덜 계산할지 정합니다. 기본값 90%는 캐시 토큰을 10%만 계산합니다." : "How much less each cached input token counts. The default 90% counts cached tokens at 10%."}</small></label><label className="field"><span>{draft.preferences.language === "ko" ? "세션 유지 시간 (시간)" : "Session lifetime (hours)"}</span><input type="number" min={1} max={8760} step={1} inputMode="numeric" value={activeConnection.lmfSessionTtlHours ?? 24} onChange={(event) => patchConnection(activeConnection.id, { lmfSessionTtlHours: Math.min(8760, Math.max(1, Math.round(Number(event.target.value) || 1))) })} /><small>{draft.preferences.language === "ko" ? "채팅이 이 시간 안에 이어지지 않으면 LMFuseFramework 서버에서 그 채팅의 세션을 삭제합니다. 채팅은 그대로 남고, 다음 메시지부터 새 세션이 대화 전체를 받아 이어 갑니다. 채팅을 삭제하면 세션도 바로 삭제합니다." : "When a chat is not continued within this time, its session is deleted on the LMFuseFramework server. The chat stays; its next message opens a new session from the full history. Deleting a chat deletes its session right away."}</small></label></>; })()}
        <label className="field"><span>{c.apiKey}</span><div className="field-with-icon"><KeyRound size={16} /><input type="password" value={activeConnection.apiKey} onChange={(event) => patchConnection(activeConnection.id, { apiKey: event.target.value, clearApiKey: false })} placeholder={activeConnection.hasApiKey ? c.savedKey : activeConnection.driver === "openai" || isCloudDriver(activeConnection.driver) ? c.requiredKey : "Optional"} /></div><small>{c.apiKeyHelp}</small></label>
        <button type="button" className="secondary-button" disabled={activeConnection.clearApiKey || !(activeConnection.hasApiKey || activeConnection.apiKey)} onClick={() => patchConnection(activeConnection.id, { apiKey: "", clearApiKey: true, hasApiKey: false })}>{draft.preferences.language === "ko" ? (activeConnection.clearApiKey ? "API 키 사용 안 함" : "저장된 API 키 삭제") : (activeConnection.clearApiKey ? "API key disabled" : "Remove saved API key")}</button>
        <div className="connection-test"><div><strong>{c.discover}</strong><small>{activeConnection.models.length} {c.models} · {c.discoverDesc}</small></div><button onClick={() => onDetect(activeConnection.id)} disabled={Boolean(detectingConnectionId)}><RefreshCw size={16} className={detecting ? "spin" : ""} />{detecting ? c.detecting : c.detectModels}</button></div>
      </>; })()}</div> : <EmptyState text={c.noModel} />}</div>
    </div>
    {messageDialog}
  </div>;
}

type ModelEditorProps = { draft: PublicConfig; activeModelId: string; setActiveModelId: (id: string) => void; activeModel?: ModelConfig };
type ColumnItem = { id: string; name: string; detail?: string; icon: React.ReactNode; hidden?: boolean; dimmed?: boolean; status?: ServerState; statusLabel?: string; group?: string };
function OrderActions({ c, onAdd, addLabel, disableAdd, afterAdd, onUp, onDown, disableUp, disableDown }: { c: CopySet; onAdd?: () => void; addLabel?: string; disableAdd?: boolean; afterAdd?: React.ReactNode; onUp: () => void; onDown: () => void; disableUp: boolean; disableDown: boolean }) { return <span className="order-actions">{onAdd && <button onClick={onAdd} disabled={disableAdd} title={addLabel} aria-label={addLabel}><Plus size={15} /></button>}{afterAdd}<button onClick={onUp} title={c.moveUp} aria-label={c.moveUp} disabled={disableUp}><ChevronUp size={15} /></button><button onClick={onDown} title={c.moveDown} aria-label={c.moveDown} disabled={disableDown}><ChevronDown size={15} /></button></span>; }
const HIDE_HIDDEN_MODELS_KEY = "neural:settings:hide-hidden-models";
/**
 * The model list of the model and reasoning settings: grouped by connection, models switched off for the main
 * interface struck through, and a switch that leaves them out of the list.
 */
function ModelColumn({ c, models, connections, items, label, active, onChange, showIdentifiers = false, onMove, action, dimmedIds }: { dimmedIds?: Set<string>; c: CopySet; models?: ModelConfig[]; connections?: PublicConfig["connections"]; items?: ColumnItem[]; label?: string; active: string; onChange: (id: string) => void; showIdentifiers?: boolean; onMove?: (sourceIds: string[], targetId: string) => void; action?: React.ReactNode }) {
  const openDetail = useContext(SettingsDetailContext);
  const ko = c.customAlias === "커스텀 별칭";
  const [hideHidden, setHideHidden] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(HIDE_HIDDEN_MODELS_KEY) === "1");
  const rows: ColumnItem[] = items || (models || []).map((model) => ({ id: model.id, name: model.name, detail: showIdentifiers ? model.sourceModel : undefined, icon: model.isAlias ? <Pencil size={14} /> : <NeuralMark size={17} />, hidden: model.visible === false, dimmed: dimmedIds?.has(model.id),
    // Aliases stand apart from connections: their recommended base may sit on any server, or on none at all.
    group: connections ? model.isAlias ? (ko ? "별칭 모델" : "Aliases") : connectionForModel(connections as ConnectionConfig[], model)?.name || (ko ? "연결 없음" : "No connection") : undefined }));
  const hiddenCount = rows.filter(item => item.hidden || item.dimmed).length;
  const shown = hideHidden ? rows.filter(item => !(item.hidden || item.dimmed) || item.id === active) : rows;
  const groups: Array<{ name?: string; rows: ColumnItem[] }> = [];
  for (const item of shown) { const last = groups.at(-1); if (last && last.name === item.group) last.rows.push(item); else groups.push({ name: item.group, rows: [item] }); }
  // PC multi-selection for reordering: Shift-click selects a range from the anchor, Ctrl/Cmd-click adds or removes
  // one row; dragging a selected row then moves the whole selection as one block.
  const [selection, setSelection] = useState<string[]>([]);
  const anchorRef = useRef<string>("");
  const selected = new Set(selection.filter(id => shown.some(item => item.id === id)));
  function clickRow(event: ReactMouseEvent, id: string) {
    if (onMove && event.shiftKey) {
      event.preventDefault();
      const ids = shown.map(item => item.id);
      const from = ids.indexOf(anchorRef.current || active); const to = ids.indexOf(id);
      if (from < 0) { anchorRef.current = id; setSelection([id]); return; }
      const range = ids.slice(Math.min(from, to), Math.max(from, to) + 1);
      setSelection(event.ctrlKey || event.metaKey ? [...new Set([...selection, ...range])] : range);
      return;
    }
    if (onMove && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      const base = selection.length ? selection : active && active !== id ? [active] : [];
      setSelection(base.includes(id) ? base.filter(item => item !== id) : [...base, id]);
      anchorRef.current = id;
      return;
    }
    setSelection([]); anchorRef.current = id;
    // Choosing a row only selects it (on a phone the order buttons then act on it); its pencil opens the editor.
    onChange(id);
  }
  const toggle = () => setHideHidden(value => { const next = !value; try { window.localStorage.setItem(HIDE_HIDDEN_MODELS_KEY, next ? "1" : "0"); } catch { /* private mode */ } return next; });
  const row = (item: ColumnItem) => <button key={item.id} draggable={Boolean(onMove)} className={`${item.id === active ? "active" : ""} ${selected.has(item.id) ? "selected" : ""} ${item.hidden ? "struck" : item.dimmed ? "dimmed" : ""}`} aria-pressed={onMove && selected.size ? selected.has(item.id) : undefined} title={item.hidden ? (ko ? "메인 인터페이스에 표시하지 않는 모델" : "Not shown in the main interface") : undefined} onClick={(event) => clickRow(event, item.id)} onDragStart={(event) => { const ids = selected.has(item.id) ? shown.map(row => row.id).filter(id => selected.has(id)) : [item.id]; if (!selected.has(item.id)) setSelection([]); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", JSON.stringify(ids)); }} onDragOver={(event) => { if (onMove) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }} onDrop={(event) => { if (!onMove) return; event.preventDefault(); let ids: unknown; try { ids = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; } if (Array.isArray(ids) && ids.every(id => typeof id === "string")) onMove(ids, item.id); }}><span className="model-type-icon">{item.icon}{item.status && <i className={`server-status-dot ${item.status}`} role="img" aria-label={item.statusLabel} title={item.statusLabel} />}</span><span><strong>{item.name}</strong>{item.detail && <small>{item.detail}</small>}</span></button>;
  // Phones only: the pencil at the end of each row opens that item's editor on its own screen.
  // The row and its pencil share one grid row (the pencil sits over the row's right end), so the row's highlight
  // runs under the pencil. `line` is the row's grid line inside its list or group (a group's heading takes line 1).
  const editButton = (item: ColumnItem, line: number) => <button key={`${item.id}-edit`} type="button" className="model-row-edit" style={{ gridRow: line }} aria-label={ko ? `${item.name} 설정 편집` : `Edit ${item.name}`} onClick={() => { setSelection([]); onChange(item.id); openDetail(true, item.name); }}><Pencil size={15} /></button>;
  const rowWithEdit = (item: ColumnItem, line: number) => [<Fragment key={item.id}>{cloneElement(row(item), { style: { gridRow: line } })}</Fragment>, editButton(item, line)];
  return <aside className="model-column"><div className="model-column-head"><span>{label || c.models}</span>{action}</div>
    {hiddenCount > 0 && <div className="model-column-filter"><span>{ko ? `가린 모델 안보이기 (${hiddenCount})` : `Hide hidden models (${hiddenCount})`}</span><button type="button" role="switch" aria-checked={hideHidden} aria-label={ko ? "가린 모델 안보이기" : "Hide hidden models"} className={`toggle small ${hideHidden ? "on" : ""}`} onClick={toggle}><i /></button></div>}
    <div className="model-column-list">{groups.map((group, index) => group.name ? <section key={`${group.name}-${index}`} className="model-column-group"><h5>{group.name}<small>{group.rows.length}</small></h5>{group.rows.map((item, index) => rowWithEdit(item, index + 2))}</section> : group.rows.map((item, index) => rowWithEdit(item, index + 1)))}</div></aside>;
}

function ModelSettings({ c, draft, availableModels, setDraft, activeModelId, setActiveModelId, activeModel, updateModel, addAlias, account, workspace }: ModelEditorProps & { workspace: boolean; c: CopySet; availableModels: ModelConfig[]; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; updateModel: (patch: Partial<ModelConfig>) => void; addAlias: () => void; account?: AccountInfo }) {
  const [promptOpen, setPromptOpen] = useState(false);
  const [personalOpen, setPersonalOpen] = useState(false);
  function removeModel() { if (!activeModel) return; const next = draft.models.filter((model) => model.id !== activeModel.id); setDraft((current) => ({ ...current, models: next })); setActiveModelId(next[0]?.id || ""); }
  const editableModels = availableModels.filter((model) => model.isAlias && (!account || model.ownerId === account.id));
  const privileged = account?.role === "admin" || account?.role === "superadmin";
  // Standard accounts also see the models whose system prompt they may personalize, and every shown model while they may
  // keep their own inference parameters, but can change nothing else there.
  const shownModels = account ? privileged ? availableModels.filter((model) => !model.isAlias || model.ownerId === account.id || !model.ownerId) : availableModels.filter((model) => editableModels.includes(model) || model.visible !== false) : availableModels;
  const canEditModel = Boolean(activeModel && (!account || privileged || activeModel.isAlias && activeModel.ownerId === account.id));
  // "모델 가리기": this account only. Greyed in this list, gone from its pickers and agent, and its requests are refused.
  const hiddenForMe = new Set(draft.preferences.hiddenModelIds || []);
  const hideRow = activeModel && !workspace ? <div className="model-visibility-row"><div><strong>{c.hideModel}</strong><small>{c.hideModelDesc}</small></div><button role="switch" aria-label={c.hideModel} aria-checked={hiddenForMe.has(activeModel.id)} className={`toggle ${hiddenForMe.has(activeModel.id) ? "on" : ""}`} onClick={() => { const id = activeModel.id; setDraft(current => { const next = new Set(current.preferences.hiddenModelIds || []); if (next.has(id)) next.delete(id); else next.add(id); return { ...current, preferences: { ...current.preferences, hiddenModelIds: [...next] } }; }); }}><i /></button></div> : null;
  const canSeePrompt = Boolean(activeModel && (privileged || systemPromptEditable(activeModel)));
  const personalPrompt = activeModel ? draft.preferences.modelSystemPrompts?.[activeModel.id] || "" : "";
  function setPersonalPrompt(value: string) {
    if (!activeModel) return;
    const id = activeModel.id;
    setDraft((current) => { const prompts = { ...(current.preferences.modelSystemPrompts || {}) }; if (value.trim()) prompts[id] = value; else delete prompts[id]; return { ...current, preferences: { ...current.preferences, modelSystemPrompts: prompts } }; });
  }
  const [paramsOpen, setParamsOpen] = useState(false);
  // Administrators always reach the parameters; other accounts only while the administrator lets them keep their own.
  const canOpenParams = Boolean(activeModel && (privileged || draft.samplingUserEditable === true));
  const servedForActive = activeModel?.isAlias ? aliasBaseModel(activeModel, availableModels) : activeModel;
  function applyInferenceParams(result: InferenceParamsResult) {
    if (!activeModel) return;
    const id = activeModel.id;
    if (privileged) updateModel({
      samplingParams: result.samplingParams,
      reasoningPresets: activeModel.reasoningPresets.map(preset => result.presetSamplingParams && preset.id in result.presetSamplingParams ? { ...preset, samplingParams: result.presetSamplingParams[preset.id] } : preset),
      ...(result.thinkingTags ? { thinkingTags: result.thinkingTags, thinkingTagsCross: result.thinkingTagsCross } : {}),
    });
    setDraft(current => {
      const next = { ...current, ...(privileged && result.userEditable !== undefined ? { samplingUserEditable: result.userEditable } : {}) };
      if (!result.personal) return next;
      const all = { ...(current.preferences.modelSamplingParams || {}) };
      if (result.personal.base || result.personal.presets) all[id] = result.personal; else delete all[id];
      return { ...next, preferences: { ...next.preferences, modelSamplingParams: all } };
    });
  }
  const paramsButton = activeModel && canOpenParams ? <>
    <div className="model-visibility-row inference-params-entry"><div><strong>{c.inferenceParams}</strong><small>{privileged ? c.inferenceParamsDescAdmin : c.inferenceParamsDescUser}</small></div><button type="button" className="subtle-action" onClick={() => setParamsOpen(true)}><SlidersHorizontal size={15} />{c.inferenceParamsOpen}</button></div>
    {paramsOpen && <InferenceParamsDialog ko={draft.preferences.language === "ko"} model={activeModel} served={servedForActive} presets={activeModel.reasoningPresets} privileged={privileged} accountId={account?.id} userEditable={draft.samplingUserEditable === true} personal={draft.preferences.modelSamplingParams?.[activeModel.id]} canEditThinkingTags={privileged && !activeModel.isAlias} onApply={applyInferenceParams} onClose={() => setParamsOpen(false)} />}
  </> : null;
  const promptFields = activeModel && canSeePrompt ? <>
    <div className="field locked-field"><span id="model-system-prompt-label">{activeModel.isAlias ? c.systemPrompt : c.serverSystemPrompt}</span><textarea rows={5} readOnly aria-labelledby="model-system-prompt-label" value={activeModel.systemPrompt || ""} placeholder={c.systemPromptPlaceholder} />{!activeModel.isAlias && <small className="locked-field-help">{c.serverSystemPromptDesc}</small>}{canEditModel && <button type="button" className="subtle-action" onClick={() => setPromptOpen(true)}><Pencil size={15} />{c.editPrompt}</button>}</div>
    {!workspace && <div className="field locked-field"><span id="personal-system-prompt-label">{c.personalSystemPrompt}</span><textarea rows={4} readOnly aria-labelledby="personal-system-prompt-label" value={personalPrompt} placeholder={c.personalSystemPromptPlaceholder} /><small className="locked-field-help">{c.personalSystemPromptDesc}</small><button type="button" className="subtle-action" onClick={() => setPersonalOpen(true)}><Pencil size={15} />{c.editPrompt}</button></div>}
    {promptOpen && canEditModel && <TextDialog ko={draft.preferences.language === "ko"} title={activeModel.isAlias ? c.systemPrompt : c.serverSystemPrompt} value={activeModel.systemPrompt || ""} multiline allowEmpty placeholder={c.systemPromptPlaceholder} saveLabel={c.saveEdit} cancelLabel={c.cancel} onClose={() => setPromptOpen(false)} onSave={(value) => { updateModel({ systemPrompt: value }); setPromptOpen(false); }} />}
    {personalOpen && <TextDialog ko={draft.preferences.language === "ko"} title={c.personalSystemPrompt} value={personalPrompt} multiline allowEmpty placeholder={c.personalSystemPromptPlaceholder} saveLabel={c.saveEdit} cancelLabel={c.cancel} onClose={() => setPersonalOpen(false)} onSave={(value) => { setPersonalPrompt(value); setPersonalOpen(false); }} />}
  </> : null;
  const effectiveContext = effectiveContextWindowTokens(activeModel, draft.models);
  const advertisedContext = advertisedContextWindowTokens(activeModel, draft.models);
  const inheritedContext = activeModel?.isAlias && activeModel.contextWindowTokens === undefined ? effectiveContext : undefined;
  const activeShownIndex = shownModels.findIndex((model) => model.id === activeModelId);
  function moveModel(sourceIds: string[], targetId: string) { setDraft((current) => ({ ...current, models: moveItemsById(current.models, sourceIds, targetId) })); if (sourceIds.length === 1) setActiveModelId(sourceIds[0]); }
  function nudgeModel(offset: -1 | 1) { const target = shownModels[activeShownIndex + offset]; if (activeModel && target) moveModel([activeModel.id], target.id); }
  function setContextWindow(value: string) {
    const parsed = value.trim() ? Number(value) : undefined;
    updateModel({ contextWindowTokens: parsed && Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined });
  }
  function setVisionMaxEdge(value: string) {
    const parsed = value.trim() ? Number(value) : 1024;
    updateModel({ visionMaxEdgePixels: Number.isFinite(parsed) ? Math.max(128, Math.min(8192, Math.floor(parsed))) : 1024 });
  }
  return <div className="settings-section wide">
    <SectionTitle icon={<NeuralMark size={21} />} title={c.modelsTitle} description={c.modelsDesc} />
    <div className="split-model-editor">
      <ModelColumn c={c} models={shownModels} dimmedIds={hiddenForMe} connections={draft.connections} active={activeModelId} onChange={setActiveModelId} showIdentifiers={draft.preferences.showModelIdentifiers !== false} onMove={moveModel} action={<OrderActions c={c} onAdd={addAlias} addLabel={c.newAlias} onUp={() => nudgeModel(-1)} onDown={() => nudgeModel(1)} disableUp={activeShownIndex <= 0} disableDown={activeShownIndex < 0 || activeShownIndex === shownModels.length - 1} />} />
      <div className="model-editor-pane">{activeModel && shownModels.some((model) => model.id === activeModel.id) && !canEditModel ? <div className="editor-card">
        {hideRow}
        <div className="type-badge">{activeModel.isAlias ? c.customAlias : c.servedModel}</div>
        <div className="form-grid"><label className="field"><span>{c.displayName}</span><input value={activeModel.name} disabled /></label><label className="field"><span>{c.modelId}</span><input value={activeModel.id} disabled /></label></div>
        {promptFields}
        {paramsButton}
      </div> : activeModel && shownModels.some((model) => model.id === activeModel.id) ? <div className="editor-card">
        {activeModel.isAlias && <div className="model-visibility-row"><div><strong>{c.publicModel}</strong><small>{c.publicModelDesc}</small></div><button role="switch" aria-label={c.publicModel} aria-checked={activeModel.isPublic === true} className={`toggle ${activeModel.isPublic ? "on" : ""}`} onClick={() => updateModel({ isPublic: !activeModel.isPublic })}><i /></button></div>}
        <div className="model-visibility-row"><div><strong>{c.showMain}</strong><small>{c.showMainDesc}</small></div><button role="switch" aria-label={c.showMain} aria-checked={activeModel.visible !== false} className={`toggle ${activeModel.visible !== false ? "on" : ""}`} onClick={() => updateModel({ visible: activeModel.visible === false })}><i /></button></div>
        {hideRow}
        <div className="type-badge">{activeModel.isAlias ? c.customAlias : c.servedModel}</div>
        <div className="form-grid"><label className="field"><span>{c.displayName}</span><input value={activeModel.name} onChange={(event) => updateModel({ name: event.target.value })} /></label><label className="field"><span>{c.modelId}</span><input value={activeModel.id} disabled={!activeModel.isAlias} onChange={(event) => { const oldId = activeModel.id; setDraft((current) => ({ ...current, models: current.models.map((model) => model.id === oldId ? { ...model, id: event.target.value } : model) })); setActiveModelId(event.target.value); }} /></label></div>
        <label className="field"><span>{activeModel.isAlias ? c.baseModel : c.servedIdentifier}</span>{activeModel.isAlias ? <SelectMenu label={c.baseModel} value={activeModel.sourceModel} options={availableModels.filter((model) => !model.isAlias && model.visible !== false).map((model) => ({ value: model.sourceModel, label: model.name, detail: draft.preferences.showModelIdentifiers !== false ? model.sourceModel : undefined }))} onChange={(value) => { const base = availableModels.find((model) => !model.isAlias && model.sourceModel === value); updateModel({ sourceModel: value, connectionId: base?.connectionId }); }} /> : <input value={activeModel.sourceModel} onChange={(event) => updateModel({ sourceModel: event.target.value })} />}</label>
        <label className="field context-window-field"><span>{c.contextWindow}</span><input type="number" min={1} step={1} inputMode="numeric" value={activeModel.contextWindowTokens ?? ""} onChange={(event) => setContextWindow(event.target.value)} placeholder={effectiveContext ? String(effectiveContext) : "131072"} /><small>{activeModel.isAlias ? c.aliasContextWindowHelp : c.contextWindowHelp}</small>{inheritedContext ? <small>{c.inheritedContextWindow}: {formatTokens(inheritedContext, draft.preferences.language)}</small> : null}{advertisedContext ? <small>{c.apiContextWindow}: {formatTokens(advertisedContext, draft.preferences.language)}</small> : null}{effectiveContext ? <small>{c.effectiveContextWindow}: {formatTokens(effectiveContext, draft.preferences.language)}</small> : null}</label>
        <label className="field"><span>{c.description}</span><input value={activeModel.description || ""} onChange={(event) => updateModel({ description: event.target.value })} /></label>
        {privileged && (() => { const inherited = activeModel.isAlias ? aliasBaseModel(activeModel, availableModels)?.rememberReasoning === true : false; const remember = activeModel.rememberReasoning ?? inherited; return <div className="model-visibility-row"><div><strong>{c.sendPriorReasoning}</strong><small>{c.rememberReasoningModelDesc}{activeModel.isAlias && activeModel.rememberReasoning === undefined ? ` ${c.aliasInheritsBase}.` : ""}</small></div><button role="switch" aria-label={c.sendPriorReasoning} aria-checked={remember} className={`toggle ${remember ? "on" : ""}`} onClick={() => updateModel({ rememberReasoning: !remember })}><i /></button></div>; })()}
        {privileged && !activeModel.isAlias && <div className="model-visibility-row"><div><strong>{c.systemPromptEditableModel}</strong><small>{c.systemPromptEditableModelDesc}</small></div><button role="switch" aria-label={c.systemPromptEditableModel} aria-checked={activeModel.systemPromptEditable === true} className={`toggle ${activeModel.systemPromptEditable ? "on" : ""}`} onClick={() => updateModel({ systemPromptEditable: activeModel.systemPromptEditable !== true })}><i /></button></div>}
        {privileged && !activeModel.isAlias && <div className="model-visibility-row"><div><strong>{draft.preferences.language === "ko" ? "에이전트에서 사용 가능" : "Usable by the agent"}</strong><small>{draft.preferences.language === "ko" ? "켜면 개인 에이전트(메인 채팅·서브에이전트·자동 실행)가 이 모델을 쓸 수 있습니다. 꺼져 있는 모델은 에이전트 모델 목록에 나오지 않고, 이 모델 위의 별칭도 따릅니다." : "When on, the personal agent (its chat, subagents and automatic runs) may use this model. Models left off are not offered to the agent, nor are aliases built on them."}</small></div><button role="switch" aria-label={draft.preferences.language === "ko" ? "에이전트에서 사용 가능" : "Usable by the agent"} aria-checked={activeModel.agentEnabled === true} className={`toggle ${activeModel.agentEnabled ? "on" : ""}`} onClick={() => updateModel({ agentEnabled: activeModel.agentEnabled !== true })}><i /></button></div>}
        {privileged && !activeModel.isAlias && <label className="field model-weight-field"><span>{draft.preferences.language === "ko" ? "기본 사용량 가중치" : "Default usage weight"}</span><span className="weight-input"><WeightInput value={activeModel.usageWeight ?? 1} onChange={(weight) => updateModel({ usageWeight: weight === 1 ? undefined : weight })} /><em>×</em></span><small>{draft.preferences.language === "ko" ? "이 모델의 토큰 사용량에 곱해지는 기본값입니다. 플랜에서 따로 정하면 플랜 값이 우선합니다. 별칭은 기본 모델의 값을 씁니다." : "Multiplies this model's token usage by default. A weight set in a plan takes precedence. Aliases use their base model's weight."}</small></label>}
        {privileged && !activeModel.isAlias && draft.connections.find((connection) => connection.id === activeModel.connectionId)?.driver === "lmf" && <div className="model-visibility-row"><div><strong>{draft.preferences.language === "ko" ? "라우팅 모델" : "Routing model"}</strong><small>{draft.preferences.language === "ko" ? "요청마다 LMFuseFramework가 공급자와 모델을 고릅니다(대개 auto). 켜면 모델 선택기 아래에 지금 라우팅 중인 모델 이름이 표시됩니다." : "LMFuseFramework picks the provider and model per request (usually auto). When on, the picker shows which model requests are routed to."}</small></div><button role="switch" aria-label={draft.preferences.language === "ko" ? "라우팅 모델" : "Routing model"} aria-checked={activeModel.routerModel === true} className={`toggle ${activeModel.routerModel ? "on" : ""}`} onClick={() => updateModel({ routerModel: activeModel.routerModel !== true })}><i /></button></div>}
        {privileged && !activeModel.isAlias && activeModel.routerModel && activeModel.connectionId && <LmfRouteNames ko={draft.preferences.language === "ko"} connectionId={activeModel.connectionId} names={activeModel.routeDisplayNames || {}} onChange={(names) => updateModel({ routeDisplayNames: Object.keys(names).length ? names : undefined })} />}
        <div className="model-visibility-row"><div><strong>{c.imageGenerationModel}</strong><small>{c.imageGenerationModelDesc}</small></div><button role="switch" aria-label={c.imageGenerationModel} aria-checked={activeModel.imageGeneration===true} className={`toggle ${activeModel.imageGeneration===true?"on":""}`} onClick={()=>updateModel({imageGeneration:activeModel.imageGeneration!==true})}><i/></button></div>
        <div className="model-visibility-row"><div><strong>{c.imageInputModel}</strong><small>{c.imageInputModelDesc}</small></div><button role="switch" aria-label={c.imageInputModel} aria-checked={activeModel.imageInput!==false} className={`toggle ${activeModel.imageInput!==false?"on":""}`} onClick={()=>updateModel({imageInput:activeModel.imageInput===false})}><i/></button></div>
        <div className="model-image-input-row"><div><strong>{c.visionSettings}</strong><small>{c.visionSettingsDesc}</small></div><label><span>{c.visionMaxResolution}</span><input type="number" min={128} max={8192} step={1} inputMode="numeric" disabled={activeModel.visionImageMode !== "max-resolution"} value={activeModel.visionMaxEdgePixels ?? 1024} onChange={(event) => setVisionMaxEdge(event.target.value)} title={c.visionMaxResolutionHelp}/></label><button role="switch" aria-label={c.visionUseOriginal} aria-checked={activeModel.visionImageMode === "max-resolution"} className={`toggle ${activeModel.visionImageMode === "max-resolution" ? "on" : ""}`} onClick={() => updateModel({ visionImageMode: activeModel.visionImageMode === "max-resolution" ? "original" : "max-resolution" })} title={c.visionUseOriginalDesc}><i /></button></div>
        {promptFields}
        {paramsButton}
        {activeModel.isAlias && <button className="danger-action" onClick={removeModel}><Trash2 size={15} /> {c.deleteAlias}</button>}
      </div> : <EmptyState text={c.noModel} />}</div>
    </div>
  </div>;
}

/** Names shown under the picker for each provider an LMFuseFramework routing model may pick. */
function LmfRouteNames({ ko, connectionId, names, onChange }: { ko: boolean; connectionId: string; names: Record<string, string>; onChange: (names: Record<string, string>) => void }) {
  const [entries, setEntries] = useState<Array<{ key: string; provider: string; model?: string; template?: string; effort?: string }>>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); setError("");
    fetch(`/api/lmf/route-entries?connectionId=${encodeURIComponent(connectionId)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => { const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || "Unable to read the routing order."); setEntries(body.entries || []); })
      .catch((caught) => { if (!controller.signal.aborted) { setEntries([]); setError(caught instanceof Error ? caught.message : String(caught)); } });
    return () => controller.abort();
  }, [connectionId, revision]);
  // Names for providers no longer in the routing order stay listed so they can be removed.
  const stale = Object.keys(names).filter((key) => entries && !entries.some((entry) => entry.key === key));
  const setName = (key: string, value: string) => { const next = { ...names }; if (value.trim()) next[key] = value; else delete next[key]; onChange(next); };
  return <div className="field lmf-route-names"><span>{ko ? "라우팅 모델 표시 이름" : "Routed model display names"}</span>
    <small>{ko ? "라우팅이 고를 수 있는 공급자·모델마다 모델 선택기 아래에 보일 이름을 정합니다. 비워 두면 공급자와 모델 이름을 그대로 씁니다." : "Name each provider and model the routing can pick, as shown under the model picker. Empty names show the provider and model as they are."}</small>
    {entries === undefined ? <p className="lmf-route-status"><LoaderCircle size={14} className="spin" />{ko ? "라우팅 순서를 불러오는 중" : "Loading the routing order"}</p> : null}
    {error && <p className="lmf-route-status error">{error} <button type="button" className="subtle-action" onClick={() => setRevision((value) => value + 1)}><RefreshCw size={13} />{ko ? "다시 시도" : "Retry"}</button></p>}
    {[...(entries || []), ...stale.map((key) => ({ key, provider: key.split("/")[0], model: key.split("/").slice(1).join("/") || undefined, template: undefined, effort: undefined, stale: true }))].map((entry) => <label key={entry.key} className="lmf-route-name-row"><span><strong>{entry.provider}</strong><small>{[entry.model || entry.template, "stale" in entry ? (ko ? "현재 라우팅 순서에 없음" : "not in the current routing order") : ""].filter(Boolean).join(" · ")}</small></span><input value={names[entry.key] || ""} placeholder={[entry.provider, entry.model || entry.template].filter(Boolean).join(" · ")} maxLength={80} onChange={(event) => setName(entry.key, event.target.value)} /></label>)}
    {entries && !entries.length && !error && <p className="lmf-route-status">{ko ? "라우팅 순서가 비어 있습니다." : "The routing order is empty."}</p>}
  </div>;
}

function ReasoningSettings({ c, draft, availableModels, setDraft, activeModelId, setActiveModelId, activeModel, updateModel, addPreset, account }: ModelEditorProps & { c: CopySet; availableModels: ModelConfig[]; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; updateModel: (patch: Partial<ModelConfig>) => void; addPreset: () => string; account?: AccountInfo }) {
  const [activePresetId, setActivePresetId] = useState(activeModel?.reasoningPresets[0]?.id || "");
  const [promptPresetId, setPromptPresetId] = useState("");
  const { dialog: messageDialog, confirm: askConfirm } = useMessageDialog(draft.preferences.language === "ko");
  function patchPreset(id: string, patch: Partial<ReasoningPreset>) { if (activeModel) updateModel({ reasoningPresets: activeModel.reasoningPresets.map((preset) => preset.id === id ? { ...preset, ...patch } : preset) }); }
  function removePreset(id: string) { if (activeModel) { const index = activeModel.reasoningPresets.findIndex((preset) => preset.id === id); const next = activeModel.reasoningPresets.filter((preset) => preset.id !== id); updateModel({ reasoningPresets: next }); setActivePresetId(next[Math.min(Math.max(index, 0), next.length - 1)]?.id || ""); } }
  const efforts = activeModel?.reasoningEfforts || [];
  // Item 9: native levels cannot be renamed or deleted, so the editor lists templates only.
  const editablePresets = activeModel?.reasoningPresets.filter((preset) => preset.kind === "custom") || [];
  const hasEffort = efforts.some(value => !isReasoningToggle(value));
  const visibleModels = availableModels.filter((model) => model.visible !== false);
  const privileged = account?.role === "admin" || account?.role === "superadmin";
  const ownsModel = Boolean(activeModel?.isAlias && activeModel.ownerId === account?.id);
  // Served models belong to the administrators. A standard account shapes reasoning only on the
  // custom models it owns, and reads everything else.
  const canEditModel = privileged || ownsModel;
  const canEditPreset = (preset: ReasoningPreset) => preset.kind === "custom" && canEditModel;
  const selectedPreset = editablePresets.find((preset) => preset.id === activePresetId) || editablePresets[0];
  const promptPreset = editablePresets.find((preset) => preset.id === promptPresetId);
  const activePresetIndex = editablePresets.findIndex((preset) => preset.id === selectedPreset?.id);
  const activeModelIndex = visibleModels.findIndex((model) => model.id === activeModelId);
  const templateTargets = privileged ? visibleModels.filter(needsDefaultReasoningTemplates) : [];
  // Fills every API-mode model the administrator has not written templates for, from its advertised values.
  async function fillDefaultTemplates() {
    if (!templateTargets.length) return;
    const names = templateTargets.map((model) => model.name).join(", ");
    if (!await askConfirm({ title: c.fillTemplatesTitle, message: c.fillTemplatesMessage, detail: c.fillTemplatesDetail.replace("{count}", String(templateTargets.length)).replace("{models}", names), confirmLabel: c.fillTemplatesConfirm })) return;
    const ids = new Set(templateTargets.map((model) => model.id));
    const filled = new Map<string, ReasoningPreset[]>();
    setDraft((current) => ({ ...current, models: current.models.map((model) => {
      if (!ids.has(model.id) || !needsDefaultReasoningTemplates(model)) return model;
      const presets = filled.get(model.id) || defaultReasoningTemplates(model, () => uid("preset"), account?.id);
      filled.set(model.id, presets);
      return { ...model, reasoningPresets: [...model.reasoningPresets, ...presets] };
    }) }));
    if (activeModel && ids.has(activeModel.id)) setActivePresetId("");
  }
  function moveModel(sourceIds: string[], targetId: string) { setDraft((current) => ({ ...current, models: moveItemsById(current.models, sourceIds, targetId) })); if (sourceIds.length === 1) setActiveModelId(sourceIds[0]); }
  function nudgeModel(offset: -1 | 1) { const target = visibleModels[activeModelIndex + offset]; if (activeModel && target) moveModel([activeModel.id], target.id); }
  function movePreset(sourceId: string, targetId: string) { if (!activeModel) return; updateModel({ reasoningPresets: moveItemById(activeModel.reasoningPresets, sourceId, targetId) }); setActivePresetId(sourceId); }
  function nudgePreset(offset: -1 | 1) {
    const target = editablePresets[activePresetIndex + offset];
    if (activeModel && selectedPreset && target) updateModel({ reasoningPresets: moveItemById(activeModel.reasoningPresets, selectedPreset.id, target.id) });
  }
  const presetActions = <OrderActions c={c} onAdd={() => { if (canEditModel) setActivePresetId(addPreset()); }} addLabel={c.addTemplate} disableAdd={!canEditModel} afterAdd={privileged ? <button onClick={() => void fillDefaultTemplates()} disabled={!templateTargets.length} title={templateTargets.length ? c.fillTemplates : c.fillTemplatesNone} aria-label={c.fillTemplates}><Sparkles size={15} /></button> : undefined} onUp={() => nudgePreset(-1)} onDown={() => nudgePreset(1)} disableUp={!canEditModel || activePresetIndex <= 0} disableDown={!canEditModel || activePresetIndex < 0 || activePresetIndex === editablePresets.length - 1} />;
  return <div className="settings-section wide"><SectionTitle icon={<Lightbulb size={19} />} title={c.reasoningTitle} description={c.reasoningDesc} action={presetActions} /><div className="split-model-editor"><ModelColumn c={c} models={visibleModels} connections={draft.connections} active={activeModelId} onChange={(id) => { setActiveModelId(id); setActivePresetId(draft.models.find((model) => model.id === id)?.reasoningPresets[0]?.id || ""); }} showIdentifiers={draft.preferences.showModelIdentifiers !== false} onMove={privileged ? moveModel : undefined} action={<OrderActions c={c} onUp={() => nudgeModel(-1)} onDown={() => nudgeModel(1)} disableUp={!privileged || activeModelIndex <= 0} disableDown={!privileged || activeModelIndex < 0 || activeModelIndex === visibleModels.length - 1} />} /><div className="model-editor-pane reasoning-pane">{activeModel ? <><div className="reason-capability"><div><strong>{c.nativeSupport}</strong><small>{activeModel.reasoningSupported ? activeModel.reasoningForceApi ? c.reasoningForcedDesc : `${c.reasoningApiModeDesc}: ${efforts.map(reasoningOptionName).join(", ")}` : efforts.length ? `${c.reasoningPromptModeDesc} ${hasEffort ? "Effort" : "Toggle"}: ${efforts.map(reasoningOptionName).join(", ")}` : `${c.reasoningPromptModeDesc} ${c.noEffortMetadata}`}</small></div><div className="reason-mode-switch" role="radiogroup" aria-label={c.nativeSupport}>{([["api", c.reasoningApiMode], ["prompt", c.reasoningPromptMode]] as const).map(([mode, label]) => { const selected = (mode === "api") === activeModel.reasoningSupported; return <button key={mode} type="button" role="radio" aria-checked={selected} className={selected ? "active" : ""} disabled={activeModel.isAlias || !privileged} onClick={() => { if (selected) return; if (mode === "api") updateModel(efforts.length ? { reasoningSupported: true } : { reasoningForceApi: true }); else updateModel(activeModel.reasoningForceApi ? { reasoningForceApi: false, reasoningSupported: false, reasoningEfforts: [] } : { reasoningSupported: false }); }}>{label}</button>; })}</div></div><div className="preset-list"><datalist id={`reasoning-efforts-${activeModel.id}`}>{efforts.map((effort) => <option key={effort} value={effort}>{reasoningOptionName(effort)}</option>)}</datalist>{editablePresets.map((preset) => <div className={`preset-editor ${preset.id === selectedPreset?.id ? "active" : ""}`} key={preset.id} onClick={() => setActivePresetId(preset.id)} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }} onDrop={(event) => { event.preventDefault(); movePreset(event.dataTransfer.getData("text/plain"), preset.id); }}><div className="preset-editor-head"><span className={`kind-icon ${preset.kind}`} draggable title={c.priorityHelp} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", preset.id); }}><GripVertical size={15} /></span><input disabled={!canEditPreset(preset)} value={preset.name} onChange={(event) => patchPreset(preset.id, { name: event.target.value })} aria-label={c.reasoningPreset} /><button aria-label={`${draft.preferences.language === "ko" ? "추론 프리셋 삭제" : "Delete reasoning preset"}: ${preset.name}`} disabled={!canEditPreset(preset)} onClick={() => removePreset(preset.id)}><Trash2 size={15} /></button></div><div className="preset-editor-body">{activeModel.reasoningSupported && <label><span>{c.nativeEffort}</span><input disabled={!canEditPreset(preset)} value={preset.effort || ""} maxLength={100} spellCheck={false} autoCapitalize="off" autoCorrect="off" list={activeModel.reasoningForceApi ? undefined : `reasoning-efforts-${activeModel.id}`} placeholder={c.effortValuePlaceholder} aria-label={`${preset.name} · ${c.nativeEffort}`} onChange={(event) => patchPreset(preset.id, { effort: event.target.value.trim() ? event.target.value : undefined })} /><small>{activeModel.reasoningForceApi ? c.effortValueForcedHint : `${c.effortValueHint}: ${efforts.join(", ")}`}</small></label>}<label className="preset-description"><span>{c.presetDescription}</span><input disabled={!canEditPreset(preset)} value={preset.description || ""} maxLength={200} placeholder={reasoningNote(preset.effort, draft.preferences.appearance, draft.preferences.language || "en") || c.presetDescriptionPlaceholder} aria-label={`${preset.name} · ${c.presetDescription}`} onChange={(event) => patchPreset(preset.id, { description: event.target.value || undefined })} /><small>{c.presetDescriptionHint}</small></label>{privileged && <div className="preset-visibility"><span>{c.presetVisibility}</span><div className="reason-mode-switch" role="radiogroup" aria-label={`${preset.name} · ${c.presetVisibility}`}>{([[true, c.presetGlobal], [false, c.presetPrivate]] as const).map(([global, label]) => { const selected = (preset.global === true) === global; return <button key={label} type="button" role="radio" aria-checked={selected} className={selected ? "active" : ""} disabled={!canEditPreset(preset)} onClick={() => { if (!selected) patchPreset(preset.id, { global: global || undefined }); }}>{label}</button>; })}</div><small>{c.presetVisibilityHint}</small></div>}<label><span>{c.promptHandling}</span><SelectMenu label={c.promptHandling} disabled={!canEditPreset(preset)} value={preset.systemPromptMode || "append"} options={[{ value: "replace", label: c.replace }, { value: "prepend", label: c.prepend }, { value: "append", label: c.append }]} onChange={(value) => patchPreset(preset.id, { systemPromptMode: value as ReasoningPreset["systemPromptMode"] })} /></label><div className="locked-field preset-prompt-field"><span>{c.additionalPrompt}</span><textarea rows={3} readOnly aria-label={c.additionalPrompt} value={preset.systemPrompt || ""} placeholder={c.systemPromptPlaceholder} /><button type="button" className="subtle-action" disabled={!canEditPreset(preset)} onClick={() => setPromptPresetId(preset.id)}><Pencil size={15} />{c.editPrompt}</button></div></div></div>)}{!editablePresets.length && <EmptyState text={activeModel.isAlias ? c.noAliasPresets : c.noPresets} />}{!canEditModel && <p className="settings-help">{c.servedReasoningLocked}</p>}</div></> : <EmptyState text={c.noModel} />}</div></div>{promptPreset && <TextDialog ko={draft.preferences.language === "ko"} title={`${promptPreset.name} · ${c.additionalPrompt}`} value={promptPreset.systemPrompt || ""} multiline allowEmpty placeholder={c.systemPromptPlaceholder} saveLabel={c.saveEdit} cancelLabel={c.cancel} onClose={() => setPromptPresetId("")} onSave={(value) => { patchPreset(promptPreset.id, { systemPrompt: value }); setPromptPresetId(""); }} />}{messageDialog}</div>;
}

const storageBytesLabel=(bytes:number)=>bytes>=1024**3?`${(bytes/1024**3).toFixed(2)} GB`:`${(bytes/1024**2).toFixed(1)} MB`;
const quotaParts=(bytes:number):{value:number;unit:"MB"|"GB"}=>bytes>=1024**3&&bytes%1024**3===0?{value:bytes/1024**3,unit:"GB"}:{value:Math.max(1,bytes/1024**2),unit:"MB"};
type UserTotals={storageUsedBytes:number;storageQuotaBytes:number;trashUsedBytes:number;trashQuotaBytes:number};

function ManagedUserFrame({c,user,onClose,children,footer}:{c:CopySet;user:UserSummary;onClose:()=>void;children:ReactNode;footer:ReactNode}){
  const ref=useModalFocus(onClose);return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer managed-user-layer" role="dialog" aria-modal="true" aria-label={`${user.displayName} ${c.userManagement}`}><button className="settings-backdrop" tabIndex={-1} onClick={onClose}/><section className="harness-dialog managed-user-dialog"><header><div><h2>{user.displayName}</h2><p>@{user.username} · {user.role}</p></div><button onClick={onClose} aria-label={c.close}><X size={20}/></button></header>{children}{footer}</section></div>,document.body);
}

function ManagedUserDialog({c,user,currentUserId,currentUserCanAudit,currentUserRole,onChanged,onDeleted,onClose}:{c:CopySet;user:UserSummary;currentUserId:string;currentUserCanAudit:boolean;currentUserRole:string;onChanged:()=>void;onDeleted:()=>void;onClose:()=>void}){
  const ko=c.users==="사용자";const initialQuota=quotaParts(user.storageQuotaBytes),initialTrashQuota=quotaParts(user.trashQuotaBytes);const[name,setName]=useState(user.displayName);const[role,setRole]=useState(user.role);const[auditEnabled,setAuditEnabled]=useState(user.auditEnabled);const[quota,setQuota]=useState(user.storageQuotaUsesDefault?0:initialQuota.value);const[unit,setUnit]=useState<"MB"|"GB">(initialQuota.unit);const[trashQuota,setTrashQuota]=useState(user.trashQuotaUsesDefault?0:initialTrashQuota.value);const[trashUnit,setTrashUnit]=useState<"MB"|"GB">(initialTrashQuota.unit);const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const[auditView,setAuditView]=useState<"conversations"|"files">();
  const{dialog:messageDialog,confirm:askConfirm,prompt:askPrompt}=useMessageDialog(ko);
  // Outside organization mode a user's records stay locked until this auditor states a reason, which the user is later shown.
  const[auditAccess,setAuditAccess]=useState<{organizationMode:boolean;unlock:{expiresAt:string;reason:string}|null}>();
  useEffect(()=>{if(!currentUserCanAudit)return;const controller=new AbortController();fetch(`/api/users/${encodeURIComponent(user.id)}/audit?view=summary`,{signal:controller.signal}).then(response=>response.ok?response.json():undefined).then(body=>{if(body)setAuditAccess({organizationMode:body.organizationMode===true,unlock:body.unlock||null});}).catch(()=>undefined);return()=>controller.abort();},[currentUserCanAudit,user.id]);
  const auditUnlocked=Boolean(auditAccess&&(auditAccess.organizationMode||(auditAccess.unlock&&Date.parse(auditAccess.unlock.expiresAt)>Date.now())));
  async function unlockAudit(){const reason=await askPrompt({tone:"warning",title:ko?"사용자 사용 내역 잠금 해제":"Unlock user activity",message:ko?`${user.displayName} (@${user.username}) 님의 채팅 기록과 파일을 열람합니다. 입력한 사유는 감사 로그에 남고, 사용자가 다음에 접속할 때 "관리자가 감사를 진행했습니다"라는 안내와 함께 그대로 표시됩니다.`:`You are about to view the chat records and files of ${user.displayName} (@${user.username}). The reason is written to the audit log and shown to the user on their next visit, together with a notice that an administrator audited their account.`,input:{label:ko?"감사 사유":"Audit reason",placeholder:ko?"예: 신고된 대화 확인":"e.g. Reviewing a reported conversation",maxLength:1000},confirmLabel:ko?"잠금 해제":"Unlock"});if(!reason)return;setBusy(true);setNotice("");try{const response=await fetch(`/api/users/${encodeURIComponent(user.id)}/audit`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"unlock",reason})});const body=await response.json();if(!response.ok)throw new Error(body.error);setAuditAccess({organizationMode:body.organizationMode===true,unlock:body.unlock||null});}catch(error){setNotice(error instanceof Error?error.message:"Unable to unlock the records.");}finally{setBusy(false);}}
  async function save(){setBusy(true);setNotice("");try{const storageQuotaBytes=quota===0?0:Math.round(quota*(unit==="GB"?1024**3:1024**2)),trashQuotaBytes=trashQuota===0?0:Math.round(trashQuota*(trashUnit==="GB"?1024**3:1024**2));const payload=user.id===currentUserId?{storageQuotaBytes,trashQuotaBytes}:{displayName:name,role:user.role==="superadmin"?undefined:role,storageQuotaBytes,trashQuotaBytes,...(currentUserRole==="superadmin"?{auditEnabled:role==="admin"&&auditEnabled}:{})};const response=await fetch(`/api/users/${encodeURIComponent(user.id)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});const body=await response.json();if(!response.ok)throw new Error(body.error);onChanged();setNotice(c.saved);}catch(error){setNotice(error instanceof Error?error.message:"Unable to update user.");}finally{setBusy(false);}}
  async function releaseResponseAdmission(){setBusy(true);setNotice("");try{const response=await fetch(`/api/users/${encodeURIComponent(user.id)}/response-admission`,{method:"POST"}),body=await response.json();if(!response.ok)throw new Error(body.error);setNotice(ko?(body.released?"응답 잠금을 해제했습니다.":"해제할 응답 잠금이 없습니다."):(body.released?"Response lock released.":"No response lock to release."));}catch(error){setNotice(error instanceof Error?error.message:"Unable to release the response lock.");}finally{setBusy(false);}}
  async function remove(){if(!await askConfirm({tone:"danger",title:c.deleteUser,message:c.confirmDeleteUser,detail:`${user.displayName} (@${user.username})`,confirmLabel:c.confirmDelete}))return;setBusy(true);try{const response=await fetch(`/api/users/${encodeURIComponent(user.id)}`,{method:"DELETE"});const body=await response.json();if(!response.ok)throw new Error(body.error);onDeleted();}catch(error){setNotice(error instanceof Error?error.message:"Unable to delete user.");setBusy(false);}}
  const[plans,setPlans]=useState<UsagePlan[]>([]);const[planId,setPlanId]=useState(user.planId||"");
  useEffect(()=>{const controller=new AbortController();fetch("/api/plans",{cache:"no-store",signal:controller.signal}).then(response=>response.ok?response.json():undefined).then(body=>body&&setPlans(body.plans)).catch(()=>undefined);return()=>controller.abort();},[]);
  async function changePlan(next:string){const previous=planId;setPlanId(next);setBusy(true);setNotice("");try{const response=await fetch(`/api/users/${encodeURIComponent(user.id)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({planId:next})}),body=await response.json();if(!response.ok)throw new Error(body.error);const plan=plans.find(item=>item.id===next);if(plan){const storage=quotaParts(plan.storageQuotaBytes),trash=quotaParts(plan.trashQuotaBytes);setQuota(storage.value);setUnit(storage.unit);setTrashQuota(trash.value);setTrashUnit(trash.unit);}onChanged();setNotice(ko?`플랜을 ${plan?.name}(으)로 바꿨습니다. 저장소와 휴지통 용량도 이 플랜에 맞춰졌습니다.`:`Moved to ${plan?.name}. Storage and trash capacity follow the plan.`);}catch(error){setPlanId(previous);setNotice(error instanceof Error?error.message:"Unable to change the plan.");}finally{setBusy(false);}}
  const auditUser={id:user.id,username:user.username,displayName:user.displayName};
  if(auditView==="conversations")return <AdminConversationsDialog user={auditUser} ko={ko} onBack={()=>setAuditView(undefined)} onClose={onClose}/>;
  if(auditView==="files")return <AdminFilesDialog user={auditUser} ko={ko} onBack={()=>setAuditView(undefined)} onClose={onClose}/>;
  return <ManagedUserFrame c={c} user={user} onClose={onClose} footer={<>{messageDialog}{notice&&<p className="settings-notice" role="status">{notice}</p>}<footer><button className="secondary-button" onClick={onClose}>{c.close}</button>{user.role!=="superadmin"&&user.id!==currentUserId&&<button className="danger-button" disabled={busy} onClick={()=>void remove()}><Trash2 size={14}/>{c.deleteUser}</button>}</footer></>}>
    <div className="managed-user-scroll"><section className="managed-user-section"><h3>{ko?"계정 및 저장소":"Account and storage"}</h3><div className="form-grid"><label className="field"><span>{c.displayName}</span><input disabled={user.id===currentUserId} value={name} onChange={event=>setName(event.target.value)}/></label><div className="field"><span>{c.role}</span><div className="role-audit-controls">{user.role==="superadmin"||user.id===currentUserId?<input disabled value={user.role}/>:<SelectMenu label={c.role} value={role} options={[{value:"user",label:c.standardUser},{value:"admin",label:c.administrator}]} onChange={value=>{setRole(value as "user"|"admin");if(value!=="admin")setAuditEnabled(false);}}/>}{currentUserRole==="superadmin"&&<label className="audit-permission-toggle"><span>{ko?"감사":"Audit"}</span><button type="button" role="switch" aria-checked={user.role==="superadmin"||auditEnabled} disabled={user.role==="superadmin"||role!=="admin"} className={`toggle ${user.role==="superadmin"||auditEnabled?"on":""}`} onClick={()=>setAuditEnabled(value=>!value)}><i/></button></label>}</div></div></div><div className="quota-editor"><label className="field"><span>{ko?"저장소 할당량":"Storage quota"}</span><input type="number" min={0} step={unit==="GB"?.25:1} value={quota} onChange={event=>setQuota(Math.max(0,Number(event.target.value)))}/></label><label className="field quota-unit"><span>{ko?"단위":"Unit"}</span><SelectMenu label={ko?"용량 단위":"Quota unit"} value={unit} options={[{value:"MB",label:"MB"},{value:"GB",label:"GB"}]} onChange={value=>setUnit(value as "MB"|"GB")}/></label><small>{ko?`현재 ${storageBytesLabel(user.storageUsedBytes)} 사용 · 0은 기본값 (${storageBytesLabel(user.storageQuotaBytes)}) 사용`:`Currently using ${storageBytesLabel(user.storageUsedBytes)} · zero inherits the default (${storageBytesLabel(user.storageQuotaBytes)})`}</small></div><div className="quota-editor"><label className="field"><span>{ko?"휴지통 할당량":"Trash quota"}</span><input type="number" min={0} step={trashUnit==="GB"?.25:1} value={trashQuota} onChange={event=>setTrashQuota(Math.max(0,Number(event.target.value)))}/></label><label className="field quota-unit"><span>{ko?"단위":"Unit"}</span><SelectMenu label={ko?"휴지통 용량 단위":"Trash quota unit"} value={trashUnit} options={[{value:"MB",label:"MB"},{value:"GB",label:"GB"}]} onChange={value=>setTrashUnit(value as "MB"|"GB")}/></label><small>{ko?`현재 ${storageBytesLabel(user.trashUsedBytes)} 사용 · 0은 기본값 (${storageBytesLabel(user.trashQuotaBytes)}) 사용`:`Currently using ${storageBytesLabel(user.trashUsedBytes)} · zero inherits the default (${storageBytesLabel(user.trashQuotaBytes)})`}</small></div><div className="managed-user-editor-actions"><button className="save-button" disabled={busy||!name.trim()||quota<0||trashQuota<0} onClick={()=>void save()}>{busy?c.saving:c.saveChanges}</button><button className="danger-button" disabled={busy} title={ko?"응답을 실행 중인 것으로 표시하는 잠금 레코드를 강제로 삭제합니다.":"Force-remove the record that marks this account as having a response in progress."} onClick={()=>void releaseResponseAdmission()}><Unlock size={15}/>{ko?"응답 잠금 해제":"Release response lock"}</button></div></section>
    <section className="managed-user-section"><h3>{ko?"플랜과 리셋권":"Plan and reset credits"}</h3><div className="field"><span>{ko?"플랜":"Plan"}</span><SelectMenu label={ko?"플랜":"Plan"} value={planId} disabled={busy||!plans.length} options={plans.map(plan=>({value:plan.id,label:plan.name,detail:ko?`저장소 ${storageBytesLabel(plan.storageQuotaBytes)}`:`${storageBytesLabel(plan.storageQuotaBytes)} storage`}))} placeholder={ko?"플랜 없음":"No plan"} onChange={value=>{if(value!==planId)void changePlan(value);}}/><small>{ko?"고르는 즉시 적용됩니다.":"Applies as soon as you choose it."}</small></div><h4 className="managed-user-subtitle">{ko?"이 사용자에게만 리셋권 지급":"Reset credit for this account only"}</h4><ResetCreditForm ko={ko} compact target={{type:"user",id:user.id,name:user.displayName}}/></section>
    {currentUserCanAudit&&<section className="managed-user-section"><h3>{ko?"기록 및 파일":"Records and files"}</h3>{auditAccess&&!auditAccess.organizationMode&&<div className="audit-lock-card">{auditUnlocked?<ShieldAlert size={18}/>:<LockKeyhole size={18}/>}<div><strong>{auditUnlocked?(ko?`잠금 해제됨 · ${new Date(auditAccess.unlock!.expiresAt).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit"})}까지`:`Unlocked until ${new Date(auditAccess.unlock!.expiresAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}`):(ko?"사용 내역이 잠겨 있습니다":"Activity is locked")}</strong><small>{auditUnlocked?(ko?`사유: ${auditAccess.unlock!.reason}`:`Reason: ${auditAccess.unlock!.reason}`):(ko?"조직 모드가 꺼져 있어 사유를 입력해야 열람할 수 있습니다. 사유는 사용자에게 표시됩니다.":"Organization mode is off, so viewing requires a reason. The reason is shown to the user.")}</small></div>{!auditUnlocked&&<button className="subtle-action" disabled={busy} onClick={()=>void unlockAudit()}><Unlock size={15}/>{ko?"사용자 사용 내역 잠금 해제":"Unlock user activity"}</button>}</div>}<div className="managed-audit-links"><button disabled={!auditUnlocked} onClick={()=>setAuditView("conversations")}><MessageSquareDashed size={18}/><span><strong>{ko?"채팅 기록":"Chat records"}</strong><small>{ko?"검색, 삭제 기록, 모든 분기 웹 보기 및 압축":"Search, deleted records, all-branch review, and export"}</small></span><ChevronRight size={17}/></button><button disabled={!auditUnlocked} onClick={()=>setAuditView("files")}><HardDrive size={18}/><span><strong>{ko?"파일 저장소":"File storage"}</strong><small>{ko?"검색, 휴지통, 정렬 및 다운로드":"Search, trash, sorting, and downloads"}</small></span><ChevronRight size={17}/></button></div></section>}</div>
    </ManagedUserFrame>;
}

function UserManagerDialog({c,onClose,onTotals}:{c:CopySet;onClose:()=>void;onTotals:(totals:UserTotals)=>void}){
  const ko=c.users==="사용자";const ref=useModalFocus(onClose);const[users,setUsers]=useState<UserSummary[]>([]);const[page,setPage]=useState(1);const[pageCount,setPageCount]=useState(1);const[total,setTotal]=useState(0);const[query,setQuery]=useState("");const[search,setSearch]=useState("");const[currentUserId,setCurrentUserId]=useState("");const[currentUserCanAudit,setCurrentUserCanAudit]=useState(false);const[currentUserRole,setCurrentUserRole]=useState("");const[username,setUsername]=useState("");const[displayName,setDisplayName]=useState("");const[password,setPassword]=useState("");const[role,setRole]=useState<"user"|"admin">("user");const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const[managed,setManaged]=useState<UserSummary>();const[createOpen,setCreateOpen]=useState(false);const[revision,setRevision]=useState(0);
  useEffect(()=>{const timer=window.setTimeout(()=>{setSearch(query.trim());setPage(1);},180);return()=>window.clearTimeout(timer);},[query]);
  useEffect(()=>{const controller=new AbortController();fetch(`/api/users?page=${page}&q=${encodeURIComponent(search)}`,{cache:"no-store",signal:controller.signal}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error);setUsers(body.users||[]);setTotal(body.total||0);setPageCount(body.pageCount||1);if(body.page!==page)setPage(body.page);setCurrentUserId(body.currentUserId||"");setCurrentUserCanAudit(body.currentUserCanAudit===true);setCurrentUserRole(body.currentUserRole||"");if(body.totals){onTotals(body.totals);setManaged(current=>current?(body.users||[]).find((user:UserSummary)=>user.id===current.id)||current:undefined);}}).catch(error=>{if(error?.name!=="AbortError")setNotice(error instanceof Error?error.message:"Unable to load users.");});return()=>controller.abort();},[onTotals,page,revision,search]);
  async function add(event:FormEvent){event.preventDefault();setBusy(true);setNotice("");try{const response=await fetch("/api/users",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({username,displayName:displayName||username,password,role})});const body=await response.json();if(!response.ok)throw new Error(body.error);setUsername("");setDisplayName("");setPassword("");setPage(1);setRevision(value=>value+1);setNotice(c.saved);setCreateOpen(false);}catch(error){setNotice(error instanceof Error?error.message:"Unable to create user.");}finally{setBusy(false);}}
  const changed=()=>setRevision(value=>value+1);
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer managed-user-layer" role="dialog" aria-modal="true" aria-label={c.userManagement}><button className="settings-backdrop" tabIndex={-1} onClick={onClose}/><section className="harness-dialog user-manager-dialog"><header><div><h2>{c.userManagement}</h2><p>{ko?"사용자를 검색하고 계정별 설정을 관리합니다.":"Search users and manage account-specific settings."}</p></div><button onClick={onClose} aria-label={c.close}><X size={20}/></button></header><form className={`user-create-card ${createOpen?"open":""}`} onSubmit={add}><button type="button" className="user-create-toggle" aria-expanded={createOpen} aria-controls="user-create-fields" onClick={()=>setCreateOpen(value=>!value)}><Plus size={16}/><span>{c.addUser}</span><ChevronDown size={16}/></button><div id="user-create-fields" className="user-create-fields"><div className="form-grid"><label className="field"><span>{c.username}</span><input value={username} onChange={event=>setUsername(event.target.value)} required/></label><label className="field"><span>{c.displayName}</span><input value={displayName} onChange={event=>setDisplayName(event.target.value)}/></label></div><div className="form-grid"><label className="field"><span>{c.password}</span><input type="password" minLength={8} value={password} onChange={event=>setPassword(event.target.value)} required/></label><label className="field"><span>{c.role}</span><SelectMenu label={c.role} value={role} options={[{value:"user",label:c.standardUser},{value:"admin",label:c.administrator}]} onChange={value=>setRole(value as "user"|"admin")}/></label></div><button className="subtle-action" disabled={busy}><Plus size={16}/>{c.addUser}</button></div></form><label className="user-search-field"><Search size={16}/><input data-autofocus value={query} onChange={event=>setQuery(event.target.value)} placeholder={ko?"사용자 이름, 표시 이름 또는 ID 검색":"Search username, display name, or ID"}/></label>{notice&&<p className="settings-notice">{notice}</p>}<div className="user-list managed-user-list">{users.map(user=><div key={user.id}><span className="avatar-mini">{user.displayName.charAt(0).toUpperCase()}</span><span className="managed-user-name"><strong>{user.displayName}</strong><small>@{user.username} · {user.role}{user.canAudit?` · ${ko?"감사":"audit"}`:""}</small></span><span className="managed-user-storage"><span><b>{ko?"저장소":"Storage"}</b><strong>{storageBytesLabel(user.storageUsedBytes)}</strong><small>/ {storageBytesLabel(user.storageQuotaBytes)}{user.storageQuotaUsesDefault?` · ${ko?"기본값":"default"}`:""}</small></span><span><b>{ko?"휴지통":"Trash"}</b><strong>{storageBytesLabel(user.trashUsedBytes)}</strong><small>/ {storageBytesLabel(user.trashQuotaBytes)}{user.trashQuotaUsesDefault?` · ${ko?"기본값":"default"}`:""}</small></span></span><button className="subtle-action" onClick={()=>setManaged(user)}><SlidersHorizontal size={15}/>{ko?"관리":"Manage"}</button></div>)}</div>{!users.length&&<p className="audit-empty">{ko?"일치하는 사용자가 없습니다.":"No matching users."}</p>}<nav className="audit-pager"><button disabled={page<=1} onClick={()=>setPage(value=>value-1)}><ChevronLeft size={16}/></button><span>{page} / {pageCount}<small>{ko?`총 ${total}명`:`${total} total`}</small></span><button disabled={page>=pageCount} onClick={()=>setPage(value=>value+1)}><ChevronRight size={16}/></button></nav></section>{managed&&<ManagedUserDialog c={c} user={managed} currentUserId={currentUserId} currentUserCanAudit={currentUserCanAudit} currentUserRole={currentUserRole} onChanged={changed} onDeleted={()=>{setManaged(undefined);setNotice(c.userDeleted);changed();}} onClose={()=>setManaged(undefined)}/>}</div>,document.body);
}

type SignupRequest = { id: string; username: string; displayName: string; createdAt: string; ssoLoginId?: string };
function UsersSettings({ c }: { c: CopySet }) {
  const ko=c.users==="사용자";const[totals,setTotals]=useState<UserTotals>({storageUsedBytes:0,storageQuotaBytes:0,trashUsedBytes:0,trashQuotaBytes:0});const[manager,setManager]=useState(false);const[planManager,setPlanManager]=useState(false);const[notice,setNotice]=useState("");
  const[plans,setPlans]=useState<UsagePlan[]>([]);const[requests,setRequests]=useState<SignupRequest[]>([]);const[deciding,setDeciding]=useState("");const[revision,setRevision]=useState(0);
  const loadPlans=useCallback(()=>{void fetch("/api/plans",{cache:"no-store"}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error);setPlans(body.plans);}).catch(error=>setNotice(error instanceof Error?error.message:String(error)));},[]);
  useEffect(()=>{fetch("/api/users?page=1",{cache:"no-store"}).then(async response=>{const body=await response.json();if(!response.ok)throw new Error(body.error);if(body.totals)setTotals(body.totals);}).catch(error=>setNotice(error instanceof Error?error.message:"Unable to load users."));loadPlans();void fetch("/api/users/signups",{cache:"no-store"}).then(response=>response.ok?response.json():undefined).then(body=>body&&setRequests(body.requests)).catch(()=>undefined);},[loadPlans,revision]);
  async function decide(request:SignupRequest,accept:boolean){setDeciding(request.id);setNotice("");try{const response=await fetch("/api/users/signups",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:request.id,accept})}),body=await response.json();if(!response.ok)throw new Error(body.error);setNotice(accept?(ko?`${request.displayName} 님의 가입을 허용했습니다.`:`${request.displayName} can sign in now.`):(ko?"가입 신청을 거절했습니다.":"The request was declined."));setRevision(value=>value+1);}catch(error){setNotice(error instanceof Error?error.message:String(error));}finally{setDeciding("");}}
  return <div className="settings-section users-settings"><SectionTitle icon={<Users size={19}/>} title={c.userManagement} description={c.userManagementDesc}/>
    {requests.length>0&&<section className="signup-requests"><h4><UserPlus size={15}/>{ko?`가입 신청 ${requests.length}건`:`${requests.length} sign-up request(s)`}</h4>{requests.map(request=><div key={request.id}><span className="avatar-mini" aria-hidden="true">{request.displayName.charAt(0).toUpperCase()}</span><span className="directory-user-name"><strong>{request.displayName}</strong><small>@{request.username} · {request.ssoLoginId?`SSO ${request.ssoLoginId} · `:""}{new Date(request.createdAt).toLocaleString(ko?"ko-KR":"en-US")}</small></span><button type="button" className="subtle-action" disabled={Boolean(deciding)} onClick={()=>void decide(request,false)}>{ko?"거절":"Decline"}</button><button type="button" className="save-button" disabled={Boolean(deciding)} onClick={()=>void decide(request,true)}>{ko?"허용":"Accept"}</button></div>)}</section>}
    <div className="users-launchers"><button className="user-manager-launch" onClick={()=>setManager(true)}><Users size={17}/><span>{ko?"사용자 관리 열기":"Open user management"}</span><ChevronRight size={16}/></button><button className="user-manager-launch" disabled={!plans.length} onClick={()=>setPlanManager(true)}><Gauge size={17}/><span>{ko?"사용자별 플랜 관리 열기":"Open plan assignments"}</span><ChevronRight size={16}/></button></div>
    {notice&&<p className="settings-notice" role="status">{notice}</p>}
    <div className="user-storage-overview full"><div><small>{ko?"사용자가 쓴 용량 / 약속한 용량":"Used by accounts / promised to them"}</small><strong>{storageBytesLabel(totals.storageUsedBytes+totals.trashUsedBytes)} <span>/ {storageBytesLabel(totals.storageQuotaBytes+totals.trashQuotaBytes)}</span></strong><div className="aggregate-storage-bars"><StorageUsageMeter used={totals.storageUsedBytes} total={totals.storageQuotaBytes} label={ko?"실제 저장소":"Active storage"} ko={ko}/><StorageUsageMeter used={totals.trashUsedBytes} total={totals.trashQuotaBytes} label={ko?"휴지통 저장소":"Trash storage"} ko={ko}/></div></div></div>
    <DiskUsageSection key={revision} ko={ko} reservation title={ko?"서버 디스크":"Server disks"} description={ko?"실제 디스크의 사용량과, 사용자에게 약속한 용량이 그 안에 들어가는지 보여 줍니다.":"How full the real disks are, and whether what accounts were promised fits on them."}/>
    <details className="users-credit"><summary>{ko?"여러 사용자에게 리셋권 지급":"Grant a reset credit to several users"}</summary><ResetCreditForm ko={ko} compact target={{type:"pick"}}/></details>
    {manager&&<UserManagerDialog c={c} onClose={()=>{setManager(false);setRevision(value=>value+1);}} onTotals={setTotals}/>}{planManager&&<PlanUsersDialog ko={ko} plans={plans} onClose={()=>{setPlanManager(false);setRevision(value=>value+1);}} onChanged={loadPlans}/>}</div>;
}

function AccountSettings({ c, account, draft, setDraft, onLogout, ssoResult }: { ssoResult: string; c: CopySet; account?: AccountInfo; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; onLogout: () => Promise<void> }) {
  const [currentPassword, setCurrentPassword] = useState(""); const [newPassword, setNewPassword] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const ko = draft.preferences.language === "ko", [sso, setSso] = useState<SsoAccount>();
  const loadSso = useCallback(() => fetch("/api/auth/sso/account", { cache: "no-store" }).then(response => response.ok ? response.json() : undefined).then(body => { if (body) setSso(body); }).catch(() => undefined), []);
  useEffect(() => { void loadSso(); }, [loadSso]);
  // An account made through SSO has no password yet: the person confirms themselves there instead of typing the current one.
  const first = sso?.hasPassword === false;
  async function change(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    try {
      const response = await fetch("/api/auth/password", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword, newPassword }) }); const body = await response.json(); if (!response.ok) throw new Error(body.error);
      if (body.first) { setNewPassword(""); setNotice(ko ? `비밀번호를 설정했습니다. 사용자 이름 ${account?.username}(으)로도 로그인할 수 있습니다.` : `Password set. You can also sign in as ${account?.username}.`); await loadSso(); }
      else { setNotice(c.passwordChanged); window.setTimeout(() => void onLogout(), 800); }
    }
    catch (error) { setNotice(error instanceof Error ? error.message : "Unable to change password."); }
    finally { setBusy(false); }
  }
  return <div className="settings-section"><SectionTitle icon={<UserRound size={19} />} title={account?.displayName || c.account} description={`@${account?.username || ""} · ${account?.role || ""}`} /><div className="account-card"><label className="field"><span>{c.displayName}</span><input value={draft.profile.name} onChange={(event) => setDraft((current) => ({ ...current, profile: { name: event.target.value } }))} /></label></div>
    {sso && <AccountSso ko={ko} sso={sso} result={ssoResult} onChanged={setSso} reload={loadSso} />}
    <form className="account-card" onSubmit={change}>{first ? <div className="account-sso-text"><strong>{ko ? "비밀번호 설정" : "Set a password"}</strong><small>{sso.confirmed ? (ko ? "SSO로 본인 확인을 마쳤습니다. 10분 안에 새 비밀번호를 정해 주세요." : "You are confirmed with SSO. Choose a new password within 10 minutes.") : (ko ? "SSO로만 로그인하는 계정입니다. 비밀번호를 정해 두면 SSO를 쓸 수 없을 때도 로그인할 수 있습니다." : "This account signs in with SSO only. With a password you can also sign in when SSO is not available.")}</small></div> : <label className="field"><span>{c.currentPassword}</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>}
      {first && !sso.confirmed ? sso.available && <SsoButton start={{ kind: "confirm" }} label={ko ? "SSO로 본인 확인" : "Confirm with SSO"} ko={ko} className="secondary-button sso-button" onDone={() => void loadSso()} onError={setNotice} /> : <><label className="field"><span>{c.newPassword}</span><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label><button className="save-button" disabled={busy}>{first ? (ko ? "비밀번호 설정" : "Set password") : c.changePassword}</button></>}{notice && <small className="settings-notice">{notice}</small>}</form><button className="sign-out-button" onClick={() => void onLogout()}><LogOut size={16} />{c.signOut}</button></div>;
}

function EmptyState({ text }: { text: string }) { return <div className="empty-state"><UserRound size={22} /><p>{text}</p></div>; }
