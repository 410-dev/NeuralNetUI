"use client";

import { SsoButton } from "./sso-button";
import { isGoodSsoResult, ssoMessage } from "@/lib/sso-messages";
import type { AccountInfo } from "@/lib/types";
import type { SignupMode } from "@/lib/policies";
import { LoaderCircle, ShieldCheck } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";

export type AuthStatus = { setupRequired: boolean; authenticated: boolean; user: AccountInfo | null; loginAccent?: string; signup?: SignupMode; sso?: boolean };

export function AuthScreen({ setup, signup, sso, result, back, onAuthenticated }: { setup: boolean; signup: SignupMode; sso: boolean; result: string; back?: string; onAuthenticated: () => Promise<void> }) {
  const [username, setUsername] = useState(""); const [displayName, setDisplayName] = useState(""); const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false); const [error, setError] = useState(""); const [notice, setNotice] = useState("");
  // Making an account of one's own, when the workspace allows it (Settings > Policies).
  const [joining, setJoining] = useState(false);
  useEffect(() => { if (result) (isGoodSsoResult(result) ? setNotice : setError)(ssoMessage(result, true)); }, [result]);
  const creating = setup || joining;
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch(setup ? "/api/auth/setup" : joining ? "/api/auth/signup" : "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, displayName: displayName || username, password }) });
      const body = await response.json(); if (!response.ok) throw new Error(body.error || "로그인하지 못했습니다.");
      if (joining && body.status === "requested") { setJoining(false); setPassword(""); setNotice("가입을 신청했습니다. 관리자가 허용하면 로그인할 수 있습니다."); return; }
      await onAuthenticated();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "요청에 실패했습니다."); }
    finally { setBusy(false); }
  }
  return <main className="auth-shell"><section className="auth-card"><div className="auth-mark"><ShieldCheck size={25} /></div><span>NEURAL CHAT</span><h1>{setup ? "최고 관리자 계정 만들기" : joining ? (signup === "request" ? "가입 신청" : "계정 만들기") : "로그인"}</h1><p>{setup ? "처음 생성한 계정은 최고 관리자가 되며 기존 대화와 업로드를 인계받습니다." : joining ? (signup === "request" ? "신청하면 관리자가 확인한 뒤 로그인할 수 있습니다." : "만들면 바로 사용할 수 있습니다.") : "계속하려면 계정에 로그인하세요."}</p><form key={joining ? "join" : "login"} onSubmit={submit}>{creating && <label><span>표시 이름</span><input autoFocus value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="name" /></label>}<label><span>사용자 이름</span><input autoFocus={!creating} value={username} onChange={(event) => setUsername(event.target.value)} autoComplete="username" required /></label><label><span>비밀번호</span><input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete={creating ? "new-password" : "current-password"} minLength={8} required /></label>{error && <div className="auth-error" role="alert">{error}</div>}{notice && <div className="auth-notice" role="status">{notice}</div>}<button disabled={busy}>{busy && <LoaderCircle className="spin" size={16} />}{setup ? "계정 생성" : joining ? (signup === "request" ? "가입 신청" : "계정 만들기") : "로그인"}</button></form>{!setup && !joining && sso && <><div className="auth-or"><span>또는</span></div><SsoButton start={{ kind: "login", back: back || window.location.pathname + window.location.search }} label="SSO로 로그인" ko className="auth-sso" onDone={() => void onAuthenticated()} onError={setError} /></>}{!setup && signup !== "blocked" && <button type="button" className="auth-switch" onClick={() => { setJoining(value => !value); setError(""); setNotice(""); }}>{joining ? "이미 계정이 있어요" : signup === "request" ? "계정이 없으신가요? 가입 신청" : "계정이 없으신가요? 계정 만들기"}</button>}</section></main>;
}
