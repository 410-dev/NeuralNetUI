"use client";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Info } from "lucide-react";

/**
 * Keeps a popover mounted through its closing animation so opening and closing both animate.
 * Callers render while `mounted` and add the `closing` class for the exit keyframes.
 */
export function usePopoverPresence(open: boolean, duration = 170) {
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (open) { setMounted(true); setClosing(false); return; }
    if (!mounted) return;
    setClosing(true);
    const timer = window.setTimeout(() => { setMounted(false); setClosing(false); }, duration);
    return () => window.clearTimeout(timer);
  }, [open, mounted, duration]);
  return { mounted, closing };
}

export type SelectOptionNote = { state: "yes" | "partial" | "no"; label: string; detail?: string };
/** Hover-revealed capability table for one option, with a flat summary for assistive technology. */
export type SelectOptionInfo = { title: string; rows: SelectOptionNote[]; summary: string };
export type SelectOption = { value: string; label: string; detail?: string; info?: SelectOptionInfo };

/** Space between the list and its trigger, and between the list and the window's edge. */
const GAP = 6, EDGE = 8, MAX_HEIGHT = 300;

/** Puts an element into the browser's top layer, over every dialog, where no scrolling or folding ancestor can cut it off. */
function raise(element: HTMLElement | null) {
  // Browsers from before 2024 may not know popovers: there the element stays where it is in the page.
  if (!element?.isConnected || !("showPopover" in element) || element.matches(":popover-open")) return;
  element.showPopover();
}

/** Whether any of the element can be seen inside the boxes that scroll or hide their overflow around it. */
function inSight(element: HTMLElement) {
  const own = element.getBoundingClientRect();
  let top = Math.max(0, own.top), bottom = Math.min(window.innerHeight, own.bottom);
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(node).overflowY)) continue;
    const box = node.getBoundingClientRect();
    top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom);
  }
  return bottom > top;
}

/** Under the trigger, or over it where there is more room, and never past the window's edges. */
function placeBeside(trigger: HTMLElement, list: HTMLElement): { up: boolean; style: CSSProperties } {
  const box = trigger.getBoundingClientRect(), width = document.documentElement.clientWidth, height = window.innerHeight;
  const below = height - EDGE - box.bottom - GAP, above = box.top - GAP - EDGE;
  // Its layout size is what counts: the list is scaled while it opens, and may be shortened already.
  const wanted = Math.min(MAX_HEIGHT, list.scrollHeight + list.offsetHeight - list.clientHeight), up = wanted > below && above > below;
  const listWidth = Math.max(list.offsetWidth, box.width), left = box.left + listWidth > width - EDGE ? box.right - listWidth : box.left;
  return { up, style: {
    left: Math.max(EDGE, left), minWidth: box.width, maxHeight: Math.max(0, Math.min(MAX_HEIGHT, up ? above : below)),
    ...(up ? { bottom: height - box.top + GAP } : { top: box.bottom + GAP }),
  } };
}

/**
 * The workspace's only dropdown. Native selects cannot carry the pill shape, the popover
 * animation or the option descriptions the model picker established, so every choice uses this.
 */
export function SelectMenu({ value, options, onChange, label, placeholder, disabled, compact }: {
  value: string; options: SelectOption[]; onChange: (value: string) => void;
  label: string; placeholder?: string; disabled?: boolean; compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<ReturnType<typeof placeBeside>>();
  const [highlight, setHighlight] = useState(0);
  // The list scrolls and clips its own overflow, so a capability tooltip is placed against the viewport.
  const [info, setInfo] = useState<{ index: number; right: number; top?: number; bottom?: number } | null>(null);
  const fieldId = useId();
  const { mounted, closing } = usePopoverPresence(open);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => {
    if (!open) return;
    const closeOnOutsidePress = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !wrapRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePress);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePress);
  }, [open]);

  // Roving focus keeps arrow keys and screen readers on the same option.
  useEffect(() => { if (open) listRef.current?.querySelectorAll<HTMLButtonElement>("[role=\"option\"]")[highlight]?.focus(); }, [open, mounted, highlight]);

  const settle = useCallback(() => {
    if (triggerRef.current && listRef.current) setPlace(placeBeside(triggerRef.current, listRef.current));
  }, []);
  // The list exists one render after `open`.
  useLayoutEffect(() => { if (open) { raise(listRef.current); settle(); } }, [open, mounted, options.length, settle]);
  useEffect(() => {
    if (!open) return;
    // The list stays at its trigger while the page under it moves, and goes once the trigger is scrolled away.
    const moved = (event: Event) => {
      const trigger = triggerRef.current;
      if (!trigger || event.type === "scroll" && !(event.target as Node).contains(trigger)) return;
      if (inSight(trigger)) settle(); else { setOpen(false); setInfo(null); }
    };
    document.addEventListener("scroll", moved, true); window.addEventListener("resize", moved);
    return () => { document.removeEventListener("scroll", moved, true); window.removeEventListener("resize", moved); };
  }, [open, settle]);

  function show() {
    if (disabled || !options.length) return;
    setHighlight(Math.max(0, selectedIndex));
    setOpen(true);
  }
  function hide(restoreFocus = true) { setOpen(false); setInfo(null); if (restoreFocus) triggerRef.current?.focus(); }
  function choose(next: string) { onChange(next); hide(); }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape" && open) { event.preventDefault(); hide(); return; }
    if (event.key === "Tab" && open) { setOpen(false); return; }
    if (!open) { if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Enter" || event.key === " ") { event.preventDefault(); show(); } return; }
    if (event.key === "ArrowDown") { event.preventDefault(); setHighlight((current) => (current + 1) % options.length); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setHighlight((current) => (current - 1 + options.length) % options.length); }
    else if (event.key === "Home") { event.preventDefault(); setHighlight(0); }
    else if (event.key === "End") { event.preventDefault(); setHighlight(options.length - 1); }
  }

  return <div className={`select-menu ${compact ? "compact" : ""} ${open ? "open" : ""}`} ref={wrapRef} onKeyDown={onKeyDown}>
    <button ref={triggerRef} type="button" className="select-trigger" disabled={disabled || !options.length} aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => (open ? hide(false) : show())}>
      <span>{selected?.label || placeholder || ""}</span>
      <ChevronDown size={15} className={open ? "rotate" : ""} />
    </button>
    {mounted && <div ref={listRef} popover="manual" style={place?.style} className={`popover select-popover ${place?.up ? "popover-up" : ""} ${closing ? "closing" : ""}`} role="listbox" aria-label={label} tabIndex={-1}>
      {options.map((option, index) => <div className="select-option-row" role="presentation" key={option.value}>
        <button type="button" role="option" aria-selected={option.value === value} aria-describedby={option.info ? `${fieldId}-note-${index}` : undefined} tabIndex={index === highlight ? 0 : -1} className={`select-option ${option.value === value ? "selected" : ""}`} onClick={() => choose(option.value)}>
          <span className="selection-dot">{option.value === value && <Check size={13} />}</span>
          <span><strong>{option.label}</strong>{option.detail && <small>{option.detail}</small>}</span>
        </button>
        {option.info && <>
          <span className="visually-hidden" id={`${fieldId}-note-${index}`}>{option.info.summary}</span>
          <span className="select-info" aria-hidden="true"
            onPointerEnter={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              const right = Math.round(window.innerWidth - box.right);
              // Hang the table above the marker once it sits low enough that below would overflow.
              setInfo(box.bottom > window.innerHeight * .55
                ? { index, right, bottom: Math.round(window.innerHeight - box.top + 8) }
                : { index, right, top: Math.round(box.bottom + 8) });
            }}
            onPointerLeave={() => setInfo(null)}><Info size={14} /></span>
        </>}
      </div>)}
    </div>}
    {info && options[info.index]?.info && typeof document !== "undefined" && createPortal(
      <div ref={raise} popover="manual" className="capability-tip" role="presentation" style={{ top: info.top, bottom: info.bottom, right: info.right }}>
        <strong>{options[info.index].info!.title}</strong>
        {options[info.index].info!.rows.map((row) => <span key={row.label} className={`capability-row ${row.state}`}>
          <i />
          <span><b>{row.label}</b>{row.detail && <em>{row.detail}</em>}</span>
        </span>)}
      </div>, document.body)}
  </div>;
}
