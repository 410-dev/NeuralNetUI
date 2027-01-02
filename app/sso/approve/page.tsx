"use client";

import { KeyRound, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { handoffCode } from "@/lib/client-sso";
import { ssoMessage } from "@/lib/sso-messages";

type Pending = { app: string; kind: "login" | "link" | "confirm"; loginId: string };

/** In the system browser, after signing in for the mobile app: the person compares the code and lets the app go on. */
export default function ApprovePage() {
  const [pending, setPending] = useState<Pending>(), [message, setMessage] = useState(""), [busy, setBusy] = useState(false), [ko, setKo] = useState(true);
  useEffect(() => {
    const korean = navigator.language.toLowerCase().startsWith("ko"), failed = window.location.hash.slice(1);
    setKo(korean);
    if (failed) { setMessage(ssoMessage(failed, korean)); return; }
    void fetch("/api/auth/sso/approve", { cache: "no-store" }).then(async response => { const body = await response.json(); if (response.ok) setPending(body); else setMessage(ssoMessage(body.error, korean)); }).catch(() => setMessage(ssoMessage("failed", korean)));
  }, []);
  async function answer(allow: boolean) {
    setBusy(true);
    // The answer names the sign-in whose code is on the page: another one started meanwhile is not what the person compared.
    const response = await fetch("/api/auth/sso/approve", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allow, app: pending?.app }) }).catch(() => undefined);
    setPending(undefined);
    setMessage(!response?.ok ? ssoMessage("expired", ko) : allow ? (ko ? "허용했습니다. NeuralNetUI 앱으로 돌아가세요." : "Allowed. Go back to the NeuralNetUI app.") : (ko ? "취소했습니다. 이 창을 닫아도 됩니다." : "Cancelled. You can close this window."));
  }
  const what = pending?.kind === "link" ? (ko ? "앱에 로그인된 계정에 이 SSO 계정을 연결할까요?" : "Connect this SSO account to the account in the app?") : (ko ? "NeuralNetUI 앱에서 로그인할까요?" : "Sign in to the NeuralNetUI app?");
  return <main className="approve-page"><div className="approve-card"><KeyRound size={26} />
    {!pending ? message ? <><h1>{ko ? "NeuralNetUI 앱 로그인" : "NeuralNetUI app sign-in"}</h1><p role="status">{message}</p></> : <LoaderCircle className="spin" size={22} /> : <>
      <h1>{what}</h1>
      <p>{ko ? "SSO 계정" : "SSO account"}: <strong>{pending.loginId}</strong></p>
      <div className="approve-code">{handoffCode(pending.app)}</div>
      <p>{ko ? "앱에 같은 코드가 보일 때만 허용하세요. 다르거나 직접 시작하지 않았다면 취소하세요." : "Allow this only if the app shows the same code. If it differs, or you did not start this, cancel."}</p>
      <span className="vm-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => void answer(false)}>{ko ? "취소" : "Cancel"}</button><button type="button" className="save-button" disabled={busy} onClick={() => void answer(true)}>{ko ? "허용" : "Allow"}</button></span></>}
  </div></main>;
}
