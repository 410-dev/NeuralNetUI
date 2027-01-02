"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AlarmClock, Bot, CalendarClock, ChevronLeft, CircleAlert, CircleCheck, CircleDashed, CircleMinus, CirclePause, Clock3, History, LoaderCircle, MessageSquare, MessageSquarePlus, Play, Plus, Repeat, Trash2, X } from "lucide-react";
import { readApiResponse } from "@/lib/client-response";
import { useModalFocus } from "@/lib/use-modal-focus";
import { describeRule, formatClock, minutesWords, normalizeRule, parseClock, upcomingOccurrences, weekdayLabel, type ScheduleRule } from "@/lib/schedules/rules";
import type { ConversationSummary, ModelConfig } from "@/lib/types";
import { Collapse, useSlidingThumb, useSwapAnimation } from "./motion";
import { SelectMenu } from "./select-menu";
import { useMessageDialog } from "./message-dialog";
import { NumberInput } from "./number-input";
import { TaskToolsField } from "./toolbox-settings";
import { FolderScopePicker } from "./folder-scope";
import type { StorageFolder } from "@/lib/tools/state";
import type { ToolLevels } from "@/lib/tools/levels";

/** A scheduled task as GET /api/schedules returns it. */
export type ScheduleView = {
  id: string; kind: "once" | "recurring"; title: string; instructions: string; nextRunAt?: string; enabled: boolean; lastRunAt?: string; createdAt: string; updatedAt: string;
  target?: "agent" | "chat"; conversationId?: string; sourceConversationId?: string; mode?: "prompt" | "wake"; rule?: ScheduleRule; timeZone?: string;
  runCondition?: string; stopCondition?: string; endsAt?: string; maxRuns?: number; runCount?: number; notify?: boolean; memo?: string; modelId?: string; reasoningPresetId?: string; tools?: string[]; toolLevels?: ToolLevels; storageFolder?: StorageFolder;
  lastStatus?: "running" | "completed" | "skipped" | "failed" | "stopped" | "deferred"; lastError?: string; endReason?: "done" | "max_runs" | "ends_at" | "condition" | "chat_deleted" | "failed";
  nextRuns?: string[]; conversationTitle?: string; conversationMissing?: boolean;
};
type RunView = { id: string; status: string; startedAt: string; finishedAt?: string; conversationId?: string; messageId?: string; agentRunId?: string; note?: string; error?: string };
type Filter = "all" | "chat" | "agent" | "off";
type Timing = "once" | "interval" | "calendar" | "monthly" | "cron";
type Target = "chat" | "new_chat" | "agent";

/** Opens the scheduled task screen at a task (from a scheduled message in the chat). */
export const ScheduledTaskOpener = createContext<((taskId: string) => void) | null>(null);

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  if (response.status === 204) return undefined as T;
  return readApiResponse<T>(response);
}

const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
const zoneList = () => { try { return (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? []; } catch { return []; } };
/** A datetime-local value (the browser's own clock) for an ISO time, and back. */
const localInput = (iso?: string) => { if (!iso) return ""; const date = new Date(iso); if (Number.isNaN(date.getTime())) return ""; const pad = (n: number) => String(n).padStart(2, "0"); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`; };
const fromLocalInput = (value: string) => value ? new Date(value).toISOString() : undefined;

function formatIn(iso: string | number, zone: string | undefined, ko: boolean, withWeekday = true) {
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", ...(withWeekday ? { weekday: "short" } : {}) };
  try { return new Date(iso).toLocaleString(ko ? "ko-KR" : "en-US", { ...options, timeZone: zone || undefined }); }
  catch { return new Date(iso).toLocaleString(ko ? "ko-KR" : "en-US", options); }
}

function relative(iso: string | undefined, ko: boolean, now: number) {
  if (!iso) return "";
  const diff = Date.parse(iso) - now, minutes = Math.round(Math.abs(diff) / 60_000);
  const words = minutes < 1 ? (ko ? "곧" : "now") : minutes < 60 ? (ko ? `${minutes}분` : `${minutes} min`) : minutes < 1440 ? (ko ? `${Math.round(minutes / 60)}시간` : `${Math.round(minutes / 60)} h`) : (ko ? `${Math.round(minutes / 1440)}일` : `${Math.round(minutes / 1440)} d`);
  if (minutes < 1) return words;
  return diff >= 0 ? (ko ? `${words} 후` : `in ${words}`) : (ko ? `${words} 전` : `${words} ago`);
}

function useNow(interval = 20_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), interval); return () => window.clearInterval(timer); }, [interval]);
  return now;
}

const END_WORDS: Record<NonNullable<ScheduleView["endReason"]>, [string, string]> = {
  done: ["실행 완료", "Done"], max_runs: ["실행 횟수 도달", "Reached its run limit"], ends_at: ["종료 시각 지남", "Past its end time"], condition: ["종료 조건 충족", "Stop condition met"], chat_deleted: ["채팅 삭제됨", "Chat deleted"], failed: ["실패로 종료", "Ended after failing"],
};
const STATUS_WORDS: Record<string, [string, string]> = {
  running: ["실행 중", "Running"], completed: ["완료", "Done"], skipped: ["조건 불충족 · 건너뜀", "Condition not met · skipped"], failed: ["실패", "Failed"], stopped: ["중지됨", "Stopped"], deferred: ["채팅이 바빠 대기 중", "Waiting for the chat"],
};
function StatusIcon({ status, size = 14 }: { status?: string; size?: number }) {
  if (status === "running" || status === "deferred") return <LoaderCircle size={size} className="spin" />;
  if (status === "completed") return <CircleCheck size={size} />;
  if (status === "failed") return <CircleAlert size={size} />;
  if (status === "skipped") return <CircleMinus size={size} />;
  if (status === "stopped") return <CirclePause size={size} />;
  return <CircleDashed size={size} />;
}

/** When a task runs, in the same words on every screen that lists it. */
export function timingWords(task: Pick<ScheduleView, "kind" | "rule" | "nextRunAt" | "timeZone">, ko: boolean) {
  if (task.kind === "recurring") return task.rule ? describeRule(task.rule, ko) : (ko ? "반복" : "Repeats");
  return task.nextRunAt ? (ko ? `한 번 · ${formatIn(task.nextRunAt, task.timeZone, ko)}` : `Once · ${formatIn(task.nextRunAt, task.timeZone, ko)}`) : (ko ? "한 번" : "Once");
}

const targetOf = (task: ScheduleView): Target => task.target === "agent" ? "agent" : task.conversationId ? "chat" : "new_chat";
function TargetIcon({ target, size = 16 }: { target: Target; size?: number }) {
  return target === "agent" ? <Bot size={size} /> : target === "new_chat" ? <MessageSquarePlus size={size} /> : <MessageSquare size={size} />;
}

// ------------------------------------------------------------------ the editor's draft

type Draft = {
  title: string; instructions: string; target: Target; conversationId: string; mode: "prompt" | "wake"; timing: Timing;
  at: string; every: number; unit: number; windowOn: boolean; from: string; until: string; days: number[]; times: string[]; monthDays: number[]; cron: string;
  timeZone: string; runCondition: string; stopCondition: string; endsAt: string; maxRuns: string; notify: boolean; pinModel: boolean; modelId: string; reasoningPresetId: string; tools?: string[]; toolLevels: ToolLevels; storageFolder?: StorageFolder;
};
const UNITS = [1, 60, 1440];

function blankDraft(conversationId: string | undefined): Draft {
  return { title: "", instructions: "", toolLevels: {}, target: conversationId ? "chat" : "new_chat", conversationId: conversationId || "", mode: "prompt", timing: "calendar", at: "", every: 1, unit: 60, windowOn: false, from: "09:00", until: "18:00", days: [], times: ["09:00"], monthDays: [1], cron: "0 9 * * 1-5", timeZone: browserZone(), runCondition: "", stopCondition: "", endsAt: "", maxRuns: "", notify: true, pinModel: false, modelId: "", reasoningPresetId: "" };
}

function draftOf(task: ScheduleView): Draft {
  const base = blankDraft(task.conversationId);
  const rule = task.kind === "recurring" ? task.rule : undefined;
  const draft: Draft = { ...base, title: task.title, instructions: task.instructions, target: targetOf(task), conversationId: task.conversationId || "", mode: task.mode || "prompt", timeZone: task.timeZone || base.timeZone,
    runCondition: task.runCondition || "", stopCondition: task.stopCondition || "", endsAt: localInput(task.endsAt), maxRuns: task.maxRuns ? String(task.maxRuns) : "", notify: task.notify !== false, pinModel: Boolean(task.modelId), tools: task.tools, toolLevels: task.toolLevels || {}, storageFolder: task.storageFolder, modelId: task.modelId || "", reasoningPresetId: task.reasoningPresetId || "",
    timing: !rule ? "once" : rule.type === "interval" ? "interval" : rule.type === "cron" ? "cron" : rule.monthDays?.length ? "monthly" : "calendar", at: !rule ? localInput(task.nextRunAt) : "" };
  if (rule?.type === "interval") { const unit = [...UNITS].reverse().find(item => rule.minutes % item === 0) ?? 1; Object.assign(draft, { every: rule.minutes / unit, unit, windowOn: Boolean(rule.window), from: rule.window?.start || base.from, until: rule.window?.end || base.until, days: rule.days || [] }); }
  if (rule?.type === "calendar") Object.assign(draft, { times: rule.times, days: rule.days || [], monthDays: rule.monthDays?.length ? rule.monthDays : base.monthDays });
  if (rule?.type === "cron") draft.cron = rule.expr;
  return draft;
}

/** The repeat rule the draft describes, or the reason it cannot run. */
function draftRule(draft: Draft): { rule?: ScheduleRule; error?: string } {
  if (draft.timing === "once") return {};
  try {
    if (draft.timing === "interval") return { rule: normalizeRule({ type: "interval", minutes: Math.max(1, Math.round(draft.every)) * draft.unit, ...(draft.windowOn ? { window: { start: draft.from, end: draft.until } } : {}), days: draft.days }) };
    if (draft.timing === "calendar") return { rule: normalizeRule({ type: "calendar", times: draft.times, days: draft.days }) };
    if (draft.timing === "monthly") return { rule: normalizeRule({ type: "calendar", times: draft.times, monthDays: draft.monthDays.length ? draft.monthDays : [1] }) };
    return { rule: normalizeRule({ type: "cron", expr: draft.cron }) };
  } catch (error) { return { error: error instanceof Error ? error.message : String(error) }; }
}

function timingBody(draft: Draft) {
  const { rule } = draftRule(draft);
  return draft.timing === "once" ? { kind: "once" as const, at: fromLocalInput(draft.at) ?? null } : { kind: "recurring" as const, rule, ...(draft.at ? { at: fromLocalInput(draft.at) } : {}) };
}

function bodyOf(draft: Draft) {
  return {
    title: draft.title.trim(), instructions: draft.instructions.trim(), target: draft.target === "agent" ? "agent" : "chat", conversationId: draft.target === "chat" ? draft.conversationId || null : null, mode: draft.mode,
    timeZone: draft.timeZone, runCondition: draft.runCondition.trim() || null, stopCondition: draft.stopCondition.trim() || null, endsAt: fromLocalInput(draft.endsAt) ?? null,
    maxRuns: draft.maxRuns.trim() ? Math.max(1, Math.round(Number(draft.maxRuns))) : null, notify: draft.notify,
    ...(draft.target === "agent" ? { tools: draft.tools ?? null, toolLevels: draft.toolLevels, storageFolder: draft.storageFolder ?? null } : {}),
    modelId: draft.pinModel ? draft.modelId || null : null, reasoningPresetId: draft.pinModel ? draft.reasoningPresetId || null : null,
  };
}

// ------------------------------------------------------------------ small controls

function DayChips({ ko, value, onChange }: { ko: boolean; value: number[]; onChange: (days: number[]) => void }) {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const presets: Array<[string, number[]]> = [[ko ? "매일" : "Daily", []], [ko ? "평일" : "Weekdays", [1, 2, 3, 4, 5]], [ko ? "주말" : "Weekends", [0, 6]]];
  const key = [...value].sort().join(",");
  return <div className="sched-days">
    <div className="sched-chip-row">{order.map(day => { const on = value.length === 0 || value.includes(day); return <button key={day} type="button" className={`sched-chip ${on ? "on" : ""}`} aria-pressed={on} onClick={() => { const current = value.length ? value : order; const next = current.includes(day) ? current.filter(item => item !== day) : [...current, day]; onChange(next.length === 7 || next.length === 0 ? [] : next.sort()); }}>{weekdayLabel(day, ko)}</button>; })}</div>
    <div className="sched-preset-row">{presets.map(([label, days]) => <button key={label} type="button" className={`subtle-action ${[...days].sort().join(",") === key ? "active" : ""}`} onClick={() => onChange(days)}>{label}</button>)}</div>
  </div>;
}

function TimeList({ ko, value, onChange }: { ko: boolean; value: string[]; onChange: (times: string[]) => void }) {
  return <div className="sched-times">
    {value.map((time, index) => <span key={index} className="sched-time"><input type="time" value={time} onChange={event => { const next = [...value]; next[index] = event.target.value; onChange(next); }} aria-label={ko ? `시각 ${index + 1}` : `Time ${index + 1}`} />{value.length > 1 && <button type="button" className="sched-icon" aria-label={ko ? "시각 삭제" : "Remove time"} title={ko ? "시각 삭제" : "Remove time"} onClick={() => onChange(value.filter((_, at) => at !== index))}><X size={13} /></button>}</span>)}
    {value.length < 24 && <button type="button" className="subtle-action" onClick={() => { const last = parseClock(value[value.length - 1] || "09:00") ?? 540; onChange([...value, formatClock((last + 60) % 1440)]); }}><Plus size={13} />{ko ? "시각 추가" : "Add time"}</button>}
  </div>;
}

function MonthDays({ ko, value, onChange }: { ko: boolean; value: number[]; onChange: (days: number[]) => void }) {
  const toggle = (day: number) => onChange(value.includes(day) ? value.filter(item => item !== day) : [...value, day].sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b)));
  return <div className="sched-month-grid">{Array.from({ length: 31 }, (_, index) => index + 1).map(day => <button key={day} type="button" className={`sched-chip ${value.includes(day) ? "on" : ""}`} aria-pressed={value.includes(day)} onClick={() => toggle(day)}>{day}</button>)}<button type="button" className={`sched-chip wide ${value.includes(-1) ? "on" : ""}`} aria-pressed={value.includes(-1)} onClick={() => toggle(-1)}>{ko ? "말일" : "Last"}</button></div>;
}

function Field({ label, hint, children, className = "" }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return <div className={`sched-field ${className}`}><span className="sched-label">{label}</span>{children}{hint ? <small className="sched-hint">{hint}</small> : null}</div>;
}

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: string; icon?: ReactNode }>; onChange: (value: T) => void; label: string }) {
  const ref = useSlidingThumb<HTMLDivElement>();
  return <div className="sched-segmented sliding-tabs" ref={ref} role="radiogroup" aria-label={label}>{options.map(option => <button key={option.value} type="button" role="radio" aria-checked={value === option.value} className={value === option.value ? "active" : ""} onClick={() => onChange(option.value)}>{option.icon}<span>{option.label}</span></button>)}</div>;
}

// ------------------------------------------------------------------ editor

function Editor({ ko, task, chats, models, minInterval, currentConversationId, currentModelId, justCreated = false, onSaved, onDeleted, onBack, onOpenConversation, confirm }: {
  ko: boolean; task?: ScheduleView; chats: ConversationSummary[]; models: ModelConfig[]; minInterval: number; currentConversationId?: string; currentModelId?: string; justCreated?: boolean;
  onSaved: (task: ScheduleView) => void; onDeleted: (id: string) => void; onBack?: () => void; onOpenConversation: (id: string) => void;
  confirm: ReturnType<typeof useMessageDialog>["confirm"];
}) {
  // The list is read again every few seconds: only a task whose own fields changed is a new starting point.
  const fresh = task ? draftOf(task) : blankDraft(currentConversationId), stored = JSON.stringify(fresh);
  const initial = useMemo(() => fresh, [stored]);
  const [draft, setDraft] = useState<Draft>(initial);
  const [busy, setBusy] = useState<"" | "save" | "run" | "delete" | "toggle">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(justCreated ? (ko ? "저장했습니다." : "Saved.") : "");
  const [runs, setRuns] = useState<RunView[] | null>(null);
  const [advanced, setAdvanced] = useState(Boolean(task && (task.endsAt || task.maxRuns)));
  const [conditions, setConditions] = useState(Boolean(task && (task.runCondition || task.stopCondition)));
  // A draft with changes of its own stays as it is, whatever arrives; the comparison is with what it started from.
  const startedFrom = useRef(stored);
  useEffect(() => {
    const from = startedFrom.current; startedFrom.current = stored;
    setDraft(current => JSON.stringify(current) === from ? initial : current);
  }, [stored, initial]);
  // The run history is worth reading again when the task ran, not on every look at the list.
  const taskId = task?.id, ranAt = `${task?.lastRunAt}:${task?.lastStatus}:${task?.runCount}`;
  const loadRuns = useCallback(() => { if (!taskId) { setRuns(null); return; } void api<{ runs: RunView[] }>(`/api/schedules/${taskId}`).then(body => setRuns(body.runs)).catch(() => setRuns(current => current ?? [])); }, [taskId, ranAt]);
  useEffect(loadRuns, [loadRuns]);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft(current => ({ ...current, [key]: value }));
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const timingDirty = JSON.stringify(timingBody(draft)) !== JSON.stringify(timingBody(initial)) || draft.timeZone !== initial.timeZone;
  const { rule, error: ruleError } = draftRule(draft);
  const preview = useMemo(() => {
    if (draft.timing === "once") { const at = fromLocalInput(draft.at); return at ? [Date.parse(at)] : []; }
    if (!rule) return [];
    try { const start = draft.at ? Date.parse(fromLocalInput(draft.at)!) : undefined; return upcomingOccurrences(rule, Date.now(), draft.timeZone, 4, start && start > Date.now() ? start : undefined); } catch { return []; }
  }, [draft.timing, draft.at, draft.timeZone, rule]);
  const tooOften = rule && rule.type === "interval" ? rule.minutes < minInterval : preview.length > 1 && preview.slice(1).some((at, index) => (at - preview[index]) / 60_000 < minInterval);
  const chatOptions = useMemo(() => {
    const list = chats.filter(chat => !chat.deletedAt).map(chat => ({ value: chat.id, label: chat.title || (ko ? "제목 없음" : "Untitled") }));
    if (draft.conversationId && !list.some(item => item.value === draft.conversationId)) list.unshift({ value: draft.conversationId, label: task?.conversationTitle || (ko ? "(목록에 없는 채팅)" : "(chat not in the list)") });
    return list;
  }, [chats, draft.conversationId, task?.conversationTitle, ko]);
  const usableModels = models.filter(model => model.visible !== false && !model.imageGeneration);
  const presets = usableModels.find(model => model.id === draft.modelId)?.reasoningPresets || [];
  // A model that is no longer listed stays selectable, so opening an older task does not silently change its pin.
  const pinnedOptions = [...(draft.modelId && !usableModels.some(model => model.id === draft.modelId) ? [{ value: draft.modelId, label: `${draft.modelId} (${ko ? "목록에 없음" : "not listed"})` }] : []), ...usableModels.map(model => ({ value: model.id, label: model.name }))];
  const chatModelId = currentModelId && usableModels.some(model => model.id === currentModelId) ? currentModelId : usableModels[0]?.id;
  const zones = useMemo(zoneList, []);

  async function save() {
    if (!draft.title.trim() || !draft.instructions.trim()) { setError(ko ? "이름과 지시 내용을 입력해 주세요." : "Give the task a name and instructions."); return; }
    if (draft.target === "chat" && !draft.conversationId) { setError(ko ? "작업을 실행할 채팅을 골라 주세요." : "Choose the chat the task runs in."); return; }
    if (ruleError) { setError(ruleError); return; }
    if (draft.pinModel && !draft.modelId) { setError(ko ? "고정할 모델을 골라 주세요." : "Choose the model to pin."); return; }
    if (draft.timing === "once" && !draft.at) { setError(ko ? "실행 시각을 정해 주세요." : "Choose when it runs."); return; }
    setBusy("save"); setError(""); setNotice("");
    try {
      const body = { ...bodyOf(draft), ...(!task || timingDirty ? timingBody(draft) : {}) };
      const saved = task ? await api<{ schedule: ScheduleView }>("/api/schedules", { method: "PATCH", body: JSON.stringify({ id: task.id, ...body }) }) : await api<{ schedule: ScheduleView }>("/api/schedules", { method: "POST", body: JSON.stringify(body) });
      // What was saved is the new starting point, also where the server wrote it a little differently.
      const next = draftOf(saved.schedule); startedFrom.current = JSON.stringify(next); setDraft(next);
      onSaved(saved.schedule); setNotice(ko ? "저장했습니다." : "Saved.");
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(""); }
  }
  async function toggle() {
    if (!task) return;
    setBusy("toggle"); setError("");
    try { const saved = await api<{ schedule: ScheduleView }>("/api/schedules", { method: "PATCH", body: JSON.stringify({ id: task.id, enabled: !task.enabled }) }); onSaved(saved.schedule); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(""); }
  }
  async function runNow() {
    if (!task) return;
    setBusy("run"); setError(""); setNotice("");
    try { await api(`/api/schedules/${task.id}`, { method: "POST" }); setNotice(task.target === "agent" ? (ko ? "에이전트 작업을 시작했습니다." : "Started an agent run.") : (ko ? "채팅에서 실행을 시작했습니다." : "Started a run in the chat.")); window.setTimeout(loadRuns, 1200); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(""); }
  }
  async function remove() {
    if (!task) return;
    if (!await confirm({ tone: "danger", title: ko ? "예약 작업 삭제" : "Delete scheduled task", message: ko ? `"${task.title}" 작업을 삭제할까요?` : `Delete "${task.title}"?`, detail: ko ? "실행 기록도 함께 지워집니다. 채팅에 남은 메시지는 그대로 둡니다." : "Its run history goes too. Messages already in chats stay.", confirmLabel: ko ? "삭제" : "Delete" })) return;
    setBusy("delete");
    try { await api("/api/schedules", { method: "DELETE", body: JSON.stringify({ id: task.id }) }); onDeleted(task.id); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setBusy(""); }
  }

  const timingOptions: Array<{ value: Timing; label: string }> = [{ value: "once", label: ko ? "한 번" : "Once" }, { value: "interval", label: ko ? "간격" : "Interval" }, { value: "calendar", label: ko ? "매일·요일" : "Daily" }, { value: "monthly", label: ko ? "매월" : "Monthly" }, { value: "cron", label: "Cron" }];
  const ended = task && !task.enabled && task.endReason;
  return <div className="sched-editor">
    <div className="sched-editor-head">
      {onBack && <button type="button" className="sched-icon" onClick={onBack} aria-label={ko ? "목록으로" : "Back to the list"} title={ko ? "목록으로" : "Back to the list"}><ChevronLeft size={18} /></button>}
      <div className="sched-editor-title"><strong>{task ? task.title : (ko ? "새 예약 작업" : "New scheduled task")}</strong>
        {task && <small>{task.enabled ? (task.nextRunAt ? `${ko ? "다음 실행" : "Next run"} ${formatIn(task.nextRunAt, task.timeZone, ko)}` : "") : ended ? END_WORDS[task.endReason!][ko ? 0 : 1] : (ko ? "일시 중지됨" : "Paused")}{task.runCount ? ` · ${ko ? `${task.runCount}번 실행` : `${task.runCount} run${task.runCount === 1 ? "" : "s"}`}` : ""}</small>}</div>
      {task && <button type="button" role="switch" aria-checked={task.enabled} aria-label={task.enabled ? (ko ? "일시 중지" : "Pause") : (ko ? "다시 시작" : "Resume")} title={task.enabled ? (ko ? "일시 중지" : "Pause") : (ko ? "다시 시작" : "Resume")} className={`toggle ${task.enabled ? "on" : ""}`} disabled={busy !== ""} onClick={() => void toggle()}><i /></button>}
    </div>
    <div className="sched-editor-body">
      <Field label={ko ? "이름" : "Name"}><input data-autofocus value={draft.title} maxLength={200} onChange={event => set("title", event.target.value)} placeholder={ko ? "예: 아침 브리핑" : "e.g. Morning briefing"} /></Field>
      <Field label={draft.mode === "wake" ? (ko ? "깨울 때 전할 말" : "Wake-up note") : (ko ? "지시 내용" : "Instructions")} hint={draft.mode === "wake" ? (ko ? "모델이 채팅의 흐름을 이어서 진행합니다. 왜 깨우는지 적어 두세요." : "The model picks up where the chat left off. Say why it is being woken.") : (ko ? "실행할 때마다 이 내용이 채팅에 메시지로 들어가고 모델이 답합니다." : "Each run sends this as a message and the model answers it.")}>
        <textarea value={draft.instructions} maxLength={20_000} onChange={event => set("instructions", event.target.value)} placeholder={ko ? "예: 오늘 날씨와 일정을 정리해서 알려줘" : "e.g. Summarize today's weather and my schedule"} />
      </Field>

      <div className="sched-group">
        <Field label={ko ? "실행 위치" : "Runs in"}>
          <Segmented label={ko ? "실행 위치" : "Runs in"} value={draft.target} onChange={value => set("target", value)} options={[{ value: "chat", label: ko ? "채팅" : "A chat", icon: <MessageSquare size={14} /> }, { value: "new_chat", label: ko ? "매번 새 채팅" : "New chat", icon: <MessageSquarePlus size={14} /> }, { value: "agent", label: ko ? "에이전트" : "Agent", icon: <Bot size={14} /> }]} />
        </Field>
        {draft.target === "chat" && <Field label={ko ? "채팅" : "Chat"} hint={task?.conversationMissing ? (ko ? "이 채팅은 삭제되었습니다. 다른 채팅을 고르세요." : "This chat was deleted. Choose another one.") : undefined}>
          <div className="sched-inline"><SelectMenu label={ko ? "채팅" : "Chat"} placeholder={ko ? "채팅 선택" : "Choose a chat"} value={draft.conversationId} onChange={value => set("conversationId", value)} options={chatOptions} />
            {draft.conversationId && !task?.conversationMissing && <button type="button" className="subtle-action" onClick={() => onOpenConversation(draft.conversationId)}>{ko ? "열기" : "Open"}</button>}</div>
        </Field>}
        {draft.target !== "agent" && <Field label={ko ? "방식" : "Kind"}>
          <Segmented label={ko ? "방식" : "Kind"} value={draft.mode} onChange={value => set("mode", value)} options={[{ value: "prompt", label: ko ? "지시 보내기" : "Send a prompt" }, { value: "wake", label: ko ? "깨우기" : "Wake up" }]} />
        </Field>}
        {draft.target === "agent" && <p className="sched-note">{ko ? "에이전트의 서브에이전트가 혼자 실행하고, 알릴 것이 있을 때만 에이전트 채팅과 알림으로 알려 줍니다. 에이전트의 자동 실행 스위치와 상관없이 정한 시간에 실행됩니다." : "One of the agent's subagents runs it alone and reports in the agent chat only when there is something to tell. It runs at its times whether or not the agent's automatic runs are on."}</p>}
      </div>

      <div className="sched-group">
        <Field label={ko ? "모델 고정" : "Pin the model"} className="row"><button type="button" role="switch" aria-checked={draft.pinModel} aria-label={ko ? "모델 고정" : "Pin the model"} className={`toggle ${draft.pinModel ? "on" : ""}`} onClick={() => setDraft(current => ({ ...current, pinModel: !current.pinModel, modelId: current.modelId || (!current.pinModel ? chatModelId || "" : "") }))}><i /></button></Field>
        <small className="sched-hint">{draft.pinModel ? (ko ? "채팅의 모델을 바꿔도 항상 이 모델로 실행합니다. 이 모델을 쓸 수 없으면 다른 모델로 대신하지 않고 그 실행은 실패로 남습니다." : "Always runs on this model, even if the chat switches models. If it is unavailable the run fails rather than using another model.")
          : draft.target === "agent" ? (ko ? "에이전트 설정의 서브에이전트 모델로 실행합니다." : "Runs on the agent settings' subagent model.") : (ko ? "실행할 때 그 채팅이 쓰는 모델(새 채팅이면 기본 모델)로 실행합니다." : "Runs on whatever model the chat uses at that time (the default model for new chats).")}</small>
        {draft.pinModel && <div className="sched-model-row">
          <Field label={ko ? "모델" : "Model"}><SelectMenu label={ko ? "모델" : "Model"} placeholder={ko ? "모델 선택" : "Choose a model"} value={draft.modelId} onChange={value => setDraft(current => ({ ...current, modelId: value, reasoningPresetId: "" }))} options={pinnedOptions} /></Field>
          {presets.length > 0 && <Field label={ko ? "추론 수준" : "Reasoning"}><SelectMenu label={ko ? "추론 수준" : "Reasoning"} value={draft.reasoningPresetId} onChange={value => set("reasoningPresetId", value)} options={[{ value: "", label: ko ? "모델 기본값" : "Model default" }, ...presets.map(preset => ({ value: preset.id, label: preset.name }))]} /></Field>}
        </div>}
      </div>

      {draft.target === "agent" && <div className="sched-group"><TaskToolsField ko={ko} tools={draft.tools} levels={draft.toolLevels} onChange={(tools, toolLevels) => setDraft(current => ({ ...current, tools, toolLevels }))} />
        <Field label={ko ? "저장소 폴더" : "Storage folder"} hint={ko ? "고르면 이 작업은 그 폴더와 하위 폴더만 씁니다. 고르지 않으면 에이전트 설정을 따릅니다." : "When set, this task uses only that folder and what is in it. Otherwise it follows the agent settings."}><FolderScopePicker ko={ko} value={draft.storageFolder} onChange={folder => set("storageFolder", folder)} /></Field></div>}

      <div className="sched-group">
        <Field label={ko ? "언제" : "When"}><Segmented label={ko ? "반복 방식" : "Repeat"} value={draft.timing} onChange={value => set("timing", value)} options={timingOptions} /></Field>
        {draft.timing === "once" && <Field label={ko ? "실행 시각" : "Runs at"}><input type="datetime-local" value={draft.at} onChange={event => set("at", event.target.value)} /></Field>}
        {draft.timing === "interval" && <>
          <Field label={ko ? "간격" : "Every"}><div className="sched-inline"><NumberInput className="sched-number" integer min={1} aria-label={ko ? "간격" : "Every"} value={draft.every} onCommit={value => set("every", value)} /><SelectMenu compact label={ko ? "단위" : "Unit"} value={String(draft.unit)} onChange={value => set("unit", Number(value))} options={UNITS.map(unit => ({ value: String(unit), label: unit === 1 ? (ko ? "분" : "minutes") : unit === 60 ? (ko ? "시간" : "hours") : (ko ? "일" : "days") }))} /></div></Field>
          <Field label={ko ? "활성 시간대" : "Active hours"}><div className="sched-inline"><button type="button" role="switch" aria-checked={draft.windowOn} aria-label={ko ? "활성 시간대" : "Active hours"} className={`toggle small ${draft.windowOn ? "on" : ""}`} onClick={() => set("windowOn", !draft.windowOn)}><i /></button>
            {draft.windowOn ? <><input type="time" value={draft.from} onChange={event => set("from", event.target.value)} aria-label={ko ? "시작" : "From"} /><span className="sched-dash">–</span><input type="time" value={draft.until} onChange={event => set("until", event.target.value)} aria-label={ko ? "끝" : "Until"} /></> : <small className="sched-hint inline">{ko ? "하루 종일" : "All day"}</small>}</div></Field>
          <Field label={ko ? "요일" : "Days"}><DayChips ko={ko} value={draft.days} onChange={value => set("days", value)} /></Field>
          <Field label={ko ? "첫 실행 (선택)" : "First run (optional)"} hint={ko ? "비워 두면 지금부터 한 간격 뒤입니다." : "Empty: one interval from now."}><input type="datetime-local" value={draft.at} onChange={event => set("at", event.target.value)} /></Field>
        </>}
        {draft.timing === "calendar" && <>
          <Field label={ko ? "시각" : "Times"}><TimeList ko={ko} value={draft.times} onChange={value => set("times", value)} /></Field>
          <Field label={ko ? "요일" : "Days"}><DayChips ko={ko} value={draft.days} onChange={value => set("days", value)} /></Field>
        </>}
        {draft.timing === "monthly" && <>
          <Field label={ko ? "날짜" : "Days of the month"} hint={ko ? "없는 날짜(예: 2월 30일)는 건너뜁니다. 말일은 매달 마지막 날입니다." : "Missing dates (Feb 30) are skipped. Last is the last day of each month."}><MonthDays ko={ko} value={draft.monthDays} onChange={value => set("monthDays", value)} /></Field>
          <Field label={ko ? "시각" : "Times"}><TimeList ko={ko} value={draft.times} onChange={value => set("times", value)} /></Field>
        </>}
        {draft.timing === "cron" && <Field label={ko ? "Cron 표현식" : "Cron expression"} hint={ko ? "분 시 일 월 요일 (예: 0 9 * * 1-5 = 평일 오전 9시). @daily, @hourly 도 됩니다." : "minute hour day month weekday (0 9 * * 1-5 = weekdays at 9). @daily and @hourly work too."}><input className="sched-mono" value={draft.cron} onChange={event => set("cron", event.target.value)} spellCheck={false} /></Field>}
        <Field label={ko ? "시간대" : "Time zone"}><input list="sched-zones" value={draft.timeZone} onChange={event => set("timeZone", event.target.value)} spellCheck={false} /><datalist id="sched-zones">{zones.map(zone => <option key={zone} value={zone} />)}</datalist></Field>
        <div className={`sched-preview ${ruleError || tooOften ? "error" : ""}`} aria-live="polite">
          <CalendarClock size={15} />
          {ruleError ? <span>{ruleError}</span> : tooOften ? <span>{ko ? `이 플랜에서는 실행 간격이 ${minutesWords(minInterval, true)} 이상이어야 합니다.` : `This plan needs at least ${minutesWords(minInterval, false)} between runs.`}</span>
            : preview.length ? <span>{rule ? <strong>{describeRule(rule, ko)}</strong> : null}{rule ? " · " : ""}{ko ? "다음 실행 " : "Next "}{preview.map(at => formatIn(at, draft.timeZone, ko)).join(", ")}</span> : <span>{ko ? "실행 시각을 정해 주세요." : "Choose when it runs."}</span>}
        </div>
      </div>

      <button type="button" className="sched-disclosure" aria-expanded={conditions} onClick={() => setConditions(!conditions)}><Repeat size={14} />{ko ? "조건" : "Conditions"}{(draft.runCondition || draft.stopCondition) && <em>{ko ? "설정됨" : "On"}</em>}</button>
      <Collapse open={conditions} lazy><div className="sched-group">
        <Field label={ko ? "실행 조건" : "Run only if"} hint={ko ? "실행할 때마다 모델이 먼저 확인합니다. 맞지 않으면 그 실행은 채팅에서 지워지고 알림도 가지 않습니다." : "The model checks this first at every run. When it does not hold, that run is removed from the chat and nobody is notified."}><textarea className="short" value={draft.runCondition} maxLength={4000} onChange={event => set("runCondition", event.target.value)} placeholder={ko ? "예: 비 소식이 있을 때만" : "e.g. only when rain is forecast"} /></Field>
        <Field label={ko ? "종료 조건" : "Stop when"} hint={ko ? "이 조건이 충족되면 모델이 작업을 끝냅니다." : "The model ends the task once this holds."}><textarea className="short" value={draft.stopCondition} maxLength={4000} onChange={event => set("stopCondition", event.target.value)} placeholder={ko ? "예: 택배가 배송 완료되면" : "e.g. once the package is delivered"} /></Field>
        {task?.memo && <Field label={ko ? "지난 실행이 남긴 메모" : "Note from the last run"}><p className="sched-memo">{task.memo}</p></Field>}
      </div></Collapse>

      <button type="button" className="sched-disclosure" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}><Clock3 size={14} />{ko ? "종료·알림" : "Ending, notifications"}</button>
      <Collapse open={advanced} lazy><div className="sched-group">
        <Field label={ko ? "종료 시각" : "End at"}><input type="datetime-local" value={draft.endsAt} onChange={event => set("endsAt", event.target.value)} /></Field>
        <Field label={ko ? "최대 실행 횟수" : "Most runs"}><input className="sched-number" type="number" min={1} value={draft.maxRuns} placeholder={ko ? "제한 없음" : "No limit"} onChange={event => set("maxRuns", event.target.value)} /></Field>
        <Field label={ko ? "결과 알림" : "Notify"} className="row"><button type="button" role="switch" aria-checked={draft.notify} aria-label={ko ? "결과 알림" : "Notify"} className={`toggle ${draft.notify ? "on" : ""}`} onClick={() => set("notify", !draft.notify)}><i /></button></Field>
      </div></Collapse>

      {task && <section className="sched-history">
        <header><History size={14} /><span>{ko ? "실행 기록" : "Runs"}</span></header>
        {runs === null ? <p className="sched-empty"><LoaderCircle size={14} className="spin" /></p> : runs.length ? <ul>{runs.map(run => <li key={run.id} className={`sched-run ${run.status}`}>
          <StatusIcon status={run.status} />
          <div><strong>{STATUS_WORDS[run.status]?.[ko ? 0 : 1] ?? run.status}</strong><small>{formatIn(run.startedAt, task.timeZone, ko)}{run.error ? ` · ${run.error}` : run.note ? ` · ${run.note}` : ""}</small></div>
          {run.conversationId && run.status !== "skipped" && <button type="button" className="subtle-action" onClick={() => onOpenConversation(run.conversationId!)}>{ko ? "채팅" : "Chat"}</button>}
        </li>)}</ul> : <p className="sched-empty">{ko ? "아직 실행된 적이 없습니다." : "No runs yet."}</p>}
      </section>}
    </div>
    {(error || notice) && <p className={`sched-status ${error ? "error" : ""}`} role="status">{error || notice}</p>}
    <footer className="sched-editor-foot">
      {task && <button type="button" className="sched-danger" disabled={busy !== ""} onClick={() => void remove()}><Trash2 size={14} />{ko ? "삭제" : "Delete"}</button>}
      <span className="sched-spacer" />
      {task && <button type="button" className="secondary-button" disabled={busy !== "" || dirty} title={dirty ? (ko ? "먼저 저장해 주세요" : "Save first") : undefined} onClick={() => void runNow()}>{busy === "run" ? <LoaderCircle size={14} className="spin" /> : <Play size={14} />}{ko ? "지금 실행" : "Run now"}</button>}
      <button type="button" className="save-button" disabled={busy !== "" || (task !== undefined && !dirty)} onClick={() => void save()}>{busy === "save" ? <LoaderCircle size={14} className="spin" /> : null}{task ? (ko ? "변경 사항 저장" : "Save changes") : (ko ? "예약하기" : "Schedule")}</button>
    </footer>
  </div>;
}

// ------------------------------------------------------------------ the screen

/**
 * Every scheduled task of the account in one place: tasks that prompt or wake a chat, tasks that start a new chat each
 * time and the agent's own wakeups. A list on the left, the chosen task's editor and runs on the right (one at a time
 * on a phone).
 */
export function ScheduledTasksManager({ ko, onClose, chats, models, currentConversationId, currentModelId, focusId, focusConversationId, onOpenConversation, onCountChange }: {
  ko: boolean; onClose: () => void; chats: ConversationSummary[]; models: ModelConfig[]; currentConversationId?: string; currentModelId?: string; focusId?: string; focusConversationId?: string;
  onOpenConversation: (id: string) => void; onCountChange?: (active: number) => void;
}) {
  const ref = useModalFocus(onClose);
  const { dialog, confirm } = useMessageDialog(ko);
  const [tasks, setTasks] = useState<ScheduleView[] | null>(null);
  const [access, setAccess] = useState<{ enabled: boolean; minIntervalMinutes: number }>({ enabled: true, minIntervalMinutes: 30 });
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [onlyChat, setOnlyChat] = useState(focusConversationId || "");
  const [selected, setSelected] = useState<string | "new" | undefined>(focusId);
  const [wide, setWide] = useState(true);
  const [created, setCreated] = useState("");
  const tabs = useSlidingThumb<HTMLDivElement>();
  const now = useNow();
  const paneRef = useSwapAnimation<HTMLDivElement>(wide ? selected ?? "" : selected ? "detail" : "list", wide ? "fade" : selected ? "forward" : "back");
  const countRef = useRef(onCountChange); countRef.current = onCountChange;

  const load = useCallback(async () => {
    try {
      const body = await api<{ access: { enabled: boolean; minIntervalMinutes: number }; schedules: ScheduleView[] }>("/api/schedules");
      setAccess(body.access); setTasks(body.schedules); setError("");
      countRef.current?.(body.schedules.filter(task => task.enabled).length);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); setTasks(current => current ?? []); }
  }, []);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 15_000); return () => window.clearInterval(timer); }, [load]);
  useEffect(() => { const measure = () => setWide(window.innerWidth >= 860); measure(); window.addEventListener("resize", measure); return () => window.removeEventListener("resize", measure); }, []);

  const visible = (tasks || []).filter(task => (!onlyChat || task.conversationId === onlyChat || task.sourceConversationId === onlyChat) && (filter === "all" || (filter === "off" ? !task.enabled : filter === "agent" ? task.target === "agent" : task.target !== "agent")));
  const current = selected && selected !== "new" ? tasks?.find(task => task.id === selected) : undefined;
  useEffect(() => { if (wide && !selected && visible[0]) setSelected(visible[0].id); }, [wide, selected, visible]);
  const counts = { all: tasks?.length ?? 0, chat: tasks?.filter(task => task.target !== "agent").length ?? 0, agent: tasks?.filter(task => task.target === "agent").length ?? 0, off: tasks?.filter(task => !task.enabled).length ?? 0 };

  async function quickToggle(task: ScheduleView) {
    try { const body = await api<{ schedule: ScheduleView }>("/api/schedules", { method: "PATCH", body: JSON.stringify({ id: task.id, enabled: !task.enabled }) }); setTasks(list => list?.map(item => item.id === task.id ? body.schedule : item) ?? null); void load(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  const saved = (task: ScheduleView) => { if (selected === "new") setCreated(task.id); setTasks(list => list ? (list.some(item => item.id === task.id) ? list.map(item => item.id === task.id ? task : item) : [task, ...list]) : [task]); setSelected(task.id); void load(); };
  const deleted = (id: string) => { setTasks(list => list?.filter(item => item.id !== id) ?? null); setSelected(undefined); void load(); };
  const filterChat = onlyChat ? chats.find(chat => chat.id === onlyChat)?.title || (tasks || []).find(task => task.conversationId === onlyChat)?.conversationTitle : undefined;

  const list = <div className="sched-list-pane">
    <div className="sched-tabs sliding-tabs" ref={tabs} role="tablist" aria-label={ko ? "작업 보기" : "Show"}>
      {(["all", "chat", "agent", "off"] as Filter[]).map(item => <button key={item} type="button" role="tab" aria-selected={filter === item} className={filter === item ? "active" : ""} onClick={() => setFilter(item)}>{item === "all" ? (ko ? "전체" : "All") : item === "chat" ? (ko ? "채팅" : "Chats") : item === "agent" ? (ko ? "에이전트" : "Agent") : (ko ? "꺼짐" : "Off")}<em>{counts[item]}</em></button>)}
    </div>
    {onlyChat && <div className="sched-chat-filter"><MessageSquare size={13} /><span>{filterChat || (ko ? "이 채팅" : "This chat")}</span><button type="button" className="sched-icon" aria-label={ko ? "모든 채팅 보기" : "Show every chat"} title={ko ? "모든 채팅 보기" : "Show every chat"} onClick={() => setOnlyChat("")}><X size={13} /></button></div>}
    {tasks === null ? <p className="sched-empty"><LoaderCircle size={16} className="spin" /></p> : visible.length ? <ul className="sched-list">{visible.map(task => {
      const target = targetOf(task);
      const line = !task.enabled ? (task.endReason ? END_WORDS[task.endReason][ko ? 0 : 1] : (ko ? "일시 중지됨" : "Paused")) : task.lastStatus === "running" ? (ko ? "실행 중" : "Running") : task.nextRunAt ? `${ko ? "다음" : "Next"} ${formatIn(task.nextRunAt, task.timeZone, ko)} · ${relative(task.nextRunAt, ko, now)}` : "";
      return <li key={task.id} className={`${selected === task.id ? "selected" : ""} ${task.enabled ? "" : "off"}`}>
        <button type="button" className="sched-row" onClick={() => setSelected(task.id)}>
          <span className={`sched-row-icon ${task.mode === "wake" && target !== "agent" ? "wake" : ""}`}>{task.mode === "wake" && target !== "agent" ? <AlarmClock size={16} /> : <TargetIcon target={target} />}</span>
          <span className="sched-row-text"><strong>{task.title}</strong><small>{timingWords(task, ko)}{target === "chat" ? ` · ${task.conversationMissing ? (ko ? "삭제된 채팅" : "deleted chat") : task.conversationTitle || ""}` : target === "new_chat" ? ` · ${ko ? "새 채팅" : "new chat"}` : ` · ${ko ? "에이전트" : "agent"}`}</small>{task.modelId && <small className="sched-row-model">{models.find(model => model.id === task.modelId)?.name || task.modelId}</small>}<small className="sched-row-next">{task.lastStatus && task.lastStatus !== "running" && task.enabled ? <span className={`sched-dot ${task.lastStatus}`} /> : null}{line}</small></span>
        </button>
        <button type="button" role="switch" aria-checked={task.enabled} aria-label={`${task.title} · ${task.enabled ? (ko ? "켜짐" : "on") : (ko ? "꺼짐" : "off")}`} className={`toggle small ${task.enabled ? "on" : ""}`} onClick={() => void quickToggle(task)}><i /></button>
      </li>;
    })}</ul> : <div className="sched-empty-state"><AlarmClock size={28} /><p>{tasks.length ? (ko ? "이 보기에 해당하는 작업이 없습니다." : "Nothing here.") : (ko ? "아직 예약된 작업이 없습니다. 채팅에서 \"매일 아침 9시에 날씨 알려줘\"처럼 부탁하거나 새 작업을 만들어 보세요." : "Nothing scheduled yet. Ask in a chat, e.g. \"tell me the weather every morning at 9\", or create a task.")}</p></div>}
  </div>;

  const detail = selected ? <Editor key={selected} ko={ko} task={current} chats={chats} models={models} minInterval={access.minIntervalMinutes} currentConversationId={onlyChat || currentConversationId} currentModelId={currentModelId} justCreated={selected === created}
    onSaved={saved} onDeleted={deleted} onBack={wide ? undefined : () => setSelected(undefined)} onOpenConversation={id => { onOpenConversation(id); onClose(); }} confirm={confirm} />
    : <div className="sched-placeholder"><CalendarClock size={30} /><p>{ko ? "작업을 고르거나 새로 만드세요." : "Choose a task or create one."}</p></div>;

  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer sched-layer" role="dialog" aria-modal="true" aria-label={ko ? "예약 작업" : "Scheduled tasks"}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-hidden="true" />
    <section className="harness-dialog sched-dialog">
      <header>
        <div><h2>{ko ? "예약 작업" : "Scheduled tasks"}</h2><p>{ko ? "정한 시간마다 채팅이나 에이전트에 지시를 보내거나 깨웁니다. 조건이 맞을 때만 실행하거나 스스로 끝나게 할 수도 있습니다." : "Send prompts to a chat or the agent, or wake them, on a schedule; run only while a condition holds or end by themselves."}</p></div>
        <div className="sched-head-actions">
          {access.enabled && <button type="button" className="save-button" onClick={() => setSelected("new")}><Plus size={15} />{ko ? "새 작업" : "New task"}</button>}
          <button type="button" onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button>
        </div>
      </header>
      {error && <p className="sched-status error" role="alert">{error}</p>}
      {!access.enabled ? <div className="sched-empty-state"><AlarmClock size={28} /><p>{ko ? "현재 플랜에서는 예약 작업을 쓸 수 없습니다. 관리자에게 문의해 주세요." : "Your plan does not include scheduled tasks. Ask an administrator."}</p></div>
        : <div className={`sched-body ${wide ? "wide" : "narrow"}`} ref={paneRef}>{wide ? <>{list}{detail}</> : selected ? detail : list}</div>}
    </section>
    {dialog}
  </div>, document.body);
}

/** The line above a message a scheduled task put into the chat. */
export function ScheduledMessageMark({ ko, mark }: { ko: boolean; mark: { id: string; title: string; mode?: "prompt" | "wake" } }) {
  const open = useContext(ScheduledTaskOpener);
  const content = <>{mark.mode === "wake" ? <AlarmClock size={13} /> : <CalendarClock size={13} />}<span>{mark.mode === "wake" ? (ko ? "예약된 깨우기" : "Scheduled wake-up") : (ko ? "예약 작업" : "Scheduled task")}</span><strong>{mark.title}</strong></>;
  return open ? <button type="button" className="scheduled-mark" onClick={() => open(mark.id)} title={ko ? "예약 작업 열기" : "Open the scheduled task"}>{content}</button> : <span className="scheduled-mark">{content}</span>;
}
