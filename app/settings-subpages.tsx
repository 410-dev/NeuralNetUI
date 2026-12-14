"use client";

import { useLayoutEffect, useRef, useState, type RefObject } from "react";

export type Subpage = { title: string; description?: string };

/**
 * Long settings sections on a phone become a menu of their parts, each opened on its own screen, instead of one
 * page several screens tall.
 *
 * The parts are the elements marked `data-subpage` (with an optional title and `data-subpage-desc`); a section
 * without marks uses its own top-level `.settings-section` blocks. A section is split only when it is taller than
 * about one and a half screens when it opens. Parts not on screen get `data-sub-hidden`, which only the phone
 * stylesheet hides, so a wider window always shows the whole section.
 */
export function useMobileSubpages(content: RefObject<HTMLElement | null>, enabled: boolean, sectionKey: string, open: number | null): Subpage[] {
  const [pages, setPages] = useState<Subpage[]>([]);
  const decided = useRef(new Map<string, boolean>());
  const parts = useRef<HTMLElement[]>([]);
  useLayoutEffect(() => {
    const box = content.current;
    if (!box) return;
    const clear = () => box.querySelectorAll("[data-sub-hidden]").forEach(element => element.removeAttribute("data-sub-hidden"));
    const scan = () => {
      clear();
      if (!enabled) { parts.current = []; setPages(current => current.length ? [] : current); return; }
      let found = [...box.querySelectorAll<HTMLElement>("[data-subpage]")];
      if (found.length < 2) found = [...box.querySelectorAll<HTMLElement>(".settings-section")].filter(element => element.querySelector(":scope > .section-title h3"));
      found = found.filter(element => !found.some(other => other !== element && other.contains(element)));
      // Measured while everything is still shown; once split, a section stays split (hiding its parts makes it short).
      if (!decided.current.get(sectionKey)) decided.current.set(sectionKey, found.length >= 2 && box.scrollHeight > box.clientHeight * 1.6);
      if (!decided.current.get(sectionKey)) { parts.current = []; setPages(current => current.length ? [] : current); return; }
      parts.current = found;
      const next = found.map(element => ({
        title: (element.dataset.subpage || element.querySelector("h3, h4")?.textContent || "").trim(),
        description: (element.dataset.subpageDesc || element.querySelector(":scope .section-title p, :scope .plan-block-title p")?.textContent || "").trim() || undefined,
      }));
      setPages(current => JSON.stringify(current) === JSON.stringify(next) ? current : next);
      if (open === null || !found[open]) {
        found.forEach(element => element.setAttribute("data-sub-hidden", ""));
        // A wrapper left with nothing shown would still take its margins: it goes too.
        for (const element of found) for (let parent = element.parentElement; parent && parent !== box; parent = parent.parentElement) {
          if ([...parent.children].every(child => child.hasAttribute("data-sub-hidden"))) parent.setAttribute("data-sub-hidden", ""); else break;
        }
        return;
      }
      // Only the open part shows: everything beside it, at every level up to the section, is hidden.
      for (let node: HTMLElement | null = found[open]; node && node !== box; node = node.parentElement) {
        for (const sibling of node.parentElement?.children ?? []) if (sibling !== node && !sibling.hasAttribute("data-subpage-keep")) sibling.setAttribute("data-sub-hidden", "");
      }
    };
    scan();
    // Sections render lists after loading; the parts are found again when the content changes.
    let queued = false;
    const observer = new MutationObserver(() => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; observer.disconnect(); scan(); observer.observe(box, { childList: true, subtree: true }); }); });
    observer.observe(box, { childList: true, subtree: true });
    return () => { observer.disconnect(); };
  }, [content, enabled, sectionKey, open]);
  return pages;
}

/** Whether a media query matches, kept current. */
export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(false);
  useLayoutEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update(); list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}
