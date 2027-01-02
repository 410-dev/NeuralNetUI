"use client";

import { TextDialog } from "./text-dialog";
import { ImageLightbox } from "./image-lightbox";
import { ScheduledMessageMark } from "./scheduled-tasks";
import { SuggestionEventCard, TaskNotice, ThreadChip } from "./agent-tasks";
import { readThreadNotice } from "@/lib/agent/choice";
import { Collapse } from "./motion";
import type {
  ChatWaitPhase, MessageStep, StoredAttachment, StoredMessage, Locale, ToolEvent, AppearancePreferences,
  ArtifactDocument,
} from "@/lib/types";
import { ProviderFailureCard } from "./provider-failure-card";
import { ArtifactCard } from "./artifact-viewer";
import {
  clientRendererFor, pendingApprovalKind, toolIconFor, transcriptCardFor, type ToolIcon,
} from "@/lib/tools/catalog";
import { formatTokenCount } from "@/lib/harness";
import { displaySteps, lastContentStep, reasoningStepIsWhole, stepToolEvents, transcriptSteps } from "@/lib/transcript";
import { chatWaitLabel } from "@/lib/chat-progress";
import {
  ArrowDown, Lightbulb, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, FileText, GitBranch, LoaderCircle,
  Pencil, RefreshCw, Search, Trash2, X, Globe2, Link2, Braces, Clock3, ListChecks, Wrench, LocateFixed, HardDrive,
  Minimize2, Cable, Code2, Video, Bot, BellRing, Monitor, LayoutTemplate, AlarmClock, History, Brain,
} from "lucide-react";
import { createContext, ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { multipleChoiceAnswers } from "@/lib/conversation-messages";
import { secureInputTool } from "@/lib/secure-input-names";
import { SecureInputCard } from "./secure-input-card";
import {
  formatReasoningForDisplay, formatToolCallMarkers, getToolGroupLabel, getToolGroupState, getToolStatusLabel,
} from "@/lib/tool-presentation";
import { copyTextToClipboard } from "@/lib/client-clipboard";
import { useModalTransition } from "@/lib/use-modal-focus";
import { A2uiDrawing, A2uiEventCard } from "./a2ui-surface";
import type { CopySet } from "./chat-copy";
import type { MessageRevision } from "./chat-types";
import { ChatMarkdown } from "./chat-markdown";
import { formatTokens, StructuredJson, useLongPress, serverClock, useLiveFollow } from "./chat-parts";

/** Cancels one running tool call in the open chat (the reply continues without its result). */
/** Whether tool records wrap long lines unless one is switched on its own (Settings > Appearance). */
export const ToolWrapContext = createContext(false);
export const ToolCancelContext = createContext<((toolCallId: string) => void) | undefined>(undefined);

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

function formatLatency(seconds: number) {
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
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

export function Message({ c, locale, message, waitPhase, waitStartedAt, waitProgress, renderStrikethrough, appearance, pending, revisions, onFork, onEditAssistant,onEditArtifact, onRegenerate, onRegenerateUser, onDeleteUser, onRevision, onToolInput, agentMode = false, agentRunId }: { onToolInput?: (toolCallId: string, value: unknown) => Promise<boolean>; agentMode?: boolean; agentRunId?: string; c: CopySet; locale: Locale; message: StoredMessage; waitPhase?: ChatWaitPhase; waitStartedAt?: number; waitProgress?: number; renderStrikethrough: boolean; appearance: AppearancePreferences; pending: boolean; revisions: MessageRevision[]; onFork: (id: string, text: string) => void; onEditAssistant: (id: string, text: string) => void;onEditArtifact:(eventId:string,artifact:ArtifactDocument)=>void; onRegenerate: (id: string) => void; onRegenerateUser: (id: string) => void; onDeleteUser: (id: string) => void; onRevision: (branchId: string) => void }) {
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
  const thought = live ? (seconds || 0) + Math.max(0, (now - (startedAt !== undefined ? startedAt + serverClock.offset : mountedAt.current)) / 1000) : Math.max(1, seconds || 1);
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
export function CompactionStep({ c, locale, step, live }: { c: CopySet; locale: Locale; step: Extract<MessageStep, { kind: "compaction" }>; live: boolean }) {
  const [open, setOpen] = useState(false);
  const mountedAt = useRef(Date.now());
  const now = useTicker(live);
  const started = step.startedAt !== undefined ? step.startedAt + serverClock.offset : mountedAt.current;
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

function AssistantAttachmentGallery({attachments}:{attachments:StoredAttachment[]}){
  const[preview,setPreview]=useState<StoredAttachment>();
  const images=attachments.filter(attachment=>attachment.mimeType.startsWith("image/"));
  if(!images.length)return null;
  return <><div className={`assistant-generated-images count-${Math.min(images.length,4)}`}>{images.map(attachment=><button type="button" key={attachment.id} onClick={()=>setPreview(attachment)} aria-label={attachment.name}><img src={attachment.url} alt={attachment.name} loading="lazy" decoding="async" width={attachment.width} height={attachment.height}/></button>)}</div>{preview&&<ImageLightbox src={preview.url} alt={preview.name} onClose={()=>setPreview(undefined)}/>}</>;
}
