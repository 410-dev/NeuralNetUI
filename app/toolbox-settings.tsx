"use client";

import "./toolbox.css";
import { Cable, CircleAlert, LoaderCircle, Monitor, PackageOpen, Replace, Trash2, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { BUILTIN_TOOL_PROVIDERS, isSkillProvider } from "@/lib/tools/catalog";
import type { ToolLevel, ToolLevels } from "@/lib/tools/levels";
import type { RemovedTool, Replacement, ToolboxUse } from "@/lib/toolbox";
import { readApiResponse } from "@/lib/client-response";
import { useModalFocus } from "@/lib/use-modal-focus";
import { useMessageDialog } from "./message-dialog";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";

type ConnectedTool = { id: string; name: string; kind: "user" | "vm"; enabled: boolean; use: ToolboxUse };
export type ToolboxOverview = { levels: ToolLevels; connected: ConnectedTool[]; removed: RemovedTool[] };

export async function loadToolbox(ko: boolean) { return readApiResponse<ToolboxOverview>(await fetch("/api/toolbox", { cache: "no-store" }), ko ? "ko" : "en"); }

/** The toolbox for forms that need it; undefined until it is loaded (or when it cannot be). */
export function useToolbox(ko: boolean) {
  const [value, setValue] = useState<ToolboxOverview>();
  const reload = useCallback(() => loadToolbox(ko).then(setValue).catch(() => undefined), [ko]);
  useEffect(() => { void reload(); }, [reload]);
  return { toolbox: value, setToolbox: setValue, reload };
}

export const levelLabel = (level: ToolLevel, ko: boolean) => ({ off: ko ? "끔" : "Off", ask: ko ? "항상 물어보기" : "Always ask", ask_writes: ko ? "변경할 때 물어보기" : "Ask before changes", allow: ko ? "자동 허용" : "Allow" })[level];
/** What a tool may do until the account says otherwise. */
export const builtinLevel = (id: string, kind?: "user" | "vm"): ToolLevel => (kind ? kind === "vm" : BUILTIN_TOOL_PROVIDERS.find(item => item.id === id)?.defaultEnabled) ? "ask_writes" : "off";

/** One tool's level in one place. `inherited` is what it follows when nothing is chosen here. */
export function LevelSelect({ ko, label, value, inherited, inheritedLabel, onChange }: { ko: boolean; label: string; value?: ToolLevel; inherited: ToolLevel; inheritedLabel?: string; onChange: (value: ToolLevel | undefined) => void }) {
  return <SelectMenu compact label={label} value={value ?? ""} onChange={next => onChange((next || undefined) as ToolLevel | undefined)}
    options={[{ value: "", label: `${inheritedLabel || (ko ? "기본값" : "Default")} (${levelLabel(inherited, ko)})` }, ...(["off", "ask", "ask_writes", "allow"] as const).map(level => ({ value: level, label: levelLabel(level, ko) }))]} />;
}

/** A removed tool's name; one removed before its name was kept goes by the start of its id. */
export const removedName = (tool: Pick<RemovedTool, "name">, ko: boolean) => tool.name.startsWith("mcp:") ? `${ko ? "이전 도구" : "Earlier tool"} (${tool.name.slice(4)})` : tool.name;
export const usedBy = (use: ToolboxUse, ko: boolean) => [use.agent ? (ko ? "에이전트" : "the agent") : "", ...use.tasks.map(task => task.title)].filter(Boolean);

/** Whether a new connection takes a removed tool's place. Nothing is chosen for the person: `value` stays undefined until they answer. */
export function ReplaceChoice({ ko, removed, value, onChange }: { ko: boolean; removed: RemovedTool[]; value?: Replacement | null; onChange: (value: Replacement | null) => void }) {
  if (!removed.length) return null;
  return <div className="replace-choice" role="radiogroup" aria-label={ko ? "이전 도구 대체" : "Replace a removed tool"}>
    <strong>{ko ? "이전에 쓰던 도구를 대체하나요?" : "Does it replace a tool you had?"}</strong>
    {removed.map(tool => { const picked = value?.toolId === tool.id, names = usedBy(tool.use, ko); return <div key={tool.id} className={`replace-option ${picked ? "active" : ""}`}>
      <button type="button" role="radio" aria-checked={picked} onClick={() => onChange({ toolId: tool.id, keepPermissions: picked ? value!.keepPermissions : false })}><i /><span><b>{ko ? `${removedName(tool, ko)} 대체` : `Replace ${removedName(tool, ko)}`}</b><small>{names.length ? (ko ? `쓰던 곳이 그대로 이어집니다: ${names.join(", ")}` : `Keeps working where it was used: ${names.join(", ")}`) : (ko ? "쓰던 곳이 없습니다." : "It was not in use anywhere.")}</small></span></button>
      {picked && <div className="replace-permission"><span><b>{ko ? "권한도 이어받기" : "Take over its permissions"}</b><small>{value!.keepPermissions ? (ko ? "이전 도구에 준 자동 허용이 새 도구에도 적용됩니다." : "Anything the old tool could do without asking, the new one can too.") : (ko ? "변경하는 작업은 먼저 물어봅니다. 사람이 없는 예약 작업은 승인을 기다리며 멈출 수 있습니다." : "Changes ask first. Scheduled tasks may stop and wait for approval.")}</small></span>
        <button type="button" role="switch" aria-checked={value!.keepPermissions} aria-label={ko ? "권한도 이어받기" : "Take over its permissions"} className={`toggle small ${value!.keepPermissions ? "on" : ""}`} onClick={() => onChange({ toolId: tool.id, keepPermissions: !value!.keepPermissions })}><i /></button></div>}
    </div>; })}
    <div className={`replace-option ${value === null ? "active" : ""}`}><button type="button" role="radio" aria-checked={value === null} onClick={() => onChange(null)}><i /><span><b>{ko ? "새 도구로 추가" : "Add as a new tool"}</b><small>{ko ? "이전 도구의 설정과 권한을 쓰지 않습니다." : "Uses none of the old tool's settings or permissions."}</small></span></button></div>
  </div>;
}

function ReplaceDialog({ ko, tool, candidates, onClose, onDone }: { ko: boolean; tool: RemovedTool; candidates: ConnectedTool[]; onClose: () => void; onDone: (next: ToolboxOverview) => void }) {
  const ref = useModalFocus(onClose);
  const [withId, setWithId] = useState(candidates.length === 1 ? candidates[0].id : ""), [keep, setKeep] = useState<boolean>(), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function submit() {
    setBusy(true); setError("");
    try { onDone(await readApiResponse<ToolboxOverview>(await fetch("/api/toolbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "replace", toolId: tool.id, withId, keepPermissions: keep }) }), ko ? "ko" : "en")); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); setBusy(false); }
  }
  const choices = [{ keep: true, title: ko ? "이어받기" : "Take them over", text: ko ? "이전 도구에 준 자동 허용을 새 도구에도 그대로 적용합니다." : "What the old tool could do without asking, the new one can too." }, { keep: false, title: ko ? "이어받지 않기" : "Do not take them over", text: ko ? "새 도구의 지금 권한을 씁니다. 정한 것이 없으면 변경할 때 물어봅니다." : "The new tool keeps its own permissions; without any it asks before changes." }];
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer mcp-modal-layer" role="dialog" aria-modal="true" aria-label={ko ? "도구 대체" : "Replace tool"}><button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-label={ko ? "닫기" : "Close"} />
    <section className="harness-dialog toolbox-dialog"><header><div><h2>{ko ? `${removedName(tool, ko)} 대체` : `Replace ${removedName(tool, ko)}`}</h2><p>{ko ? "이 도구를 쓰던 에이전트와 예약 작업이 고른 도구를 대신 씁니다." : "The agent and the tasks that used it use the tool you choose instead."}</p></div><button type="button" onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      <div className="toolbox-dialog-body">
        <label className="field"><span>{ko ? "대신할 도구" : "Use instead"}</span><SelectMenu label={ko ? "대신할 도구" : "Use instead"} placeholder={ko ? "도구 선택" : "Choose a tool"} value={withId} onChange={setWithId} options={candidates.map(item => ({ value: item.id, label: item.name }))} /></label>
        <div className="replace-choice" role="radiogroup" aria-label={ko ? "권한" : "Permissions"}><strong>{ko ? "이전 도구의 권한을 이어받을까요?" : "Take over the old tool's permissions?"}</strong>
          {choices.map(choice => <div key={String(choice.keep)} className={`replace-option ${keep === choice.keep ? "active" : ""}`}><button type="button" role="radio" aria-checked={keep === choice.keep} onClick={() => setKeep(choice.keep)}><i /><span><b>{choice.title}</b><small>{choice.text}</small></span></button></div>)}</div>
        {error && <p className="settings-notice" role="alert">{error}</p>}
      </div>
      <footer className="mcp-dialog-actions"><button type="button" className="secondary-button" onClick={onClose}>{ko ? "취소" : "Cancel"}</button><button type="button" className="save-button" disabled={busy || !withId || keep === undefined} onClick={() => void submit()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Replace size={15} />}{ko ? "대체" : "Replace"}</button></footer>
    </section></div>, document.body);
}

/** Settings > Toolbox: every tool of the account with its default level, where it is used, and removed tools. */
export function ToolboxSettings({ ko, disabledToolIds, onLevels, onReplaced }: { ko: boolean; disabledToolIds?: readonly string[]; onLevels: (levels: ToolLevels) => void; onReplaced: () => Promise<void> }) {
  const { toolbox, setToolbox, reload } = useToolbox(ko);
  const { dialog, confirm } = useMessageDialog(ko);
  const [notice, setNotice] = useState(""), [replacing, setReplacing] = useState<RemovedTool>();
  async function change(body: Record<string, unknown>) {
    setNotice("");
    try { const next = await readApiResponse<ToolboxOverview>(await fetch("/api/toolbox", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ko ? "ko" : "en"); setToolbox(next); onLevels(next.levels); }
    catch (problem) { setNotice(problem instanceof Error ? problem.message : String(problem)); void reload(); }
  }
  async function forget(tool: RemovedTool) {
    if (await confirm({ tone: "danger", title: ko ? "목록에서 지우기" : "Forget tool", message: ko ? `${removedName(tool, ko)}의 자리를 지울까요?` : `Forget ${removedName(tool, ko)}?`, detail: ko ? "기억해 둔 권한도 지워져, 나중에 이 도구를 대체할 수 없습니다." : "Its remembered permissions go too, and nothing can take its place later.", confirmLabel: ko ? "지우기" : "Forget" })) await change({ action: "forget", toolId: tool.id });
  }
  const builtins = BUILTIN_TOOL_PROVIDERS.filter(item => !isSkillProvider(item) && !disabledToolIds?.includes(item.id));
  const row = (id: string, name: string, icon: React.ReactNode, kind: "user" | "vm" | undefined, use?: ToolboxUse, off?: boolean) => <li key={id}><span className="toolbox-icon">{icon}</span>
    <div><strong>{name}</strong>{(use || off) && <small>{off ? (ko ? "연결이 꺼져 있음" : "Connection off") : usedBy(use!, ko).length ? (ko ? `사용: ${usedBy(use!, ko).join(", ")}` : `Used by ${usedBy(use!, ko).join(", ")}`) : (ko ? "에이전트와 예약 작업에서 쓰지 않음" : "Not used by the agent or tasks")}</small>}</div>
    <LevelSelect ko={ko} label={ko ? `${name} 기본 권한` : `Default for ${name}`} value={toolbox?.levels[id]} inherited={builtinLevel(id, kind)} inheritedLabel={ko ? "처음 값" : "Built-in"} onChange={level => void change({ action: "level", toolId: id, level: level ?? null })} /></li>;
  return <div className="settings-section toolbox-settings"><SectionTitle icon={<PackageOpen size={19} />} title={ko ? "도구함" : "Toolbox"} description={ko ? "이 계정의 모든 도구와 기본 권한입니다. 채팅·에이전트·예약 작업은 따로 정하지 않은 도구에 이 값을 씁니다." : "Every tool of this account with its default. Chats, the agent and scheduled tasks use it where they do not set their own."} />
    {notice && <p className="settings-notice" role="alert">{notice}</p>}
    {!toolbox ? <div className="mcp-tool-loading"><LoaderCircle className="spin" size={20} />{ko ? "불러오는 중" : "Loading"}</div> : <>
      {toolbox.removed.length > 0 && <section className="toolbox-removed"><h4><CircleAlert size={15} />{ko ? "삭제된 도구" : "Removed tools"}</h4><p>{ko ? "연결은 없어졌지만 자리는 남아 있습니다. 새 도구가 자리를 이어받으면 쓰던 곳이 다시 동작합니다." : "Their connections are gone but their places remain. When another tool takes a place, whatever used it works again."}</p>
        <ul className="toolbox-list">{toolbox.removed.map(tool => { const candidates = toolbox.connected.filter(item => !tool.kind || item.kind === tool.kind), names = usedBy(tool.use, ko); return <li key={tool.id}><span className="toolbox-icon">{tool.kind === "vm" ? <Monitor size={16} /> : <Cable size={16} />}</span><div><strong>{removedName(tool, ko)}</strong><small>{names.length ? (ko ? `필요한 곳: ${names.join(", ")}` : `Needed by ${names.join(", ")}`) : (ko ? "쓰는 곳 없음" : "Not in use")}</small></div>
          <span className="toolbox-actions"><button type="button" className="subtle-action" disabled={!candidates.length} title={candidates.length ? undefined : (ko ? "대신할 도구를 먼저 연결해 주세요" : "Connect a tool to use instead first")} onClick={() => setReplacing(tool)}><Replace size={14} />{ko ? "대체" : "Replace"}</button><button type="button" className="subtle-action danger" aria-label={ko ? `${tool.name} 지우기` : `Forget ${tool.name}`} onClick={() => void forget(tool)}><Trash2 size={14} /></button></span></li>; })}</ul></section>}
      {toolbox.connected.length > 0 && <section><h4>{ko ? "연결한 도구" : "Connected tools"}</h4><ul className="toolbox-list">{toolbox.connected.map(item => row(item.id, item.name, item.kind === "vm" ? <Monitor size={16} /> : <Cable size={16} />, item.kind, item.use, !item.enabled))}</ul></section>}
      <section><h4>{ko ? "기본 도구" : "Built-in tools"}</h4><ul className="toolbox-list">{builtins.map(item => row(item.id, ko ? item.label.ko : item.label.en, <Wrench size={16} />, undefined))}</ul></section>
      <p className="toolbox-note">{ko ? "일반 채팅에서는 켜고 끄기만 이 값을 따릅니다. 채팅의 승인은 지금처럼 각 연결의 도구 권한으로 정합니다." : "In regular chats only on and off follow this. Approval there is set by each connection's tool permissions, as before."}</p>
    </>}
    {dialog}{replacing && toolbox && <ReplaceDialog ko={ko} tool={replacing} candidates={toolbox.connected.filter(item => !replacing.kind || item.kind === replacing.kind)} onClose={() => setReplacing(undefined)} onDone={next => { setToolbox(next); setReplacing(undefined); onLevels(next.levels); void onReplaced().catch(() => undefined); }} />}
  </div>;
}

/** A scheduled agent task's tools: the agent's settings as they are, or a list of its own with a level for each tool. */
export function TaskToolsField({ ko, tools, levels, onChange }: { ko: boolean; tools?: string[]; levels: ToolLevels; onChange: (tools: string[] | undefined, levels: ToolLevels) => void }) {
  const { toolbox } = useToolbox(ko);
  const known = [...(toolbox?.connected ?? []).map(item => ({ id: item.id, name: item.name })), ...BUILTIN_TOOL_PROVIDERS.filter(item => !isSkillProvider(item) && !["code-runner", "location", "multiple-choice", "scheduled-tasks"].includes(item.id)).map(item => ({ id: item.id, name: ko ? item.label.ko : item.label.en }))];
  const missing = toolbox ? (tools ?? []).filter(id => id.startsWith("mcp:") && !toolbox.connected.some(item => item.id === id)) : [];
  const set = (id: string, value: string) => {
    const nextLevels = { ...levels }; delete nextLevels[id];
    if (value === "off") { onChange((tools ?? []).filter(item => item !== id), nextLevels); return; }
    if (value) nextLevels[id] = value as ToolLevel;
    onChange([...new Set([...(tools ?? []), id])], nextLevels);
  };
  return <div className="tool-pick">
    <div className="tool-pick-head"><span>{ko ? "도구를 직접 고르기" : "Choose the tools"}<small>{tools ? (ko ? "켠 도구만 씁니다. 나중에 연결한 도구는 저절로 들어오지 않습니다." : "Only the tools switched on here. Ones connected later do not join by themselves.") : (ko ? "에이전트 설정의 도구와 권한을 따릅니다." : "Follows the agent's tools and permissions.")}</small></span>
      <button type="button" role="switch" aria-checked={Boolean(tools)} aria-label={ko ? "도구를 직접 고르기" : "Choose the tools"} className={`toggle ${tools ? "on" : ""}`} onClick={() => tools ? onChange(undefined, {}) : onChange([], {})}><i /></button></div>
    {missing.map(id => { const removed = toolbox!.removed.find(item => item.id === id); return <p key={id} className="tool-pick-missing" role="alert"><CircleAlert size={14} /><span>{ko ? `${removed ? removedName(removed, true) : id} 도구가 삭제되어 이 작업은 실행되지 않습니다. 설정 > 도구함에서 새 도구로 대체하거나 목록에서 빼 주세요.` : `${removed ? removedName(removed, false) : id} was removed, so this task does not run. Replace it in Settings > Toolbox, or take it off the list.`}</span><button type="button" className="subtle-action" onClick={() => set(id, "off")}>{ko ? "빼기" : "Take off"}</button></p>; })}
    {tools && <ul className="toolbox-list">{known.map(item => <li key={item.id}><div><strong>{item.name}</strong></div><SelectMenu compact label={item.name} value={!tools.includes(item.id) ? "off" : levels[item.id] ?? ""} onChange={value => set(item.id, value)} options={[{ value: "off", label: levelLabel("off", ko) }, { value: "", label: ko ? "에이전트 권한대로" : "As the agent" }, ...(["ask", "ask_writes", "allow"] as const).map(level => ({ value: level, label: levelLabel(level, ko) }))]} /></li>)}</ul>}
  </div>;
}
