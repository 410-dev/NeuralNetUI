"use client";

import { usePresence } from "./motion";
import type { ConversationSummary, Locale } from "@/lib/types";
import { FloatingMenu } from "./floating-menu";
import {
  Copy, Download, Pencil, SlidersHorizontal, Trash2, UserRound, LogOut, Pin, PinOff, Settings, EllipsisVertical,
} from "lucide-react";
import { ReactNode, useRef, useState } from "react";
import type { CopySet } from "./chat-copy";
import { useLongPress } from "./chat-parts";

/**
 * One chat in the history list. Its actions float over the right end of the title on a blurred plate, so the title
 * keeps the full row until a pointer hovers it or, on touch screens, a long-press reveals them.
 */
export function HistoryRow({ item, active, afterPinned, c, locale, onOpen, onPin, onRename, onDelete, onDuplicate, onDownload }: { item: ConversationSummary; active: boolean; afterPinned: boolean; c: CopySet; locale: Locale; onOpen: () => void; onPin: () => void; onRename: () => void; onDelete: () => void; onDuplicate: () => void; onDownload?: () => void }) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const suppressClick = useRef(false);
  const [open, setOpen] = useState(false);
  const menu = usePresence(open ? true : null, 140);
  const longPress = useLongPress(() => { suppressClick.current = true; setOpen(true); });
  const ko = locale === "ko", label = ko ? `${item.title} 메뉴` : `Menu for ${item.title}`;
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) moreRef.current?.focus({ preventScroll: true }); };
  return <div data-history-id={item.id} className={`history-row long-press-target ${active ? "active" : ""} ${item.pinnedAt ? "pinned" : ""} ${afterPinned ? "after-pinned" : ""} ${open ? "menu-open" : ""}`} {...longPress}>
    <button className="history-item" onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } onOpen(); }}>{item.pinnedAt && <Pin className="history-pin-mark" size={12} aria-label={c.pinnedChat} />}<span>{item.title}</span></button>
    <button ref={moreRef} type="button" className="history-more" title={ko ? "더보기" : "More"} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => { suppressClick.current = false; setOpen(value => !value); }}><EllipsisVertical size={16} /></button>
    {menu.value && moreRef.current && <FloatingMenu label={label} anchor={moreRef.current} placement="row" closing={menu.closing} onClose={close} items={[
      { id: "rename", label: ko ? "이름 바꾸기" : "Rename", icon: <Pencil size={16} />, onSelect: onRename },
      { id: "pin", label: item.pinnedAt ? (ko ? "고정 해제" : "Unpin") : (ko ? "고정하기" : "Pin"), icon: item.pinnedAt ? <PinOff size={16} /> : <Pin size={16} />, onSelect: onPin },
      { id: "duplicate", label: ko ? "복제하기" : "Duplicate", icon: <Copy size={16} />, onSelect: onDuplicate },
      ...(onDownload ? [{ id: "download", label: ko ? "다운로드" : "Download", icon: <Download size={16} />, onSelect: onDownload }] : []),
      { id: "delete", label: ko ? "삭제" : "Delete", icon: <Trash2 size={16} />, danger: true, onSelect: onDelete },
    ]} />}
  </div>;
}

/** The account at the foot of the sidebar. The gear opens the settings; the name opens the account's own menu above it. */
export function ProfileCard({ ko, name, settingsLabel, onSettings, onPersonalization, onSignOut, children }: { ko: boolean; name: string; settingsLabel: string; onSettings: () => void; onPersonalization: () => void; onSignOut: () => void; children: React.ReactNode }) {
  const cardRef = useRef<HTMLDivElement>(null), nameRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const menu = usePresence(open ? true : null, 140), label = ko ? "계정 메뉴" : "Account menu";
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) nameRef.current?.focus({ preventScroll: true }); };
  return <div ref={cardRef} className={`profile-card ${open ? "menu-open" : ""}`}>
    <button ref={nameRef} type="button" className="profile-card-main" title={name} aria-label={`${name} · ${label}`} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(value => !value)}><span className="avatar"><UserRound size={19} /></span><span><strong>{name}</strong></span></button>
    {children}
    <button type="button" className="profile-settings-button" title={settingsLabel} aria-label={settingsLabel} onClick={onSettings}><Settings size={18} /></button>
    {menu.value && cardRef.current && <FloatingMenu label={label} anchor={cardRef.current} placement="over" closing={menu.closing} onClose={close} items={[
      { id: "personalization", label: ko ? "개인화" : "Personalization", icon: <SlidersHorizontal size={16} />, onSelect: onPersonalization },
      { id: "sign-out", label: ko ? "로그아웃" : "Sign out", icon: <LogOut size={16} />, onSelect: onSignOut },
    ]} />}
  </div>;
}
