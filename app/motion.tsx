"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Motion helpers, so a change of place reads as movement instead of a jump. Everything here turns itself off when the
 * person asked their system for reduced motion.
 */

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const EASE_OUT = "cubic-bezier(.22, .9, .3, 1)";

/**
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

/**
 * A section that opens and closes by animating its height (grid rows 0fr ↔ 1fr). By default its content stays
 * mounted; `lazy` mounts it on the first opening and lets it go once the closing motion has finished, for heavy
 * content (long reasoning, tool lists) that most of the time stays closed.
 */
export function Collapse({ open, children, className = "", lazy = false }: { open: boolean; children: ReactNode; className?: string; lazy?: boolean }) {
  const [rendered, setRendered] = useState(open || !lazy);
  // A lazy section starts closed for one frame after it mounts, so it opens with motion instead of appearing.
  const [expanded, setExpanded] = useState(open && !lazy);
  useEffect(() => {
    if (open) {
      setRendered(true);
      const frame = requestAnimationFrame(() => setExpanded(true));
      return () => cancelAnimationFrame(frame);
    }
    setExpanded(false);
    if (!lazy) return;
    const timer = window.setTimeout(() => setRendered(false), reducedMotion() ? 0 : 340);
    return () => window.clearTimeout(timer);
  }, [open, lazy]);
  if (!rendered) return null;
  return <div className={`collapse ${expanded ? "open" : ""} ${className}`} aria-hidden={!open} inert={!open}><div className="collapse-inner">{children}</div></div>;
}

/** Which way a view change moves: into something (forward), out of it (back), or along a list (next/prev). */
export type Motion = "none" | "forward" | "back" | "next" | "prev" | "fade";
export const motionClass = (motion: Motion) => motion === "none" ? "" : `motion-${motion}`;

const KEYFRAMES: Record<Exclude<Motion, "none">, Keyframe[]> = {
  forward: [{ opacity: 0, transform: "translateX(26px)" }, { opacity: 1, transform: "none" }],
  next: [{ opacity: 0, transform: "translateX(26px)" }, { opacity: 1, transform: "none" }],
  back: [{ opacity: 0, transform: "translateX(-26px)" }, { opacity: 1, transform: "none" }],
  prev: [{ opacity: 0, transform: "translateX(-26px)" }, { opacity: 1, transform: "none" }],
  fade: [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }],
};

/** Plays an arrival on an element that is already on screen (its content changed in place). */
export function animateIn(element: Element | null | undefined, motion: Motion, duration = 320) {
  if (!element || motion === "none" || reducedMotion() || typeof (element as HTMLElement).animate !== "function") return;
  (element as HTMLElement).animate(KEYFRAMES[motion], { duration, easing: EASE_OUT });
}

/** Shrinks and fades an element away, then runs `done` (which removes it); immediately with reduced motion. */
export function animateOut(element: Element | null | undefined, done: () => void, duration = 200) {
  const target = element as HTMLElement | null | undefined;
  if (!target || reducedMotion() || typeof target.animate !== "function") { done(); return; }
  const animation = target.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.94)" }], { duration, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" });
  animation.onfinish = () => done();
}

/**
 * Keeps the last value of something that just went away for one closing beat, so it can play an exit: `value` is
 * what to render (the current value, or the previous one while closing) and `closing` says which.
 */
export function usePresence<T>(current: T | null | undefined, ms = 160): { value: T | null | undefined; closing: boolean } {
  const [kept, setKept] = useState(current);
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    if (current !== null && current !== undefined) { setKept(current); setClosing(false); return; }
    if (kept === null || kept === undefined) return;
    if (reducedMotion()) { setKept(current); return; }
    setClosing(true);
    const timer = window.setTimeout(() => { setKept(current); setClosing(false); }, ms);
    return () => window.clearTimeout(timer);
    // `kept` is read only to know whether something is left to close.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, ms]);
  return { value: current ?? kept, closing };
}

/** Folds a row away (fading while its height and margins close), then resolves; at once with reduced motion. */
export function animateRemove(element: Element | null | undefined, duration = 240): Promise<void> {
  const target = element as HTMLElement | null | undefined;
  if (!target || reducedMotion() || typeof target.animate !== "function") return Promise.resolve();
  const style = getComputedStyle(target);
  const animation = target.animate([
    { opacity: 1, height: `${target.offsetHeight}px`, marginTop: style.marginTop, marginBottom: style.marginBottom, overflow: "hidden" },
    { opacity: 0, height: "0px", marginTop: "0px", marginBottom: "0px", overflow: "hidden" },
  ], { duration, easing: "cubic-bezier(.4, 0, .2, 1)", fill: "forwards" });
  return animation.finished.then(() => undefined, () => undefined);
}

/** Plays a short arrival on `ref` whenever `key` changes after the first render (a list's page or filter changed). */
export function useSwapAnimation<T extends HTMLElement>(key: unknown, motion: Motion = "fade") {
  const ref = useRef<T>(null);
  const last = useRef(key);
  useLayoutEffect(() => {
    if (Object.is(last.current, key)) return;
    last.current = key;
    animateIn(ref.current, motion, 240);
  }, [key, motion]);
  return ref;
}
