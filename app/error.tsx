"use client";

import { RefreshCw } from "lucide-react";

/** Shown in place of a page that failed while it was drawn. What is stored on the server is not affected. */
export default function PageError({ error }: { error: Error & { digest?: string } }) {
  const ko = typeof navigator !== "undefined" && /^ko\b/i.test(navigator.language);
  return <main className="auth-shell"><section className="auth-card" role="alert">
    <span>NEURAL CHAT</span>
    <h1>{ko ? "화면을 표시하지 못했습니다" : "This page could not be shown"}</h1>
    <p>{ko ? "대화와 설정은 서버에 그대로 있습니다. 페이지를 다시 불러와 주세요." : "Your chats and settings are safe on the server. Load the page again."}</p>
    <div className="auth-error">{error.message || error.digest}</div>
    <form onSubmit={event => { event.preventDefault(); window.location.reload(); }}><button><RefreshCw size={16} />{ko ? "다시 불러오기" : "Load again"}</button></form>
  </section></main>;
}
