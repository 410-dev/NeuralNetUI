"use client";

import { KeyRound, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { awaitHandoff, goToSso, handoffCode, openHandoff, prepareHandoff, type Handoff, type SsoStart } from "@/lib/client-sso";
import { isNativeShell } from "@/lib/native-bridge";
import { ssoMessage } from "@/lib/sso-messages";

/**
 * Goes to the SSO server. In the mobile app the system browser does that, and the button shows the code to compare
 * until the person has approved there; `onDone` then gets the result without the page having been left.
 */
export function SsoButton({ start, label, ko, className = "secondary-button", disabled, onDone, onError }: { start: SsoStart; label: string; ko: boolean; className?: string; disabled?: boolean; onDone: (code: string) => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false), [waiting, setWaiting] = useState<Handoff>();
  const prepared = useRef<Handoff | undefined>(undefined), stop = useRef<AbortController | undefined>(undefined);
  useEffect(() => { void prepareHandoff().then(value => { prepared.current = value; }); return () => stop.current?.abort(); }, []);
  async function click() {
    onError("");
    if (isNativeShell()) {
      const handoff = prepared.current;
      if (!handoff) { onError(ko ? "https:// 주소로 접속해야 SSO를 쓸 수 있습니다." : "SSO needs an https:// address."); return; }
      openHandoff(handoff, start.kind); setWaiting(handoff);
      const controller = stop.current = new AbortController();
      try { onDone(await awaitHandoff(handoff, controller.signal)); }
      catch (error) { if ((error as Error).name !== "AbortError") onError(ssoMessage((error as Error).message, ko)); }
      finally { if (stop.current === controller) setWaiting(undefined); prepared.current = await prepareHandoff(); }
      return;
    }
    setBusy(true);
    try { await goToSso(start, ko); } catch (error) { onError(error instanceof Error ? error.message : String(error)); setBusy(false); }
  }
  // Coming back with the browser's back button shows this page as it was left.
  useEffect(() => { const reset = () => setBusy(false); window.addEventListener("pageshow", reset); return () => window.removeEventListener("pageshow", reset); }, []);
  if (waiting) return <div className="sso-waiting" role="status"><LoaderCircle className="spin" size={16} /><p>{ko ? "열린 브라우저에서 로그인하고, 아래와 같은 코드인지 확인한 뒤 허용해 주세요." : "Sign in with the browser that opened, check that it shows this code, and allow it."}<strong>{handoffCode(waiting.app)}</strong></p><button type="button" onClick={() => { stop.current?.abort(); setWaiting(undefined); }}>{ko ? "취소" : "Cancel"}</button></div>;
  return <button type="button" className={className} disabled={disabled || busy} onClick={() => void click()}>{busy ? <LoaderCircle className="spin" size={16} /> : <KeyRound size={16} />}{label}</button>;
}
