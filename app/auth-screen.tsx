"use client";

import { SsoButton } from "./sso-button";
import { ClientResponseError, readApiResponse } from "@/lib/client-response";
import { isGoodSsoResult, ssoMessage } from "@/lib/sso-messages";
import type { AccountInfo, Locale } from "@/lib/types";
import type { SignupMode } from "@/lib/policies";
import { LoaderCircle, ShieldCheck } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";

export type AuthStatus = { setupRequired: boolean; authenticated: boolean; user: AccountInfo | null; loginAccent?: string; signup?: SignupMode; sso?: boolean };

const texts = {
  en: {
    setupTitle: "Create the super administrator account", joinTitle: "Create an account", requestTitle: "Request an account", loginTitle: "Sign in",
    setupHelp: "The first account becomes the super administrator and takes over existing chats and uploads.", joinHelp: "You can use it right away.",
    requestHelp: "You can sign in once an administrator has accepted your request.", loginHelp: "Sign in to your account to continue.",
    setupCode: "Setup code", setupCodeHelp: "It is in the server log and in the file setup-code.txt in the data folder.",
    displayName: "Display name", username: "Username", password: "Password", setupAction: "Create account", joinAction: "Create account", requestAction: "Send request", loginAction: "Sign in",
    or: "or", sso: "Sign in with SSO", haveAccount: "I already have an account", askRequest: "No account? Request one", askJoin: "No account? Create one",
    requested: "Your request was sent. You can sign in once an administrator has accepted it.", failed: "The request failed.", wrongCode: "The setup code is wrong.",
  },
  ko: {
    setupTitle: "최고 관리자 계정 만들기", joinTitle: "계정 만들기", requestTitle: "가입 신청", loginTitle: "로그인",
    setupHelp: "처음 생성한 계정은 최고 관리자가 되며 기존 대화와 업로드를 인계받습니다.", joinHelp: "만들면 바로 사용할 수 있습니다.",
    requestHelp: "신청하면 관리자가 확인한 뒤 로그인할 수 있습니다.", loginHelp: "계속하려면 계정에 로그인하세요.",
    setupCode: "설정 코드", setupCodeHelp: "서버 로그와 데이터 폴더의 setup-code.txt 파일에 있습니다.",
    displayName: "표시 이름", username: "사용자 이름", password: "비밀번호", setupAction: "계정 생성", joinAction: "계정 만들기", requestAction: "가입 신청", loginAction: "로그인",
    or: "또는", sso: "SSO로 로그인", haveAccount: "이미 계정이 있어요", askRequest: "계정이 없으신가요? 가입 신청", askJoin: "계정이 없으신가요? 계정 만들기",
    requested: "가입을 신청했습니다. 관리자가 허용하면 로그인할 수 있습니다.", failed: "요청에 실패했습니다.", wrongCode: "설정 코드가 올바르지 않습니다.",
  },
};

/** The accounts' routes answer in Korean only. In English the status says what went wrong. */
function refusal(error: unknown, locale: Locale, request: string): string {
  if (error instanceof ClientResponseError && error.code === "setup-code") return texts[locale].wrongCode;
  const message = error instanceof Error && error.message ? error.message : texts[locale].failed;
  if (locale === "ko" || !/[가-힣]/.test(message)) return message;
  const status = error instanceof ClientResponseError ? error.status : 0;
  if (status === 400) return "Check the username (3 to 40 letters, digits, dots, hyphens or underscores), the display name and the password (at least 8 characters).";
  if (status === 401) return "The username or the password is wrong.";
  if (status === 403) return request === "signup" ? "Sign-up is closed. Ask an administrator for an account." : "Your request is waiting. You can sign in once an administrator has accepted it.";
  if (status === 409) return "This username is already taken.";
  if (status === 429 || status === 503) return "Too many attempts. Wait a few minutes and try again.";
  return texts.en.failed;
}

/** Signing in, signing up (Settings > Policies) and making the first account, in the browser's language. */
export function AuthScreen({ locale, setup, signup, sso, result, back, onAuthenticated }: {
  locale: Locale; setup: boolean; signup: SignupMode; sso: boolean; result: string; back?: string; onAuthenticated: () => Promise<void>;
}) {
  const [username, setUsername] = useState(""), [displayName, setDisplayName] = useState(""), [password, setPassword] = useState(""), [setupCode, setSetupCode] = useState("");
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [joining, setJoining] = useState(false);
  const t = texts[locale], ko = locale === "ko", creating = setup || joining, requesting = signup === "request";
  useEffect(() => { if (result) (isGoodSsoResult(result) ? setNotice : setError)(ssoMessage(result, ko)); }, [result, ko]);

  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(""); setNotice("");
    const kind = setup ? "setup" : joining ? "signup" : "login";
    try {
      const response = await fetch(`/api/auth/${kind}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, displayName: displayName || username, password, ...(setup ? { setupCode: setupCode.trim() } : {}) }) });
      const body = await readApiResponse<{ status?: string }>(response, locale);
      if (joining && body.status === "requested") { setJoining(false); setPassword(""); setNotice(t.requested); return; }
      await onAuthenticated();
    } catch (caught) { setError(refusal(caught, locale, kind)); }
    finally { setBusy(false); }
  }

  const title = setup ? t.setupTitle : !joining ? t.loginTitle : requesting ? t.requestTitle : t.joinTitle;
  const help = setup ? t.setupHelp : !joining ? t.loginHelp : requesting ? t.requestHelp : t.joinHelp;
  const action = setup ? t.setupAction : !joining ? t.loginAction : requesting ? t.requestAction : t.joinAction;
  return <main className="auth-shell"><section className="auth-card">
    <div className="auth-mark"><ShieldCheck size={25} /></div><span>NEURAL CHAT</span><h1>{title}</h1><p>{help}</p>
    <form key={joining ? "join" : "login"} onSubmit={submit}>
      {setup && <label><span>{t.setupCode}</span><input autoFocus value={setupCode} onChange={event => setSetupCode(event.target.value)} autoComplete="off" autoCapitalize="characters" spellCheck={false} aria-describedby="setup-code-help" required /><small id="setup-code-help">{t.setupCodeHelp}</small></label>}
      {creating && <label><span>{t.displayName}</span><input autoFocus={!setup} value={displayName} onChange={event => setDisplayName(event.target.value)} autoComplete="name" /></label>}
      <label><span>{t.username}</span><input autoFocus={!creating} value={username} onChange={event => setUsername(event.target.value)} autoComplete="username" required /></label>
      <label><span>{t.password}</span><input type="password" value={password} onChange={event => setPassword(event.target.value)} autoComplete={creating ? "new-password" : "current-password"} minLength={8} required /></label>
      {error && <div className="auth-error" role="alert">{error}</div>}{notice && <div className="auth-notice" role="status">{notice}</div>}
      <button disabled={busy}>{busy && <LoaderCircle className="spin" size={16} />}{action}</button>
    </form>
    {!setup && !joining && sso && <><div className="auth-or"><span>{t.or}</span></div><SsoButton start={{ kind: "login", back: back || window.location.pathname + window.location.search }} label={t.sso} ko={ko} className="auth-sso" onDone={() => void onAuthenticated()} onError={setError} /></>}
    {!setup && signup !== "blocked" && <button type="button" className="auth-switch" onClick={() => { setJoining(value => !value); setError(""); setNotice(""); }}>{joining ? t.haveAccount : requesting ? t.askRequest : t.askJoin}</button>}
  </section></main>;
}
