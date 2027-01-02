"use client";

import { createClientId } from "@/lib/client-id";
import { HarnessSettingsPanel, StorageSettingsPanel } from "./harness-settings";
import { BrowserHarnessSection, YoutubeHarnessSection } from "./managed-tools-settings";
import { ErrorBoundary } from "./error-boundary";
import { useMessageDialog } from "./message-dialog";
import { AccountBackupSettings, DataManagementSettings } from "./backup-settings";
import { PlanSettings } from "./plan-settings";
import { animateIn } from "./motion";
import { useMediaQuery, useMobileSubpages } from "./settings-subpages";
import { McpSettings } from "./mcp-settings";
import { ComputerSettings } from "./computer-settings";
import { ToolboxSettings } from "./toolbox-settings";
import { PolicySettings } from "./policy-settings";
import { ssoResultPlace } from "@/lib/sso-messages";
import type {
  ConnectionConfig, ModelConfig, PublicConfig, ReasoningPreset, MessageEditMode, CompactedEditMode, Locale,
  ToolSettings,
} from "@/lib/types";
import { SectionTitle } from "./section-title";
import { NeuralMark } from "./neural-mark";
import { accentColorOf, DEFAULT_APPEARANCE } from "@/lib/appearance";
import { normalizeReasoning } from "@/lib/reasoning-capabilities";
import {
  ScrollText, Globe, Lightbulb, Check, ChevronLeft, ChevronRight, Download, Server, Settings2, Trash2, UserRound, X,
  Users, Wrench, Upload, Palette, DatabaseBackup, Gauge, Cable, Monitor, MessagesSquare,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { APP_RELEASE_NAME } from "@/lib/version";
import { parseModelSettings, serializeModelSettings } from "@/lib/model-settings";
import { ClientResponseError, readApiResponse } from "@/lib/client-response";
import { MODAL_TRANSITION_MS, useModalFocus } from "@/lib/use-modal-focus";
import { resolveConnectionModels, reconcileConnectionEdits } from "@/lib/connection-drivers";
import { connectedModels, type ServerState } from "@/lib/model-availability";
import { refreshSamplingDefaults } from "@/lib/sampling-params";
import { describeConnectionFailure, isConnectionFailureCode } from "@/lib/connection-errors";
import { type CopySet, copyFor } from "./chat-copy";
import { AppearanceSettings, SegmentedSetting } from "./settings-appearance";
import { ConnectionSettings } from "./settings-connections";
import { SettingsDetailContext, ModelSettings, ReasoningSettings } from "./settings-models";
import { UsersSettings, AccountSettings } from "./settings-users";

type SettingsTab = "general" | "appearance" | "connection" | "computer" | "mcp" | "toolbox" | "tools" | "models" | "reasoning" | "policies" | "users" | "plans" | "data" | "account";

/** Settings > Account: every chat at once, downloaded or deleted. */
export function ChatDataSettings({ c, ko, count, onDownload, onDelete }: { c: CopySet; ko: boolean; count: number; onDownload?: () => void; onDelete: () => void }) {
  return <section className="settings-section chat-data-settings"><SectionTitle icon={<MessagesSquare size={19} />} title={ko ? "채팅 기록" : "Chat history"} description={ko ? `저장된 채팅 ${count}개를 한꺼번에 내려받거나 삭제합니다.` : `Download or delete all ${count} saved chats at once.`} />
    <div className="chat-data-actions">{onDownload && <button type="button" className="secondary-button" disabled={!count} onClick={onDownload}><Download size={15} />{ko ? "전체 다운로드" : "Download all"}</button>}<button type="button" className="danger-action" disabled={!count} onClick={onDelete}><Trash2 size={15} />{ko ? "전체 삭제" : "Delete all"}</button></div></section>;
}

export function SettingsPanel({ chatData, initialTab, computerInvite: initialInvite, ssoResult, initial, serverStates, onClose, onSaved, onLogout, onAccentPreview }: { chatData?: React.ReactNode; initialTab?: SettingsTab; computerInvite: string; ssoResult: string; initial: PublicConfig; serverStates: Record<string, ServerState>; onClose: () => void; onSaved: (config: PublicConfig) => void; onLogout: () => Promise<void>; onAccentPreview: (hex: string) => void }) {
  const administrator = initial.account?.role === "admin" || initial.account?.role === "superadmin";
  // Off: an administrator sees and changes their own settings, as anyone else does. On: the workspace's defaults and
  // enforced values, and the pages that manage it.
  const [globalMode, setGlobalMode] = useState(false), [switching, setSwitching] = useState(false);
  const admin = administrator && globalMode;
  const account = initial.account && administrator && !globalMode ? { ...initial.account, role: "user" as const } : initial.account;
  const initialConnectedModels = ((connected) => initial.models.filter(model => model.isAlias || connected.has(model)))(new Set(connectedModels(initial.models, initial.connections, serverStates)));
  const firstEditableModel = initialConnectedModels.find((model) => !model.isAlias || model.ownerId === initial.account?.id) || initialConnectedModels[0];
  const [draft, setDraft] = useState<PublicConfig>(() => structuredClone(initial)); const [tab, setTab] = useState<SettingsTab>(initialInvite ? "computer" : ssoResult ? "account" : initialTab || "general"); const [activeModelId, setActiveModelId] = useState(firstEditableModel?.id || ""); const [saving, setSaving] = useState(false); const [detectingConnectionId, setDetectingConnectionId] = useState(""); const [notice, setNotice] = useState(""); const [statusNonce, setStatusNonce] = useState(0);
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
  const [saved, setSaved] = useState(initial);
  const dirty = useMemo(() => draft !== saved && JSON.stringify(draft) !== JSON.stringify(saved), [draft, saved]);
  const start = (body: PublicConfig) => { setSaved(body); setDraft(structuredClone(body)); };
  /** What a tab has stored by itself: the same in the draft and in what it is compared with. */
  const storedElsewhere = (change: Partial<PublicConfig>) => { setDraft(current => ({ ...current, ...change })); setSaved(current => ({ ...current, ...change })); };
  const askToDiscard = (question: string, confirmLabel: string) => confirmSwitch({ title: ko ? "저장하지 않은 변경" : "Unsaved changes", message: question, confirmLabel });
  const [closing, setClosing] = useState(false);
  function close() {
    if (closing) return;
    setClosing(true); window.setTimeout(onClose, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : MODAL_TRANSITION_MS);
  }
  async function closeSettings() {
    if (!dirty || await askToDiscard(ko ? "저장하지 않은 변경 사항을 버리고 설정을 닫을까요?" : "Close the settings and discard the changes you have not saved?", ko ? "버리고 닫기" : "Discard and close")) close();
  }
  const modalRef = useModalFocus(() => void closeSettings());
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
    if (dirty && !await askToDiscard(ko ? "저장하지 않은 변경 사항을 버리고 전환할까요?" : "Switch and discard the changes you have not saved?", ko ? "버리고 전환" : "Discard and switch")) return;
    setSwitching(true); setNotice("");
    try {
      start(await readConfig(next)); setGlobalMode(next);
      const shared: SettingsTab[] = ["general", "appearance", "models", "reasoning"];
      if (open) { setTab(open); setMobileSection(true); } else if (!shared.includes(tab)) { setTab("general"); setMobileSection(false); }
      setMobileDetail(false); setMobileSub(null); contentRef.current?.scrollTo({ top: 0 });
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); } finally { setSwitching(false); }
  }
  const readConfig = async (global: boolean) => readApiResponse<PublicConfig>(await fetch(`/api/config?scope=${global ? "global" : "personal"}`, { cache: "no-store" }), ko ? "ko" : "en");
  /** Other pages here change the workspace too (a deleted account, a restored backup): an untouched copy follows them. */
  async function refreshGlobal() {
    const body = await readConfig(true).catch(() => undefined);
    if (body && untouched.current) start(body);
  }
  const untouched = useRef(true); untouched.current = admin && !dirty && !saving;
  /** Sends a configuration for the mode the panel is in. Custom models are deleted only when they are named. */
  async function put(next: PublicConfig, removedModelIds: string[]) {
    const body = admin ? { ...next, removedModelIds } : { profile: next.profile, preferences: next.preferences, models: next.models, removedModelIds };
    return readApiResponse<PublicConfig>(await fetch(`/api/config?scope=${admin ? "global" : "personal"}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ko ? "ko" : "en");
  }
  async function saveFailed(error: unknown, fallback: string) {
    setNotice(error instanceof Error ? error.message : fallback);
    if (!(error instanceof ClientResponseError) || error.code !== "stale") return;
    if (!await confirmSwitch({ tone: "warning", title: ko ? "그 사이에 설정이 바뀌었습니다" : "The settings have changed meanwhile", message: ko ? "다른 관리자나 다른 화면에서 전역 설정을 바꿨습니다. 최신 설정을 불러오면 저장하지 않은 변경 사항은 사라집니다." : "Another administrator or another page changed the global settings. Loading the latest ones discards the changes you have not saved.", confirmLabel: ko ? "최신 설정 불러오기" : "Load the latest settings" })) return;
    try { start(await readConfig(true)); setNotice(""); } catch (reason) { setNotice(reason instanceof Error ? reason.message : fallback); }
  }
  /** After a global save the app itself goes on with this account's own view of the new workspace values. */
  async function applied(body: PublicConfig) {
    start(body);
    if (!admin) { onSaved(body); return; }
    const own = await fetch("/api/config", { cache: "no-store" }).then(response => response.ok ? response.json() : undefined).catch(() => undefined);
    if (own) onSaved(own);
  }
  const currentSection = sections.find(section => section.id === tab);
  function openSection(id: SettingsTab) {
    if (admin && !dirty && id !== tab) void refreshGlobal();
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
  async function save() {
    setSaving(true); setNotice("");
    try {
      const kept = new Set(draft.models.map(model => model.id));
      await applied(await put(draft, saved.models.filter(model => model.isAlias && !kept.has(model.id)).map(model => model.id)));
      setNotice(c.saved);
    } catch (error) { await saveFailed(error, c.saveFailed); }
    finally { setSaving(false); }
  }
  async function detect(connectionId: string) {
    const target = draft.connections.find((connection) => connection.id === connectionId); if (!target) return;
    setDetectingConnectionId(connectionId); setNotice("");
    try {
      const response = await fetch("/api/models/detect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(target) });
      // A failure arrives as a classified code; an unreadable reply from this app itself is reported the same way.
      const body = await response.json().catch(() => undefined) as { models?: ModelConfig[]; error?: string; code?: unknown; status?: number; keyWithheld?: boolean } | undefined;
      if (!response.ok || !Array.isArray(body?.models)) throw { code: isConnectionFailureCode(body?.code) ? body.code : response.ok ? "invalid-json" : "unexpected", status: body?.status, keyWithheld: body?.keyWithheld, detail: body?.error || `HTTP ${response.status}` };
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
      const failure = error && typeof error === "object" && "code" in error ? error as { code: Parameters<typeof describeConnectionFailure>[0]; status?: number; keyWithheld?: boolean; detail?: string } : { code: "unreachable" as const, keyWithheld: false, detail: error instanceof Error ? error.message : String(error) };
      setNotice(c.detectFailedNotice);
      void notifyDetect({ tone: "danger", title: c.detectFailedTitle, message: [describeConnectionFailure(failure.code, ko ? "ko" : "en"), failure.keyWithheld ? c.keyWithheld : ""].filter(Boolean).join(" "), detail: `${target.name} · ${target.baseUrl}${failure.detail ? `
${c.detectFailedDetail}: ${failure.detail}` : ""}` });
    } finally { setDetectingConnectionId(""); setStatusNonce((value) => value + 1); }
  }
  function addAlias() { const base = availableDraftModels.find((model) => !model.isAlias && model.visible !== false); if (!base) { setNotice(c.detectFirst); return; } const alias: ModelConfig = { ...structuredClone(base), id: createClientId("alias"), sourceModel: base.id, name: draft.preferences.language === "ko" ? "새 커스텀 모델" : "New custom model", isAlias: true, visible: true, systemPrompt: "", contextWindowTokens: undefined, apiContextWindowTokens: undefined, samplingParams: undefined, samplingDefaults: undefined, ownerId: initial.account?.id, isPublic: false }; setDraft((current) => ({ ...current, models: [...current.models, alias] })); setActiveModelId(alias.id); setTab("models"); }
  function addPreset() { if (!activeModel) return ""; const preset: ReasoningPreset = { id: createClientId("preset"), name: draft.preferences.language === "ko" ? "새 템플릿" : "New template", kind: "custom", effort: "", systemPrompt: "", systemPromptMode: "append", ownerId: initial.account?.id }; updateModel({ reasoningPresets: [...activeModel.reasoningPresets, preset] }); return preset.id; }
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
      // The file adds and replaces custom models; ones it does not have are not deleted by it.
      const body = await put(next, []);
      await applied(body);
      const visible = body.models.filter(model => model.visible !== false);
      setActiveModelId(visible.find(model => model.id === body.preferences.defaultModelId)?.id || visible[0]?.id || "");
      setNotice(c.importedModelSettings);
    } catch (error) { await saveFailed(error, c.invalidModelSettings); }
    finally { setSaving(false); }
  }
  return createPortal(<div ref={modalRef} tabIndex={-1} className={`settings-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={c.settings}>
    <button tabIndex={-1} className="settings-backdrop" onClick={() => void closeSettings()} aria-label={c.cancel}/>
    <section style={admin ? { "--scope-default": `"${ko ? "기본값" : "Default"}"`, "--scope-forced": `"${ko ? "모두에게 강제" : "For everyone"}"` } as React.CSSProperties : undefined} className={`settings-panel ${admin ? "global-mode" : ""} ${mobileSection ? "mobile-section" : "mobile-root"} ${mobileDetail ? "mobile-detail" : ""} ${dirty ? "dirty" : ""}`}>
      <header><button className="settings-back" onClick={mobileBack} aria-label={mobileDetail || mobileSub !== null ? currentSection?.label : ko ? "설정 목록" : "All settings"}><ChevronLeft size={22}/></button><div><span>{admin ? (ko ? "전역 설정 · 모든 사용자" : "Global · every account") : c.workspace}</span><h2><b className="settings-title-root">{admin ? (ko ? "전역 설정" : "Global settings") : c.settings}</b><b key={mobileTitle} className="settings-title-section">{mobileTitle}</b></h2></div><button aria-label={c.cancel} onClick={() => void closeSettings()}><X size={20}/></button></header>
      <SettingsDetailContext.Provider value={openDetail}>
      <div className="settings-body">
        <nav aria-label={c.settings} ref={navRef}>
          {sections.map(section => <button key={section.id} className={tab===section.id?"active":""} onClick={()=>openSection(section.id)}><span className="settings-nav-icon">{section.icon}</span><span className="settings-nav-label">{section.label}</span><ChevronRight size={17} className="settings-nav-chevron" aria-hidden="true"/></button>)}
        </nav>
        <div className={`settings-content ${subpages.length ? mobileSub === null ? "subpage-menu-open" : "subpage-open" : ""}`} ref={contentRef} inert={saving}>
          {admin && ["general","appearance","policies","connection","tools","models","reasoning"].includes(tab) && <p className="scope-banner" data-subpage-keep><Globe size={15}/>{["general","appearance"].includes(tab) ? (ko ? "‘기본값’은 사용자가 그 설정을 직접 바꾸기 전까지 적용되고, ‘모두에게 강제’는 사용자가 바꿀 수 없습니다. 내 계정의 설정은 바뀌지 않습니다." : "A default applies until someone changes that setting themselves; a value for everyone cannot be changed by them. Your own account's settings stay as they are.") : (ko ? "이 화면의 설정은 모든 사용자에게 적용됩니다." : "What you set here applies to every account.")}</p>}
          <ErrorBoundary ko={ko} label={currentSection?.label} resetKey={tab}>
          {tab==="general"&&<GeneralSettings c={c} draft={draft} setDraft={setDraft} admin={admin} onExport={exportSettings} onImport={importSettings} importing={saving}/>}
          {tab==="appearance"&&<AppearanceSettings c={c} draft={draft} setDraft={setDraft} admin={admin}/>}
          {tab==="policies"&&admin&&<PolicySettings ko={ko} draft={draft} setDraft={setDraft} ssoResult={ssoResult}/>}
          {tab==="connection"&&admin&&<ConnectionSettings c={c} draft={draft} setDraft={setDraft} onDetect={detect} detectingConnectionId={detectingConnectionId} statusNonce={statusNonce} initialServerStates={serverStates} onServerStates={setDraftServerStates}/>}
          {tab==="computer"&&<ComputerSettings ko={ko} connections={draft.mcpConnections} invite={computerInvite} onInviteDone={()=>setComputerInvite("")} onChanged={(connections,entitlement)=>{storedElsewhere({mcpConnections:connections,mcpEntitlement:entitlement});onSaved({...initial,mcpConnections:connections,mcpEntitlement:entitlement});}}/>}
          {tab==="mcp"&&<McpSettings ko={draft.preferences.language==="ko"} connections={draft.mcpConnections} entitlement={draft.mcpEntitlement} onChanged={(connections,entitlement)=>{storedElsewhere({mcpConnections:connections,mcpEntitlement:entitlement});onSaved({...initial,mcpConnections:connections,mcpEntitlement:entitlement});}}/>}
          {tab==="toolbox"&&<ToolboxSettings ko={ko} disabledToolIds={draft.planDisabledToolIds} onLevels={toolLevels=>{storedElsewhere({toolLevels});onSaved({...initial,toolLevels});}} onReplaced={async()=>{const response=await fetch("/api/config",{cache:"no-store"});if(response.ok){const next=await response.json();storedElsewhere({mcpConnections:next.mcpConnections});onSaved(next);}}}/>}
          {tab==="tools"&&admin&&<><HarnessSettingsPanel draft={draft} setDraft={setDraft}/><div className="harness-settings"><BrowserHarnessSection draft={draft} setDraft={setDraft}/><YoutubeHarnessSection draft={draft} setDraft={setDraft}/></div><ToolsSettings c={c} draft={draft} setDraft={setDraft}/><StorageSettingsPanel draft={draft} setDraft={setDraft} superadmin={initial.account?.role==="superadmin"}/></>}
          {tab==="models"&&<ModelSettings c={c} draft={draft} availableModels={availableDraftModels} setDraft={setDraft} activeModelId={activeModelId} setActiveModelId={setActiveModelId} activeModel={activeModel} updateModel={updateModel} addAlias={addAlias} account={account} workspace={admin}/>}
          {tab==="reasoning"&&<ReasoningSettings c={c} draft={draft} availableModels={availableDraftModels} setDraft={setDraft} activeModelId={activeModelId} setActiveModelId={setActiveModelId} activeModel={activeModel} updateModel={updateModel} addPreset={addPreset} account={account}/>}
          {tab==="users"&&admin&&<UsersSettings c={c}/>} {tab==="plans"&&admin&&<PlanSettings models={draft.models} ko={draft.preferences.language==="ko"}/>} {tab==="data"&&admin&&<DataManagementSettings ko={draft.preferences.language==="ko"} superadmin={initial.account?.role==="superadmin"}/>} {tab==="account"&&!admin&&<><AccountSettings c={c} account={initial.account} draft={draft} setDraft={setDraft} onLogout={onLogout} ssoResult={ssoResult}/>{chatData}<AccountBackupSettings ko={draft.preferences.language==="ko"} admin={administrator}/></>}
          </ErrorBoundary>
          {subpages.length > 0 && mobileSub === null && <div className="settings-subpage-menu" role="navigation" data-subpage-keep aria-label={currentSection?.label}>{subpages.map((page, index) => <button key={`${index}-${page.title}`} type="button" onClick={() => { setMobileSub(index); contentRef.current?.scrollTo({ top: 0 }); }}><span><strong>{page.title}</strong>{page.description && <small>{page.description}</small>}</span><ChevronRight size={17} /></button>)}</div>}
        </div>
      </div>
      </SettingsDetailContext.Provider>
      <footer><span>{notice}</span><div>{administrator && <button type="button" role="switch" aria-checked={globalMode} className="scope-switch" disabled={switching || saving} onClick={() => void switchMode()}><Globe size={15}/><span>{ko ? "전역 설정 모드" : "Global settings"}</span><b className={`toggle ${globalMode ? "on" : ""}`}><i /></b></button>}<button className="secondary-button" onClick={() => void closeSettings()}>{dirty?c.cancel:c.close}</button>{!["users","plans","data","mcp","computer"].includes(tab)&&<button className="save-button" onClick={save} disabled={saving||!dirty}>{saving?c.saving:c.saveChanges}</button>}</div></footer>
    </section>{detectDialog}
  </div>,document.body);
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
