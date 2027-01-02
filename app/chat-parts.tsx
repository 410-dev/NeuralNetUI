"use client";

import type { ModelConfig, Locale } from "@/lib/types";
import { Image as ImageIcon, ImageOff, UserRound } from "lucide-react";
import {
  CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, useLayoutEffect, useRef, useState,
} from "react";
import { followAfterScroll, isNearScrollBottom, SCROLL_INTENT_MS } from "@/lib/chat-scroll";
import type { CopySet } from "./chat-copy";

/**
 * One line of secondary text that, when wider than its row, flows right-to-left without end: a second copy follows
 * the first after a gap of about eight spaces, so the loop never jumps back. Short text sits still; reduced motion
 * wraps it instead.
 */
export function MarqueeText({ text }: { text: string }) {
  const outerRef = useRef<HTMLElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const [loop, setLoop] = useState<{ gap: number; distance: number } | null>(null);
  useLayoutEffect(() => {
    const outer = outerRef.current, inner = innerRef.current;
    if (!outer || !inner) return;
    const measure = () => {
      if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) { setLoop(null); return; }
      const style = getComputedStyle(inner);
      const textWidth = inner.offsetWidth - (parseFloat(style.paddingRight) || 0);
      if (textWidth <= outer.clientWidth + 1) { setLoop(null); return; }
      const gap = Math.round((parseFloat(getComputedStyle(outer).fontSize) || 11) * 2.5);
      const distance = Math.ceil(textWidth) + gap;
      setLoop(current => current?.gap === gap && current.distance === distance ? current : { gap, distance });
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(outer);
    return () => observer?.disconnect();
  }, [text]);
  const trackStyle = loop ? { "--marquee-distance": `-${loop.distance}px`, "--marquee-duration": `${(loop.distance / 32).toFixed(2)}s` } as CSSProperties : undefined;
  const copyStyle = loop ? { paddingRight: loop.gap } : undefined;
  return <em ref={outerRef} className={`marquee-text ${loop ? "overflowing" : ""}`} title={loop ? text : undefined}>
    <span className="marquee-track" style={trackStyle}><span ref={innerRef} style={copyStyle}>{text}</span>{loop && <span style={copyStyle} aria-hidden="true">{text}</span>}</span>
  </em>;
}

export function ModelImageBadge({model,c}:{model:ModelConfig;c:CopySet}){
  if(model.imageGeneration!==true)return null;
  const input=model.imageInput!==false,label=input?c.imageGenerationBadge:c.imageGenerationNoInputBadge;
  return <b className={`model-image-badge ${input?"":"no-input"}`} title={label} aria-label={label}>{input?<ImageIcon size={12}/>:<ImageOff size={12}/>}</b>;
}

export function formatTokens(value: number, locale: Locale) {
  return new Intl.NumberFormat(locale === "ko" ? "ko-KR" : "en-US").format(value);
}

export function useLongPress(onLongPress: () => void, disabled = false) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef({ x: 0, y: 0 });
  const cancel = () => { if (timer.current) clearTimeout(timer.current); timer.current = null; };
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (disabled || event.pointerType === "mouse") return;
      origin.current = { x: event.clientX, y: event.clientY };
      cancel();
      timer.current = setTimeout(() => { navigator.vibrate?.(20); onLongPress(); timer.current = null; }, 520);
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 12) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event: ReactMouseEvent<HTMLElement>) => event.preventDefault(),
  };
}

export function StructuredJson({ value }: { value: unknown }) {
  return <pre className="structured-json"><code>{JSON.stringify(value ?? {}, null, 2)}</code></pre>;
}

/** Browser clock minus server clock, refreshed from every job snapshot so live timers count from the server's start times. */
export const serverClock = { offset: 0 };

/**
 * Keeps a live text box at its newest line. Text that grows faster than a programmatic scroll lands must not read as
 * the person scrolling away, so only their own wheel, touch, drag or keys stop the follow, and auto-scroll pauses
 * briefly after such input.
 */
export function useLiveFollow(live: boolean, text: string) {
  const [autoFollow, setAutoFollow] = useState(true);
  const autoFollowRef = useRef(true);
  const bodyRef = useRef<HTMLDivElement>(null);
  const userIntentAt = useRef(0);
  const markUserIntent = () => { userIntentAt.current = Date.now(); };
  useLayoutEffect(() => {
    if (live && autoFollowRef.current && bodyRef.current && Date.now() - userIntentAt.current > SCROLL_INTENT_MS) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [live, text]);
  const handleScroll = () => {
    const body = bodyRef.current;
    if (!live || !body) return;
    const nearBottom = isNearScrollBottom(body, 24);
    const following = followAfterScroll(nearBottom, autoFollowRef.current, userIntentAt.current, Date.now(), SCROLL_INTENT_MS);
    if (following && !nearBottom) body.scrollTop = body.scrollHeight;
    if (following !== autoFollowRef.current) { autoFollowRef.current = following; setAutoFollow(following); }
  };
  const resume = () => {
    autoFollowRef.current = true; setAutoFollow(true);
    if (bodyRef.current) bodyRef.current.scrollTo({ top: bodyRef.current.scrollHeight, behavior: "smooth" });
  };
  return { bodyRef, autoFollow, handleScroll, markUserIntent, resume };
}

export function EmptyState({ text }: { text: string }) { return <div className="empty-state"><UserRound size={22} /><p>{text}</p></div>; }
