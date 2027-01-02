"use client";

import type { PublicConfig, Locale, AccentPaletteId, AppearancePreferences, LoginAppearance } from "@/lib/types";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";
import { SidebarPinnedCard } from "./sidebar-nav";
import {
  ACCENT_PALETTES, DEFAULT_APPEARANCE, DEFAULT_LOGIN_APPEARANCE, defaultReasoningNote, normalizeHexColor,
  REASONING_NOTE_KEYS,
} from "@/lib/appearance";
import { greetingsFor, BAND_STARTS } from "@/lib/greetings";
import { reasoningOptionName } from "@/lib/reasoning-capabilities";
import { Check, Palette, Type, Zap } from "lucide-react";
import { useEffect, useState } from "react";
import type { CopySet } from "./chat-copy";

/** A setting with a few exclusive choices, shown as a segmented control. */
export function SegmentedSetting({ label, help, value, options, onChange }: { label: string; help: string; value: string; options: Array<{ id: string; label: string }>; onChange: (value: string) => void }) {
  return <div className="general-setting-card segmented-setting"><div><strong>{label}</strong><small>{help}</small></div>
    <div className="segmented-control" role="radiogroup" aria-label={label}>{options.map(option => <button key={option.id} type="button" role="radio" aria-checked={value === option.id} className={value === option.id ? "active" : ""} onClick={() => onChange(option.id)}>{option.label}</button>)}</div>
  </div>;
}

/** One accent chooser: six named swatches, a custom entry, and the hex field the custom entry needs. */
function AccentPicker({ forced, c, label, help, palette, color, onChange }: { forced?: boolean; c: CopySet; label: string; help: string; palette: AccentPaletteId; color: string; onChange: (value: { accentPalette?: AccentPaletteId; accentColor?: string }) => void }) {
  const [hexText, setHexText] = useState(color);
  useEffect(() => { setHexText(color); }, [color]);
  const paletteName: Record<AccentPaletteId, string> = { blue: c.accentBlue, violet: c.accentViolet, teal: c.accentTeal, amber: c.accentAmber, rose: c.accentRose, graphite: c.accentGraphite, custom: c.accentCustom };
  return <div className="general-setting-card" data-forced={forced || undefined}>
    <div><strong>{label}</strong><small>{help}</small></div>
    <div className="accent-swatches" role="radiogroup" aria-label={label}>
      {ACCENT_PALETTES.map((entry) => <button key={entry.id} type="button" role="radio" aria-checked={palette === entry.id} aria-label={`${label}: ${paletteName[entry.id]}`} title={paletteName[entry.id]} className={palette === entry.id ? "active" : ""} style={{ "--swatch": entry.hex } as React.CSSProperties} onClick={() => onChange({ accentPalette: entry.id })}><i /></button>)}
      <button type="button" role="radio" aria-checked={palette === "custom"} aria-label={`${label}: ${c.accentCustom}`} title={c.accentCustom} className={`custom ${palette === "custom" ? "active" : ""}`} style={{ "--swatch": color } as React.CSSProperties} onClick={() => onChange({ accentPalette: "custom" })}><i /></button>
    </div>
    {palette === "custom" && <div className="accent-custom-row">
      <input type="color" aria-label={`${label}: ${c.accentCustom}`} value={color} onChange={(event) => onChange({ accentColor: normalizeHexColor(event.target.value) })} />
      <input type="text" aria-label={`${label}: ${c.accentHex}`} maxLength={7} spellCheck={false} value={hexText} onChange={(event) => { setHexText(event.target.value); const valid = normalizeHexColor(event.target.value, ""); if (valid) onChange({ accentColor: valid }); }} onBlur={() => setHexText(color)} />
    </div>}
  </div>;
}

export function AppearanceSettings({ c, draft, setDraft, admin }: { c: CopySet; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; admin: boolean }) {
  const appearance = draft.preferences.appearance || DEFAULT_APPEARANCE;
  const locale: Locale = draft.preferences.language === "ko" ? "ko" : "en";
  const loginAppearance = draft.loginAppearance || DEFAULT_LOGIN_APPEARANCE;
  const patchLogin = (value: Partial<LoginAppearance>) => setDraft((current) => ({ ...current, loginAppearance: { ...(current.loginAppearance || DEFAULT_LOGIN_APPEARANCE), ...value } }));
  const togglePreference = (key: "showModelIdentifiers" | "renderStrikethrough") => setDraft((current) => ({
    ...current,
    preferences: { ...current.preferences, [key]: current.preferences[key] === false },
  }));
  const patch = (value: Partial<AppearancePreferences>) => setDraft((current) => ({
    ...current,
    preferences: { ...current.preferences, appearance: { ...(current.preferences.appearance || DEFAULT_APPEARANCE), ...value } },
  }));
  const cards = (label: string, value: string, options: Array<{ id: string; icon: React.ReactNode; title: string; description: string }>, onSelect: (id: string) => void) =>
    <div className="option-cards appearance-cards" role="radiogroup" aria-label={label}>{options.map((option) => <button key={option.id} type="button" role="radio" aria-checked={value === option.id} className={value === option.id ? "active" : ""} onClick={() => onSelect(option.id)}>
      <span className="option-card-icon">{option.icon}</span>
      <div><strong>{option.title}</strong><small>{option.description}</small></div>
      {value === option.id && <Check size={16} />}
    </button>)}</div>;
  return <div className="settings-section scoped-settings">
    <SectionTitle icon={<Palette size={19} />} title={c.appearanceTitle} description={c.appearanceDesc} />
    {/* Parts of this long section; on a phone each is its own screen (settings-subpages). */}
    <div className="subpage-group" data-subpage={locale === "ko" ? "목록과 텍스트" : "Lists and text"} data-subpage-desc={locale === "ko" ? "모델 이름·식별자, 취소선, 가중치, 서버 이름 표시" : "Model identifiers, strikethrough, weights, server names"}>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.showModelIdentifiers}</strong><small>{c.showModelIdentifiersHelp}</small></div><button role="switch" aria-checked={draft.preferences.showModelIdentifiers !== false} aria-label={c.showModelIdentifiers} className={`toggle ${draft.preferences.showModelIdentifiers !== false ? "on" : ""}`} onClick={() => togglePreference("showModelIdentifiers")}><i /></button></div>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.renderStrikethrough}</strong><small>{c.renderStrikethroughHelp}</small></div><button role="switch" aria-checked={draft.preferences.renderStrikethrough !== false} aria-label={c.renderStrikethrough} className={`toggle ${draft.preferences.renderStrikethrough !== false ? "on" : ""}`} onClick={() => togglePreference("renderStrikethrough")}><i /></button></div>
    {admin && <div className="general-setting-card general-toggle-card" data-forced><div><strong>{c.showModelWeights}</strong><small>{c.showModelWeightsDesc}</small></div><button role="switch" aria-checked={draft.showModelWeights === true} aria-label={c.showModelWeights} className={`toggle ${draft.showModelWeights ? "on" : ""}`} onClick={() => setDraft((current) => ({ ...current, showModelWeights: !current.showModelWeights }))}><i /></button></div>}
    {admin && <div className="general-setting-card general-toggle-card" data-forced><div><strong>{c.showModelConnectionNames}</strong><small>{c.showModelConnectionNamesDesc}</small></div><button role="switch" aria-checked={draft.showModelConnectionNames === true} aria-label={c.showModelConnectionNames} className={`toggle ${draft.showModelConnectionNames ? "on" : ""}`} onClick={() => setDraft((current) => ({ ...current, showModelConnectionNames: !current.showModelConnectionNames }))}><i /></button></div>}
    {draft.models.some((model) => model.routerModel) && <div className="general-setting-card general-toggle-card"><div><strong>{c.lmfShowAllWindows}</strong><small>{c.lmfShowAllWindowsHelp}</small></div><button type="button" role="switch" aria-checked={appearance.lmfShowAllWindows === true} aria-label={c.lmfShowAllWindows} className={`toggle ${appearance.lmfShowAllWindows === true ? "on" : ""}`} onClick={() => patch({ lmfShowAllWindows: appearance.lmfShowAllWindows !== true })}><i /></button></div>}
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "색상" : "Colours"} data-subpage-desc={locale === "ko" ? "강조 색상, 배경 색, 로그인 화면 색상" : "Accent, background glow, sign-in colour"}>
    <AccentPicker c={c} label={c.accentTitle} help={c.accentHelp} palette={appearance.accentPalette} color={appearance.accentColor} onChange={patch} />
    <div className="general-setting-card general-toggle-card"><div><strong>{c.chatBackgroundGlow}</strong><small>{c.chatBackgroundGlowHelp}</small></div><button type="button" role="switch" aria-checked={appearance.chatBackgroundGlow !== false} aria-label={c.chatBackgroundGlow} className={`toggle ${appearance.chatBackgroundGlow !== false ? "on" : ""}`} onClick={() => patch({ chatBackgroundGlow: appearance.chatBackgroundGlow === false })}><i /></button></div>
    {admin && <AccentPicker forced c={c} label={c.loginAccentTitle} help={c.loginAccentHelp} palette={loginAppearance.accentPalette} color={loginAppearance.accentColor} onChange={patchLogin} />}
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "환영 메시지" : "Greetings"} data-subpage-desc={locale === "ko" ? "시간대별 메인 화면 문구" : "Main screen greetings by time of day"}>
    <div className="general-setting-card greeting-settings">
      <div><strong>{locale === "ko" ? "환영 메시지" : "Greetings"}</strong><small>{locale === "ko" ? "메인 화면을 열 때마다 시간대에 맞는 문구를 무작위로 표시합니다." : "Show a random greeting for the time of day whenever the home screen opens."}</small></div>
      <p className="settings-help">{locale === "ko" ? "현재 언어의 문구를 편집합니다. {name}은 이름으로 바뀌며, 비워 두면 기본 문구를 사용합니다." : "Edit greetings for the current language. {name} becomes your name; leave blank to use the default."}</p>
      {BAND_STARTS.map(([band, start], bandIndex) => {
        const names = locale === "ko" ? ["이른 새벽", "아침", "점심", "오후", "저녁", "밤", "늦은 밤"] : ["Early dawn", "Morning", "Midday", "Afternoon", "Evening", "Night", "Late night"];
        const end = BAND_STARTS[(bandIndex + 1) % BAND_STARTS.length][1];
        return <details key={band}><summary>{names[bandIndex]} <span>{String(start).padStart(2, "0")}:00–{String(end).padStart(2, "0")}:00</span></summary>
          <div className="greeting-fields">{greetingsFor(locale, band).map((fallback, index) => <label className="field" key={index}><span>{locale === "ko" ? "문구" : "Greeting"} {index + 1}</span><input maxLength={200} value={appearance.greetings?.[locale]?.[band]?.[index] ?? fallback} onChange={(event) => {
            const lines = [...(appearance.greetings?.[locale]?.[band] || greetingsFor(locale, band))];
            lines[index] = event.target.value;
            patch({ greetings: { ...appearance.greetings, [locale]: { ...appearance.greetings?.[locale], [band]: lines } } });
          }} placeholder={fallback} /></label>)}</div>
        </details>;
      })}
    </div>
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "사이드바" : "Sidebar"} data-subpage-desc={locale === "ko" ? "사이드바에 고정할 항목과 순서" : "Pinned items and their order"}>
    <SidebarPinnedCard ko={locale === "ko"} value={appearance.sidebarPinned} onChange={sidebarPinned => patch({ sidebarPinned })} />
    </div><div className="subpage-group" data-subpage={locale === "ko" ? "응답 표시" : "Responses"} data-subpage-desc={locale === "ko" ? "도구 기록 줄 바꿈, 외부 이미지, 추론 설명, 생각 시간, 진행률, 스트리밍 표시" : "Tool record wrapping, external images, reasoning notes, thinking time, progress, streaming"}>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.wrapToolLines}</strong><small>{c.wrapToolLinesHelp}</small></div><button type="button" role="switch" aria-checked={appearance.wrapToolLines === true} aria-label={c.wrapToolLines} className={`toggle ${appearance.wrapToolLines === true ? "on" : ""}`} onClick={() => patch({ wrapToolLines: appearance.wrapToolLines !== true })}><i /></button></div>
    <div className="general-setting-card general-toggle-card"><div><strong>{c.autoLoadMedia}</strong><small>{c.autoLoadMediaDesc}</small></div>
      <button type="button" role="switch" aria-checked={appearance.autoLoadMedia === true} aria-label={c.autoLoadMedia} className={`toggle ${appearance.autoLoadMedia === true ? "on" : ""}`} onClick={() => patch({ autoLoadMedia: appearance.autoLoadMedia !== true })}><i /></button></div>
    <div className="general-setting-card">
      <div><strong>{c.reasoningNotesTitle}</strong><small>{c.reasoningNotesHelp}</small></div>
      <div className="reasoning-notes-head">
        <button role="switch" aria-checked={appearance.showReasoningNotes} aria-label={c.reasoningNotesTitle} className={`toggle ${appearance.showReasoningNotes ? "on" : ""}`} onClick={() => patch({ showReasoningNotes: !appearance.showReasoningNotes })}><i /></button>
      </div>
      {appearance.showReasoningNotes && <><div className="reasoning-notes">
        {REASONING_NOTE_KEYS.map((key) => <label className="field" key={key}>
          <span>{reasoningOptionName(key === "off" ? "off" : key)}</span>
          <input value={appearance.reasoningNotes?.[key] || ""} maxLength={200} placeholder={defaultReasoningNote(key, locale)} onChange={(event) => {
            const notes = { ...(appearance.reasoningNotes || {}) };
            if (event.target.value.trim()) notes[key] = event.target.value; else delete notes[key];
            patch({ reasoningNotes: notes });
          }} />
        </label>)}
      </div><p className="settings-help">{c.reasoningNotesReset}</p></>}
    </div>
    <div className="general-setting-card thinking-timing-settings">
      <div><strong>{c.thinkingTimingTitle}</strong><small>{c.thinkingTimingHelp}</small></div>
      <div className="thinking-timing-toggle"><span><strong>{c.thinkingIncludesPrompt}</strong><small>{c.thinkingIncludesPromptDesc}</small></span><button type="button" role="switch" aria-checked={appearance.thinkingIncludesPromptTime} aria-label={c.thinkingIncludesPrompt} className={`toggle ${appearance.thinkingIncludesPromptTime ? "on" : ""}`} onClick={() => patch({ thinkingIncludesPromptTime: !appearance.thinkingIncludesPromptTime })}><i /></button></div>
      <div className="thinking-timing-toggle"><span><strong>{c.thinkingShowsPrompt}</strong><small>{c.thinkingShowsPromptDesc}</small></span><button type="button" role="switch" aria-checked={appearance.thinkingShowsPromptTime} aria-label={c.thinkingShowsPrompt} className={`toggle ${appearance.thinkingShowsPromptTime ? "on" : ""}`} onClick={() => patch({ thinkingShowsPromptTime: !appearance.thinkingShowsPromptTime })}><i /></button></div>
    </div>
    <div className="general-setting-card">
      <div><strong>{locale === "ko" ? "모델 서버 진행률" : "Model server progress"}</strong><small>{locale === "ko" ? "모델 로드와 프롬프트 처리 상태의 표시 방식입니다. 서버에서 진행률을 제공하지 않으면 로딩 표시를 사용합니다." : "Display model loading and prompt processing progress. Loading indicators are used when the server provides no percentage."}</small></div>
      <SelectMenu label={locale === "ko" ? "진행률 표시" : "Progress display"} value={appearance.lmStudioProgress} options={[
        { value: "text", label: locale === "ko" ? "상태 메시지" : "Status message" },
        { value: "percent", label: locale === "ko" ? "퍼센트" : "Percentage" },
        { value: "donut", label: locale === "ko" ? "도넛" : "Donut" },
        { value: "both", label: locale === "ko" ? "퍼센트와 도넛" : "Percentage and donut" },
      ]} onChange={(value) => patch({ lmStudioProgress: value as AppearancePreferences["lmStudioProgress"] })} />
    </div>
    <div className="general-setting-card">
      <div><strong>{c.streamRevealTitle}</strong><small>{c.streamRevealHelp}</small></div>
      {cards(c.streamRevealTitle, appearance.streamReveal, [
        { id: "instant", icon: <Zap size={17} />, title: c.streamInstant, description: c.streamInstantDesc },
        { id: "fade", icon: <Type size={17} />, title: c.streamFade, description: c.streamFadeDesc },
      ], (id) => patch({ streamReveal: id as AppearancePreferences["streamReveal"] }))}
      {appearance.streamReveal === "fade" && <><p className="settings-help">{c.streamFadeDurationHelp}</p><div className="appearance-slider"><input type="range" min={80} max={800} step={20} aria-label={c.streamFadeDuration} value={appearance.streamFadeDurationMs} onChange={(event) => patch({ streamFadeDurationMs: Number(event.target.value) })} /><b>{appearance.streamFadeDurationMs} ms</b></div></>}
    </div>
  </div>
  </div>;
}
