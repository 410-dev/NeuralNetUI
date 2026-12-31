"use client";

import { Maximize, Send } from "lucide-react";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { ScreenMessage, useComputerScreen } from "../computer-screen";

type Found = { id: string; name: string; online: boolean; outdated: boolean };

/** One of the account's computers, on a page of its own: its desktop with mouse and keyboard. */
export default function ComputerScreen() {
  const [computer, setComputer] = useState<Found>(), [problem, setProblem] = useState<"" | "missing" | "offline">(""), [text, setText] = useState(""), [ko, setKo] = useState(true);
  useEffect(() => { setKo(navigator.language.toLowerCase().startsWith("ko")); }, []);
  const screen = useComputerScreen(computer?.online ? computer.id : undefined), { box, connection, state, retry } = screen;
  const look = useCallback(async () => {
    setProblem("");
    const id = new URLSearchParams(window.location.search).get("id") || "";
    const response = await fetch("/api/computers", { cache: "no-store" }).catch(() => undefined);
    if (response?.status === 401) { window.location.assign("/"); return; }
    const found = ((await response?.json().catch(() => undefined)) as { computers?: Found[] } | undefined)?.computers?.find(item => item.id === id);
    setComputer(found);
    if (found) document.title = found.name;
    if (!found?.online) setProblem(found ? "offline" : "missing"); else retry();
  }, [retry]);
  useEffect(() => { void look(); }, [look]);
  /** Types whole text on the computer: input methods (Korean, Japanese) do not work through the keyboard events. */
  function type(event: FormEvent) {
    event.preventDefault();
    const session = connection.current; if (!session || !text) return;
    for (const character of text) { const code = character.codePointAt(0)!; session.sendKey(character === "\n" ? 0xff0d : code < 0x100 ? code : 0x01000000 + code, null); }
    setText(""); session.focus();
  }
  const open = state === "open" && !problem;
  return <main className="screen-page">
    <div className="screen-bar"><strong>{computer?.name || (ko ? "컴퓨터" : "Computer")}</strong>
      <form onSubmit={type}><input value={text} disabled={!open} onChange={event => setText(event.target.value)} placeholder={ko ? "한글·긴 글은 여기에 입력" : "Type or paste long text here"} aria-label={ko ? "컴퓨터에 입력할 글" : "Text to type on the computer"} /><button type="submit" disabled={!open || !text}><Send size={13} />{ko ? "입력" : "Type"}</button></form>
      <button type="button" onClick={() => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())}><Maximize size={13} />{ko ? "전체 화면" : "Full screen"}</button></div>
    <div className="screen-view"><div className="screen-canvas" ref={box} />
      {!open && <ScreenMessage ko={ko} connecting={!problem && state === "connecting"} onRetry={() => void look()}>
        {problem === "missing" ? (ko ? "이 컴퓨터를 찾을 수 없습니다. 설정 > 컴퓨터에서 다시 열어 주세요." : "This computer was not found. Open it again from Settings > Computer.") : problem === "offline" ? (ko ? "컴퓨터가 꺼져 있거나 인터넷에 연결되어 있지 않습니다." : "The computer is off or offline.")
          : computer?.outdated ? (ko ? "컴퓨터의 프로그램이 오래되어 화면을 열지 못했습니다. NeuralNetUI의 컴퓨터 대시보드에 나오는 명령어로 업데이트해 주세요." : "The computer's software is too old to show its screen. Update it with the command in NeuralNetUI's Computer dashboard.") : undefined}</ScreenMessage>}
    </div>
  </main>;
}
