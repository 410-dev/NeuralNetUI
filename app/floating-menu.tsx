"use client";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./floating-menu.css";

export type FloatingMenuItem = { id: string; label: string; icon: ReactNode; danger?: boolean; onSelect: () => void };
const GAP = 8;

/**
 * A menu drawn over the page, so no scrolling list or dialog can cut it off. `row`: under the anchor's end, or beside or
 * over it where there is no room. `over`: above the anchor and as wide as it.
 */
export function FloatingMenu({ label, items, anchor, placement, closing, onClose }: { label: string; items: FloatingMenuItem[]; anchor: HTMLElement; placement: "row" | "over"; closing: boolean; onClose: (returnFocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null), close = useRef(onClose); close.current = onClose;
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  useLayoutEffect(() => {
    const box = anchor.getBoundingClientRect(), height = ref.current!.offsetHeight;
    if (placement === "over") {
      const width = Math.max(box.width, 200), left = Math.min(box.left, window.innerWidth - GAP - width);
      setPlace({ left: Math.max(GAP, left), bottom: window.innerHeight - box.top + GAP, width, transformOrigin: "bottom center" });
      return;
    }
    const width = ref.current!.offsetWidth, below = box.bottom + 4 + height <= window.innerHeight - GAP;
    const left = box.left + width <= window.innerWidth - GAP ? box.left : window.innerWidth - GAP - width;
    setPlace({ left: Math.max(GAP, left), top: below ? box.bottom + 4 : Math.max(GAP, box.top - 4 - height), transformOrigin: below ? "left top" : "left bottom" });
  }, [anchor, placement, items.length]);
  const placed = place.visibility !== "hidden";
  useEffect(() => { if (placed) ref.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true }); }, [placed]);
  useEffect(() => {
    const outside = (event: Event) => { const target = event.target as Node; if (!ref.current?.contains(target) && !anchor.contains(target)) close.current(false); };
    const moved = () => close.current(false);
    document.addEventListener("pointerdown", outside);
    // Scrolling what is under the menu would leave it pointing at another row.
    document.addEventListener("scroll", outside, true);
    window.addEventListener("resize", moved);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("scroll", outside, true); window.removeEventListener("resize", moved); };
  }, [anchor]);
  function keyDown(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    const rows = [...ref.current!.querySelectorAll<HTMLElement>("[role=menuitem]")], at = rows.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 + rows.length : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault(); rows[next % rows.length]?.focus();
  }
  return createPortal(<div ref={ref} className={`floating-menu ${placement} ${closing ? "closing" : ""}`} role="menu" aria-label={label} style={place} inert={closing} onKeyDown={keyDown}>
    {items.map(item => <button key={item.id} type="button" role="menuitem" tabIndex={-1} className={`${item.id}-item ${item.danger ? "danger" : ""}`} onClick={() => { onClose(true); item.onSelect(); }}>{item.icon}<span>{item.label}</span></button>)}
  </div>, document.body);
}
