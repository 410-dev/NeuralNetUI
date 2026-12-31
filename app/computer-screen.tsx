"use client";

import { LoaderCircle, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type RFB from "@novnc/novnc";

/**
 * A computer's desktop, live: noVNC in the browser, over NeuralNetUI (/api/computers/<id>/desktop) and the computer's
 * own connection, to the VNC server on it. `viewOnly` shows it without passing on the mouse and keyboard.
 */
export function useComputerScreen(id: string | undefined, viewOnly = false) {
  const box = useRef<HTMLDivElement>(null), connection = useRef<RFB>(undefined);
  const [state, setState] = useState<"connecting" | "open" | "closed">("connecting"), [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!id) return;
    let live = true, session: RFB | undefined;
    setState("connecting");
    void (async () => {
      const { default: Client } = await import("@novnc/novnc");
      if (!live || !box.current) return;
      session = new Client(box.current, `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/api/computers/${id}/desktop`, { shared: true });
      session.scaleViewport = true; session.viewOnly = viewOnly; session.focusOnClick = !viewOnly; session.background = "#101012";
      session.addEventListener("connect", () => { if (live) { setState("open"); if (!viewOnly) session?.focus(); } });
      session.addEventListener("disconnect", () => { if (live) setState("closed"); });
      connection.current = session;
    })().catch(() => { if (live) setState("closed"); });
    return () => { live = false; connection.current = undefined; try { session?.disconnect(); } catch { /* already gone */ } };
  }, [id, viewOnly, attempt]);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  return { box, connection, state, retry };
}

export function ScreenMessage({ ko, connecting, children, onRetry }: { ko: boolean; connecting: boolean; children?: React.ReactNode; onRetry?: () => void }) {
  return <div className="screen-message" role="status">{connecting ? <><LoaderCircle className="spin" size={26} />{ko ? "화면을 여는 중" : "Opening the screen"}</> : <>
    {children || (ko ? "화면 연결이 끊어졌습니다." : "The screen was disconnected.")}
    {onRetry && <button type="button" className="save-button" onClick={onRetry}><RotateCw size={14} />{ko ? "다시 연결" : "Try again"}</button>}</>}</div>;
}
