"use client";

import { RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";

/** What is left when something outside every ErrorBoundary fails: an explanation and a way back, in the app's own look. */
export default function AppError({ error, reset }: { error: Error; reset: () => void }) {
  const [ko, setKo] = useState(true);
  useEffect(() => { console.error(error); setKo((document.documentElement.lang || navigator.language).toLowerCase().startsWith("ko")); }, [error]);
  return <main className="approve-page"><div className="approve-card" role="alert"><TriangleAlert size={26} />
    <h1>{ko ? "화면을 표시할 수 없습니다" : "The screen could not be displayed"}</h1>
    <p>{ko ? "저장된 채팅과 파일은 그대로 있습니다. 다시 시도하거나 새 채팅에서 시작해 주세요." : "Your saved chats and files are unaffected. Try again, or start from a new chat."}</p>
    <span className="vm-actions"><a className="secondary-button" href="/">{ko ? "새 채팅" : "New chat"}</a><button type="button" className="save-button" onClick={reset}><RotateCcw size={14} />{ko ? "다시 시도" : "Try again"}</button></span>
  </div></main>;
}
