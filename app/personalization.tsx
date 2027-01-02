"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Bot, Brain, FileText, History, LoaderCircle, MessageCircle, Pencil, Plus, RotateCcw, Settings2, Trash2, UserRound, X, type LucideIcon } from "lucide-react";
import { DEFAULT_PERSONAL_SWITCHES, DEFAULT_PERSONALIZATION, defaultSummaryPrompt, MAX_MEMORY_LENGTH, MAX_PERSONAL_INSTRUCTIONS, MAX_PERSONAL_NAME, MAX_SUMMARY_PROMPT, partAvailable, PERSONAL_PARTS, PERSONAL_SCOPES, scopeCovers, type MemoryEntry, type PersonalizationSettings, type PersonalPart, type PersonalScope, type PersonalSwitches } from "@/lib/personalization";
import type { ModelConfig } from "@/lib/types";
import { useMessageDialog } from "./message-dialog";
import { animateRemove, Collapse, useSlidingThumb } from "./motion";
import { SelectMenu } from "./select-menu";
import "./personalization.css";

async function request<T>(url: string, method = "GET", body?: unknown, keepalive = false): Promise<T> {
  const response = await fetch(url, { method, cache: "no-store", keepalive, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || `${response.status}`);
  return value as T;
}

const SCOPE_LABELS: Record<PersonalScope, { ko: string; en: string }> = { off: { ko: "끄기", en: "Off" }, chat: { ko: "채팅만", en: "Chats" }, agent: { ko: "에이전트만", en: "Agent" }, both: { ko: "둘 다", en: "Both" } };

function ScopeControl({ ko, label, value, onChange }: { ko: boolean; label: string; value: PersonalScope; onChange: (value: PersonalScope) => void }) {
  const ref = useSlidingThumb<HTMLDivElement>();
  return <div className="personal-scope sliding-tabs" ref={ref} role="radiogroup" aria-label={ko ? `${label} 적용 범위` : `Where ${label} applies`}>
    {PERSONAL_SCOPES.map(scope => <button key={scope} type="button" role="radio" aria-checked={value === scope} className={value === scope ? "active" : ""} onClick={() => onChange(scope)}>{ko ? SCOPE_LABELS[scope].ko : SCOPE_LABELS[scope].en}</button>)}
  </div>;
}

function Section({ icon: Icon, title, description, control, children }: { icon: LucideIcon; title: string; description: string; control: ReactNode; children?: ReactNode }) {
  return <section className="personal-card"><header><Icon size={19} /><div><h2>{title}</h2><p>{description}</p></div>{control}</header>{children}</section>;
}

type Store = "chat" | "agent";
const PAGE = 50;

/** What models remember, to read and correct. */
function Memories({ ko, agentEnabled, scope }: { ko: boolean; agentEnabled: boolean; scope: PersonalScope }) {
  const { dialog, confirm } = useMessageDialog(ko);
  const [memories, setMemories] = useState<Record<Store, MemoryEntry[]>>(), [store, setStore] = useState<Store>("chat"), [shown, setShown] = useState(PAGE);
  const [draft, setDraft] = useState(""), [editing, setEditing] = useState<{ id: string; text: string }>(), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const tabs = useSlidingThumb<HTMLDivElement>(), listRef = useRef<HTMLUListElement>(null);
  const load = useCallback(() => request<{ memories: Record<Store, MemoryEntry[]> }>("/api/personalization?memories=1").then(body => setMemories(body.memories)).catch(caught => setError(caught.message)), []);
  // Models write here too, so the list is read again when the window comes back.
  useEffect(() => { void load(); window.addEventListener("focus", load); return () => window.removeEventListener("focus", load); }, [load]);
  const entries = memories?.[store] || [], off = !scopeCovers(scope, store);
  async function act(task: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await task(); await load(); return true; } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); return false; } finally { setBusy(false); }
  }
  async function add(event: FormEvent) { event.preventDefault(); if (draft.trim() && await act(() => request("/api/personalization/memories", "POST", { store, text: draft }))) setDraft(""); }
  async function remove(id: string) { await act(async () => { await request("/api/personalization/memories", "DELETE", { store, id }); await animateRemove(listRef.current?.querySelector(`[data-memory="${CSS.escape(id)}"]`)); }); }
  async function clear() {
    if (await confirm({ tone: "danger", title: ko ? "기억 모두 삭제" : "Delete all memories", message: store === "agent" ? (ko ? `에이전트의 기억 ${entries.length}개를 삭제합니다. 작업판의 기억에서도 사라지며 되돌릴 수 없습니다.` : `Deletes the agent's ${entries.length} memories, also from its workboard. This cannot be undone.`) : (ko ? `채팅의 기억 ${entries.length}개를 삭제합니다. 되돌릴 수 없습니다.` : `Deletes the ${entries.length} memories of your chats. This cannot be undone.`), confirmLabel: ko ? "모두 삭제" : "Delete all" }))
      await act(() => request("/api/personalization/memories", "DELETE", { store, all: true }));
  }
  const tab = (value: Store, Icon: LucideIcon, label: string) => <button type="button" role="tab" aria-selected={store === value} className={store === value ? "active" : ""} onClick={() => { setStore(value); setEditing(undefined); setShown(PAGE); setError(""); }}><Icon size={15} /><span>{label}</span>{memories && <em>{memories[value].length}</em>}</button>;
  return <div className="personal-memories">
    {dialog}
    <div className="personal-memory-bar">
      <div className="personal-scope sliding-tabs" ref={tabs} role="tablist" aria-label={ko ? "메모리 종류" : "Kind of memory"}>{tab("chat", MessageCircle, ko ? "메인 채팅 메모리" : "Chats")}{agentEnabled && tab("agent", Bot, ko ? "에이전트 메모리" : "Agent")}</div>
      {entries.length > 0 && <button type="button" className="subtle-action" disabled={busy} onClick={() => void clear()}><Trash2 size={14} />{ko ? "모두 삭제" : "Delete all"}</button>}
    </div>
    <p className="personal-note">{off ? (ko ? "지금은 꺼져 있어 모델에게 전달하지 않습니다. 저장된 기억은 그대로 남습니다." : "Switched off now, so models do not see these. They stay saved.")
      : store === "agent" ? (ko ? "에이전트와 서브에이전트가 함께 읽고 씁니다. 작업판의 기억과 같은 내용입니다." : "Read and written by the agent and its subagents; the same memories as on its workboard.")
      : (ko ? "일반 채팅의 모델이 읽고 스스로 저장·수정·삭제합니다. 임시 채팅은 읽기만 합니다." : "Models in ordinary chats read these and save, correct and remove them on their own. Temporary chats only read.")}</p>
    <form className="personal-memory-add" onSubmit={add}><input value={draft} maxLength={MAX_MEMORY_LENGTH} onChange={event => setDraft(event.target.value)} placeholder={ko ? "모델이 기억할 내용을 직접 추가" : "Add something to remember"} aria-label={ko ? "새 기억" : "New memory"} /><button type="submit" className="secondary-button" disabled={busy || !draft.trim()}><Plus size={15} />{ko ? "추가" : "Add"}</button></form>
    {error && <p className="personal-error" role="alert">{error}</p>}
    {!memories ? !error && <p className="personal-empty"><LoaderCircle className="spin" size={16} /></p> : !entries.length ? <p className="personal-empty">{ko ? "아직 저장된 기억이 없습니다." : "Nothing is remembered yet."}</p> : <ul ref={listRef} key={store} className="motion-fade">
      {entries.slice(0, shown).map(entry => <li key={entry.id} data-memory={entry.id}>
        {editing?.id === entry.id ? <form onSubmit={event => { event.preventDefault(); void act(() => request("/api/personalization/memories", "PATCH", { store, id: entry.id, text: editing.text })).then(saved => { if (saved) setEditing(undefined); }); }}>
          <textarea autoFocus rows={3} maxLength={store === "chat" ? MAX_MEMORY_LENGTH : undefined} value={editing.text} aria-label={ko ? "기억 수정" : "Edit memory"} onChange={event => setEditing({ id: entry.id, text: event.target.value })} />
          <div><button type="button" className="secondary-button" onClick={() => setEditing(undefined)}>{ko ? "취소" : "Cancel"}</button><button type="submit" className="save-button" disabled={busy || !editing.text.trim()}>{ko ? "저장" : "Save"}</button></div>
        </form> : <><div><p>{entry.text}</p><small>{new Date(entry.updatedAt).toLocaleDateString(ko ? "ko-KR" : "en-US", { dateStyle: "medium" })}</small></div>
          <button type="button" title={ko ? "수정" : "Edit"} aria-label={ko ? "기억 수정" : "Edit memory"} onClick={() => setEditing({ id: entry.id, text: entry.text })}><Pencil size={15} /></button>
          <button type="button" className="danger" title={ko ? "삭제" : "Delete"} aria-label={ko ? "기억 삭제" : "Delete memory"} disabled={busy} onClick={() => void remove(entry.id)}><Trash2 size={15} /></button></>}
      </li>)}
    </ul>}
    {entries.length > shown && <button type="button" className="subtle-action personal-more" onClick={() => setShown(value => value + PAGE)}>{ko ? `더 보기 · ${entries.length - shown}` : `Show more · ${entries.length - shown}`}</button>}
  </div>;
}

/** Personalization as a view of its own in the main area. Changes are saved as they are made. */
export function PersonalizationView({ ko, initial, agentEnabled, models, onSaved, onClose }: { ko: boolean; initial: PersonalizationSettings; agentEnabled: boolean; models: ModelConfig[]; onSaved: (settings: PersonalizationSettings) => void; onClose: () => void }) {
  const [settings, setSettings] = useState(initial), [status, setStatus] = useState<"" | "saving" | "saved" | "failed">(""), [problem, setProblem] = useState("");
  const pending = useRef<Partial<PersonalizationSettings>>({}), timer = useRef<number | undefined>(undefined), saved = useRef(onSaved); saved.current = onSaved;
  const running = useRef<Promise<void>>(Promise.resolve()), shown = useRef(initial), stored = useRef(initial); shown.current = settings;
  const flush = useCallback((leaving = false) => {
    window.clearTimeout(timer.current);
    const patch = pending.current;
    if (!Object.keys(patch).length) return;
    pending.current = {};
    // Opened again before the server has answered, the view starts with what was typed here.
    if (leaving) saved.current(shown.current);
    // One save at a time and in order, so an older text never lands on a newer one.
    const send = async () => {
      try { const body = await request<{ settings: PersonalizationSettings }>("/api/personalization", "PUT", { settings: patch }, leaving && JSON.stringify(patch).length < 15_000); stored.current = body.settings; saved.current(body.settings); if (!Object.keys(pending.current).length) { setStatus("saved"); setProblem(""); } }
      catch (caught) { if (leaving) saved.current(stored.current); pending.current = { ...patch, ...pending.current }; setStatus("failed"); setProblem(caught instanceof Error ? caught.message : String(caught)); }
    };
    running.current = leaving ? send() : running.current.then(send);
  }, []);
  const change = (patch: Partial<PersonalizationSettings>, soon = false) => {
    setSettings(current => ({ ...current, ...patch })); pending.current = { ...pending.current, ...patch }; setStatus("saving");
    window.clearTimeout(timer.current); timer.current = window.setTimeout(() => flush(), soon ? 0 : 700);
  };
  useEffect(() => { const leave = () => flush(true); window.addEventListener("pagehide", leave); return () => { window.removeEventListener("pagehide", leave); flush(true); }; }, [flush]);
  const scope = (part: PersonalPart, label: string) => { const key = `${part}Scope` as const; return <ScopeControl ko={ko} label={label} value={settings[key]} onChange={value => change({ [key]: value }, true)} />; };
  const standard = defaultSummaryPrompt(ko ? "ko" : "en"), missingModel = settings.summaryModelId && !models.some(model => model.id === settings.summaryModelId);
  return <div className="personal-view">
    <header className="personal-head"><h1>{ko ? "개인화" : "Personalization"}</h1>
      <span className={`personal-status ${status}`} role="status">{status === "saving" ? (ko ? "저장 중" : "Saving") : status === "saved" ? (ko ? "저장됨" : "Saved") : status === "failed" ? <>{ko ? "저장하지 못했습니다" : "Not saved"}{problem && `: ${problem}`}<button type="button" className="subtle-action" onClick={() => { setStatus("saving"); flush(); }}>{ko ? "다시 시도" : "Retry"}</button></> : ""}</span>
      <button type="button" className="personal-close" title={ko ? "닫기" : "Close"} aria-label={ko ? "개인화 닫기" : "Close personalization"} onClick={onClose}><X size={20} /></button></header>
    <div className="personal-body"><div className="personal-column">
      <p className="personal-intro">{ko ? "모든 모델이 나를 어떻게 부르고, 무엇을 지키고, 무엇을 기억할지 정합니다. 채팅별로는 입력창의 + 메뉴에서 끌 수 있습니다." : "How every model addresses you, what it follows and what it remembers. Single chats can switch parts off from the composer's + menu."}</p>

      <Section icon={UserRound} title={ko ? "사용자 이름" : "Your name"} description={ko ? "모델이 나를 부를 이름입니다. 비워 두면 아무것도 전달하지 않습니다." : "What models call you. Left empty, nothing is said about it."} control={scope("name", ko ? "사용자 이름" : "your name")}>
        <input className="personal-field" value={settings.name} maxLength={MAX_PERSONAL_NAME} autoComplete="off" aria-label={ko ? "사용자 이름" : "Your name"} placeholder={ko ? "예: 호연" : "e.g. Alex"} onChange={event => change({ name: event.target.value })} />
      </Section>

      <Section icon={FileText} title={ko ? "모델 기본 지침" : "Standing instructions"} description={ko ? "모든 모델의 시스템 프롬프트 뒤에 붙습니다. 모델은 읽기만 합니다. 꺼도 쓴 내용은 남습니다." : "Added after every model's system prompt. Models only read it. Switching it off keeps the text."} control={scope("instructions", ko ? "모델 기본 지침" : "standing instructions")}>
        <textarea className="personal-field" rows={8} value={settings.instructions} maxLength={MAX_PERSONAL_INSTRUCTIONS} aria-label={ko ? "모델 기본 지침" : "Standing instructions"} placeholder={ko ? "예: 결론부터 짧게 답해 주세요. 코드는 TypeScript로 보여 주세요." : "e.g. Start with the conclusion and keep it short. Show code in TypeScript."} onChange={event => change({ instructions: event.target.value })} />
        <small className="personal-count">{settings.instructions.length.toLocaleString()} / {MAX_PERSONAL_INSTRUCTIONS.toLocaleString()}</small>
      </Section>

      <Section icon={Brain} title={ko ? "개인화 메모리" : "Memory"} description={ko ? "모델이 나에 대해 기억해 둔 내용입니다. 직접 고치거나 지울 수 있습니다." : "What models remember about you. You can correct or delete any of it."} control={scope("memory", ko ? "개인화 메모리" : "memory")}>
        <Memories ko={ko} agentEnabled={agentEnabled} scope={settings.memoryScope} />
      </Section>

      <Section icon={History} title={ko ? "기존 채팅 참조" : "Earlier chats"} description={ko ? "모델이 지난 채팅을 찾아 읽을 수 있게 합니다. 내용은 요약해서 전달하며, 도구 기록과 추론은 빼고 대화만 요약합니다. 임시 채팅과 에이전트 대화는 참조하지 않습니다." : "Lets models find and read your earlier chats. They get a summary made from what was said only, without tool records and reasoning. Temporary chats and the agent's are left out."} control={scope("reference", ko ? "기존 채팅 참조" : "earlier chats")}>
        <Collapse open={settings.referenceScope !== "off"}><div className="personal-reference">
          <div className="personal-row"><div><strong>{ko ? "요약 모델" : "Summarizing model"}</strong><small>{ko ? "고르면 어떤 채팅에서든 이 모델이 요약합니다. 채팅 내용이 이 모델의 서버로 전송됩니다." : "Once chosen, this model summarizes for every chat. The chat's text is sent to its server."}</small></div>
            <SelectMenu label={ko ? "요약 모델" : "Summarizing model"} value={settings.summaryModelId} onChange={value => change({ summaryModelId: value }, true)} options={[{ value: "", label: ko ? "사용 중인 모델 (기본값)" : "The chat's model (default)" }, ...(missingModel ? [{ value: settings.summaryModelId, label: ko ? "삭제된 모델" : "Removed model" }] : []), ...models.map(model => ({ value: model.id, label: model.name }))]} /></div>
          {missingModel && <p className="personal-error" role="alert">{ko ? "고른 모델을 더 이상 쓸 수 없어 지난 채팅을 읽지 못합니다. 다른 모델을 골라 주세요." : "The chosen model can no longer be used, so earlier chats cannot be read. Choose another one."}</p>}
          <div className="personal-row"><div><strong>{ko ? "요약 시스템 프롬프트" : "Summarizing system prompt"}</strong><small>{ko ? "비워 두면 기본 프롬프트를 씁니다." : "Left empty, the default is used."}</small></div>
            <button type="button" className="subtle-action" disabled={!settings.summaryPrompt} onClick={() => change({ summaryPrompt: "" }, true)}><RotateCcw size={14} />{ko ? "기본값으로" : "Use default"}</button></div>
          <textarea className="personal-field" rows={8} maxLength={MAX_SUMMARY_PROMPT} value={settings.summaryPrompt || standard} aria-label={ko ? "요약 시스템 프롬프트" : "Summarizing system prompt"} onChange={event => change({ summaryPrompt: event.target.value === standard ? "" : event.target.value })} />
        </div></Collapse>
      </Section>
    </div></div>
  </div>;
}

/** What the composer knows about personalization: this chat's switches, and a prompt kept from another model. */
export type PersonalMenu = {
  settings: PersonalizationSettings; switches: PersonalSwitches; temporary: boolean;
  onSwitch: (part: PersonalPart, value: boolean) => void; onOpen: () => void;
  kept?: { kind: "own" | "gone"; modelName: string; onLoad: () => void; onDelete: () => void };
};
export const PersonalMenuContext = createContext<PersonalMenu>({ settings: DEFAULT_PERSONALIZATION, switches: DEFAULT_PERSONAL_SWITCHES, temporary: false, onSwitch: () => undefined, onOpen: () => undefined });

const PARTS: Record<PersonalPart, { icon: LucideIcon; ko: [string, string]; en: [string, string] }> = {
  name: { icon: UserRound, ko: ["사용자 이름", "나를 부를 이름"], en: ["Your name", "What the model calls you"] },
  instructions: { icon: FileText, ko: ["모델 기본 지침", "모든 모델에 전달하는 지침"], en: ["Standing instructions", "What you ask of every model"] },
  memory: { icon: Brain, ko: ["메모리", "나에 대한 기억을 읽고 씀"], en: ["Memory", "Reads and writes what it knows about you"] },
  reference: { icon: History, ko: ["기존 채팅 참조", "지난 채팅을 찾아 요약해 읽음"], en: ["Earlier chats", "Finds and summarizes your earlier chats"] },
};

/** The "Personalization" list of the composer's + menu. A part switched off for chats as a whole cannot be switched on here. */
export function PersonalMenuRows({ ko }: { ko: boolean }) {
  const { settings, switches, temporary, onSwitch, onOpen } = useContext(PersonalMenuContext);
  return <>
    {PERSONAL_PARTS.map(part => {
      const { icon: Icon, ...words } = PARTS[part], [label, description] = ko ? words.ko : words.en;
      const empty = part === "name" && !settings.name.trim() || part === "instructions" && !settings.instructions.trim();
      const available = partAvailable(settings, part, "chat") && !empty, on = available && switches[part];
      const note = !partAvailable(settings, part, "chat") ? (ko ? "개인화에서 꺼져 있음" : "Off in Personalization") : empty ? (ko ? "개인화에 쓴 내용이 없음" : "Nothing written in Personalization") : part === "memory" && temporary ? (ko ? "임시 채팅에서는 읽기만 함" : "Read only in a temporary chat") : description;
      return <div key={part} className={`tool-toggle-row personal-toggle-row ${available ? "" : "unavailable"}`}><Icon size={17} /><span><strong>{label}</strong><small>{note}</small></span><button type="button" role="switch" aria-label={label} aria-checked={on} disabled={!available} className={`toggle ${on ? "on" : ""}`} onClick={() => onSwitch(part, !on)}><i /></button></div>;
    })}
    <hr className="add-menu-divider" />
    <button type="button" className="add-menu-action" onClick={onOpen}><Settings2 size={17} /><span><strong>{ko ? "개인화 열기" : "Open personalization"}</strong></span></button>
  </>;
}

/** Under the composer: a prompt the person wrote for another model (or one a removed model left) can be used here again. */
export function KeptPromptBanner({ ko }: { ko: boolean }) {
  const { kept } = useContext(PersonalMenuContext);
  if (!kept) return null;
  return <div className="kept-prompt" role="status"><FileText size={14} /><span>{kept.kind === "own"
    ? (ko ? `직접 쓴 시스템 프롬프트를 보관 중입니다 · ${kept.modelName}` : `Your own system prompt is kept · ${kept.modelName}`)
    : (ko ? `사라진 모델의 시스템 프롬프트가 남아 있습니다 · ${kept.modelName}` : `A removed model's system prompt is kept · ${kept.modelName}`)}</span>
    <button type="button" onClick={kept.onLoad}>{ko ? "불러오기" : "Use here"}</button><button type="button" className="danger" onClick={kept.onDelete}>{ko ? "삭제" : "Delete"}</button></div>;
}
