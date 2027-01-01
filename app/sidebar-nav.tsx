"use client";

import { AlarmClock, Bot, ChevronDown, ChevronUp, Ellipsis, FolderOpen, HardDrive, MessageSquarePlus, Monitor, Search, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { nudgeItemById } from "@/lib/ordered-list";
import { SIDEBAR_NAV_IDS, splitSidebarNav, type SidebarNavId } from "@/lib/sidebar-nav";
import { usePresence } from "./motion";
import "./sidebar-nav.css";

const NAV: Record<SidebarNavId, { icon: LucideIcon; ko: string; en: string }> = {
  search: { icon: Search, ko: "채팅 검색", en: "Search chats" },
  agent: { icon: Bot, ko: "에이전트", en: "Agent" },
  schedules: { icon: AlarmClock, ko: "예약 작업", en: "Scheduled tasks" },
  drive: { icon: FolderOpen, ko: "드라이브", en: "Drive" },
  computer: { icon: Monitor, ko: "컴퓨터", en: "Computer" },
  storage: { icon: HardDrive, ko: "저장소 관리", en: "Storage manager" },
};

export type SidebarNavEntry = {
  /** Opens the item. Without it the item is not offered anywhere. */
  onOpen?: () => void;
  active?: boolean;
  /** A count at the end of the row. */
  badge?: number;
  /** Something there needs the person: a dot on the row, and on More when the row is under it. */
  attention?: boolean;
  /** Whether what the row opens is connected, for items that can be offline. */
  online?: boolean;
};
type Item = SidebarNavEntry & { id: SidebarNavId; onOpen: () => void };

function Marks({ item, ko }: { item: Item; ko: boolean }) {
  return <>
    {(item.badge ?? 0) > 0 && <em className="nav-count">{item.badge}</em>}
    {item.attention && <i className="nav-attention" role="img" aria-label={ko ? "확인 필요" : "Needs attention"} />}
    {item.online !== undefined && <i className={`computer-dot nav-dot ${item.online ? "on" : ""}`} role="img" aria-label={item.online ? (ko ? "연결됨" : "Connected") : (ko ? "꺼져 있음" : "Offline")} />}
  </>;
}

const GAP = 8;

/** The unpinned items, beside the More row where there is room and under or over it where there is not. */
function MoreFlyout({ id, items, ko, anchor, closing, onClose }: { id: string; items: Item[]; ko: boolean; anchor: HTMLElement; closing: boolean; onClose: (returnFocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose); close.current = onClose;
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const row = anchor.getBoundingClientRect(), width = ref.current!.offsetWidth, height = ref.current!.offsetHeight;
    const beside = row.right + GAP + width <= window.innerWidth - GAP;
    const below = row.bottom + GAP + height <= window.innerHeight - GAP;
    const left = beside ? row.right + GAP : Math.min(row.left, window.innerWidth - GAP - width);
    const top = beside ? Math.min(row.top - 5, window.innerHeight - GAP - height) : below ? row.bottom + 4 : row.top - 4 - height;
    setPlace({ left: Math.max(GAP, left), top: Math.max(GAP, top), transformOrigin: beside ? "left top" : below ? "top left" : "bottom left" });
  }, [anchor, items.length]);
  const placed = place.visibility !== "hidden";
  useEffect(() => { if (placed) ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }); }, [placed]);
  useEffect(() => {
    const outside = (event: PointerEvent) => { const target = event.target as Node; if (!ref.current?.contains(target) && !anchor.contains(target)) close.current(false); };
    const moved = () => close.current(false);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("resize", moved);
    return () => { document.removeEventListener("pointerdown", outside); window.removeEventListener("resize", moved); };
  }, [anchor]);
  function keyDown(event: KeyboardEvent) {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    if (event.key === "Tab") { event.preventDefault(); onClose(true); return; }
    const rows = [...ref.current!.querySelectorAll<HTMLElement>("[role=menuitem]")], at = rows.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 + rows.length : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault(); rows[next % rows.length]?.focus();
  }
  return createPortal(<div ref={ref} id={id} className={`nav-flyout ${closing ? "closing" : ""}`} role="menu" aria-label={ko ? "더보기" : "More"} style={place} inert={closing} onKeyDown={keyDown}>
    {items.map(item => { const { icon: Icon, ...name } = NAV[item.id]; return <button key={item.id} type="button" role="menuitem" tabIndex={-1} className={`nav-row ${item.id}-nav ${item.active ? "active" : ""}`}
      // The row is about to go: what opens returns the focus to More when it closes.
      onClick={() => { onClose(true); item.onOpen(); }}><Icon size={17} /><span>{ko ? name.ko : name.en}</span><Marks item={item} ko={ko} /></button>; })}
  </div>, document.body);
}

export function SidebarNav({ ko, pinned, newChat, entries }: { ko: boolean; pinned: readonly SidebarNavId[]; newChat: { label: string; onOpen: () => void }; entries: Partial<Record<SidebarNavId, SidebarNavEntry>> }) {
  const moreRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const items = SIDEBAR_NAV_IDS.flatMap((id): Item[] => { const entry = entries[id]; return entry?.onOpen ? [{ ...entry, id, onOpen: entry.onOpen }] : []; });
  const rows = splitSidebarNav(items, pinned);
  const flyout = usePresence(open && rows.more.length ? true : null, 140);
  const waiting = rows.more.some(item => item.attention || (item.badge ?? 0) > 0);
  const close = (returnFocus: boolean) => { setOpen(false); if (returnFocus) moreRef.current?.focus({ preventScroll: true }); };
  return <nav className="sidebar-nav" aria-label={ko ? "메뉴" : "Menu"}>
    <div className="new-chat-halo"><button type="button" className="nav-row primary-nav" title={newChat.label} aria-label={newChat.label} onClick={newChat.onOpen}><MessageSquarePlus size={18} /><span>{newChat.label}</span></button></div>
    {rows.pinned.map(item => { const { icon: Icon, ...name } = NAV[item.id], label = ko ? name.ko : name.en; return <button key={item.id} type="button" className={`nav-row ${item.id}-nav ${item.active ? "active" : ""}`} title={label} aria-current={item.active ? "page" : undefined} onClick={item.onOpen}><Icon size={17} /><span>{label}</span><Marks item={item} ko={ko} /></button>; })}
    {rows.more.length > 0 && <button ref={moreRef} type="button" className={`nav-row more-nav ${open ? "open" : ""} ${rows.more.some(item => item.active) ? "active" : ""}`} title={ko ? "더보기" : "More"} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? "sidebar-more" : undefined} onClick={() => setOpen(value => !value)}><Ellipsis size={17} /><span>{ko ? "더보기" : "More"}</span>{waiting && <i className="nav-attention" role="img" aria-label={ko ? "새 소식 있음" : "Has updates"} />}</button>}
    {flyout.value && moreRef.current && <MoreFlyout id="sidebar-more" items={rows.more} ko={ko} anchor={moreRef.current} closing={flyout.closing} onClose={close} />}
  </nav>;
}

/** Settings > Appearance: which items stay in the sidebar, and in which order. `unavailable` lists items this server does not offer. */
export function SidebarPinnedCard({ ko, value, onChange, unavailable = [] }: { ko: boolean; value: readonly SidebarNavId[]; onChange: (value: SidebarNavId[]) => void; unavailable?: readonly SidebarNavId[] }) {
  const offered = (id: SidebarNavId) => !unavailable.includes(id);
  const pinned = value.filter(offered), rest = SIDEBAR_NAV_IDS.filter(id => offered(id) && !value.includes(id));
  // Items not offered now keep their place at the end of the saved list.
  const save = (next: SidebarNavId[]) => onChange([...next, ...value.filter(id => !offered(id))]);
  const move = (id: SidebarNavId, by: -1 | 1) => save(nudgeItemById(pinned.map(item => ({ id: item })), id, by).map(item => item.id));
  const row = (id: SidebarNavId, index: number) => {
    const { icon: Icon, ...name } = NAV[id], label = ko ? name.ko : name.en, on = index >= 0;
    return <li key={id} className={on ? "on" : ""}><Icon size={17} /><div><strong>{label}</strong>{id === "computer" && <small>{ko ? "컴퓨터를 연결했을 때만 보입니다." : "Shown only while a computer is set up."}</small>}</div>
      {on && <span className="sidebar-pin-order"><button type="button" disabled={index === 0} title={ko ? "위로" : "Move up"} aria-label={ko ? `${label} 위로` : `Move ${label} up`} onClick={() => move(id, -1)}><ChevronUp size={15} /></button><button type="button" disabled={index === pinned.length - 1} title={ko ? "아래로" : "Move down"} aria-label={ko ? `${label} 아래로` : `Move ${label} down`} onClick={() => move(id, 1)}><ChevronDown size={15} /></button></span>}
      <button type="button" role="switch" aria-checked={on} aria-label={ko ? `${label} 사이드바에 고정` : `Pin ${label} to the sidebar`} className={`toggle ${on ? "on" : ""}`} onClick={() => save(on ? pinned.filter(item => item !== id) : [...pinned, id])}><i /></button></li>;
  };
  return <div className="general-setting-card sidebar-pin-card">
    <div><strong>{ko ? "사이드바에 고정할 항목" : "Items pinned to the sidebar"}</strong><small>{ko ? "고정하지 않은 항목은 더보기에서 엽니다. 새 채팅은 항상 맨 위에 있습니다." : "The rest open from More. New chat always stays on top."}</small></div>
    <ul>{pinned.map(row)}{rest.map(id => row(id, -1))}</ul>
  </div>;
}
