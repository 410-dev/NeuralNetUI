"use client";

import { createContext, memo, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowUp, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleSlash, Circle, LoaderCircle, MessageCircle, MessagesSquare, Repeat, Square, Timer, Undo2, Wrench, X } from "lucide-react";
import { choicePrefix, questionOf, readChoice, readThreadNotice, suggestionOf } from "@/lib/agent/choice";
import { readApiResponse } from "@/lib/client-response";
import type { StoredMessage, ToolEvent } from "@/lib/types";
import type { AgentScheduleView } from "./agent-panel";
import { Collapse, motionClass, useSlidingThumb, type Motion } from "./motion";
import { ErrorBoundary } from "./error-boundary";
import { markdownMedia } from "./markdown-media";
import { ProviderFailureCard } from "./provider-failure-card";
import { timingWords } from "./scheduled-tasks";
import { ToolApprovalCard } from "./tool-approval";

/** A run on the task board, as GET /api/agent lists it. */
export type AgentTaskView = {
  id: string; kind: "task" | "heartbeat" | "schedule"; title: string; report: "always" | "if_needed";
  status: "queued" | "running" | "waiting" | "needs_input" | "completed" | "failed" | "cancelled";
  result?: string; error?: string; conversationId?: string; createdAt: string; startedAt?: string; finishedAt?: string; updatedAt?: string;
  summary?: string; steps?: Array<{ title: string; at: string }>; question?: { text: string; options?: string[] }; acknowledgedAt?: string;
  instructions?: string; modelName?: string;
};

/** Where a task stands for the person: what the board shows and sorts by. */
export type TaskPhase = "working" | "approval" | "input" | "review" | "failed" | "done" | "cancelled";

export function taskPhase(task: Pick<AgentTaskView, "status" | "acknowledgedAt">): TaskPhase {
  switch (task.status) {
    case "queued": case "running": return "working";
    case "waiting": return "approval";
    case "needs_input": return "input";
    case "completed": return task.acknowledgedAt ? "done" : "review";
    case "failed": return task.acknowledgedAt ? "done" : "failed";
    default: return "cancelled";
  }
}
/** Phases that wait on the person. */
export const ATTENTION: ReadonlySet<TaskPhase> = new Set(["approval", "input", "review", "failed"]);

export function phaseLabel(phase: TaskPhase, ko: boolean, status?: AgentTaskView["status"]) {
  if (phase === "working" && status === "queued") return ko ? "대기 중" : "Queued";
  return ({ working: ko ? "작업 중" : "Working", approval: ko ? "승인 필요" : "Needs approval", input: ko ? "입력 필요" : "Needs input", review: ko ? "검토 준비됨" : "Ready for review", failed: ko ? "실패" : "Failed", done: ko ? "완료" : "Done", cancelled: ko ? "취소됨" : "Cancelled" })[phase];
}

export function TaskStatusIcon({ phase, size = 18 }: { phase: TaskPhase; size?: number }) {
  const icon = phase === "working" ? <CircleDashed size={size} className="spin-slow" />
    : phase === "approval" || phase === "input" ? <CircleDot size={size} />
    : phase === "review" ? <Circle size={size} />
    : phase === "failed" ? <CircleAlert size={size} />
    : phase === "done" ? <CircleCheck size={size} /> : <CircleSlash size={size} />;
  return <span key={phase} className={`task-status-icon ${phase}`} aria-hidden="true">{icon}</span>;
}

/** The line under a task's title: its question, its current stage, or its outcome. */
export function taskSubtitle(task: AgentTaskView, ko: boolean) {
  const phase = taskPhase(task);
  if (phase === "input" && task.question) return task.question.text;
  if (phase === "approval") return ko ? "도구 사용 승인을 기다립니다" : "Waiting for a tool approval";
  if (phase === "working") return task.steps?.length ? task.steps[task.steps.length - 1].title : task.status === "queued" ? (ko ? "곧 시작합니다" : "Starting soon") : (ko ? "시작하는 중" : "Starting");
  if (task.status === "failed") return task.error || (ko ? "작업이 실패했습니다" : "The task failed");
  return task.summary || firstLine(task.result) || "";
}

const firstLine = (text?: string) => text?.replace(/[*_#>`]/g, "").split("\n").map(line => line.replace(/^\s*[-•]\s*/, "").trim()).find(Boolean);

export function relativeTime(value: string | undefined, now: number, ko: boolean) {
  if (!value) return "";
  const minutes = Math.round((now - Date.parse(value)) / 60_000);
  if (minutes < 1) return ko ? "방금" : "now";
  if (minutes < 60) return ko ? `${minutes}분` : `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return ko ? `${hours}시간` : `${hours} h`;
  return new Date(value).toLocaleDateString(ko ? "ko-KR" : "en-US", { month: "short", day: "numeric" });
}

function useNow(interval = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), interval); return () => window.clearInterval(timer); }, [interval]);
  return now;
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  return readApiResponse<T>(response);
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Sends the person's reply into a task's own session. */
export async function replyToTask(runId: string, content: string, contextPrefix?: string) {
  await api(`/api/agent/runs/${encodeURIComponent(runId)}`, { method: "POST", body: JSON.stringify({ content, ...(contextPrefix ? { contextPrefix } : {}) }) });
}
async function runAction(action: "acknowledge" | "reopen" | "cancel", id: string) {
  await api("/api/agent/runs", { method: "POST", body: JSON.stringify({ action, id }) });
}

// ------------------------------------------------------------------ shared pieces in the agent chat

type ThreadValue = {
  ko: boolean;
  tasks: Map<string, AgentTaskView>;
  /** Cards already answered in this chat (card id → the answer's label). */
  answers: Map<string, string>;
  /** The latest main-chat notice of each task, so only that one offers the task's open question. */
  latestNotice: Map<string, string>;
  busy: boolean;
  openTask(runId: string): void;
  /** False when the answer did not get through, so that the card can be pressed again. */
  choose(cardId: string, label: string): Promise<boolean>;
  changed(): void;
};
const ThreadContext = createContext<ThreadValue | null>(null);
export const AgentThreadProvider = ThreadContext.Provider;
export const useAgentThread = () => useContext(ThreadContext);

/** Answers and latest notices read from the chat's messages, for the provider. */
export function threadIndex(messages: StoredMessage[]) {
  const answers = new Map<string, string>(), latestNotice = new Map<string, string>();
  for (const message of messages) {
    const choice = message.role === "user" ? readChoice(message.contextPrefix) : undefined;
    if (choice) answers.set(choice.cardId, choice.label);
    if (message.agentKind === "notice" && message.agentRunId) latestNotice.set(message.agentRunId, message.id);
  }
  return { answers, latestNotice };
}

/** The header that ties a main-chat message to its task's thread: a speech icon, the title and the live state. */
export function ThreadChip({ runId, title, fallbackState }: { runId?: string; title: string; fallbackState?: string }) {
  const thread = useAgentThread();
  const ko = thread?.ko ?? true;
  const task = runId ? thread?.tasks.get(runId) : undefined;
  const phase = task ? taskPhase(task) : undefined;
  const state = phase ? phaseLabel(phase, ko, task!.status) : fallbackState;
  return <button type="button" className={`thread-chip ${phase ?? ""}`} disabled={!runId || !thread} onClick={() => runId && thread?.openTask(runId)} title={ko ? "작업 스레드 열기" : "Open the task's thread"}>
    <span className="thread-chip-curve" aria-hidden="true" />
    <MessageCircle size={15} />
    <span className="thread-chip-title">{task?.title || title}</span>
    {state && <span className="thread-chip-state"> · {state}</span>}
    {phase && ATTENTION.has(phase) && <i className="thread-chip-dot" aria-hidden="true" />}
  </button>;
}

/**
 * A suggestion card: a question, an optional reason and up to four answers. Once answered it shows the answer; a
 * card that can no longer be answered shows its options disabled. `onChoose` may resolve false when the answer did
 * not get through: the options come back.
 */
export function ChoiceCard({ ko, title, body, options, answered, disabled, onChoose, compact = false }: { ko: boolean; title: string; body?: string; options: string[]; answered?: string; disabled?: boolean; onChoose?: (label: string) => void | Promise<boolean>; compact?: boolean }) {
  const [sent, setSent] = useState<string>();
  const [hidden, setHidden] = useState(false);
  const chosen = answered ?? sent;
  const choose = async (option: string) => { setSent(option); if (await onChoose?.(option) === false) setSent(undefined); };
  const dismissed = hidden && !chosen;
  return <>
    <Collapse open={!dismissed} className="choice-card-collapse"><section className={`choice-card ${compact ? "compact" : ""} ${chosen ? "answered" : ""}`} aria-label={title}>
      <header><strong>{title}</strong>{!chosen && onChoose && <button type="button" className="choice-card-close" aria-label={ko ? "닫기" : "Dismiss"} onClick={() => setHidden(true)}><X size={16} /></button>}</header>
      {body && <p>{body}</p>}
      {chosen
        ? <div key="answer" className="choice-card-answer"><Check size={14} />{chosen}</div>
        : <div key="options" className={`choice-card-options count-${Math.min(options.length, 4)}`}>{options.map((option, index) => <button key={option} type="button" className={index === 0 ? "primary" : ""} disabled={disabled || !onChoose} onClick={() => void choose(option)}>{option}</button>)}</div>}
    </section></Collapse>
    {dismissed && <button type="button" className="choice-card-restore" onClick={() => setHidden(false)}>{ko ? "제안 다시 보기" : "Show suggestion"}</button>}
  </>;
}

/** suggest_action in the main chat. */
export function SuggestionEventCard({ event }: { event: ToolEvent }) {
  const thread = useAgentThread();
  const card = suggestionOf(event.arguments);
  if (!card) return null;
  if (event.status === "calling") return <div className="choice-card pending"><LoaderCircle size={15} className="spin" /></div>;
  const ko = thread?.ko ?? true;
  return <ChoiceCard ko={ko} {...card} answered={thread?.answers.get(event.id)} disabled={thread?.busy} onChoose={thread ? label => thread.choose(event.id, label) : undefined} />;
}

/** A main-chat notice from a task: the thread header, the body as a bubble, and the task's open question when it is still open. */
export function TaskNotice({ message, children }: { message: StoredMessage; children: (body: string) => ReactNode }) {
  const thread = useAgentThread();
  const parsed = readThreadNotice(message.content);
  const runId = message.agentRunId;
  const task = runId ? thread?.tasks.get(runId) : undefined;
  const ko = thread?.ko ?? true;
  const open = task?.status === "needs_input" && task.question && thread?.latestNotice.get(runId!) === message.id;
  const [error, setError] = useState("");
  return <>
    <ThreadChip runId={runId} title={parsed?.title || ""} fallbackState={parsed?.state} />
    {children(parsed ? parsed.body : message.content)}
    {open && task.question!.options?.length ? <ChoiceCard ko={ko} title={task.question!.text} options={task.question!.options} answered={thread?.answers.get(task.id)} onChoose={async label => {
      setError("");
      try { await replyToTask(task.id, label, choicePrefix(task.id, label)); thread?.changed(); return true; } catch (caught) { setError(messageOf(caught)); return false; }
    }} /> : null}
    {error && <p className="task-inline-error">{error}</p>}
  </>;
}

// ------------------------------------------------------------------ the board

type BoardTab = "all" | "attention" | "scheduled";

/**
 * The agent's tasks: a list on the left (everything, what needs the person, scheduled work) and the selected task's
 * thread on the right; on a phone the list and the thread take the screen in turn.
 */
export function AgentTasksView({ ko, tasks, schedules, selectedId, onSelect, onOpenChat, onOpenSchedule, onChanged, wide }: {
  ko: boolean; tasks: AgentTaskView[]; schedules: AgentScheduleView[]; selectedId?: string; wide: boolean;
  onSelect: (id: string | undefined) => void; onOpenChat: (runId: string) => void; onOpenSchedule: (id: string) => void; onChanged: () => void;
}) {
  const [tab, setTab] = useState<BoardTab>("all");
  const [tabMotion, setTabMotion] = useState<Motion>("none");
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ done: true });
  // How the last change of view moved, so the view that comes in slides from the right side.
  const [motion, setMotion] = useState<Motion>("none");
  const select = (id: string | undefined, how: Motion) => { setMotion(how); onSelect(id); };
  const tabsRef = useSlidingThumb<HTMLElement>();
  const TABS: BoardTab[] = ["all", "attention", "scheduled"];
  const changeTab = (next: BoardTab) => { if (next === tab) return; setTabMotion(TABS.indexOf(next) > TABS.indexOf(tab) ? "next" : "prev"); setTab(next); };
  const now = useNow();
  const attention = tasks.filter(task => ATTENTION.has(taskPhase(task)));
  const working = tasks.filter(task => taskPhase(task) === "working");
  const finished = tasks.filter(task => ["done", "cancelled"].includes(taskPhase(task)));
  // The order the detail's previous/next buttons walk: the list as shown.
  const order = tab === "attention" ? attention : tab === "all" ? [...attention, ...working, ...(collapsed.done ? [] : finished)] : [];
  const selected = selectedId ? tasks.find(task => task.id === selectedId) : undefined;
  useEffect(() => { if (wide && !selectedId && tab !== "scheduled" && order[0]) { setMotion("none"); onSelect(order[0].id); } }, [wide, selectedId, tab, order, onSelect]);
  const row = (task: AgentTaskView) => {
    const phase = taskPhase(task);
    return <li key={task.id}><button type="button" className={`task-row ${selected?.id === task.id ? "active" : ""}`} onClick={() => select(task.id, "forward")}>
      <TaskStatusIcon phase={phase} />
      <span className="task-row-text"><strong>{task.title}</strong><small><em className={`task-phase ${phase}`}>{phaseLabel(phase, ko, task.status)}</em>{taskSubtitle(task, ko) && <> · {taskSubtitle(task, ko)}</>}</small></span>
      <span className="task-row-meta">{ATTENTION.has(phase) && <i className="task-dot" aria-label={ko ? "확인 필요" : "Needs you"} />}<time>{relativeTime(task.updatedAt || task.createdAt, now, ko)}</time></span>
    </button></li>;
  };
  const group = (key: string, title: string, list: AgentTaskView[]) => list.length ? <section className="task-group" key={key}>
    <button type="button" className="task-group-head" aria-expanded={!collapsed[key]} onClick={() => setCollapsed(value => ({ ...value, [key]: !value[key] }))}>{title}<span>· {list.length}</span><ChevronDown size={14} className={collapsed[key] ? "" : "open"} /></button>
    <Collapse open={!collapsed[key]}><ul className="task-list">{list.map(row)}</ul></Collapse>
  </section> : null;
  const list = <div className="task-board-list">
    <nav className="task-tabs sliding-tabs" ref={tabsRef} aria-label={ko ? "작업 보기" : "Task views"}>
      {TABS.map(item => <button key={item} type="button" className={tab === item ? "active" : ""} onClick={() => changeTab(item)}>
        {item === "all" ? (ko ? "전체" : "All") : item === "attention" ? (ko ? "확인 필요" : "Needs you") : (ko ? "예약됨" : "Scheduled")}
        {item === "attention" && attention.length > 0 && <em>{attention.length}</em>}
      </button>)}
    </nav>
    <div className="task-board-scroll"><div key={tab} className={`task-tab-pane ${motionClass(tabMotion)}`}>
      {tab === "scheduled"
        ? schedules.length ? <ul className="task-list">{schedules.map(item => <li key={item.id}><button type="button" className={`task-row ${item.enabled ? "" : "off"}`} onClick={() => onOpenSchedule(item.id)}>
            <span className="task-status-icon scheduled" aria-hidden="true">{item.kind === "recurring" ? <Repeat size={17} /> : <Timer size={17} />}</span>
            <span className="task-row-text"><strong>{item.title}</strong><small>{item.kind === "recurring" ? timingWords(item, ko) : (ko ? "한 번" : "Once")}{item.enabled && item.nextRunAt ? ` · ${ko ? "다음" : "next"} ${new Date(item.nextRunAt).toLocaleString(ko ? "ko-KR" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}` : item.enabled ? "" : ` · ${ko ? "일시 중지" : "paused"}`}</small></span>
            <ChevronRight size={15} className="task-row-chevron" />
          </button></li>)}</ul> : <p className="task-empty">{ko ? "예약된 작업이 없습니다. 채팅에서 \"매일 아침 메일 확인해 줘\"처럼 부탁해 보세요." : "Nothing scheduled. Ask in the chat, e.g. \"check my mail every morning\"."}</p>
        : tab === "attention"
          ? attention.length ? <ul className="task-list">{attention.map(row)}</ul> : <p className="task-empty">{ko ? "확인할 작업이 없습니다." : "Nothing needs you right now."}</p>
          : tasks.length ? <>{group("attention", ko ? "확인 필요" : "Needs you", attention)}{group("working", ko ? "진행 중" : "In progress", working)}{group("done", ko ? "끝남" : "Finished", finished)}</>
            : <p className="task-empty">{ko ? "아직 작업이 없습니다. 채팅에서 일을 맡기면 여기에서 진행 상황을 볼 수 있어요." : "No tasks yet. Hand something over in the chat and follow it here."}</p>}
    </div></div>
  </div>;
  const index = selected ? order.findIndex(task => task.id === selected.id) : -1;
  const detail = selected ? <ErrorBoundary key={selected.id} ko={ko} label={ko ? "이 작업" : "This task"} resetKey={selected.updatedAt}><TaskDetail key={selected.id} motion={motion} ko={ko} task={selected} wide={wide} position={index >= 0 ? { index, total: order.length } : undefined}
    onBack={() => select(undefined, "back")} onStep={step => { const next = order[index + step]; if (next) select(next.id, step > 0 ? "next" : "prev"); }} onOpenChat={() => onOpenChat(selected.id)} onChanged={onChanged} /></ErrorBoundary> : null;
  // On a phone the list and a task take the screen in turn; going back slides the list in from the left.
  if (!wide) return <div className="task-board narrow">{detail ?? <div key="list" className={`task-board-list-shell ${motion === "back" ? "motion-back" : ""}`}>{list}</div>}</div>;
  return <div className="task-board wide">{list}<div className="task-board-detail">{detail ?? <div className="task-empty center"><MessagesSquare size={22} /><p>{ko ? "작업을 고르면 진행 상황과 대화가 여기에 표시됩니다." : "Pick a task to see its progress and thread."}</p></div>}</div></div>;
}

type RunDetailBody = { run: AgentTaskView; conversation: { id: string; branches: Array<{ messages: StoredMessage[] }> } | null };

/** One task: where it stands, its stages, its thread with the person, and a reply box. */
function TaskDetail({ ko, task, wide, position, onBack, onStep, onOpenChat, onChanged, motion }: {
  motion: Motion; ko: boolean; task: AgentTaskView; wide: boolean; position?: { index: number; total: number };
  onBack: () => void; onStep: (step: number) => void; onOpenChat: () => void; onChanged: () => void;
}) {
  const [data, setData] = useState<RunDetailBody>();
  const [streamed, setStreamed] = useState<StoredMessage>();
  const [stepsOpen, setStepsOpen] = useState(false);
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(""), [unread, setUnread] = useState("");
  const now = useNow(15_000);
  const scroller = useRef<HTMLDivElement>(null);
  const run = data?.run ?? task;
  const phase = taskPhase(run);
  const live = run.status === "queued" || run.status === "running" || run.status === "waiting";
  // The board's copy changes with every poll; reading the thread again then keeps it current.
  const stamp = `${task.status}:${task.updatedAt}`;
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    let stop = false, reading = false;
    const load = async () => {
      if (reading) return;
      reading = true;
      try { const body = await api<RunDetailBody>(`/api/agent/runs/${task.id}`); if (!stop) { setData(body); setUnread(""); } }
      catch (caught) { if (!stop) setUnread(messageOf(caught)); } finally { reading = false; }
    };
    void load();
    // The whole thread is read again only while its stream is not there to follow, and while somebody can see it.
    const timer = live && !connected ? window.setInterval(() => { if (!document.hidden) void load(); }, 3000) : undefined;
    return () => { stop = true; if (timer) window.clearInterval(timer); };
  }, [task.id, stamp, live, connected]);
  useEffect(() => {
    // A working task's reply streams from its chat job; a stopped one reads the saved transcript.
    if (!live || !run.conversationId) { setStreamed(undefined); return; }
    const controller = new AbortController(), { signal } = controller;
    const follow = async () => {
      const response = await fetch(`/api/chat/${run.conversationId}`, { signal, cache: "no-store" });
      if (!response.ok || !response.body) return;
      setConnected(true);
      const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = "";
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buffer += decoder.decode(value, { stream: true }); const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
        // Each record holds the whole message: of those that came together only the last is worth drawing.
        for (const record of records.reverse()) {
          const line = record.split(/\r?\n/).find(item => item.startsWith("data:")); if (!line) continue;
          try { const { message } = JSON.parse(line.slice(5)); if (message) { setStreamed(message); break; } } catch { /* partial */ }
        }
      }
    };
    void (async () => {
      // A task may be open before its job has started, and a connection may drop: try again for as long as it runs.
      while (!signal.aborted) {
        await follow().catch(() => undefined);
        if (signal.aborted) return;
        setConnected(false);
        await new Promise(resolve => window.setTimeout(resolve, 3000));
      }
    })();
    return () => { controller.abort(); setConnected(false); };
  }, [live, run.conversationId]);
  const saved = data?.conversation?.branches[0]?.messages || [];
  const messages = streamed ? [...saved.filter(message => message.id !== streamed.id), streamed] : saved;
  const [instructions, ...thread] = messages;
  // A task opens at its top (title, standing, stages); later messages that arrive while it is open scroll into view.
  const count = messages.length;
  const seen = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!data) return;
    const box = scroller.current;
    if (box && seen.current !== undefined && count > seen.current) box.scrollTo({ top: box.scrollHeight, behavior: "smooth" });
    seen.current = count;
  }, [count, data]);
  const steps = run.steps ?? [];
  const current = steps[steps.length - 1];
  const reply = async (text: string, prefix?: string) => {
    if (!text.trim() || sending) return false;
    setSending(true); setError("");
    try { await replyToTask(run.id, text.trim(), prefix); setDraft(""); onChanged(); return true; }
    catch (caught) { setError(messageOf(caught)); return false; }
    finally { setSending(false); }
  };
  const act = async (action: "acknowledge" | "reopen" | "cancel") => { setError(""); try { await runAction(action, run.id); onChanged(); } catch (caught) { setError(messageOf(caught)); } };
  /** An answer to the run's job; resolves false when it did not get through. */
  const tellJob = async (path: "input" | "tool-cancel", body: object) => {
    setError("");
    try { await api(`/api/chat/${run.conversationId}/${path}`, { method: "POST", body: JSON.stringify(body) }); return true; }
    catch (caught) { setError(messageOf(caught)); return false; }
  };
  // The turns below are drawn once and stay; what they call is always the newest.
  const calls = useRef({ reply, tellJob, onChanged }); calls.current = { reply, tellJob, onChanged };
  const choose = useCallback((label: string) => calls.current.reply(label, choicePrefix(task.id, label)), [task.id]);
  const decide = useCallback(async (eventId: string, decision: "approve" | "reject") => { const done = await calls.current.tellJob("input", { toolCallId: eventId, value: { decision } }); calls.current.onChanged(); return done; }, []);
  const cancelTool = useCallback((eventId: string) => void calls.current.tellJob("tool-cancel", { toolCallId: eventId }), []);
  // Long-finished work keeps its result; what was said on the way is deleted after a while.
  const cleared = Boolean(data && !data.conversation && !live && run.startedAt);
  const reviewable = phase === "review" || phase === "failed";
  return <article className={`task-detail ${motionClass(motion === "back" ? "none" : motion)}`}>
    <header className="task-detail-bar">
      {!wide && <button type="button" className="task-icon-button" onClick={onBack} aria-label={ko ? "목록으로" : "Back to tasks"}><ChevronLeft size={19} /></button>}
      {!wide && <span className="task-detail-bar-title"><strong>{run.title}</strong><small className={`task-phase ${phase}`}>{phaseLabel(phase, ko, run.status)}</small></span>}
      <span className="task-detail-nav">
        {position && position.total > 1 && <>{wide && <small>{ko ? `${position.total}개 중 ${position.index + 1}번째` : `${position.index + 1} of ${position.total}`}</small>}
          <button type="button" className="task-icon-button" disabled={position.index <= 0} onClick={() => onStep(-1)} aria-label={ko ? "이전 작업" : "Previous task"}><ChevronLeft size={16} /></button>
          <button type="button" className="task-icon-button" disabled={position.index >= position.total - 1} onClick={() => onStep(1)} aria-label={ko ? "다음 작업" : "Next task"}><ChevronRight size={16} /></button></>}
        <button type="button" className="task-icon-button" onClick={onOpenChat} aria-label={ko ? "채팅에서 보기" : "Show in the chat"} title={ko ? "채팅에서 보기" : "Show in the chat"}><MessageCircle size={16} /></button>
        {run.acknowledgedAt && !live && run.status !== "cancelled"
          ? <button type="button" className="task-icon-button" onClick={() => void act("reopen")} aria-label={ko ? "완료 취소" : "Mark as not done"} title={ko ? "완료 취소" : "Mark as not done"}><Undo2 size={16} /></button>
          : reviewable ? <button type="button" className="task-icon-button confirm" onClick={() => void act("acknowledge")} aria-label={ko ? "완료로 표시" : "Mark as done"} title={ko ? "완료로 표시" : "Mark as done"}><Check size={17} /></button> : null}
      </span>
    </header>
    <div className="task-detail-scroll" ref={scroller}>
      {wide && <h2 className="task-detail-title">{run.title}</h2>}
      {(run.summary || (phase === "input" && run.question)) && <p className="task-detail-summary">{run.summary || run.question?.text}</p>}
      <p className="task-detail-meta"><em className={`task-phase ${phase}`}>{phaseLabel(phase, ko, run.status)}</em> · {ko ? `${relativeTime(run.updatedAt || run.createdAt, now, ko)}${relativeTime(run.updatedAt || run.createdAt, now, ko) === "방금" ? "" : " 전"} 업데이트됨` : `updated ${relativeTime(run.updatedAt || run.createdAt, now, ko)}`}{run.kind !== "task" && <> · {run.kind === "heartbeat" ? (ko ? "주기 점검" : "Periodic check") : (ko ? "예약 작업" : "Scheduled")}</>}
        <button type="button" className="task-link" onClick={onOpenChat}><MessageCircle size={13} />{ko ? "채팅 열기" : "Open chat"}</button></p>
      {steps.length > 0 && <ol className="task-steps">
        {steps.length > 1 && <li className="task-steps-toggle"><button type="button" onClick={() => setStepsOpen(value => !value)} aria-expanded={stepsOpen}><ChevronRight size={14} className={stepsOpen ? "open" : ""} />{ko ? `이전 단계 ${steps.length - 1}개` : `${steps.length - 1} earlier steps`}</button></li>}
        {steps.length > 1 && <li className="task-steps-earlier"><Collapse open={stepsOpen}><ol>{steps.slice(0, -1).map((step, index) => <li key={index} className="task-step done"><CircleCheck size={15} /><span>{step.title}</span></li>)}</ol></Collapse></li>}
        <li key={current.title} className={`task-step current ${phase}`}>{live ? <LoaderCircle size={15} className="spin" /> : phase === "input" || phase === "approval" ? <CircleDot size={15} /> : phase === "failed" ? <CircleAlert size={15} /> : <CircleCheck size={15} />}<span>{current.title}</span></li>
      </ol>}
      {!data && !unread && <p className="task-empty"><LoaderCircle size={15} className="spin" /></p>}
      {instructions && <div className="task-instructions"><button type="button" aria-expanded={instructionsOpen} onClick={() => setInstructionsOpen(value => !value)}><ChevronRight size={14} className={instructionsOpen ? "open" : ""} />{ko ? "맡긴 내용" : "Instructions"}</button><Collapse open={instructionsOpen}><div className="task-bubble-text">{(run.instructions || instructions.content).replace(/^\[[^\]]*\]\n/, "")}</div></Collapse></div>}
      <div className="task-thread">
        {thread.map(message => message.role === "user"
          ? <div key={message.id} className="task-bubble user"><div className="task-bubble-text">{message.content}</div></div>
          : <AssistantTurn key={message.id} ko={ko} message={message} answer={answerAfter(thread, message.id)} open={phase === "input" && message.id === thread[thread.length - 1]?.id} busy={sending} onChoose={choose} onDecide={decide} onCancelTool={cancelTool} />)}
        {cleared && <p className="task-empty">{ko ? "오래된 작업이라 대화 기록은 지워졌습니다. 결과는 남아 있습니다." : "This task is old, so its transcript was deleted. Its result is kept."}</p>}
        {cleared && run.result && <div className="task-bubble"><div className="task-bubble-text markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownMedia}>{run.result}</ReactMarkdown></div></div>}
        {live && !streamed?.content && <div className="task-working"><LoaderCircle size={15} className="spin" />{current?.title || (ko ? "작업 중" : "Working")}</div>}
        {run.error && phase !== "working" && <p className="task-inline-error">{run.error}</p>}
      </div>
      {reviewable && <button type="button" className="task-done-button" onClick={() => void act("acknowledge")}><Check size={15} />{ko ? "완료로 표시" : "Mark as done"}</button>}
    </div>
    {(error || unread) && <p className="task-inline-error floating" role="alert">{error || unread}</p>}
    <form className="task-reply" onSubmit={event => { event.preventDefault(); void reply(draft); }}>
      <textarea rows={1} value={draft} disabled={live || sending || cleared || !run.conversationId} placeholder={cleared ? (ko ? "기록이 지워진 작업에는 답장할 수 없습니다" : "A task without its transcript cannot be answered") : live ? (ko ? "작업이 끝나거나 질문하면 답장할 수 있어요" : "You can reply when the task stops or asks") : (ko ? "작업에 답장하세요" : "Reply to the task")} onChange={event => setDraft(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void reply(draft); } }} />
      {live
        ? <button type="button" className="task-send stop" onClick={() => void act("cancel")} aria-label={ko ? "작업 중지" : "Stop the task"} title={ko ? "작업 중지" : "Stop the task"}><Square size={13} /></button>
        : <button type="submit" className="task-send" disabled={!draft.trim() || sending || cleared || !run.conversationId} aria-label={ko ? "보내기" : "Send"}>{sending ? <LoaderCircle size={16} className="spin" /> : <ArrowUp size={17} />}</button>}
    </form>
  </article>;
}

const HIDDEN_TOOLS = new Set(["set_progress"]);

/** What the person replied right after a subagent reply (the answer to its question). */
function answerAfter(thread: StoredMessage[], id: string) {
  const index = thread.findIndex(message => message.id === id);
  const next = index >= 0 ? thread[index + 1] : undefined;
  return next?.role === "user" ? readChoice(next.contextPrefix)?.label ?? next.content : undefined;
}

type TurnProps = {
  ko: boolean; message: StoredMessage; answer?: string; open: boolean; busy: boolean;
  onChoose: (label: string) => Promise<boolean>; onDecide: (eventId: string, decision: "approve" | "reject") => Promise<boolean>; onCancelTool: (eventId: string) => void;
};
/** One subagent reply in a task's thread; one that cannot be drawn leaves the others alone. */
function AssistantTurn(props: TurnProps) {
  return <ErrorBoundary ko={props.ko} label={props.ko ? "이 메시지" : "This message"} resetKey={`${props.message.id}:${props.message.toolEvents?.length}`}><TurnBody {...props} /></ErrorBoundary>;
}

/** Its text as a bubble, its question as a card, and a compact list of what it used. Drawn again only when it changed. */
const TurnBody = memo(function TurnBody({ ko, message, answer, open, busy, onChoose, onDecide, onCancelTool }: TurnProps) {
  const events = (message.toolEvents || []).filter(event => !HIDDEN_TOOLS.has(event.name));
  const questions = events.filter(event => event.name === "request_input");
  const waiting = events.filter(event => event.status === "waiting");
  const used = events.filter(event => event.name !== "request_input" && event.status !== "waiting");
  const [toolsOpen, setToolsOpen] = useState(false);
  return <>
    {used.length > 0 && <div className="task-tools"><button type="button" onClick={() => setToolsOpen(value => !value)} aria-expanded={toolsOpen}><Wrench size={13} />{ko ? `도구 ${used.length}개 사용` : `${used.length} tool calls`}<ChevronDown size={13} className={toolsOpen ? "open" : ""} /></button>
      <Collapse open={toolsOpen}><ul>{used.map(event => <li key={event.id}><code>{event.name}</code><em>{event.status}</em>{event.status === "calling" && <button type="button" onClick={() => onCancelTool(event.id)}><X size={11} />{ko ? "취소" : "Cancel"}</button>}</li>)}</ul></Collapse></div>}
    {/* Nobody watched this work: what each call will do is shown unfolded before the decision. */}
    {waiting.map(event => <ToolApprovalCard key={event.id} ko={ko} event={event} open onDecide={decision => onDecide(event.id, decision)} />)}
    <ProviderFailureCard failures={message.providerFailures} locale={ko ? "ko" : "en"} answered={Boolean(message.content || message.toolEvents?.length)} />
    {message.content && <div className="task-bubble"><div className="task-bubble-text markdown-body"><ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownMedia}>{message.content}</ReactMarkdown></div></div>}
    {questions.map(event => {
      const asked = questionOf(event.arguments);
      if (!asked) return null;
      return <ChoiceCard key={event.id} ko={ko} title={asked.question} options={asked.options} answered={open ? undefined : answer} disabled={busy || !open} onChoose={open && asked.options.length ? onChoose : undefined} compact />;
    })}
  </>;
});
