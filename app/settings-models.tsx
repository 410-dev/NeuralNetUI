"use client";

import { createClientId } from "@/lib/client-id";
import { TextDialog } from "./text-dialog";
import { useMessageDialog } from "./message-dialog";
import { WeightInput } from "./plan-settings";
import type { ConnectionConfig, ModelConfig, PublicConfig, ReasoningPreset, AccountInfo } from "@/lib/types";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";
import { NeuralMark } from "./neural-mark";
import { reasoningNote } from "@/lib/appearance";
import {
  reasoningOptionName, isReasoningToggle, needsDefaultReasoningTemplates, defaultReasoningTemplates,
} from "@/lib/reasoning-capabilities";
import {
  Lightbulb, ChevronDown, ChevronUp, GripVertical, LoaderCircle, Pencil, Plus, RefreshCw, SlidersHorizontal, Trash2,
  Sparkles,
} from "lucide-react";
import {
  cloneElement, Fragment, createContext, MouseEvent as ReactMouseEvent, useContext, useEffect, useRef, useState,
} from "react";
import { advertisedContextWindowTokens, effectiveContextWindowTokens } from "@/lib/model-context";
import { connectionForModel } from "@/lib/connection-drivers";
import type { ServerState } from "@/lib/model-availability";
import { aliasBaseModel } from "@/lib/alias-base-model";
import { InferenceParamsDialog, type InferenceParamsResult } from "@/app/inference-params-dialog";
import { systemPromptEditable } from "@/lib/system-prompt";
import { moveItemById, moveItemsById } from "@/lib/ordered-list";
import { readApiResponse } from "@/lib/client-response";
import { localeOf, type CopySet } from "./chat-copy";
import { formatTokens, EmptyState } from "./chat-parts";

/** On a phone a settings list and its editor take turns on screen; choosing an item opens its editor. */
/** Phones: opens (or closes) one list item's editor as its own screen, titled with the item's name. */
export const SettingsDetailContext = createContext<(open: boolean, title?: string) => void>(() => undefined);

type ModelEditorProps = { draft: PublicConfig; activeModelId: string; setActiveModelId: (id: string) => void; activeModel?: ModelConfig };
type ColumnItem = { id: string; name: string; detail?: string; icon: React.ReactNode; hidden?: boolean; dimmed?: boolean; status?: ServerState; statusLabel?: string; group?: string };
export function OrderActions({ c, onAdd, addLabel, disableAdd, afterAdd, onUp, onDown, disableUp, disableDown }: { c: CopySet; onAdd?: () => void; addLabel?: string; disableAdd?: boolean; afterAdd?: React.ReactNode; onUp: () => void; onDown: () => void; disableUp: boolean; disableDown: boolean }) { return <span className="order-actions">{onAdd && <button onClick={onAdd} disabled={disableAdd} title={addLabel} aria-label={addLabel}><Plus size={15} /></button>}{afterAdd}<button onClick={onUp} title={c.moveUp} aria-label={c.moveUp} disabled={disableUp}><ChevronUp size={15} /></button><button onClick={onDown} title={c.moveDown} aria-label={c.moveDown} disabled={disableDown}><ChevronDown size={15} /></button></span>; }
const HIDE_HIDDEN_MODELS_KEY = "neural:settings:hide-hidden-models";
/**
 * The model list of the model and reasoning settings: grouped by connection, models switched off for the main
 * interface struck through, and a switch that leaves them out of the list.
 */
export function ModelColumn({ c, models, connections, items, label, active, onChange, showIdentifiers = false, onMove, canMove = () => true, action, dimmedIds }: { dimmedIds?: Set<string>; /** Rows that can be dragged and dropped on; all of them by default. */ canMove?: (id: string) => boolean; c: CopySet; models?: ModelConfig[]; connections?: PublicConfig["connections"]; items?: ColumnItem[]; label?: string; active: string; onChange: (id: string) => void; showIdentifiers?: boolean; onMove?: (sourceIds: string[], targetId: string) => void; action?: React.ReactNode }) {
  const openDetail = useContext(SettingsDetailContext);
  const ko = localeOf(c) === "ko";
  const [hideHidden, setHideHidden] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(HIDE_HIDDEN_MODELS_KEY) === "1");
  const rows: ColumnItem[] = items || (models || []).map((model) => ({ id: model.id, name: model.name, detail: showIdentifiers ? (aliasBaseModel(model, models || []) ?? model).sourceModel : undefined, icon: model.isAlias ? <Pencil size={14} /> : <NeuralMark size={17} />, hidden: model.visible === false, dimmed: dimmedIds?.has(model.id),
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
  const row = (item: ColumnItem) => <button key={item.id} draggable={Boolean(onMove) && canMove(item.id)} className={`${item.id === active ? "active" : ""} ${selected.has(item.id) ? "selected" : ""} ${item.hidden ? "struck" : item.dimmed ? "dimmed" : ""}`} aria-pressed={onMove && selected.size ? selected.has(item.id) : undefined} title={item.hidden ? (ko ? "메인 인터페이스에 표시하지 않는 모델" : "Not shown in the main interface") : undefined} onClick={(event) => clickRow(event, item.id)} onDragStart={(event) => { const ids = selected.has(item.id) ? shown.map(row => row.id).filter(id => selected.has(id) && canMove(id)) : [item.id]; if (!selected.has(item.id)) setSelection([]); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", JSON.stringify(ids)); }} onDragOver={(event) => { if (onMove && canMove(item.id)) { event.preventDefault(); event.dataTransfer.dropEffect = "move"; } }} onDrop={(event) => { if (!onMove || !canMove(item.id)) return; event.preventDefault(); let ids: unknown; try { ids = JSON.parse(event.dataTransfer.getData("text/plain")); } catch { return; } if (Array.isArray(ids) && ids.every(id => typeof id === "string")) onMove(ids, item.id); }}><span className="model-type-icon">{item.icon}{item.status && <i className={`server-status-dot ${item.status}`} role="img" aria-label={item.statusLabel} title={item.statusLabel} />}</span><span><strong>{item.name}</strong>{item.detail && <small>{item.detail}</small>}</span></button>;
  // Phones only: the pencil at the end of each row opens that item's editor on its own screen.
  // The row and its pencil share one grid row (the pencil sits over the row's right end), so the row's highlight
  // runs under the pencil. `line` is the row's grid line inside its list or group (a group's heading takes line 1).
  const editButton = (item: ColumnItem, line: number) => <button key={`${item.id}-edit`} type="button" className="model-row-edit" style={{ gridRow: line }} aria-label={ko ? `${item.name} 설정 편집` : `Edit ${item.name}`} onClick={() => { setSelection([]); onChange(item.id); openDetail(true, item.name); }}><Pencil size={15} /></button>;
  const rowWithEdit = (item: ColumnItem, line: number) => [<Fragment key={item.id}>{cloneElement(row(item), { style: { gridRow: line } })}</Fragment>, editButton(item, line)];
  return <aside className="model-column"><div className="model-column-head"><span>{label || c.models}</span>{action}</div>
    {hiddenCount > 0 && <div className="model-column-filter"><span>{ko ? `가린 모델 안보이기 (${hiddenCount})` : `Hide hidden models (${hiddenCount})`}</span><button type="button" role="switch" aria-checked={hideHidden} aria-label={ko ? "가린 모델 안보이기" : "Hide hidden models"} className={`toggle small ${hideHidden ? "on" : ""}`} onClick={toggle}><i /></button></div>}
    <div className="model-column-list">{groups.map((group, index) => group.name ? <section key={`${group.name}-${index}`} className="model-column-group"><h5>{group.name}<small>{group.rows.length}</small></h5>{group.rows.map((item, index) => rowWithEdit(item, index + 2))}</section> : group.rows.map((item, index) => rowWithEdit(item, index + 1)))}</div></aside>;
}

/** Moves models within the draft; a single one stays selected. */
function moveModels(sourceIds: string[], targetId: string, setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>, select: (id: string) => void) {
  if (!sourceIds.length) return;
  setDraft(current => ({ ...current, models: moveItemsById(current.models, sourceIds, targetId) }));
  if (sourceIds.length === 1) select(sourceIds[0]);
}

export function ModelSettings({ c, draft, availableModels, setDraft, activeModelId, setActiveModelId, activeModel, updateModel, addAlias, account, workspace }: ModelEditorProps & { workspace: boolean; c: CopySet; availableModels: ModelConfig[]; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; updateModel: (patch: Partial<ModelConfig>) => void; addAlias: () => void; account?: AccountInfo }) {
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
  // By id: the same model on two servers is two choices, told apart by the server's name.
  const baseModels = availableModels.filter((model) => !model.isAlias && model.visible !== false);
  const baseOptions = baseModels.map((model) => {
    const twin = baseModels.some((other) => other.id !== model.id && other.sourceModel === model.sourceModel);
    const server = twin ? draft.connections.find((connection) => connection.id === model.connectionId)?.name : undefined;
    return { value: model.id, label: model.name, detail: [draft.preferences.showModelIdentifiers !== false ? model.sourceModel : "", server].filter(Boolean).join(" · ") || undefined };
  });
  const effectiveContext = effectiveContextWindowTokens(activeModel, draft.models);
  const advertisedContext = advertisedContextWindowTokens(activeModel, draft.models);
  const inheritedContext = activeModel?.isAlias && activeModel.contextWindowTokens === undefined ? effectiveContext : undefined;
  const activeShownIndex = shownModels.findIndex((model) => model.id === activeModelId);
  // Served models are in the order the administrators gave them; anyone else orders only their own custom models.
  const movable = (id: string) => privileged || editableModels.some(model => model.id === id);
  const neighbour = (offset: -1 | 1) => activeModel && movable(activeModel.id) ? (offset < 0 ? shownModels.slice(0, Math.max(0, activeShownIndex)).reverse() : shownModels.slice(activeShownIndex + 1)).find(model => movable(model.id)) : undefined;
  const moveModel = (sourceIds: string[], targetId: string) => moveModels(sourceIds.filter(movable), targetId, setDraft, setActiveModelId);
  const nudgeModel = (offset: -1 | 1) => { const target = neighbour(offset); if (activeModel && target) moveModel([activeModel.id], target.id); };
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
      <ModelColumn c={c} models={shownModels} dimmedIds={hiddenForMe} connections={draft.connections} active={activeModelId} onChange={setActiveModelId} showIdentifiers={draft.preferences.showModelIdentifiers !== false} onMove={moveModel} canMove={movable} action={<OrderActions c={c} onAdd={addAlias} addLabel={c.newAlias} onUp={() => nudgeModel(-1)} onDown={() => nudgeModel(1)} disableUp={!neighbour(-1)} disableDown={!neighbour(1)} />} />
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
        <label className="field"><span>{activeModel.isAlias ? c.baseModel : c.servedIdentifier}</span>{activeModel.isAlias ? <SelectMenu label={c.baseModel} value={aliasBaseModel(activeModel, availableModels)?.id ?? activeModel.sourceModel} options={baseOptions} onChange={(value) => updateModel({ sourceModel: value, connectionId: availableModels.find((model) => model.id === value)?.connectionId })} /> : <input value={activeModel.sourceModel} onChange={(event) => updateModel({ sourceModel: event.target.value })} />}</label>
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
      .then(async (response) => { setEntries((await readApiResponse<{ entries?: NonNullable<typeof entries> }>(response, ko ? "ko" : "en")).entries || []); })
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

export function ReasoningSettings({ c, draft, availableModels, setDraft, activeModelId, setActiveModelId, activeModel, updateModel, addPreset, account }: ModelEditorProps & { c: CopySet; availableModels: ModelConfig[]; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; updateModel: (patch: Partial<ModelConfig>) => void; addPreset: () => string; account?: AccountInfo }) {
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
      const presets = filled.get(model.id) || defaultReasoningTemplates(model, () => createClientId("preset"), account?.id);
      filled.set(model.id, presets);
      return { ...model, reasoningPresets: [...model.reasoningPresets, ...presets] };
    }) }));
    if (activeModel && ids.has(activeModel.id)) setActivePresetId("");
  }
  const moveModel = (sourceIds: string[], targetId: string) => moveModels(sourceIds, targetId, setDraft, setActiveModelId);
  function nudgeModel(offset: -1 | 1) { const target = visibleModels[activeModelIndex + offset]; if (activeModel && target) moveModel([activeModel.id], target.id); }
  function movePreset(sourceId: string, targetId: string) { if (!activeModel) return; updateModel({ reasoningPresets: moveItemById(activeModel.reasoningPresets, sourceId, targetId) }); setActivePresetId(sourceId); }
  function nudgePreset(offset: -1 | 1) {
    const target = editablePresets[activePresetIndex + offset];
    if (activeModel && selectedPreset && target) updateModel({ reasoningPresets: moveItemById(activeModel.reasoningPresets, selectedPreset.id, target.id) });
  }
  const presetActions = <OrderActions c={c} onAdd={() => { if (canEditModel) setActivePresetId(addPreset()); }} addLabel={c.addTemplate} disableAdd={!canEditModel} afterAdd={privileged ? <button onClick={() => void fillDefaultTemplates()} disabled={!templateTargets.length} title={templateTargets.length ? c.fillTemplates : c.fillTemplatesNone} aria-label={c.fillTemplates}><Sparkles size={15} /></button> : undefined} onUp={() => nudgePreset(-1)} onDown={() => nudgePreset(1)} disableUp={!canEditModel || activePresetIndex <= 0} disableDown={!canEditModel || activePresetIndex < 0 || activePresetIndex === editablePresets.length - 1} />;
  return <div className="settings-section wide"><SectionTitle icon={<Lightbulb size={19} />} title={c.reasoningTitle} description={c.reasoningDesc} action={presetActions} /><div className="split-model-editor"><ModelColumn c={c} models={visibleModels} connections={draft.connections} active={activeModelId} onChange={(id) => { setActiveModelId(id); setActivePresetId(draft.models.find((model) => model.id === id)?.reasoningPresets[0]?.id || ""); }} showIdentifiers={draft.preferences.showModelIdentifiers !== false} onMove={privileged ? moveModel : undefined} action={<OrderActions c={c} onUp={() => nudgeModel(-1)} onDown={() => nudgeModel(1)} disableUp={!privileged || activeModelIndex <= 0} disableDown={!privileged || activeModelIndex < 0 || activeModelIndex === visibleModels.length - 1} />} /><div className="model-editor-pane reasoning-pane">{activeModel ? <><div className="reason-capability"><div><strong>{c.nativeSupport}</strong><small>{activeModel.reasoningSupported ? activeModel.reasoningForceApi ? c.reasoningForcedDesc : `${c.reasoningApiModeDesc}: ${efforts.map(reasoningOptionName).join(", ")}` : efforts.length ? `${c.reasoningPromptModeDesc} ${hasEffort ? "Effort" : "Toggle"}: ${efforts.map(reasoningOptionName).join(", ")}` : `${c.reasoningPromptModeDesc} ${c.noEffortMetadata}`}</small></div><div className="reason-mode-switch" role="radiogroup" aria-label={c.nativeSupport}>{([["api", c.reasoningApiMode], ["prompt", c.reasoningPromptMode]] as const).map(([mode, label]) => { const selected = (mode === "api") === activeModel.reasoningSupported; return <button key={mode} type="button" role="radio" aria-checked={selected} className={selected ? "active" : ""} disabled={activeModel.isAlias || !privileged} onClick={() => { if (selected) return; if (mode === "api") updateModel(efforts.length ? { reasoningSupported: true } : { reasoningForceApi: true }); else updateModel(activeModel.reasoningForceApi ? { reasoningForceApi: false, reasoningSupported: false, reasoningEfforts: [] } : { reasoningSupported: false }); }}>{label}</button>; })}</div></div><div className="preset-list"><datalist id={`reasoning-efforts-${activeModel.id}`}>{efforts.map((effort) => <option key={effort} value={effort}>{reasoningOptionName(effort)}</option>)}</datalist>{editablePresets.map((preset) => <div className={`preset-editor ${preset.id === selectedPreset?.id ? "active" : ""}`} key={preset.id} onClick={() => setActivePresetId(preset.id)} onDragOver={(event) => { event.preventDefault(); event.dataTransfer.dropEffect = "move"; }} onDrop={(event) => { event.preventDefault(); movePreset(event.dataTransfer.getData("text/plain"), preset.id); }}><div className="preset-editor-head"><span className={`kind-icon ${preset.kind}`} draggable title={c.priorityHelp} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", preset.id); }}><GripVertical size={15} /></span><input disabled={!canEditPreset(preset)} value={preset.name} onChange={(event) => patchPreset(preset.id, { name: event.target.value })} aria-label={c.reasoningPreset} /><button aria-label={`${draft.preferences.language === "ko" ? "추론 프리셋 삭제" : "Delete reasoning preset"}: ${preset.name}`} disabled={!canEditPreset(preset)} onClick={() => removePreset(preset.id)}><Trash2 size={15} /></button></div><div className="preset-editor-body">{activeModel.reasoningSupported && <label><span>{c.nativeEffort}</span><input disabled={!canEditPreset(preset)} value={preset.effort || ""} maxLength={100} spellCheck={false} autoCapitalize="off" autoCorrect="off" list={activeModel.reasoningForceApi ? undefined : `reasoning-efforts-${activeModel.id}`} placeholder={c.effortValuePlaceholder} aria-label={`${preset.name} · ${c.nativeEffort}`} onChange={(event) => patchPreset(preset.id, { effort: event.target.value.trim() ? event.target.value : undefined })} /><small>{activeModel.reasoningForceApi ? c.effortValueForcedHint : `${c.effortValueHint}: ${efforts.join(", ")}`}</small></label>}<label className="preset-description"><span>{c.presetDescription}</span><input disabled={!canEditPreset(preset)} value={preset.description || ""} maxLength={200} placeholder={reasoningNote(preset.effort, draft.preferences.appearance, draft.preferences.language || "en") || c.presetDescriptionPlaceholder} aria-label={`${preset.name} · ${c.presetDescription}`} onChange={(event) => patchPreset(preset.id, { description: event.target.value || undefined })} /><small>{c.presetDescriptionHint}</small></label>{privileged && <div className="preset-visibility"><span>{c.presetVisibility}</span><div className="reason-mode-switch" role="radiogroup" aria-label={`${preset.name} · ${c.presetVisibility}`}>{([[true, c.presetGlobal], [false, c.presetPrivate]] as const).map(([global, label]) => { const selected = (preset.global === true) === global; return <button key={label} type="button" role="radio" aria-checked={selected} className={selected ? "active" : ""} disabled={!canEditPreset(preset)} onClick={() => { if (!selected) patchPreset(preset.id, { global: global || undefined }); }}>{label}</button>; })}</div><small>{c.presetVisibilityHint}</small></div>}<label><span>{c.promptHandling}</span><SelectMenu label={c.promptHandling} disabled={!canEditPreset(preset)} value={preset.systemPromptMode || "append"} options={[{ value: "replace", label: c.replace }, { value: "prepend", label: c.prepend }, { value: "append", label: c.append }]} onChange={(value) => patchPreset(preset.id, { systemPromptMode: value as ReasoningPreset["systemPromptMode"] })} /></label><div className="locked-field preset-prompt-field"><span>{c.additionalPrompt}</span><textarea rows={3} readOnly aria-label={c.additionalPrompt} value={preset.systemPrompt || ""} placeholder={c.systemPromptPlaceholder} /><button type="button" className="subtle-action" disabled={!canEditPreset(preset)} onClick={() => setPromptPresetId(preset.id)}><Pencil size={15} />{c.editPrompt}</button></div></div></div>)}{!editablePresets.length && <EmptyState text={activeModel.isAlias ? c.noAliasPresets : c.noPresets} />}{!canEditModel && <p className="settings-help">{c.servedReasoningLocked}</p>}</div></> : <EmptyState text={c.noModel} />}</div></div>{promptPreset && <TextDialog ko={draft.preferences.language === "ko"} title={`${promptPreset.name} · ${c.additionalPrompt}`} value={promptPreset.systemPrompt || ""} multiline allowEmpty placeholder={c.systemPromptPlaceholder} saveLabel={c.saveEdit} cancelLabel={c.cancel} onClose={() => setPromptPresetId("")} onSave={(value) => { patchPreset(promptPreset.id, { systemPrompt: value }); setPromptPresetId(""); }} />}{messageDialog}</div>;
}
