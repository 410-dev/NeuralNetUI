"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * Motion helpers for the agent screen, so a change of place reads as movement instead of a jump.
 *
 * useSlidingThumb: a segmented control's highlight slides to the active button (`.active` child). The container gets
 * --thumb-x/--thumb-w and draws the thumb with ::before (see `.sliding-tabs`); until it is measured the active
 * button keeps its own background, and the first placement does not animate.
 */
export function useSlidingThumb<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const place = () => {
      const active = box.querySelector<HTMLElement>(":scope > .active");
      if (!active) { box.removeAttribute("data-thumb"); return; }
      box.style.setProperty("--thumb-x", `${active.offsetLeft}px`);
      box.style.setProperty("--thumb-w", `${active.offsetWidth}px`);
      if (!box.hasAttribute("data-thumb")) { box.setAttribute("data-thumb", ""); requestAnimationFrame(() => box.setAttribute("data-thumb", "ready")); }
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box);
    for (const child of box.children) observer.observe(child);
    return () => observer.disconnect();
  });
  return ref;
}

/** A section that opens and closes by animating its height (grid rows 0fr ↔ 1fr); its content stays mounted. */
export function Collapse({ open, children, className = "" }: { open: boolean; children: ReactNode; className?: string }) {
  return <div className={`collapse ${open ? "open" : ""} ${className}`} aria-hidden={!open} inert={!open}><div className="collapse-inner">{children}</div></div>;
}

/** Which way a view change moves: into something (forward), out of it (back), or along a list (next/prev). */
export type Motion = "none" | "forward" | "back" | "next" | "prev";
export const motionClass = (motion: Motion) => motion === "none" ? "" : `motion-${motion}`;
