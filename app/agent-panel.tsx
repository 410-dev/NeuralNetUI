"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlarmClock, Bell, BellOff, Braces, Brain, Cable, CalendarClock, Check, ChevronLeft, ChevronRight, Clock, Clock3, Code2, Cog, Globe2, HardDrive, History, Layers, Link2, ListChecks, ListTodo, LoaderCircle, MapPin, Monitor, Plus, Repeat, Settings, Square, Timer, Trash2, Video, Wrench, X , LayoutTemplate } from "lucide-react";
import type { ToolIcon } from "@/lib/tools/catalog";
import { defaultAgentInstructions, defaultAgentMainPrompt, defaultSubagentTemplate, SUBAGENT_TASK_PLACEHOLDER } from "@/lib/agent/defaults";
import { setStorageFolder, type ToolState } from "@/lib/tools/state";
import { FolderScopePicker } from "./folder-scope";
import { useModalTransition } from "@/lib/use-modal-focus";
import { useSlidingThumb } from "./motion";
import { SelectMenu } from "./select-menu";
import { isNativeShell, nativePush } from "@/lib/native-bridge";
import { BUILTIN_TOOL_PROVIDERS } from "@/lib/tools/catalog";
import { levelRule, savedLevel, type ToolLevel } from "@/lib/tools/levels";
import { builtinLevel, LevelSelect, useToolbox } from "./toolbox-settings";
import { AGENT_UI_SKILL } from "@/lib/agent/policy";
import type { ModelConfig } from "@/lib/types";
import type { AgentTaskView } from "./agent-tasks";
import type { PushDevice } from "@/lib/agent/push";
import type { ScheduleRule } from "@/lib/schedules/rules";
import { readApiResponse } from "@/lib/client-response";
import { useMessageDialog } from "./message-dialog";
import { NumberInput } from "./number-input";
import { timingWords } from "./scheduled-tasks";

export type AgentDecision = "allow" | "ask";
export type AgentToolRule = { read?: AgentDecision; write?: AgentDecision; tools?: Record<string, AgentDecision> };
export type AgentClientSettings = { enabled: boolean; modelId?: string; subagentModelId?: string; heartbeatMinutes: number; instructions: string; mainPrompt?: string; subagentTemplate?: string; toolState?: ToolState; timeZone?: string; compactPercent: number; toolTimeoutMinutes: number; toolRules: Record<string, AgentToolRule> };
const RULE_ICONS: Record<ToolIcon, typeof Wrench> = { search: Globe2, link: Link2, braces: Braces, clock: Clock3, alarm: AlarmClock, "map-pin": MapPin, "hard-drive": HardDrive, "list-checks": ListChecks, code: Code2, cable: Cable, wrench: Wrench, globe: Globe2, video: Video, monitor: Monitor, layout: LayoutTemplate, brain: Brain, history: History };

export type AgentRunView = { id: string; kind: "task" | "heartbeat" | "schedule"; title: string; instructions: string; status: "queued" | "running" | "waiting" | "needs_input" | "completed" | "failed" | "cancelled"; result?: string; error?: string; conversationId?: string; createdAt: string; startedAt?: string; finishedAt?: string };
export type AgentScheduleView = { id: string; kind: "once" | "recurring"; title: string; instructions: string; nextRunAt?: string; intervalMinutes?: number; rule?: ScheduleRule; timeZone?: string; enabled: boolean; lastRunAt?: string; modelId?: string; reasoningPresetId?: string; tools?: string[] };
export type AgentState = {
  access: { enabled: boolean; minIntervalMinutes: number };
  revision?: number; conversationId?: string; settings?: AgentClientSettings; mainBusy?: boolean;
  nextHeartbeatAt?: string | null; activeRuns?: AgentRunView[]; reminders?: AgentScheduleView[]; recurring?: AgentScheduleView[];
  counts?: { memories: number; events: number; todos: number }; push?: { publicKey: string; devices: number };
  /** The task board: runs the person asked for and runs that need them, newest change first. */
  tasks?: AgentTaskView[];
};
type ItemKind = "memory" | "event" | "todo";
type AgentItem = { id: string; kind: ItemKind; title: string; body?: string; status?: string; startsAt?: string; endsAt?: string; updatedAt: string };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (response.status === 204) return undefined as T;
  return readApiResponse<T>(response);
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

const when = (value: string | undefined | null, ko: boolean) => value ? new Date(value).toLocaleString(ko ? "ko-KR" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
const runStatus = (status: AgentRunView["status"], ko: boolean) => ({ queued: ko ? "대기열" : "Queued", running: ko ? "실행 중" : "Running", waiting: ko ? "승인 대기" : "Needs approval", needs_input: ko ? "입력 필요" : "Needs input", completed: ko ? "완료" : "Done", failed: ko ? "실패" : "Failed", cancelled: ko ? "취소됨" : "Cancelled" })[status];
const runKind = (kind: AgentRunView["kind"], ko: boolean) => ({ task: ko ? "작업" : "Task", heartbeat: ko ? "주기 점검" : "Periodic check", schedule: ko ? "예약 작업" : "Scheduled" })[kind];

/** Re-renders every few seconds so relative times stay current. */
function useNow(interval = 15_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), interval); return () => window.clearInterval(timer); }, [interval]);
  return now;
}

function Section({ icon, title, children, action }: { icon: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <section className="agent-panel-section"><header><span>{icon}{title}</span>{action}</header>{children}</section>;
}

/**
 * The agent's control panel: running subagents, memory and schedule management, scheduled reminders and recurring
 * work, the next periodic check, the prompt cache, and entry points to settings, subagent history and the context.
 * Floating on the right on wide screens; behind a gear button as an animated dropdown on phones.
 */
export function AgentControlPanel({ ko, state, cache, onOpen, onChanged, docked }: {
  ko: boolean; state: AgentState; cache?: { expiresAt: number; label: string }; docked: boolean;
  onOpen: (target: "settings" | "runs" | "context" | "schedule" | ItemKind, id?: string) => void; onChanged: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const now = useNow(10_000);
  const closeMenu = useCallback(() => { setClosing(true); window.setTimeout(() => { setMenuOpen(false); setClosing(false); }, 160); }, []);
  const { dialog, confirm } = useMessageDialog(ko);
  const [error, setError] = useState("");
  const act = async (work: () => Promise<unknown>) => { setError(""); try { await work(); } catch (caught) { setError(messageOf(caught)); } onChanged(); };
  const remove = async (schedule: AgentScheduleView) => {
    if (!await confirm({ tone: "danger", title: ko ? "예약 작업 삭제" : "Delete scheduled task", message: ko ? `"${schedule.title}" 작업을 삭제할까요?` : `Delete "${schedule.title}"?`, detail: ko ? "실행 기록도 함께 지워집니다." : "Its run history goes too.", confirmLabel: ko ? "삭제" : "Delete" })) return;
    await act(() => api("/api/schedules", { method: "DELETE", body: JSON.stringify({ id: schedule.id }) }));
  };
  const toggle = (schedule: AgentScheduleView) => act(() => api("/api/schedules", { method: "PATCH", body: JSON.stringify({ id: schedule.id, enabled: !schedule.enabled }) }));
  const cancel = (id: string) => act(() => api("/api/agent/runs", { method: "POST", body: JSON.stringify({ action: "cancel", id }) }));
  const cacheLeft = cache ? Math.max(0, cache.expiresAt - now) : 0;
  const body = <div className="agent-panel-body">
    {error && <p className="settings-notice" role="alert">{error}</p>}
    <Section icon={<LoaderCircle size={14} className={state.activeRuns?.some(run => run.status === "running") ? "spin" : ""} />} title={ko ? "작동 중인 서브에이전트" : "Running subagents"}>
      {state.activeRuns?.length ? <ul className="agent-panel-list">{state.activeRuns.map(run => <li key={run.id}><button type="button" className="agent-panel-item" onClick={() => onOpen("runs", run.id)}><strong>{run.title}</strong><small className={`agent-run-status ${run.status}`}>{runKind(run.kind, ko)} · {runStatus(run.status, ko)}</small></button><button type="button" className="agent-panel-icon" title={ko ? "중지" : "Stop"} aria-label={ko ? "중지" : "Stop"} onClick={() => void cancel(run.id)}><Square size={12} /></button></li>)}</ul> : <p className="agent-panel-empty">{ko ? "없음" : "None"}</p>}
    </Section>
    <div className="agent-panel-buttons">
      <button type="button" onClick={() => onOpen("memory")}><Brain size={15} />{ko ? "기억 관리" : "Memories"}<em>{state.counts?.memories ?? 0}</em></button>
      <button type="button" onClick={() => onOpen("event")}><CalendarClock size={15} />{ko ? "일정 관리" : "Schedule"}<em>{state.counts?.events ?? 0}</em></button>
      <button type="button" onClick={() => onOpen("todo")}><ListTodo size={15} />{ko ? "할 일" : "To-dos"}<em>{state.counts?.todos ?? 0}</em></button>
    </div>
    <Section icon={<Timer size={14} />} title={ko ? "예약된 할 일" : "Scheduled reminders"}>
      {state.reminders?.length ? <ul className="agent-panel-list">{state.reminders.map(item => <li key={item.id} className={item.enabled ? "" : "off"}><button type="button" className="agent-panel-item" title={item.instructions} onClick={() => onOpen("schedule", item.id)}><strong>{item.title}</strong><small>{when(item.nextRunAt, ko)}{item.enabled ? "" : ` · ${ko ? "일시 중지" : "paused"}`}</small></button><button type="button" className="agent-panel-icon" title={ko ? "삭제" : "Delete"} aria-label={ko ? "삭제" : "Delete"} onClick={() => void remove(item)}><X size={12} /></button></li>)}</ul> : <p className="agent-panel-empty">{ko ? "없음" : "None"}</p>}
    </Section>
    <Section icon={<Repeat size={14} />} title={ko ? "예약된 주기 작업" : "Recurring work"}>
      {state.recurring?.length ? <ul className="agent-panel-list">{state.recurring.map(item => <li key={item.id} className={item.enabled ? "" : "off"}><button type="button" className="agent-panel-item" title={item.instructions} onClick={() => onOpen("schedule", item.id)}><strong>{item.title}</strong><small>{timingWords(item, ko)}{item.enabled && item.nextRunAt ? ` · ${ko ? "다음" : "next"} ${when(item.nextRunAt, ko)}` : item.enabled ? "" : ` · ${ko ? "일시 중지" : "paused"}`}</small></button><button type="button" role="switch" aria-checked={item.enabled} aria-label={item.title} className={`toggle small ${item.enabled ? "on" : ""}`} onClick={() => void toggle(item)}><i /></button><button type="button" className="agent-panel-icon" title={ko ? "삭제" : "Delete"} aria-label={ko ? "삭제" : "Delete"} onClick={() => void remove(item)}><X size={12} /></button></li>)}</ul> : <p className="agent-panel-empty">{ko ? "없음" : "None"}</p>}
    </Section>
    <Section icon={<Clock size={14} />} title={ko ? "다음 갱신 실행" : "Next periodic check"}>
      <p className="agent-panel-value">{state.settings?.enabled === false ? (ko ? "자동 실행 꺼짐" : "Automatic runs off") : state.nextHeartbeatAt ? `${when(state.nextHeartbeatAt, ko)} (${relative(Date.parse(state.nextHeartbeatAt) - now, ko)})` : (ko ? "곧 예약됩니다" : "Being scheduled")}</p>
    </Section>
    {cache && <Section icon={<Timer size={14} />} title={ko ? "캐시 남은 시간" : "Prompt cache"}>
      <p className="agent-panel-value">{cacheLeft <= 0 ? (ko ? "만료됨" : "Expired") : cacheLeft < 60_000 ? (ko ? "1분 미만" : "Under 1 min") : (ko ? `${Math.ceil(cacheLeft / 60_000)}분 남음` : `${Math.ceil(cacheLeft / 60_000)} min left`)}<small>{cache.label}</small></p>
    </Section>}
    <div className="agent-panel-links">
      <button type="button" onClick={() => onOpen("settings")}><Settings size={15} />{ko ? "에이전트 설정" : "Agent settings"}<ChevronRight size={14} /></button>
      <button type="button" onClick={() => onOpen("runs")}><History size={15} />{ko ? "작업 목록" : "Tasks"}<ChevronRight size={14} /></button>
      <button type="button" onClick={() => onOpen("context")}><Layers size={15} />{ko ? "컨텍스트 열어보기" : "View context"}<ChevronRight size={14} /></button>
    </div>
  </div>;
  // Docked beside the chat only on a nearly full-width desktop window; otherwise behind the gear button.
  if (docked) return <aside className="agent-panel desktop" aria-label={ko ? "에이전트 컨트롤 패널" : "Agent control panel"}>{body}{dialog}</aside>;
  return <>
    <div className="agent-panel-mobile">
      <button type="button" className={`agent-gear ${menuOpen && !closing ? "open" : ""}`} aria-label={ko ? "에이전트 메뉴" : "Agent menu"} aria-expanded={menuOpen && !closing} onClick={() => menuOpen ? closeMenu() : setMenuOpen(true)}><Cog size={18} /></button>
      {menuOpen && <><button type="button" className="agent-menu-scrim" aria-label={ko ? "닫기" : "Close"} onClick={closeMenu} /><div className={`agent-panel dropdown ${closing ? "closing" : ""}`} onClick={event => { if ((event.target as HTMLElement).closest(".agent-panel-links button, .agent-panel-buttons button, .agent-panel-item")) closeMenu(); }}>{body}</div></>}
      {dialog}
    </div>
  </>;
}

function relative(ms: number, ko: boolean) {
  const minutes = Math.round(ms / 60_000);
  if (minutes <= 0) return ko ? "곧" : "soon";
  if (minutes < 60) return ko ? `${minutes}분 후` : `in ${minutes} min`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return ko ? `${hours}시간${rest ? ` ${rest}분` : ""} 후` : `in ${hours} h${rest ? ` ${rest} min` : ""}`;
}

function Dialog({ title, subtitle, ko, onClose, children, footer, wide = false, onBack }: { title: string; subtitle?: string; ko: boolean; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; onBack?: () => void }) {
  // Closing plays the shared exit motion before the dialog goes; Back slides the previous view in.
  const { ref, close, closing } = useModalTransition(onClose);
  return createPortal(<div ref={ref} tabIndex={-1} className={`harness-modal-layer agent-dialog-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
    <button className="settings-backdrop" tabIndex={-1} onClick={() => close()} aria-label={ko ? "닫기" : "Close"} />
    <section className={`harness-dialog agent-dialog ${wide ? "wide" : ""}`}>
      <header><div className="agent-dialog-title">{onBack && <button type="button" onClick={onBack} aria-label={ko ? "뒤로" : "Back"}><ChevronLeft size={18} /></button>}<div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div></div><button type="button" onClick={() => close()} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      <div className="agent-dialog-body">{children}</div>
      {footer && <footer>{footer}</footer>}
    </section>
  </div>, document.body);
}

const isoLocal = (value?: string) => { if (!value) return ""; const date = new Date(value); const pad = (n: number) => String(n).padStart(2, "0"); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const fromLocal = (value: string) => value ? new Date(value).toISOString() : null;

/** Memories, events and to-dos on the agent's workboard, which the person can read and change too. */
export function WorkboardDialog({ ko, initialKind, onClose, onChanged }: { ko: boolean; initialKind: ItemKind; onClose: () => void; onChanged: () => void }) {
  const [kind, setKind] = useState<ItemKind>(initialKind);
  const [items, setItems] = useState<AgentItem[]>();
  const [draft, setDraft] = useState({ title: "", body: "", startsAt: "", endsAt: "" });
  const [editing, setEditing] = useState<string>();
  const [error, setError] = useState("");
  // One read at a time: a slow answer for the tab the person left must not fill the one they are on.
  const reading = useRef<AbortController | undefined>(undefined);
  const load = useCallback(() => {
    reading.current?.abort();
    const controller = reading.current = new AbortController();
    api<{ items: AgentItem[] }>(`/api/agent/items?kind=${kind}`, { signal: controller.signal }).then(body => { if (!controller.signal.aborted) setItems(body.items); })
      .catch(caught => { if (!controller.signal.aborted) setError(messageOf(caught)); });
  }, [kind]);
  useEffect(() => { setItems(undefined); setEditing(undefined); load(); return () => reading.current?.abort(); }, [load]);
  const save = async (body: Record<string, unknown>, method: "POST" | "PATCH") => {
    setError("");
    try { await api("/api/agent/items", { method, body: JSON.stringify(body) }); load(); onChanged(); return true; }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); return false; }
  };
  const remove = async (id: string) => {
    setError("");
    try { await api("/api/agent/items", { method: "DELETE", body: JSON.stringify({ id }) }); } catch (caught) { setError(messageOf(caught)); }
    load(); onChanged();
  };
  const tabsRef = useSlidingThumb<HTMLElement>();
  const labels: Record<ItemKind, string> = { memory: ko ? "기억" : "Memories", event: ko ? "일정" : "Events", todo: ko ? "할 일" : "To-dos" };
  return <Dialog ko={ko} title={ko ? "워크보드" : "Workboard"} subtitle={ko ? "에이전트가 쓰는 기억·일정·할 일입니다. 직접 고치면 에이전트도 그대로 봅니다." : "What the agent remembers and tracks. Your changes are what it sees next."} onClose={onClose} wide>
    <nav className="agent-tabs sliding-tabs" ref={tabsRef}>{(["memory", "event", "todo"] as ItemKind[]).map(item => <button key={item} type="button" className={kind === item ? "active" : ""} onClick={() => setKind(item)}>{labels[item]}</button>)}</nav>
    <form className="agent-item-form" onSubmit={async event => { event.preventDefault(); if (await save({ kind, title: draft.title, body: draft.body || undefined, startsAt: fromLocal(draft.startsAt) ?? undefined, endsAt: fromLocal(draft.endsAt) ?? undefined }, "POST")) setDraft({ title: "", body: "", startsAt: "", endsAt: "" }); }}>
      <input value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder={kind === "memory" ? (ko ? "기억할 내용" : "Something to remember") : kind === "event" ? (ko ? "일정 제목" : "Event title") : (ko ? "할 일" : "To-do")} maxLength={300} />
      {kind === "event" && <span className="agent-item-times"><input type="datetime-local" value={draft.startsAt} onChange={event => setDraft({ ...draft, startsAt: event.target.value })} aria-label={ko ? "시작" : "Starts"} /><input type="datetime-local" value={draft.endsAt} onChange={event => setDraft({ ...draft, endsAt: event.target.value })} aria-label={ko ? "끝" : "Ends"} /></span>}
      <button type="submit" className="subtle-action" disabled={!draft.title.trim() || (kind === "event" && !draft.startsAt)}><Plus size={14} />{ko ? "추가" : "Add"}</button>
    </form>
    {error && <p className="settings-notice">{error}</p>}
    {!items ? <p className="agent-panel-empty"><LoaderCircle size={14} className="spin" /></p> : !items.length ? <p className="agent-panel-empty">{ko ? "비어 있습니다." : "Nothing here yet."}</p> : <ul key={kind} className="agent-item-list motion-fade">{items.map(item => editing === item.id
      ? <ItemEditor key={item.id} ko={ko} item={item} onCancel={() => setEditing(undefined)} onSave={async patch => { if (await save({ id: item.id, ...patch }, "PATCH")) setEditing(undefined); }} />
      : <li key={item.id} className={item.status === "done" ? "done" : ""}>
        {kind === "todo" && <button type="button" className={`agent-check ${item.status === "done" ? "on" : ""}`} aria-label={ko ? "완료 표시" : "Mark done"} onClick={() => void save({ id: item.id, status: item.status === "done" ? "open" : "done" }, "PATCH")}>{item.status === "done" && <Check size={12} />}</button>}
        <button type="button" className="agent-item-text" onClick={() => setEditing(item.id)}><strong>{item.title}</strong>{item.body && <small>{item.body}</small>}{item.startsAt && <small>{when(item.startsAt, ko)}{item.endsAt ? ` – ${when(item.endsAt, ko)}` : ""}</small>}</button>
        <button type="button" className="agent-panel-icon" aria-label={ko ? "삭제" : "Delete"} onClick={() => void remove(item.id)}><Trash2 size={13} /></button>
      </li>)}</ul>}
  </Dialog>;
}

function ItemEditor({ ko, item, onSave, onCancel }: { ko: boolean; item: AgentItem; onSave: (patch: Record<string, unknown>) => void; onCancel: () => void }) {
  const [value, setValue] = useState({ title: item.title, body: item.body || "", startsAt: isoLocal(item.startsAt), endsAt: isoLocal(item.endsAt) });
  return <li className="editing"><div className="agent-item-editor">
    <input value={value.title} onChange={event => setValue({ ...value, title: event.target.value })} maxLength={300} />
    <textarea rows={3} value={value.body} onChange={event => setValue({ ...value, body: event.target.value })} placeholder={ko ? "메모" : "Notes"} />
    {(item.kind === "event" || item.startsAt) && <span className="agent-item-times"><input type="datetime-local" value={value.startsAt} onChange={event => setValue({ ...value, startsAt: event.target.value })} /><input type="datetime-local" value={value.endsAt} onChange={event => setValue({ ...value, endsAt: event.target.value })} /></span>}
    <span className="agent-item-editor-actions"><button type="button" className="secondary-button" onClick={onCancel}>{ko ? "취소" : "Cancel"}</button><button type="button" className="save-button" disabled={!value.title.trim()} onClick={() => onSave({ title: value.title, body: value.body, startsAt: fromLocal(value.startsAt), endsAt: fromLocal(value.endsAt) })}>{ko ? "저장" : "Save"}</button></span>
  </div></li>;
}

type McpConnectionView = { id: string; name: string; kind?: "user" | "vm" };
/** The tool providers the agent can switch: built-in tools it can use without a person, then MCP connections. */
function agentToolProviders(mcp: McpConnectionView[], ko: boolean) {
  return [
    ...BUILTIN_TOOL_PROVIDERS.filter(item => !["code-runner", "location", "multiple-choice"].includes(item.id) && item.section !== "skill").map(item => ({ id: item.id, name: ko ? item.label.ko : item.label.en, icon: item.icon })),
    ...mcp.map(item => item.kind === "vm" ? { id: `mcp:${item.id}`, name: ko ? "가상 컴퓨터" : "Virtual computer", icon: "monitor" as ToolIcon } : { id: `mcp:${item.id}`, name: `MCP · ${item.name}`, icon: "cable" as ToolIcon }),
  ];
}
function useMcpConnections() {
  const [mcp, setMcp] = useState<McpConnectionView[]>([]);
  useEffect(() => { api<{ connections: McpConnectionView[] }>("/api/mcp-connections").then(body => setMcp(body.connections || [])).catch(() => undefined); }, []);
  return mcp;
}

/** The agent's own settings: automatic runs, standing instructions, models, compaction and what it may do unasked. */
export function AgentSettingsDialog({ ko, state, models, onClose, onSaved }: { ko: boolean; state: AgentState; models: ModelConfig[]; onClose: () => void; onSaved: () => void }) {
  const initial = state.settings!;
  const [value, setValue] = useState<AgentClientSettings>(initial);
  // The prompts open in their own editor; a prompt saved equal to its default is stored empty, so later default
  // updates still apply.
  const [promptEditor, setPromptEditor] = useState<AgentPromptKind>();
  const mcp = useMcpConnections();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [pushState, setPushState] = useState<"unsupported" | "off" | "on" | "denied" | "working">("off");
  const [pushNotice, setPushNotice] = useState<{ text: string; error?: boolean }>();
  const [pushDevices, setPushDevices] = useState(state.push?.devices ?? 0);
  useEffect(() => {
    // "On" means this browser holds a subscription the server also has; anything else offers to register again.
    void (async () => {
      if (isNativeShell()) {
        // In the mobile app "on" means the app has notifications on and the server holds its current token.
        const reply = await nativePush("status").catch(() => undefined);
        if (!reply) { setPushState("unsupported"); setPushNotice({ text: ko ? "앱이 알림 상태를 알려주지 않습니다. 앱을 최신 버전으로 업데이트해 주세요." : "The app did not report its notification state. Update the app." }); return; }
        if (reply.permission === "denied") { setPushState("denied"); return; }
        const known = await api<{ registered?: boolean; devices: number; nativeAvailable?: boolean; nativeProjectId?: string }>(`/api/agent/push${reply.token ? `?nativeToken=${encodeURIComponent(reply.token)}` : ""}`).catch(() => undefined);
        if (known) setPushDevices(known.devices);
        if (known && !known.nativeAvailable) setPushNotice({ text: ko ? "서버에 Firebase 서비스 계정 키가 없어 앱으로 알림을 보낼 수 없습니다. 최고 관리자가 설정 > 데이터에서 올릴 수 있습니다." : "The server has no Firebase service account key, so it cannot notify the app. The superadmin can upload one in Settings > Data.", error: true });
        else if (known?.nativeProjectId && reply.projectId && known.nativeProjectId !== reply.projectId) setPushNotice({ text: ko ? `이 앱은 Firebase 프로젝트 '${reply.projectId}'로 빌드되었지만 서버 키는 '${known.nativeProjectId}' 프로젝트입니다. 알림이 오지 않습니다. 서버의 google-services.json으로 빌드한 앱을 설치하거나, 서버 키를 바꿔 주세요.` : `This app was built for Firebase project '${reply.projectId}' but the server's key is for '${known.nativeProjectId}', so notifications cannot arrive. Install an app built with this server's google-services.json, or change the server key.`, error: true });
        setPushState(reply.enabled && known?.registered ? "on" : "off");
        return;
      }
      const support = pushSupport(ko);
      if (support) { setPushState("unsupported"); setPushNotice({ text: support }); return; }
      if (Notification.permission === "denied") { setPushState("denied"); return; }
      const subscription = await currentPushSubscription().catch(() => null);
      if (!subscription || subscription === "unsupported") { setPushState("off"); return; }
      const known = await api<{ registered?: boolean; devices: number }>(`/api/agent/push?endpoint=${encodeURIComponent(subscription.endpoint)}`).catch(() => undefined);
      if (known) setPushDevices(known.devices);
      setPushState(known?.registered ? "on" : "off");
    })();
  }, [ko]);
  const providers = useMemo(() => agentToolProviders(mcp, ko), [mcp, ko]);
  const rule = (id: string) => value.toolRules[id] || {};
  // The agent's own tool switches: what its main chat and subagents may use. Separate from the chat's tool menu.
  const setToolOn = (id: string, enabled: boolean) => setValue(current => ({ ...current, toolState: { version: 2, ...(current.toolState || {}), providers: { ...(current.toolState?.providers || {}), [id]: { ...(current.toolState?.providers?.[id] || {}), enabled } } } as ToolState }));
  // Recommended, so on until switched off (the server reads an unset switch the same way).
  const uiOn = value.toolState?.providers?.[AGENT_UI_SKILL]?.enabled !== false;
  const hasComputer = mcp.some(item => item.kind === "vm");
  const { toolbox } = useToolbox(ko);
  const defaultLevel = (id: string) => toolbox?.levels[id] ?? builtinLevel(id, id.startsWith("mcp:") ? mcp.find(item => `mcp:${item.id}` === id)?.kind ?? "user" : undefined);
  /** The level set here; undefined follows the toolbox. */
  const levelOf = (id: string) => savedLevel(value.toolState?.providers?.[id]?.enabled, value.toolRules[id], defaultLevel(id));
  const setLevel = (id: string, level: ToolLevel | undefined) => setValue(current => {
    const providers: Record<string, Record<string, unknown>> = { ...(current.toolState?.providers || {}) } as never, { enabled: _enabled, ...options } = providers[id] || {};
    // Single-function exceptions and the tool's own options stay; only the level changes.
    if (level) providers[id] = { ...options, enabled: level !== "off" }; else if (Object.keys(options).length) providers[id] = options; else delete providers[id];
    const rules = { ...current.toolRules }, tools = rules[id]?.tools, next = { ...(level && level !== "off" ? levelRule(level) : {}), ...(tools ? { tools } : {}) };
    if (Object.keys(next).length) rules[id] = next; else delete rules[id];
    return { ...current, toolState: { version: 2, ...(current.toolState || {}), providers } as never, toolRules: rules };
  });
  const setRule = (id: string, patch: AgentToolRule) => setValue(current => ({ ...current, toolRules: { ...current.toolRules, [id]: { ...current.toolRules[id], ...patch } } }));
  const save = async () => {
    setBusy(true); setError("");
    try { await api("/api/agent", { method: "PATCH", body: JSON.stringify({ ...value, subagentModelId: value.subagentModelId || "", mainPrompt: value.mainPrompt || "", subagentTemplate: value.subagentTemplate || "" }) }); onSaved(); onClose(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setBusy(false); }
  };
  const togglePush = async () => {
    const enable = pushState !== "on";
    setPushState("working"); setPushNotice(undefined);
    if (isNativeShell()) {
      try {
        const reply = await nativePush(enable ? "enable" : "disable", 120_000);
        if (enable && reply.permission !== "granted") { setPushState("denied"); setPushNotice({ text: ko ? "알림 권한이 허용되지 않았습니다. 휴대폰 설정 > 앱 > NeuralNetUI > 알림에서 허용해 주세요." : "Notification permission was not granted. Allow it in the phone's settings for NeuralNetUI.", error: true }); return; }
        if (enable && !reply.token) throw new Error(ko ? "앱이 알림 토큰을 받지 못했습니다." : "The app got no notification token.");
        const body = enable
          ? await api<{ devices: number }>("/api/agent/push", { method: "POST", body: JSON.stringify({ native: { token: reply.token, platform: reply.platform, projectId: reply.projectId } }) })
          : reply.token ? await api<{ devices: number }>("/api/agent/push", { method: "DELETE", body: JSON.stringify({ nativeToken: reply.token }) }) : await api<{ devices: number }>("/api/agent/push");
        setPushDevices(body.devices); setPushState(enable ? "on" : "off");
        setPushNotice({ text: enable ? (ko ? `이 휴대폰을 등록했습니다. 등록된 기기 ${body.devices}대. 긴급 알림만 소리와 함께 화면 위에 뜨고, 나머지는 조용히 알림창에 쌓입니다.` : `This phone is registered (${body.devices} in total). Only urgent notifications ring and pop up; the rest arrive silently.`) : (ko ? "이 휴대폰의 알림을 껐습니다." : "Notifications are off on this phone.") });
        onSaved();
      } catch (caught) { setPushState("off"); setPushNotice({ text: `${ko ? "등록하지 못했습니다" : "Could not register"}: ${caught instanceof Error ? caught.message : String(caught)}`, error: true }); }
      return;
    }
    try {
      // The permission prompt is asked first, while the tap still counts as the person's own action.
      if (enable && Notification.permission !== "granted" && await Notification.requestPermission() !== "granted") { setPushState("denied"); setPushNotice({ text: ko ? "알림 권한이 허용되지 않았습니다. 브라우저(또는 앱) 설정에서 이 사이트의 알림을 허용해 주세요." : "Notification permission was not granted. Allow notifications for this site in the browser or app settings.", error: true }); return; }
      const devices = await setPushSubscription(enable, state.push?.publicKey);
      setPushDevices(devices); setPushState(enable ? "on" : "off");
      setPushNotice({ text: enable ? (ko ? `이 기기를 등록했습니다. 등록된 기기 ${devices}대. '테스트 알림 보내기'로 도착하는지 확인해 보세요.` : `This device is registered (${devices} in total). Use "Send a test" to check delivery.`) : (ko ? "이 기기의 알림을 껐습니다." : "Notifications are off on this device.") });
      onSaved();
    } catch (caught) {
      setPushState("off");
      setPushNotice({ text: `${ko ? "등록하지 못했습니다" : "Could not register"}: ${caught instanceof Error ? caught.message : String(caught)}`, error: true });
    }
  };
  const testPush = async (urgent = false) => {
    setPushNotice({ text: ko ? "보내는 중…" : "Sending…" });
    try {
      const body = await api<{ results: Array<{ endpoint: string; ok: boolean; status?: number; error?: string }>; devices: number }>("/api/agent/push", { method: "POST", body: JSON.stringify({ test: true, ko, urgent }) });
      setPushDevices(body.devices);
      const failed = body.results.filter(item => !item.ok);
      setPushNotice({ error: failed.length > 0, text: !body.results.length ? (ko ? "등록된 기기가 없습니다." : "No device is registered.")
        : failed.length ? `${ko ? `${body.results.length}대 중 ${failed.length}대 실패` : `${failed.length} of ${body.results.length} failed`}: ${failed.map(item => `${item.endpoint} ${item.status ?? ""} ${item.error ?? ""}`.trim()).join(" / ")}`
        : (ko ? `${body.results.length}대에 보냈습니다. 몇 초 안에 알림이 오는지 확인해 주세요.` : `Sent to ${body.results.length} device(s). A notification should arrive within seconds.`) });
    } catch (caught) { setPushNotice({ text: caught instanceof Error ? caught.message : String(caught), error: true }); }
  };
  const decisionSelect = (current: AgentDecision | undefined, fallback: AgentDecision, onChange: (value: AgentDecision) => void, label: string) =>
    <div className="agent-rule-select"><span>{label}</span><SelectMenu compact label={label} value={current ?? fallback} onChange={next => onChange(next as AgentDecision)} options={[{ value: "allow", label: ko ? "자동 허용" : "Allow" }, { value: "ask", label: ko ? "물어보기" : "Ask" }]} /></div>;
  // This device's own row leads to its switch above, which also ends the browser's subscription.
  const devicesKey = `${pushDevices}:${pushState}`;
  return <Dialog ko={ko} title={ko ? "에이전트 설정" : "Agent settings"} onClose={onClose} wide footer={<>{error && <p className="settings-notice">{error}</p>}<button type="button" className="secondary-button" onClick={onClose}>{ko ? "취소" : "Cancel"}</button><button type="button" className="save-button" disabled={busy} onClick={() => void save()}>{busy ? (ko ? "저장 중…" : "Saving…") : (ko ? "저장" : "Save")}</button></>}>
    <div className="model-visibility-row"><div><strong>{ko ? "자동 실행" : "Automatic runs"}</strong><small>{ko ? "주기 점검을 실행합니다. 끄면 채팅으로 요청할 때만 움직입니다. 예약 작업은 이 스위치와 상관없이 정한 시간에 실행됩니다." : "Runs the periodic check. When off, the agent acts only when you message it. Scheduled tasks run at their times either way."}</small></div><button type="button" role="switch" aria-checked={value.enabled} aria-label={ko ? "자동 실행" : "Automatic runs"} className={`toggle ${value.enabled ? "on" : ""}`} onClick={() => setValue({ ...value, enabled: !value.enabled })}><i /></button></div>
    <label className="field"><span>{ko ? "주기 점검 간격 (분)" : "Periodic check interval (minutes)"}</span><NumberInput integer min={1} max={10080} value={value.heartbeatMinutes} onCommit={heartbeatMinutes => setValue(current => ({ ...current, heartbeatMinutes }))} /><small>{ko ? `플랜이 허용하는 최소 간격은 ${state.access.minIntervalMinutes}분입니다. 더 짧게 정하면 최소 간격으로 실행합니다.` : `Your plan allows at least ${state.access.minIntervalMinutes} minutes; shorter values run at that minimum.`}</small></label>
    <div className="field"><span>{ko ? "프롬프트" : "Prompts"}</span><div className="agent-prompt-buttons">
      {AGENT_PROMPTS.map(kind => <button key={kind} type="button" className="agent-prompt-button" onClick={() => setPromptEditor(kind)}>
        <span><strong>{promptLabel(kind, ko)}</strong><small>{promptHint(kind, ko)}</small></span>
        <em>{(kind === "instructions" ? value.instructions.trim() && value.instructions.trim() !== promptDefault(kind, ko).trim() : value[kind]) ? (ko ? "사용자 지정" : "Custom") : (ko ? "기본값" : "Default")}</em><ChevronRight size={15} />
      </button>)}
    </div></div>
    {promptEditor && <AgentPromptDialog ko={ko} kind={promptEditor} value={promptEditor === "instructions" ? value.instructions : value[promptEditor] || promptDefault(promptEditor, ko)} onClose={() => setPromptEditor(undefined)}
      onSave={async text => {
        const stored = promptEditor !== "instructions" && text.trim() === promptDefault(promptEditor, ko).trim() ? "" : text;
        await api("/api/agent", { method: "PATCH", body: JSON.stringify({ [promptEditor]: stored }) });
        setValue(current => ({ ...current, [promptEditor]: stored || (promptEditor === "instructions" ? "" : undefined) }));
        onSaved(); setPromptEditor(undefined);
      }} />}
    <div className="form-grid">
      <div className="field"><span>{ko ? "서브에이전트·자동 실행 모델" : "Subagent and automatic-run model"}</span><SelectMenu label={ko ? "서브에이전트·자동 실행 모델" : "Subagent and automatic-run model"} value={value.subagentModelId || ""} onChange={next => setValue({ ...value, subagentModelId: next || undefined })} options={[{ value: "", label: ko ? "메인 채팅과 같은 모델" : "Same as the main chat" }, ...models.filter(model => model.visible !== false && !model.imageGeneration).map(model => ({ value: model.id, label: model.name }))]} /></div>
      <label className="field"><span>{ko ? "압축 기준 (컨텍스트의 %)" : "Compact at (% of context)"}</span><NumberInput integer min={10} max={95} value={value.compactPercent} onCommit={compactPercent => setValue(current => ({ ...current, compactPercent }))} /><small>{ko ? "메인 채팅과 모든 서브에이전트가 이 비율을 넘으면 압축합니다. 하네스 설정과 별개입니다." : "The main chat and every subagent compact past this share; separate from harness settings."}</small></label>
    </div>
    <label className="field"><span>{ko ? "도구 실행 제한 시간 (분)" : "Tool time limit (minutes)"}</span><NumberInput integer min={0} max={1440} value={value.toolTimeoutMinutes ?? 10} onCommit={toolTimeoutMinutes => setValue(current => ({ ...current, toolTimeoutMinutes }))} /><small>{ko ? "에이전트의 도구 호출이 이 시간을 넘기면 취소하고, 모델은 결과 없이 이어서 작업합니다. 승인을 기다리는 시간은 넣지 않습니다. 0은 제한 없음입니다. 실행 중인 도구는 언제든 '도구 취소'로 직접 멈출 수 있습니다." : "An agent tool call running longer than this is cancelled and the model carries on without its result. Time waiting for approval does not count. 0 means no limit. You can also cancel a running tool any time."}</small></label>
    <div className="field"><span>{ko ? "이 기기 푸시 알림" : "Push notifications on this device"}</span><div className="agent-push-row"><button type="button" className="subtle-action" disabled={pushState === "unsupported" || pushState === "working"} onClick={() => void togglePush()}>{pushState === "working" ? <LoaderCircle size={14} className="spin" /> : pushState === "on" ? <BellOff size={14} /> : <Bell size={14} />}{pushState === "on" ? (ko ? "이 기기 알림 끄기" : "Turn off on this device") : (ko ? "이 기기에서 알림 받기" : "Notify this device")}</button>{pushDevices > 0 && <><button type="button" className="subtle-action" onClick={() => void testPush()}>{ko ? "테스트 알림 보내기" : "Send a test"}</button><button type="button" className="subtle-action" onClick={() => void testPush(true)}>{ko ? "긴급 알림 테스트" : "Test an urgent one"}</button></>}<small>{ko ? `등록된 기기 ${pushDevices}대 · 에이전트 화면을 보고 있지 않을 때만 보내고, 한 기기에서 확인하면 다른 기기 알림도 지웁니다.` : `${pushDevices} device(s) · sent only while you are not viewing the agent; seeing one clears the others.`}</small></div>{pushNotice && <p className={`agent-push-notice ${pushNotice.error ? "error" : ""}`} role="status">{pushNotice.text}</p>}<PushDeviceList ko={ko} refreshKey={devicesKey} onChanged={(count, current) => { setPushDevices(count); if (current) { setPushState("off"); setPushNotice(undefined); } onSaved(); }} /></div>
    <div className="model-visibility-row"><div><strong>{ko ? "생성형 UI (A2UI Express)" : "Generative UI (A2UI Express)"} <em className="agent-recommended">{ko ? "권장" : "Recommended"}</em></strong><small>{ko ? "에이전트 채팅에서 카드·폼·목록 같은 UI를 그려 보여줍니다. 버튼을 누르면 그 결과가 다음 메시지로 에이전트에게 전달됩니다. 서브에이전트와 예약 작업에서는 쓰지 않습니다." : "The agent chat can show cards, forms and lists; pressing a button sends the result to the agent as your next message. Subagents and scheduled work never use it."}</small></div><button type="button" role="switch" aria-checked={uiOn} aria-label={ko ? "생성형 UI (A2UI Express)" : "Generative UI (A2UI Express)"} className={`toggle ${uiOn ? "on" : ""}`} onClick={() => setToolOn(AGENT_UI_SKILL, !uiOn)}><i /></button></div>
    <div className="field agent-rules"><span>{ko ? "도구" : "Tools"}</span><small>{ko ? "에이전트의 메인 채팅과 서브에이전트, 예약 작업이 쓰는 도구와 권한입니다. '도구함 기본값'은 설정 > 도구함에서 정한 값을 따릅니다. '변경할 때 물어보기'는 읽기만 하는 호출은 바로 실행하고 나머지는 승인을 기다립니다. 사람이 없을 때 승인이 필요하면 그 작업은 멈추고 알림을 보냅니다. MCP 도구는 서버가 읽기 전용이라고 밝힌 것만 읽기로 봅니다." : "The tools and permissions of the agent's main chat, subagents and scheduled tasks. 'Toolbox default' follows Settings > Toolbox. 'Ask before changes' runs calls that only read and waits for approval on the rest. When nobody is there to approve, the task stops and notifies you. An MCP tool counts as reading only when its server says so."}</small>
      {providers.map(provider => { const current = rule(provider.id); const exceptions = Object.entries(current.tools || {}); const Icon = RULE_ICONS[provider.icon] || Wrench; return <div key={provider.id} className="agent-rule-row">
        <div className="agent-rule-head"><strong><Icon size={15} />{provider.name}</strong>
          <LevelSelect ko={ko} label={ko ? `${provider.name} 권한` : `${provider.name} permission`} value={levelOf(provider.id)} inherited={defaultLevel(provider.id)} inheritedLabel={ko ? "도구함 기본값" : "Toolbox default"} onChange={level => setLevel(provider.id, level)} /></div>
        {provider.id === "browser" && hasComputer && <small className="agent-rule-note">{ko ? "컴퓨터가 연결되어 있으면 브라우저 도구는 컴퓨터 도구로 제공됩니다. 컴퓨터를 켜 주세요." : "With a computer connected, the browser tools come with it: switch the computer on."}</small>}
        {provider.id === "storage" && <FolderScopePicker ko={ko} value={value.toolState?.providers?.storage?.folder} onChange={folder => setValue(current => ({ ...current, toolState: setStorageFolder(current.toolState ?? { version: 2, providers: {} }, folder) }))} />}
        {exceptions.length > 0 && <ul className="agent-rule-exceptions">{exceptions.map(([name, decision]) => <li key={name}><code>{name}</code>{decisionSelect(decision, "ask", next => setRule(provider.id, { tools: { ...current.tools, [name]: next } }), "")}<button type="button" className="agent-panel-icon" aria-label={ko ? "예외 삭제" : "Remove exception"} onClick={() => { const tools = { ...current.tools }; delete tools[name]; setRule(provider.id, { tools }); }}><X size={12} /></button></li>)}</ul>}
        <ExceptionAdder ko={ko} onAdd={name => setRule(provider.id, { tools: { ...current.tools, [name]: "allow" } })} />
      </div>; })}
    </div>
  </Dialog>;
}


type AgentPromptKind = "instructions" | "mainPrompt" | "subagentTemplate";
const AGENT_PROMPTS: AgentPromptKind[] = ["instructions", "mainPrompt", "subagentTemplate"];
const promptLabel = (kind: AgentPromptKind, ko: boolean) => ({ instructions: ko ? "주기 점검 작업 지침" : "Periodic check instructions", mainPrompt: ko ? "메인 채팅 시스템 프롬프트" : "Main chat system prompt", subagentTemplate: ko ? "서브에이전트 작업 템플릿" : "Subagent task template" })[kind];
const promptHint = (kind: AgentPromptKind, ko: boolean) => ({
  instructions: ko ? "주기 점검마다 서브에이전트가 따르는 지침" : "What every periodic check does",
  mainPrompt: ko ? "에이전트 메인 채팅에만 쓰는 시스템 프롬프트" : "System prompt of the agent's main chat",
  subagentTemplate: ko ? "서브에이전트가 받는 메시지, {task}에 작업 내용이 들어감" : "The message a subagent starts from; {task} is its instructions",
})[kind];
const promptDefault = (kind: AgentPromptKind, ko: boolean) => kind === "instructions" ? defaultAgentInstructions(ko ? "ko" : "en") : kind === "mainPrompt" ? defaultAgentMainPrompt(ko ? "ko" : "en") : defaultSubagentTemplate(ko ? "ko" : "en");

/** One agent prompt in its own editor: restore the default, close, or save it right away. */
function AgentPromptDialog({ ko, kind, value, onClose, onSave }: { ko: boolean; kind: AgentPromptKind; value: string; onClose: () => void; onSave: (text: string) => Promise<void> }) {
  const [text, setText] = useState(value);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const missingTask = kind === "subagentTemplate" && !text.includes(SUBAGENT_TASK_PLACEHOLDER);
  const save = async () => { setBusy(true); setError(""); try { await onSave(text); } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setBusy(false); } };
  return <Dialog ko={ko} title={promptLabel(kind, ko)} subtitle={promptHint(kind, ko)} onClose={onClose} wide footer={<>
    {error && <p className="settings-notice">{error}</p>}
    <span className="agent-prompt-actions"><button type="button" className="secondary-button" onClick={() => setText(promptDefault(kind, ko))}>{ko ? "기본으로 되돌리기" : "Restore default"}</button><button type="button" className="secondary-button" onClick={onClose}>{ko ? "닫기" : "Close"}</button><button type="button" className="save-button" disabled={busy} onClick={() => void save()}>{busy ? (ko ? "저장 중…" : "Saving…") : (ko ? "저장하기" : "Save")}</button></span>
  </>}>
    <textarea className="agent-prompt-text" value={text} onChange={event => setText(event.target.value)} spellCheck={false} />
    {kind === "subagentTemplate" && <small className={missingTask ? "agent-prompt-warning" : "agent-prompt-note"}>{missingTask
      ? (ko ? "{task}가 없습니다. 이대로 저장하면 작업 내용이 템플릿 맨 앞에 붙습니다." : "There is no {task}. Saved like this, the instructions go in front of the template.")
      : (ko ? "{task} 자리에 메인 에이전트(또는 예약 작업)가 보낸 작업 지침이 들어갑니다. 기본 템플릿은 필요한 도구가 없으면 다른 방법으로 대신하지 말고 report_failure로 실패를 알리게 합니다." : "{task} is replaced by the instructions from the main agent or the schedule. The default template makes a subagent report a task its tools cannot do with report_failure instead of working around it.")}</small>}
  </Dialog>;
}

function ExceptionAdder({ ko, onAdd }: { ko: boolean; onAdd: (name: string) => void }) {
  const [name, setName] = useState("");
  return <form className="agent-rule-add" onSubmit={event => { event.preventDefault(); if (name.trim()) { onAdd(name.trim()); setName(""); } }}><input value={name} onChange={event => setName(event.target.value)} placeholder={ko ? "도구 이름별 예외 추가 (예: send_message)" : "Add a per-tool exception (e.g. send_message)"} maxLength={200} /><button type="submit" className="agent-panel-icon" aria-label={ko ? "추가" : "Add"} disabled={!name.trim()}><Plus size={13} /></button></form>;
}

// ------------------------------------------------------------------ push subscription helpers

/** A browser's long name in a few words. */
function deviceName({ kind, userAgent: agent = "", service }: PushDevice, ko: boolean) {
  if (kind !== "browser") return `${ko ? "NeuralNetUI 앱" : "NeuralNetUI app"} · ${kind === "ios" ? "iOS" : "Android"}`;
  const system = /iPhone|iPad/.test(agent) ? "iOS" : /Android/.test(agent) ? "Android" : /Mac OS X/.test(agent) ? "macOS" : /Windows/.test(agent) ? "Windows" : /Linux|X11/.test(agent) ? "Linux" : "";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox" : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "";
  return [browser, system].filter(Boolean).join(" · ") || service || (ko ? "알 수 없는 기기" : "Unknown device");
}
/** The endpoint or token this device is registered with, if it is. */
async function thisDevice(): Promise<{ endpoint?: string; nativeToken?: string }> {
  if (isNativeShell()) { const reply = await nativePush("status").catch(() => undefined); return reply?.token ? { nativeToken: reply.token } : {}; }
  const subscription = await currentPushSubscription().catch(() => null);
  return subscription && subscription !== "unsupported" ? { endpoint: subscription.endpoint } : {};
}

/** Every device that receives the agent's notifications, so one that is lost or shared can be removed from here. */
function PushDeviceList({ ko, refreshKey, onChanged }: { ko: boolean; refreshKey: string; onChanged: (count: number, current: boolean) => void }) {
  const [devices, setDevices] = useState<PushDevice[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const { dialog, confirm } = useMessageDialog(ko);
  const load = useCallback(async () => {
    try { setDevices((await api<{ deviceList?: PushDevice[] }>(`/api/agent/push?${new URLSearchParams({ list: "1", ...await thisDevice() })}`)).deviceList ?? []); } catch (caught) { setError(messageOf(caught)); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  async function remove(target: PushDevice | "all") {
    const all = target === "all";
    if (!await confirm({ tone: "warning", title: all ? (ko ? "모든 기기 삭제" : "Remove all devices") : (ko ? "기기 삭제" : "Remove device"), message: all ? (ko ? `등록된 기기 ${devices.length}대에 알림을 그만 보낼까요?` : `Stop notifying all ${devices.length} devices?`) : (ko ? `${deviceName(target, ko)}에 알림을 그만 보낼까요?` : `Stop notifying ${deviceName(target, ko)}?`),
      detail: ko ? "다시 받으려면 그 기기에서 알림을 켜야 합니다." : "To get notifications again, turn them on from that device.", confirmLabel: ko ? "삭제" : "Remove" })) return;
    setBusy(true); setError("");
    try {
      const { devices: count } = await api<{ devices: number }>("/api/agent/push", { method: "DELETE", body: JSON.stringify(all ? { all: true } : { deviceId: target.id }) });
      const current = all ? devices.some(device => device.current) : target.current === true;
      if (current && !isNativeShell()) { const subscription = await currentPushSubscription().catch(() => null); if (subscription && subscription !== "unsupported") await subscription.unsubscribe().catch(() => undefined); }
      onChanged(count, current); await load();
    } catch (caught) { setError(messageOf(caught)); } finally { setBusy(false); }
  }
  const date = (value: string) => new Date(value).toLocaleDateString(ko ? "ko-KR" : "en-US", { year: "numeric", month: "short", day: "numeric" });
  if (!devices.length && !error) return null;
  return <div className="push-devices">{dialog}
    {devices.length > 0 && <ul aria-label={ko ? "알림을 받는 기기" : "Devices that get notifications"}>{devices.map(device => <li key={device.id}><span><strong>{deviceName(device, ko)}{device.current && <em>{ko ? "이 기기" : "This device"}</em>}</strong>
      <small>{[device.createdAt && (ko ? `${date(device.createdAt)} 등록` : `added ${date(device.createdAt)}`), device.lastUsedAt && (ko ? `${date(device.lastUsedAt)} 마지막 알림` : `last notified ${date(device.lastUsedAt)}`)].filter(Boolean).join(" · ")}</small></span>
      <button type="button" className="agent-panel-icon" disabled={busy} aria-label={`${ko ? "기기 삭제" : "Remove device"}: ${deviceName(device, ko)}`} onClick={() => void remove(device)}><Trash2 size={13} /></button></li>)}</ul>}
    {devices.length > 1 && <button type="button" className="subtle-action" disabled={busy} onClick={() => void remove("all")}><Trash2 size={13} />{ko ? "모든 기기 삭제" : "Remove all devices"}</button>}
    {error && <p className="agent-push-notice error" role="alert">{error}</p>}</div>;
}

function base64Key(value: string) {
  const padded = `${value}${"=".repeat((4 - value.length % 4) % 4)}`.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0));
}

/** Why push cannot work here, or undefined when it can. */
function pushSupport(ko: boolean): string | undefined {
  if (typeof window === "undefined") return ko ? "지원하지 않습니다." : "Not supported.";
  if (!window.isSecureContext) return ko ? "푸시 알림은 HTTPS 주소로 접속했을 때만 쓸 수 있습니다." : "Push notifications need an HTTPS address.";
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (ios && !standalone) return ko ? "iPhone·iPad에서는 Safari의 공유 > 홈 화면에 추가로 앱을 설치한 뒤, 그 앱에서만 알림을 받을 수 있습니다." : "On iPhone and iPad, add the app to the Home Screen (Share > Add to Home Screen) and enable notifications there.";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return ko ? "이 브라우저는 푸시 알림을 지원하지 않습니다. Chrome·Edge·Firefox 또는 설치한 앱에서 시도해 주세요." : "This browser does not support push notifications. Try Chrome, Edge, Firefox or the installed app.";
  return undefined;
}

export async function currentPushSubscription(): Promise<PushSubscription | null | "unsupported"> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !("PushManager" in window) || !window.isSecureContext) return "unsupported";
  const registration = await navigator.serviceWorker.getRegistration();
  return registration ? registration.pushManager.getSubscription() : null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string) {
  return Promise.race([promise, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);
}

/** Registers or removes this device and returns how many devices the account has. */
async function setPushSubscription(enable: boolean, publicKey?: string): Promise<number> {
  if (!enable) {
    const current = await currentPushSubscription();
    if (current && current !== "unsupported") { const body = await api<{ devices: number }>("/api/agent/push", { method: "DELETE", body: JSON.stringify({ endpoint: current.endpoint }) }); await current.unsubscribe().catch(() => undefined); return body.devices; }
    return (await api<{ devices: number }>("/api/agent/push")).devices;
  }
  // A subscription needs an active service worker; registering is harmless when one already runs.
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  const registration = await withTimeout(navigator.serviceWorker.ready, 15_000, "The service worker did not start. Reload the page and try again.");
  const key = publicKey || (await api<{ publicKey: string }>("/api/agent/push")).publicKey;
  let subscription = await registration.pushManager.getSubscription();
  // A subscription made for another server key cannot receive this server's pushes.
  const existingKey = subscription?.options.applicationServerKey ? btoa(String.fromCharCode(...new Uint8Array(subscription.options.applicationServerKey))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : undefined;
  if (subscription && existingKey && existingKey !== key.replace(/=+$/, "")) { await subscription.unsubscribe().catch(() => undefined); subscription = null; }
  subscription ??= await withTimeout(registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64Key(key) }), 20_000, "The browser's push service did not answer.");
  const body = await api<{ devices: number }>("/api/agent/push", { method: "POST", body: JSON.stringify(subscription.toJSON()) });
  return body.devices;
}
