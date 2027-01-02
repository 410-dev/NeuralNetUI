"use client";

import type { ContextUsage } from "../lib/context-usage";
import { ChatFolderChip, FolderScopeRow } from "./folder-scope";
import { animateOut, Collapse, usePresence } from "./motion";
import type {
  ModelConfig, ReasoningPreset, StoredAttachment, Locale, ToolEvent, MultipleChoiceQuestion, AppearancePreferences,
  McpToolInfo, HarnessSettings,
} from "@/lib/types";
import {
  isSkillProvider, pendingApprovalKind, TOOL_SECTION_LABELS, TOOL_SECTION_ORDER, type ToolIcon, type ToolOptionField,
  type ToolProviderManifest,
} from "@/lib/tools/catalog";
import { readApiResponse } from "@/lib/client-response";
import { parseCompactCommand, slashSuggestions } from "@/lib/compact-command";
import { enabledProviderCount, resolveProviderState } from "@/lib/tools/state";
import { usePopoverPresence } from "./select-menu";
import { reasoningNote } from "@/lib/appearance";
import type { RepetitionFinding } from "@/lib/repetition";
import { TEXT_ATTACHMENT_ACCEPT } from "@/lib/text-attachments";
import {
  ArrowUp, Lightbulb, Check, ChevronDown, ChevronLeft, ChevronRight, FileText, ImagePlus, LoaderCircle, Pencil, Plus,
  RefreshCw, Square, X, Globe2, Link2, Braces, Clock3, MapPin, ListChecks, Wrench, HardDrive, Repeat2, Cable, Code2,
  Video, Monitor, LayoutTemplate, Sparkles, MessagesSquare, AlarmClock, Puzzle, History, Brain, UserRoundCog,
} from "lucide-react";
import { FormEvent, KeyboardEvent, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { contextUsageDisplayLimitTokens } from "@/lib/model-context";
import { nextComposerExpanded } from "@/lib/composer-layout";
import { McpElicitationComposer } from "./mcp-elicitation-card";
import { clipboardImages } from "@/lib/client-clipboard";
import { KeptPromptBanner, PersonalMenuRows } from "@/app/personalization";
import { type CopySet, translations } from "./chat-copy";
import { type QueuedPrompt, ToolMenuContext } from "./chat-types";
import { formatTokens, StructuredJson } from "./chat-parts";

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

export function Composer(props: { hideTools?: boolean; lmfCache?: { expiresAt: number; totalSeconds?: number; label: string }; onContextOpen?: () => void; c: CopySet; organizationNotice?: boolean; appearance: AppearancePreferences; draft: string; setDraft: (value: string) => void; sendMessage: (event?: FormEvent) => Promise<void>; keyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void; repetition?: RepetitionFinding; onRepetitionStop: () => void; onRepetitionRetry: () => void; onRepetitionIgnore: () => void; isGenerating: boolean; queuedPrompts: QueuedPrompt[]; onRemoveQueuedPrompt: (id: string) => void; selectedModel?: ModelConfig; models: ModelConfig[]; selectedPreset?: ReasoningPreset; contextBreakdown: ContextUsage; harnessSettings?: HarnessSettings; presetOpen: boolean; setPresetOpen: (value: boolean) => void; setPreset: (id: string) => void; defaultReasoningPresetId?: string; setDefaultReasoning: () => void; rememberReasoning: boolean; onEditSystemPrompt?: () => void; roleTurns?: boolean; onToggleRoleTurns?: () => void; error: string; clearError: () => void; notice?: string; clearNotice?: () => void; attachments: StoredAttachment[]; maxAttachments: number; uploadingImages: boolean; onFiles: (files: File[]) => void; onOpenStorage: () => void; onRemoveAttachment: (attachment: StoredAttachment) => void; pendingChoice?: ToolEvent; pendingApproval?: ToolEvent; onChoiceSubmit: (id: string, value: unknown) => Promise<boolean>; sendHeld: boolean; switchNotice: string }) {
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
  // Hovering has opened it already, so a mouse click never closes it; a tap or a key (detail 0) opens and closes.
  const lastPointerRef = useRef("");
  const clickFlyout = (event: React.MouseEvent, value: MenuFlyout) => setMenuFlyout(current => current === value && !(event.detail > 0 && lastPointerRef.current === "mouse") ? null : value);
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
        <div className="add-menu-wrap" ref={addMenuRef} onPointerDownCapture={event => { lastPointerRef.current = event.pointerType; }}>
          <button type="button" className={`icon-button ${addMenuOpen ? "active" : ""}`} title={c.addMenu} onClick={() => setAddMenuOpen((value) => !value)}><Plus size={20} /></button>
          {addMenuMounted && <div className={`popover add-menu-popover ${addMenuClosing ? "closing" : ""}`}>
            <button type="button" className="add-menu-action" onPointerEnter={event => hoverFlyout(event, null)} onClick={() => { fileRef.current?.click(); setAddMenuOpen(false); }} disabled={attachmentControlsDisabled || uploadingImages || attachments.length >= maxAttachments}><ImagePlus size={17} /><span><strong>{c.attachImages}</strong></span></button>
            <button type="button" className="add-menu-action" onPointerEnter={event => hoverFlyout(event, null)} onClick={() => { onOpenStorage(); setAddMenuOpen(false); }} disabled={attachmentControlsDisabled || attachments.length >= maxAttachments}><HardDrive size={17}/><span><strong>{c.loadFromStorage}</strong></span></button>
            {/* The agent's tools are set in its own settings, not from the chat's menu. */}
            {!props.hideTools && <>
              <hr className="add-menu-divider" />
              <button type="button" className={`add-menu-action add-menu-branch ${menuFlyout === "personal" ? "open" : ""}`} aria-expanded={menuFlyout === "personal"} onPointerEnter={event => hoverFlyout(event, "personal")} onClick={event => clickFlyout(event, "personal")}><UserRoundCog size={17} /><span><strong>{personalLabel}</strong></span><ChevronRight size={15} /></button>
              <button type="button" className={`add-menu-action add-menu-branch ${menuFlyout === "tools" ? "open" : ""}`} aria-expanded={menuFlyout === "tools"} onPointerEnter={event => hoverFlyout(event, "tools")} onClick={event => clickFlyout(event, "tools")}><Wrench size={17} /><span><strong>{c.tools}</strong></span>{activeToolCount > 0 && <em>{activeToolCount}</em>}<ChevronRight size={15} /></button>
              <button type="button" className={`add-menu-action add-menu-branch ${menuFlyout === "skills" ? "open" : ""}`} aria-expanded={menuFlyout === "skills"} onPointerEnter={event => hoverFlyout(event, "skills")} onClick={event => clickFlyout(event, "skills")}><Sparkles size={17} /><span><strong>{c.skills}</strong></span>{activeSkillCount > 0 && <em>{activeSkillCount}</em>}<ChevronRight size={15} /></button>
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
  const [open, setOpen] = useState(false), [remote, setRemote] = useState<McpToolInfo[]>(), [loading, setLoading] = useState(false), [error, setError] = useState(""), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    // Asked once per unfolding: a server that does not answer is asked again by the button or the next unfolding.
    if (!open || !connectionId || remote) return;
    const controller = new AbortController();
    setLoading(true); setError("");
    void fetch(`/api/mcp-connections/${connectionId}/tools`, { cache: "no-store", signal: controller.signal }).then(response => readApiResponse<{ tools: McpToolInfo[] }>(response, locale))
      .then(body => { if (!controller.signal.aborted) { setRemote(body.tools); setLoading(false); } })
      .catch(caught => { if (!controller.signal.aborted) { setError(caught instanceof Error ? caught.message : String(caught)); setLoading(false); } });
    return () => { controller.abort(); setLoading(false); };
  }, [open, connectionId, remote, attempt, locale]);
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
      {error && <p className="error">{error} <button type="button" className="subtle-action" onClick={() => setAttempt(value => value + 1)}><RefreshCw size={13} />{locale === "ko" ? "다시 시도" : "Retry"}</button></p>}
      {listed.map(item => {
        const active = enabled && !item.blocked && selected.includes(item.name);
        return <div className="mcp-session-tool" key={item.name}><span><strong>{functionSwitches ? item.title : item.name}</strong><small>{item.description}</small></span>
          {functionSwitches && <button type="button" role="switch" disabled={!enabled || item.blocked} aria-label={item.title} aria-checked={active} className={`toggle ${active ? "on" : ""}`} onClick={() => setFunctions(manifest, active ? selected.filter(name => name !== item.name) : [...selected, item.name])}><i /></button>}</div>;
      })}
    </div></Collapse>
  </div>;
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
