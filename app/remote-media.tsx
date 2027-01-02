"use client";

import { Image as ImageIcon, Music, Video } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";

/**
 * Media whose address a model wrote. Loading it tells the host in the address whatever the address contains, and that
 * can be text from this chat. So another host's media waits for a click unless the person chose otherwise in the
 * appearance settings. Our own files and data: images always show.
 */
export type RemoteMediaPreference = { auto: boolean; ko: boolean };
export const RemoteMediaContext = createContext<RemoteMediaPreference>({ auto: false, ko: false });

/** What the person opened stays open while the page lives, also when a message is drawn again. */
const opened = new Set<string>();

export function isOwnMedia(url: string) {
  if (/^data:image\//i.test(url) || /^blob:/i.test(url)) return true;
  try { return new URL(url, window.location.href).origin === window.location.origin; } catch { return false; }
}

export function RemoteMedia({ url, kind = "image", children }: { url: string; kind?: "image" | "video" | "audio"; children: ReactNode }) {
  const { auto, ko } = useContext(RemoteMediaContext);
  const [, redraw] = useState(0);
  if (!url || auto || opened.has(url) || isOwnMedia(url)) return <>{children}</>;
  let host = ""; try { host = new URL(url).host; } catch { return null; }
  const Icon = kind === "video" ? Video : kind === "audio" ? Music : ImageIcon;
  const label = kind === "video" ? (ko ? "외부 영상" : "External video") : kind === "audio" ? (ko ? "외부 오디오" : "External audio") : (ko ? "외부 이미지" : "External image");
  return <button type="button" className="remote-media" title={url} onClick={() => { opened.add(url); redraw(value => value + 1); }}>
    <Icon size={16} aria-hidden="true" /><span><strong>{label}</strong><small>{host}</small></span><em>{ko ? "눌러서 열기" : "Click to load"}</em>
  </button>;
}
