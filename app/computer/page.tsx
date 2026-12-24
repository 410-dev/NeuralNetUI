"use client";

import { LoaderCircle, Maximize, RotateCw, Send } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import type RFB from "@novnc/novnc";

/** One of the account's computers, on screen: its desktop through NeuralNetUI (/api/computers/<id>/desktop). */
export default function ComputerScreen() {
  const box = useRef<HTMLDivElement>(null), connection = useRef<RFB>(undefined);
  const [state, setState] = useState<"connecting" | "open" | "closed">("connecting"), [attempt, setAttempt] = useState(0), [name, setName] = useState(""), [problem, setProblem] = useState(""), [text, setText] = useState(""), [ko, setKo] = useState(true);
  useEffect(() => { setKo(navigator.language.toLowerCase().startsWith("ko")); }, []);
  useEffect(() => {
    let live = true, session: RFB | undefined;
    setState("connecting"); setProblem("");
    const id = new URLSearchParams(window.location.search).get("id") || "";
    void (async () => {
      const response = await fetch("/api/computers", { cache: "no-store" }).catch(() => undefined);
      if (!live) return;
      if (response?.status === 401) { window.location.assign("/"); return; }
      const computer = ((await response?.json().catch(() => undefined)) as { computers?: Array<{ id: string; name: string; online: boolean }> } | undefined)?.computers?.find(item => item.id === id);
      if (!live) return;
      if (!computer?.online) { setName(computer?.name || ""); setProblem(computer ? "offline" : "missing"); setState("closed"); return; }
      setName(computer.name); document.title = computer.name;
      const { default: Client } = await import("@novnc/novnc");
      if (!live || !box.current) return;
      session = new Client(box.current, `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}/api/computers/${id}/desktop`, { shared: true });
      session.scaleViewport = true; session.background = "#101012";
      session.addEventListener("connect", () => { if (live) { setState("open"); session?.focus(); } });
      session.addEventListener("disconnect", () => { if (live) setState("closed"); });
      connection.current = session;
    })();
    return () => { live = false; connection.current = undefined; try { session?.disconnect(); } catch { /* already gone */ } };
  }, [attempt]);
  /** Types whole text on the computer: input methods (Korean, Japanese) do not work through the keyboard events. */
  function type(event: FormEvent) {
    event.preventDefault();
    const session = connection.current; if (!session || !text) return;
    for (const character of text) { const code = character.codePointAt(0)!; session.sendKey(character === "\n" ? 0xff0d : code < 0x100 ? code : 0x01000000 + code, null); }
    setText(""); session.focus();
  }
  return <main className="screen-page">
    <div className="screen-bar"><strong>{name || (ko ? "컴퓨터" : "Computer")}</strong>
      <form onSubmit={type}><input value={text} disabled={state !== "open"} onChange={event => setText(event.target.value)} placeholder={ko ? "한글·긴 글은 여기에 입력" : "Type or paste long text here"} aria-label={ko ? "컴퓨터에 입력할 글" : "Text to type on the computer"} /><button type="submit" disabled={state !== "open" || !text}><Send size={13} />{ko ? "입력" : "Type"}</button></form>
      <button type="button" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}><Maximize size={13} />{ko ? "전체 화면" : "Full screen"}</button></div>
    <div className="screen-view"><div className="screen-canvas" ref={box} />
      {state !== "open" && <div className="screen-message" role="status">{state === "connecting" ? <><LoaderCircle className="spin" size={26} />{ko ? "화면을 여는 중" : "Opening the screen"}</> : <>
        {problem === "missing" ? (ko ? "이 컴퓨터를 찾을 수 없습니다. 설정 > 컴퓨터에서 다시 열어 주세요." : "This computer was not found. Open it again from Settings > Computer.") : problem === "offline" ? (ko ? "컴퓨터가 꺼져 있거나 인터넷에 연결되어 있지 않습니다." : "The computer is off or offline.") : (ko ? "화면 연결이 끊어졌습니다." : "The screen was disconnected.")}
        <button type="button" className="save-button" onClick={() => setAttempt(value => value + 1)}><RotateCw size={14} />{ko ? "다시 연결" : "Try again"}</button></>}</div>}
    </div>
  </main>;
}
