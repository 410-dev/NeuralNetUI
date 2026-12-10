"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Bell, BellOff, Braces, Brain, Cable, CalendarClock, Check, ChevronLeft, ChevronRight, Clock, Clock3, Code2, Cog, Globe2, HardDrive, History, Layers, Link2, ListChecks, ListTodo, LoaderCircle, MapPin, Monitor, Plus, Repeat, Settings, Square, Timer, Trash2, Video, Wrench, X , LayoutTemplate } from "lucide-react";
import type { ToolIcon } from "@/lib/tools/catalog";
import { defaultAgentInstructions, defaultAgentMainPrompt, defaultSubagentTemplate, SUBAGENT_TASK_PLACEHOLDER } from "@/lib/agent/defaults";
import type { ToolState } from "@/lib/tools/state";
import { useModalFocus } from "@/lib/use-modal-focus";
import { SelectMenu } from "./select-menu";
import { isNativeShell, nativePush } from "@/lib/native-bridge";
import { BUILTIN_TOOL_PROVIDERS } from "@/lib/tools/catalog";
import { AGENT_UI_SKILL } from "@/lib/agent/policy";
import type { ModelConfig, StoredMessage } from "@/lib/types";

export type AgentDecision = "allow" | "ask";
export type AgentToolRule = { read?: AgentDecision; write?: AgentDecision; tools?: Record<string, AgentDecision> };
export type AgentClientSettings = { enabled: boolean; modelId?: string; subagentModelId?: string; heartbeatMinutes: number; instructions: string; mainPrompt?: string; subagentTemplate?: string; toolState?: ToolState; timeZone?: string; compactPercent: number; toolTimeoutMinutes: number; toolRules: Record<string, AgentToolRule> };
const RULE_ICONS: Record<ToolIcon, typeof Wrench> = { search: Globe2, link: Link2, braces: Braces, clock: Clock3, "map-pin": MapPin, "hard-drive": HardDrive, "list-checks": ListChecks, code: Code2, cable: Cable, wrench: Wrench, globe: Globe2, video: Video, monitor: Monitor, layout: LayoutTemplate };

export type AgentRunView = { id: string; kind: "task" | "heartbeat" | "schedule"; title: string; instructions: string; status: "queued" | "running" | "waiting" | "completed" | "failed" | "cancelled"; result?: string; error?: string; conversationId?: string; createdAt: string; startedAt?: string; finishedAt?: string };
export type AgentScheduleView = { id: string; kind: "once" | "recurring"; title: string; instructions: string; nextRunAt?: string; intervalMinutes?: number; enabled: boolean; lastRunAt?: string; modelId?: string; reasoningPresetId?: string; tools?: string[] };
export type AgentState = {
  access: { enabled: boolean; minIntervalMinutes: number };
  revision?: number; conversationId?: string; settings?: AgentClientSettings; mainBusy?: boolean;
  nextHeartbeatAt?: string | null; activeRuns?: AgentRunView[]; reminders?: AgentScheduleView[]; recurring?: AgentScheduleView[];
  counts?: { memories: number; events: number; todos: number }; push?: { publicKey: string; devices: number };
};
type ItemKind = "memory" | "event" | "todo";
type AgentItem = { id: string; kind: ItemKind; title: string; body?: string; status?: string; startsAt?: string; endsAt?: string; updatedAt: string };

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body as T;
}

const when = (value: string | undefined | null, ko: boolean) => value ? new Date(value).toLocaleString(ko ? "ko-KR" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
const minutesLabel = (minutes: number, ko: boolean) => minutes % 1440 === 0 ? (ko ? `${minutes / 1440}일` : `${minutes / 1440} d`) : minutes % 60 === 0 ? (ko ? `${minutes / 60}시간` : `${minutes / 60} h`) : (ko ? `${minutes}분` : `${minutes} min`);
const runStatus = (status: AgentRunView["status"], ko: boolean) => ({ queued: ko ? "대기열" : "Queued", running: ko ? "실행 중" : "Running", waiting: ko ? "승인 대기" : "Needs approval", completed: ko ? "완료" : "Done", failed: ko ? "실패" : "Failed", cancelled: ko ? "취소됨" : "Cancelled" })[status];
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
  const remove = async (id: string) => { await api("/api/agent/schedules", { method: "DELETE", body: JSON.stringify({ id }) }).catch(() => undefined); onChanged(); };
  const toggle = async (schedule: AgentScheduleView) => { await api("/api/agent/schedules", { method: "PATCH", body: JSON.stringify({ id: schedule.id, enabled: !schedule.enabled }) }).catch(() => undefined); onChanged(); };
  const cancel = async (id: string) => { await api("/api/agent/runs", { method: "POST", body: JSON.stringify({ action: "cancel", id }) }).catch(() => undefined); onChanged(); };
  const cacheLeft = cache ? Math.max(0, cache.expiresAt - now) : 0;
  const body = <div className="agent-panel-body">
    <Section icon={<LoaderCircle size={14} className={state.activeRuns?.some(run => run.status === "running") ? "spin" : ""} />} title={ko ? "작동 중인 서브에이전트" : "Running subagents"}>
      {state.activeRuns?.length ? <ul className="agent-panel-list">{state.activeRuns.map(run => <li key={run.id}><button type="button" className="agent-panel-item" onClick={() => onOpen("runs", run.id)}><strong>{run.title}</strong><small className={`agent-run-status ${run.status}`}>{runKind(run.kind, ko)} · {runStatus(run.status, ko)}</small></button><button type="button" className="agent-panel-icon" title={ko ? "중지" : "Stop"} aria-label={ko ? "중지" : "Stop"} onClick={() => void cancel(run.id)}><Square size={12} /></button></li>)}</ul> : <p className="agent-panel-empty">{ko ? "없음" : "None"}</p>}
    </Section>
    <div className="agent-panel-buttons">
      <button type="button" onClick={() => onOpen("memory")}><Brain size={15} />{ko ? "기억 관리" : "Memories"}<em>{state.counts?.memories ?? 0}</em></button>
      <button type="button" onClick={() => onOpen("event")}><CalendarClock size={15} />{ko ? "일정 관리" : "Schedule"}<em>{state.counts?.events ?? 0}</em></button>
      <button type="button" onClick={() => onOpen("todo")}><ListTodo size={15} />{ko ? "할 일" : "To-dos"}<em>{state.counts?.todos ?? 0}</em></button>
    </div>
    <Section icon={<Timer size={14} />} title={ko ? "예약된 할 일" : "Scheduled reminders"}>
      {state.reminders?.length ? <ul className="agent-panel-list">{state.reminders.map(item => <li key={item.id} className={item.enabled ? "" : "off"}><button type="button" className="agent-panel-item" title={item.instructions} onClick={() => onOpen("schedule", item.id)}><strong>{item.title}</strong><small>{when(item.nextRunAt, ko)}{item.enabled ? "" : ` · ${ko ? "일시 중지" : "paused"}`}</small></button><button type="button" className="agent-panel-icon" title={ko ? "삭제" : "Delete"} aria-label={ko ? "삭제" : "Delete"} onClick={() => void remove(item.id)}><X size={12} /></button></li>)}</ul> : <p className="agent-panel-empty">{ko ? "없음" : "None"}</p>}
    </Section>
    <Section icon={<Repeat size={14} />} title={ko ? "예약된 주기 작업" : "Recurring work"}>
      {state.recurring?.length ? <ul className="agent-panel-list">{state.recurring.map(item => <li key={item.id} className={item.enabled ? "" : "off"}><button type="button" className="agent-panel-item" title={item.instructions} onClick={() => onOpen("schedule", item.id)}><strong>{item.title}</strong><small>{ko ? `${minutesLabel(item.intervalMinutes || 0, ko)}마다` : `Every ${minutesLabel(item.intervalMinutes || 0, ko)}`}{item.enabled && item.nextRunAt ? ` · ${ko ? "다음" : "next"} ${when(item.nextRunAt, ko)}` : item.enabled ? "" : ` · ${ko ? "일시 중지" : "paused"}`}</small></button><button type="button" role="switch" aria-checked={item.enabled} aria-label={item.title} className={`toggle small ${item.enabled ? "on" : ""}`} onClick={() => void toggle(item)}><i /></button><button type="button" className="agent-panel-icon" title={ko ? "삭제" : "Delete"} aria-label={ko ? "삭제" : "Delete"} onClick={() => void remove(item.id)}><X size={12} /></button></li>)}</ul> : <p className="agent-panel-empty">{ko ? "없음" : "None"}</p>}
    </Section>
    <Section icon={<Clock size={14} />} title={ko ? "다음 갱신 실행" : "Next periodic check"}>
      <p className="agent-panel-value">{state.settings?.enabled === false ? (ko ? "자동 실행 꺼짐" : "Automatic runs off") : state.nextHeartbeatAt ? `${when(state.nextHeartbeatAt, ko)} (${relative(Date.parse(state.nextHeartbeatAt) - now, ko)})` : (ko ? "곧 예약됩니다" : "Being scheduled")}</p>
    </Section>
    {cache && <Section icon={<Timer size={14} />} title={ko ? "캐시 남은 시간" : "Prompt cache"}>
      <p className="agent-panel-value">{cacheLeft <= 0 ? (ko ? "만료됨" : "Expired") : cacheLeft < 60_000 ? (ko ? "1분 미만" : "Under 1 min") : (ko ? `${Math.ceil(cacheLeft / 60_000)}분 남음` : `${Math.ceil(cacheLeft / 60_000)} min left`)}<small>{cache.label}</small></p>
    </Section>}
    <div className="agent-panel-links">
      <button type="button" onClick={() => onOpen("settings")}><Settings size={15} />{ko ? "에이전트 설정" : "Agent settings"}<ChevronRight size={14} /></button>
      <button type="button" onClick={() => onOpen("runs")}><History size={15} />{ko ? "서브에이전트 기록" : "Subagent history"}<ChevronRight size={14} /></button>
      <button type="button" onClick={() => onOpen("context")}><Layers size={15} />{ko ? "컨텍스트 열어보기" : "View context"}<ChevronRight size={14} /></button>
    </div>
  </div>;
  // Docked beside the chat only on a nearly full-width desktop window; otherwise behind the gear button.
  if (docked) return <aside className="agent-panel desktop" aria-label={ko ? "에이전트 컨트롤 패널" : "Agent control panel"}>{body}</aside>;
  return <>
    <div className="agent-panel-mobile">
      <button type="button" className={`agent-gear ${menuOpen && !closing ? "open" : ""}`} aria-label={ko ? "에이전트 메뉴" : "Agent menu"} aria-expanded={menuOpen && !closing} onClick={() => menuOpen ? closeMenu() : setMenuOpen(true)}><Cog size={18} /></button>
      {menuOpen && <><button type="button" className="agent-menu-scrim" aria-label={ko ? "닫기" : "Close"} onClick={closeMenu} /><div className={`agent-panel dropdown ${closing ? "closing" : ""}`} onClick={event => { if ((event.target as HTMLElement).closest(".agent-panel-links button, .agent-panel-buttons button, .agent-panel-item")) closeMenu(); }}>{body}</div></>}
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
  const ref = useModalFocus(onClose);
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer agent-dialog-layer" role="dialog" aria-modal="true" aria-label={title}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-label={ko ? "닫기" : "Close"} />
    <section className={`harness-dialog agent-dialog ${wide ? "wide" : ""}`}>
      <header><div className="agent-dialog-title">{onBack && <button type="button" onClick={onBack} aria-label={ko ? "뒤로" : "Back"}><ChevronLeft size={18} /></button>}<div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div></div><button type="button" onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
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
  const load = useCallback(() => { api<{ items: AgentItem[] }>(`/api/agent/items?kind=${kind}`).then(body => setItems(body.items)).catch(caught => setError(caught.message)); }, [kind]);
  useEffect(() => { setItems(undefined); setEditing(undefined); load(); }, [load]);
  const save = async (body: Record<string, unknown>, method: "POST" | "PATCH") => {
    setError("");
    try { await api("/api/agent/items", { method, body: JSON.stringify(body) }); load(); onChanged(); return true; }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); return false; }
  };
  const remove = async (id: string) => { await api("/api/agent/items", { method: "DELETE", body: JSON.stringify({ id }) }).catch(() => undefined); load(); onChanged(); };
  const labels: Record<ItemKind, string> = { memory: ko ? "기억" : "Memories", event: ko ? "일정" : "Events", todo: ko ? "할 일" : "To-dos" };
  return <Dialog ko={ko} title={ko ? "워크보드" : "Workboard"} subtitle={ko ? "에이전트가 쓰는 기억·일정·할 일입니다. 직접 고치면 에이전트도 그대로 봅니다." : "What the agent remembers and tracks. Your changes are what it sees next."} onClose={onClose} wide>
    <nav className="agent-tabs">{(["memory", "event", "todo"] as ItemKind[]).map(item => <button key={item} type="button" className={kind === item ? "active" : ""} onClick={() => setKind(item)}>{labels[item]}</button>)}</nav>
    <form className="agent-item-form" onSubmit={async event => { event.preventDefault(); if (await save({ kind, title: draft.title, body: draft.body || undefined, startsAt: fromLocal(draft.startsAt) ?? undefined, endsAt: fromLocal(draft.endsAt) ?? undefined }, "POST")) setDraft({ title: "", body: "", startsAt: "", endsAt: "" }); }}>
      <input value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder={kind === "memory" ? (ko ? "기억할 내용" : "Something to remember") : kind === "event" ? (ko ? "일정 제목" : "Event title") : (ko ? "할 일" : "To-do")} maxLength={300} />
      {kind === "event" && <span className="agent-item-times"><input type="datetime-local" value={draft.startsAt} onChange={event => setDraft({ ...draft, startsAt: event.target.value })} aria-label={ko ? "시작" : "Starts"} /><input type="datetime-local" value={draft.endsAt} onChange={event => setDraft({ ...draft, endsAt: event.target.value })} aria-label={ko ? "끝" : "Ends"} /></span>}
      <button type="submit" className="subtle-action" disabled={!draft.title.trim() || (kind === "event" && !draft.startsAt)}><Plus size={14} />{ko ? "추가" : "Add"}</button>
    </form>
    {error && <p className="settings-notice">{error}</p>}
    {!items ? <p className="agent-panel-empty"><LoaderCircle size={14} className="spin" /></p> : !items.length ? <p className="agent-panel-empty">{ko ? "비어 있습니다." : "Nothing here yet."}</p> : <ul className="agent-item-list">{items.map(item => editing === item.id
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
  const toolOn = (id: string) => value.toolState?.providers?.[id]?.enabled === true;
  const setToolOn = (id: string, enabled: boolean) => setValue(current => ({ ...current, toolState: { version: 2, ...(current.toolState || {}), providers: { ...(current.toolState?.providers || {}), [id]: { ...(current.toolState?.providers?.[id] || {}), enabled } } } as ToolState }));
  // Recommended, so on until switched off (the server reads an unset switch the same way).
  const uiOn = value.toolState?.providers?.[AGENT_UI_SKILL]?.enabled !== false;
  const hasComputer = mcp.some(item => item.kind === "vm");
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
  return <Dialog ko={ko} title={ko ? "에이전트 설정" : "Agent settings"} onClose={onClose} wide footer={<>{error && <p className="settings-notice">{error}</p>}<button type="button" className="secondary-button" onClick={onClose}>{ko ? "취소" : "Cancel"}</button><button type="button" className="save-button" disabled={busy} onClick={() => void save()}>{busy ? (ko ? "저장 중…" : "Saving…") : (ko ? "저장" : "Save")}</button></>}>
    <div className="model-visibility-row"><div><strong>{ko ? "자동 실행" : "Automatic runs"}</strong><small>{ko ? "주기 점검과 예약된 작업을 실행합니다. 끄면 채팅으로 요청할 때만 움직입니다." : "Runs the periodic check and scheduled work. When off, the agent acts only when you message it."}</small></div><button type="button" role="switch" aria-checked={value.enabled} aria-label={ko ? "자동 실행" : "Automatic runs"} className={`toggle ${value.enabled ? "on" : ""}`} onClick={() => setValue({ ...value, enabled: !value.enabled })}><i /></button></div>
    <label className="field"><span>{ko ? "주기 점검 간격 (분)" : "Periodic check interval (minutes)"}</span><input type="number" min={state.access.minIntervalMinutes} max={10080} value={value.heartbeatMinutes} onChange={event => setValue({ ...value, heartbeatMinutes: Math.max(1, Math.round(Number(event.target.value) || 0)) })} /><small>{ko ? `플랜이 허용하는 최소 간격은 ${state.access.minIntervalMinutes}분입니다. 더 짧게 정하면 최소 간격으로 실행합니다.` : `Your plan allows at least ${state.access.minIntervalMinutes} minutes; shorter values run at that minimum.`}</small></label>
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
      <label className="field"><span>{ko ? "압축 기준 (컨텍스트의 %)" : "Compact at (% of context)"}</span><input type="number" min={10} max={95} value={value.compactPercent} onChange={event => setValue({ ...value, compactPercent: Math.min(95, Math.max(10, Math.round(Number(event.target.value) || 50))) })} /><small>{ko ? "메인 채팅과 모든 서브에이전트가 이 비율을 넘으면 압축합니다. 하네스 설정과 별개입니다." : "The main chat and every subagent compact past this share; separate from harness settings."}</small></label>
    </div>
    <label className="field"><span>{ko ? "도구 실행 제한 시간 (분)" : "Tool time limit (minutes)"}</span><input type="number" min={0} max={1440} value={value.toolTimeoutMinutes ?? 10} onChange={event => setValue({ ...value, toolTimeoutMinutes: Math.min(1440, Math.max(0, Math.round(Number(event.target.value) || 0))) })} /><small>{ko ? "에이전트의 도구 호출이 이 시간을 넘기면 취소하고, 모델은 결과 없이 이어서 작업합니다. 승인을 기다리는 시간은 넣지 않습니다. 0은 제한 없음입니다. 실행 중인 도구는 언제든 '도구 취소'로 직접 멈출 수 있습니다." : "An agent tool call running longer than this is cancelled and the model carries on without its result. Time waiting for approval does not count. 0 means no limit. You can also cancel a running tool any time."}</small></label>
    <div className="field"><span>{ko ? "이 기기 푸시 알림" : "Push notifications on this device"}</span><div className="agent-push-row"><button type="button" className="subtle-action" disabled={pushState === "unsupported" || pushState === "working"} onClick={() => void togglePush()}>{pushState === "working" ? <LoaderCircle size={14} className="spin" /> : pushState === "on" ? <BellOff size={14} /> : <Bell size={14} />}{pushState === "on" ? (ko ? "이 기기 알림 끄기" : "Turn off on this device") : (ko ? "이 기기에서 알림 받기" : "Notify this device")}</button>{pushDevices > 0 && <><button type="button" className="subtle-action" onClick={() => void testPush()}>{ko ? "테스트 알림 보내기" : "Send a test"}</button><button type="button" className="subtle-action" onClick={() => void testPush(true)}>{ko ? "긴급 알림 테스트" : "Test an urgent one"}</button></>}<small>{ko ? `등록된 기기 ${pushDevices}대 · 에이전트 화면을 보고 있지 않을 때만 보내고, 한 기기에서 확인하면 다른 기기 알림도 지웁니다.` : `${pushDevices} device(s) · sent only while you are not viewing the agent; seeing one clears the others.`}</small></div>{pushNotice && <p className={`agent-push-notice ${pushNotice.error ? "error" : ""}`} role="status">{pushNotice.text}</p>}</div>
    <div className="model-visibility-row"><div><strong>{ko ? "생성형 UI (A2UI Express)" : "Generative UI (A2UI Express)"} <em className="agent-recommended">{ko ? "권장" : "Recommended"}</em></strong><small>{ko ? "에이전트 채팅에서 카드·폼·목록 같은 UI를 그려 보여줍니다. 버튼을 누르면 그 결과가 다음 메시지로 에이전트에게 전달됩니다. 서브에이전트와 예약 작업에서는 쓰지 않습니다." : "The agent chat can show cards, forms and lists; pressing a button sends the result to the agent as your next message. Subagents and scheduled work never use it."}</small></div><button type="button" role="switch" aria-checked={uiOn} aria-label={ko ? "생성형 UI (A2UI Express)" : "Generative UI (A2UI Express)"} className={`toggle ${uiOn ? "on" : ""}`} onClick={() => setToolOn(AGENT_UI_SKILL, !uiOn)}><i /></button></div>
    <div className="field agent-rules"><span>{ko ? "도구" : "Tools"}</span><small>{ko ? "스위치는 에이전트(메인 채팅과 서브에이전트)가 쓸 수 있는 도구입니다. 일반 채팅의 도구 메뉴와는 따로 저장됩니다. 읽기·쓰기는 사람이 없을 때(서브에이전트, 예약 작업, 에이전트가 스스로 시작한 응답) 승인 없이 쓸 수 있는 범위입니다. '물어보기'인 호출을 만나면 그 작업은 멈추고 알림을 보냅니다. MCP 도구는 서버가 읽기 전용이라고 밝힌 것만 읽기로 봅니다. 코드 실행은 가상 컴퓨터 MCP가 생기기 전까지 쓸 수 없습니다." : "Switches: the tools the agent (its main chat and subagents) may use, saved apart from the chat's tool menu. Read and Write: what it may do without asking when you are not there (subagents, scheduled work, replies it starts itself). A call set to Ask pauses that work and notifies you. MCP tools count as reads only when the server marks them read-only. Code execution stays off until a virtual computer MCP exists."}</small>
      {providers.map(provider => { const current = rule(provider.id); const exceptions = Object.entries(current.tools || {}); return <div key={provider.id} className="agent-rule-row">
        <div className="agent-rule-head"><strong>{(() => { const Icon = RULE_ICONS[provider.icon] || Wrench; return <Icon size={15} />; })()}{provider.name}</strong>
          <button type="button" role="switch" aria-checked={toolOn(provider.id)} aria-label={ko ? `${provider.name} 사용` : `Use ${provider.name}`} className={`toggle small ${toolOn(provider.id) ? "on" : ""}`} onClick={() => setToolOn(provider.id, !toolOn(provider.id))}><i /></button></div>
        {provider.id === "browser" && hasComputer && <small className="agent-rule-note">{ko ? "가상 컴퓨터가 등록되어 있으면 브라우저 도구는 가상 컴퓨터 도구로 제공됩니다. 가상 컴퓨터를 켜 주세요." : "With a virtual computer registered, the browser tools come with it: switch the virtual computer on."}</small>}
        <span className="agent-rule-controls">{decisionSelect(current.read, "allow", read => setRule(provider.id, { read }), ko ? "읽기" : "Read")}{decisionSelect(current.write, "ask", write => setRule(provider.id, { write }), ko ? "쓰기" : "Write")}</span>
        {exceptions.length > 0 && <ul className="agent-rule-exceptions">{exceptions.map(([name, decision]) => <li key={name}><code>{name}</code>{decisionSelect(decision, "ask", next => setRule(provider.id, { tools: { ...current.tools, [name]: next } }), "")}<button type="button" className="agent-panel-icon" aria-label={ko ? "예외 삭제" : "Remove exception"} onClick={() => { const tools = { ...current.tools }; delete tools[name]; setRule(provider.id, { tools }); }}><X size={12} /></button></li>)}</ul>}
        <ExceptionAdder ko={ko} onAdd={name => setRule(provider.id, { tools: { ...current.tools, [name]: "allow" } })} />
      </div>; })}
    </div>
  </Dialog>;
}

const INTERVAL_UNITS = [1440, 60, 1] as const;
const unitLabel = (unit: number, ko: boolean) => unit === 1440 ? (ko ? "일" : "days") : unit === 60 ? (ko ? "시간" : "hours") : (ko ? "분" : "minutes");

/**
 * One scheduled reminder or recurring task, as the subagent that runs it will see it: name, instructions, timing,
 * and (under Advanced) the model, reasoning preset and tools its runs use instead of the agent settings.
 */
export function ScheduleDialog({ ko, schedule, state, models, onClose, onChanged }: { ko: boolean; schedule: AgentScheduleView; state: AgentState; models: ModelConfig[]; onClose: () => void; onChanged: () => void }) {
  const mcp = useMcpConnections();
  const providers = useMemo(() => agentToolProviders(mcp, ko), [mcp, ko]);
  const settings = state.settings;
  const initialUnit = INTERVAL_UNITS.find(unit => (schedule.intervalMinutes || 60) % unit === 0) ?? 1;
  const [title, setTitle] = useState(schedule.title);
  const [instructions, setInstructions] = useState(schedule.instructions);
  const [recurring, setRecurring] = useState(schedule.kind === "recurring");
  const [unit, setUnit] = useState<number>(initialUnit);
  const [every, setEvery] = useState(Math.max(1, Math.round((schedule.intervalMinutes || Math.max(60, state.access.minIntervalMinutes)) / initialUnit)));
  const [at, setAt] = useState(isoLocal(schedule.nextRunAt));
  const [advanced, setAdvanced] = useState(Boolean(schedule.modelId || schedule.reasoningPresetId || schedule.tools));
  const [modelId, setModelId] = useState(schedule.modelId || "");
  const [presetId, setPresetId] = useState(schedule.reasoningPresetId || "");
  // undefined: follow the agent settings' tool switches.
  const [tools, setTools] = useState<string[] | undefined>(schedule.tools);
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const usable = models.filter(model => model.visible !== false && !model.imageGeneration);
  const inheritedModelId = settings?.subagentModelId || settings?.modelId;
  const effectiveModel = usable.find(model => model.id === (modelId || inheritedModelId));
  const presets = effectiveModel?.reasoningPresets || [];
  const agentToolOn = (id: string) => settings?.toolState?.providers?.[id]?.enabled === true;
  const shownTools = tools ?? providers.filter(provider => agentToolOn(provider.id)).map(provider => provider.id);
  const toggleTool = (id: string) => setTools(shownTools.includes(id) ? shownTools.filter(item => item !== id) : [...shownTools, id]);
  const minutes = every * unit;
  const tooShort = recurring && minutes < state.access.minIntervalMinutes;
  const submit = async (patch: Record<string, unknown>) => {
    setBusy(true); setError("");
    try { await api("/api/agent/schedules", { method: "PATCH", body: JSON.stringify({ id: schedule.id, ...patch }) }); onChanged(); onClose(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setBusy(false); }
  };
  const save = () => submit({
    title, instructions, kind: recurring ? "recurring" : "once", ...(recurring ? { everyMinutes: minutes } : {}), ...(at ? { at: fromLocal(at) } : {}),
    modelId: modelId || null, reasoningPresetId: presetId && presets.some(preset => preset.id === presetId) ? presetId : null, tools: tools ?? null,
  });
  const remove = async () => { setBusy(true); await api("/api/agent/schedules", { method: "DELETE", body: JSON.stringify({ id: schedule.id }) }).catch(() => undefined); onChanged(); onClose(); };
  const modelName = (id?: string) => usable.find(model => model.id === id)?.name;
  return <Dialog ko={ko} title={ko ? "작업 편집" : "Edit task"} subtitle={schedule.lastRunAt ? `${ko ? "마지막 실행" : "Last run"} ${when(schedule.lastRunAt, ko)}` : undefined} onClose={onClose} wide footer={<>
    {error && <p className="settings-notice">{error}</p>}
    <span className="agent-prompt-actions spread">
      <button type="button" className="danger-button" disabled={busy} onClick={() => void remove()}><Trash2 size={13} />{ko ? "삭제" : "Delete"}</button>
      <button type="button" className="secondary-button" disabled={busy} onClick={() => void submit({ enabled: !schedule.enabled })}>{schedule.enabled ? (ko ? "일시 중지" : "Pause") : (ko ? "다시 시작" : "Resume")}</button>
      <button type="button" className="save-button" disabled={busy || !title.trim() || !instructions.trim() || tooShort || (!recurring && !at)} onClick={() => void save()}>{busy ? (ko ? "저장 중…" : "Saving…") : (ko ? "저장" : "Save")}</button>
    </span>
  </>}>
    <div className="agent-schedule-editor">
      <input className="agent-schedule-title" value={title} onChange={event => setTitle(event.target.value)} maxLength={200} aria-label={ko ? "작업 이름" : "Task name"} placeholder={ko ? "작업 이름" : "Task name"} />
      <textarea className="agent-schedule-instructions" value={instructions} onChange={event => setInstructions(event.target.value)} maxLength={20_000} aria-label={ko ? "서브에이전트 지침" : "Subagent instructions"} placeholder={ko ? "서브에이전트가 실행할 때 받는 지침" : "What the subagent is told when it runs"} />
      <div className="agent-schedule-group">
        <div className="agent-schedule-row"><span>{ko ? "작업 반복" : "Repeat"}</span><button type="button" role="switch" aria-checked={recurring} aria-label={ko ? "작업 반복" : "Repeat"} className={`toggle small ${recurring ? "on" : ""}`} onClick={() => setRecurring(!recurring)}><i /></button></div>
        {recurring && <div className="agent-schedule-row"><span>{ko ? "간격" : "Every"}</span><span className="agent-schedule-interval"><input type="number" min={1} value={every} onChange={event => setEvery(Math.max(1, Math.round(Number(event.target.value) || 1)))} aria-label={ko ? "간격" : "Interval"} /><SelectMenu compact label={ko ? "단위" : "Unit"} value={String(unit)} onChange={next => setUnit(Number(next))} options={INTERVAL_UNITS.map(item => ({ value: String(item), label: unitLabel(item, ko) }))} /></span></div>}
        <div className="agent-schedule-row"><span>{recurring ? (ko ? "다음 실행" : "Next run") : (ko ? "실행 시각" : "Runs at")}</span><input type="datetime-local" value={at} onChange={event => setAt(event.target.value)} aria-label={recurring ? (ko ? "다음 실행" : "Next run") : (ko ? "실행 시각" : "Runs at")} /></div>
      </div>
      {tooShort && <small className="agent-prompt-warning">{ko ? `플랜이 허용하는 최소 간격은 ${state.access.minIntervalMinutes}분입니다.` : `Your plan allows at least ${state.access.minIntervalMinutes} minutes.`}</small>}
      <button type="button" className="agent-schedule-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{ko ? "고급" : "Advanced"}<ChevronRight size={14} className={advanced ? "open" : ""} /></button>
      {advanced && <>
        <div className="agent-schedule-group">
          <div className="agent-schedule-row"><span>{ko ? "시간대" : "Time zone"}</span><em>{settings?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone}</em></div>
          <div className="agent-schedule-row"><span>{ko ? "실행 위치" : "Runs in"}</span><em>{recurring ? (ko ? "캐시가 살아 있으면 같은 채팅을 이어서 사용" : "The same chat while its cache lasts") : (ko ? "새 서브에이전트 채팅" : "A new subagent chat")}</em></div>
          <div className="agent-schedule-row"><span>{ko ? "모델" : "Model"}</span><SelectMenu compact label={ko ? "모델" : "Model"} value={modelId} onChange={next => { setModelId(next); setPresetId(""); }} options={[{ value: "", label: `${ko ? "기본 모델" : "Default model"}${modelName(inheritedModelId) ? ` (${modelName(inheritedModelId)})` : ""}` }, ...usable.map(model => ({ value: model.id, label: model.name }))]} /></div>
          <div className="agent-schedule-row"><span>{ko ? "추론 수준" : "Reasoning"}</span><SelectMenu compact label={ko ? "추론 수준" : "Reasoning"} disabled={!presets.length} value={presets.some(preset => preset.id === presetId) ? presetId : ""} onChange={setPresetId} options={[{ value: "", label: ko ? "모델 기본값" : "Model default" }, ...presets.map(preset => ({ value: preset.id, label: preset.name }))]} /></div>
        </div>
        <div className="agent-schedule-tools-head"><span>{ko ? "사용할 수 있는 도구" : "Tools"}</span>{tools ? <button type="button" className="subtle-action" onClick={() => setTools(undefined)}>{ko ? "에이전트 설정 따르기" : "Use agent settings"}</button> : <small>{ko ? "에이전트 설정을 따르는 중" : "Following agent settings"}</small>}</div>
        <div className="agent-tool-grid" role="group" aria-label={ko ? "사용할 수 있는 도구" : "Tools"}>
          {providers.map(provider => { const on = shownTools.includes(provider.id); const Icon = RULE_ICONS[provider.icon] || Wrench; return <button key={provider.id} type="button" aria-pressed={on} className={on ? "on" : ""} onClick={() => toggleTool(provider.id)}><Icon size={16} /><span>{provider.name}</span></button>; })}
        </div>
        <small className="agent-prompt-note">{ko ? "알림·워크보드·예약 같은 에이전트 기본 도구는 항상 켜져 있습니다. 승인 규칙(읽기·쓰기)은 에이전트 설정을 그대로 따릅니다." : "The agent's own tools (notifications, workboard, wakeups) are always on. Approval rules (read and write) follow the agent settings."}</small>
      </>}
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

/** Subagent history: running, waiting and finished runs, and each run's transcript with any approval it waits for. */
export function AgentRunsDialog({ ko, initialRunId, onClose, onChanged }: { ko: boolean; initialRunId?: string; onClose: () => void; onChanged: () => void }) {
  const [filter, setFilter] = useState<"all" | "active" | "finished">("all");
  const [page, setPage] = useState(1);
  const [list, setList] = useState<{ runs: AgentRunView[]; pageCount: number; total: number }>();
  const [selected, setSelected] = useState(initialRunId);
  useEffect(() => {
    let stop = false;
    const load = () => api<{ runs: AgentRunView[]; pageCount: number; total: number }>(`/api/agent/runs?page=${page}${filter === "all" ? "" : `&status=${filter}`}`).then(body => { if (!stop) setList(body); }).catch(() => undefined);
    void load(); const timer = window.setInterval(load, 4000);
    return () => { stop = true; window.clearInterval(timer); };
  }, [filter, page]);
  if (selected) return <RunDetail ko={ko} runId={selected} onBack={() => setSelected(undefined)} onClose={onClose} onChanged={onChanged} />;
  return <Dialog ko={ko} title={ko ? "서브에이전트 기록" : "Subagent history"} subtitle={list ? (ko ? `총 ${list.total}개` : `${list.total} total`) : undefined} onClose={onClose} wide footer={list && list.pageCount > 1 ? <nav className="audit-pager"><button disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button><span>{page} / {list.pageCount}</span><button disabled={page >= list.pageCount} onClick={() => setPage(page + 1)}><ChevronRight size={16} /></button></nav> : undefined}>
    <nav className="agent-tabs">{(["all", "active", "finished"] as const).map(item => <button key={item} type="button" className={filter === item ? "active" : ""} onClick={() => { setFilter(item); setPage(1); }}>{item === "all" ? (ko ? "전체" : "All") : item === "active" ? (ko ? "진행 중" : "In progress") : (ko ? "끝남" : "Finished")}</button>)}</nav>
    {!list ? <p className="agent-panel-empty"><LoaderCircle size={14} className="spin" /></p> : !list.runs.length ? <p className="agent-panel-empty">{ko ? "기록이 없습니다." : "No runs yet."}</p> : <ul className="agent-run-list">{list.runs.map(run => <li key={run.id}><button type="button" onClick={() => setSelected(run.id)}><span><strong>{run.title}</strong><small>{runKind(run.kind, ko)} · {when(run.createdAt, ko)}</small></span><em className={`agent-run-status ${run.status}`}>{runStatus(run.status, ko)}</em><ChevronRight size={15} /></button></li>)}</ul>}
  </Dialog>;
}

type ToolEventView = { id: string; name: string; status: string; arguments?: Record<string, unknown>; result?: unknown };

function RunDetail({ ko, runId, onBack, onClose, onChanged }: { ko: boolean; runId: string; onBack: () => void; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ run: AgentRunView; conversation: { id: string; branches: Array<{ messages: StoredMessage[] }> } | null }>();
  const [error, setError] = useState("");
  useEffect(() => {
    let stop = false;
    const load = () => api<typeof data>(`/api/agent/runs/${runId}`).then(body => { if (!stop) setData(body); }).catch(caught => setError(caught.message));
    void load(); const timer = window.setInterval(load, 3000);
    return () => { stop = true; window.clearInterval(timer); };
  }, [runId]);
  const live = data?.run && ["queued", "running", "waiting"].includes(data.run.status);
  const [streamed, setStreamed] = useState<StoredMessage>();
  useEffect(() => {
    // A running run's reply streams from its chat job; finished runs read the saved transcript.
    if (!live || !data?.run.conversationId) { setStreamed(undefined); return; }
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(`/api/chat/${data.run.conversationId}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok || !response.body) return;
        const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
        for (;;) { const { value, done } = await reader.read(); if (done) break; buffer += decoder.decode(value, { stream: true }); const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || ""; for (const record of records) { const line = record.split(/\r?\n/).find(item => item.startsWith("data:")); if (!line) continue; try { setStreamed(JSON.parse(line.slice(5)).message); } catch { /* partial */ } } }
      } catch { /* closed */ }
    })();
    return () => controller.abort();
  }, [live, data?.run.conversationId]);
  const decide = async (eventId: string, decision: "approve" | "reject") => {
    if (!data?.run.conversationId) return;
    await fetch(`/api/chat/${data.run.conversationId}/input`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ toolCallId: eventId, value: { decision } }) }).catch(() => undefined);
    onChanged();
  };
  const cancel = async () => { await api("/api/agent/runs", { method: "POST", body: JSON.stringify({ action: "cancel", id: runId }) }).catch(() => undefined); onChanged(); };
  const cancelTool = async (toolCallId: string) => { if (data?.run.conversationId) await api(`/api/chat/${data.run.conversationId}/tool-cancel`, { method: "POST", body: JSON.stringify({ toolCallId }) }).catch(() => undefined); };
  const saved = data?.conversation?.branches[0]?.messages || [];
  const messages = streamed ? [...saved.filter(message => message.id !== streamed.id), streamed] : saved;
  return <Dialog ko={ko} title={data?.run.title || (ko ? "서브에이전트" : "Subagent")} subtitle={data ? `${runKind(data.run.kind, ko)} · ${runStatus(data.run.status, ko)} · ${when(data.run.createdAt, ko)}` : undefined} onClose={onClose} onBack={onBack} wide footer={live ? <button type="button" className="danger-button" onClick={() => void cancel()}><Square size={13} />{ko ? "중지" : "Stop"}</button> : undefined}>
    {error && <p className="settings-notice">{error}</p>}
    {!data ? <p className="agent-panel-empty"><LoaderCircle size={14} className="spin" /></p> : <div className="agent-transcript">
      {data.run.error && <p className="agent-transcript-error">{data.run.error}</p>}
      {messages.map(message => <article key={message.id} className={`agent-transcript-message ${message.role}`}>
        <header>{message.role === "user" ? (ko ? "지시" : "Instructions") : (ko ? "서브에이전트" : "Subagent")}</header>
        {(message.toolEvents as ToolEventView[] | undefined)?.map(event => <div key={event.id} className={`agent-tool-event ${event.status}`}>
          <span><code>{event.name}</code><em>{event.status}</em>{event.status === "calling" && <button type="button" className="tool-cancel" onClick={() => void cancelTool(event.id)}><X size={12} />{ko ? "도구 취소" : "Cancel tool"}</button>}</span>
          {event.status === "waiting" && <span className="agent-tool-approval"><small>{ko ? "이 도구를 써도 될까요?" : "May the subagent use this tool?"}</small><button type="button" className="secondary-button" onClick={() => void decide(event.id, "reject")}>{ko ? "거절" : "Reject"}</button><button type="button" className="save-button" onClick={() => void decide(event.id, "approve")}>{ko ? "승인" : "Approve"}</button></span>}
        </div>)}
        {message.content && <div className="agent-transcript-text">{message.content}</div>}
      </article>)}
    </div>}
  </Dialog>;
}

// ------------------------------------------------------------------ push subscription helpers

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
