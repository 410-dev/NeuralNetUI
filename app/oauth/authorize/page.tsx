"use client";

import { LoaderCircle, Monitor } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { ssoMessage } from "@/lib/sso-messages";
import { SsoButton } from "../../sso-button";

type Details = { app: { name: string; returnsTo: string; returnsToApp?: boolean }; user: { username: string; displayName: string; hasPassword: boolean } | null; sso?: boolean; confirmed?: boolean; computer?: { name: string }; error?: string };

/** Another app (Claude, ChatGPT) asks to use the account's computer: the person allows it here, with their password or a new SSO sign-in. */
export default function AuthorizePage() {
  const [details, setDetails] = useState<Details>(), [error, setError] = useState(""), [busy, setBusy] = useState(false), [username, setUsername] = useState(""), [password, setPassword] = useState(""), [ko, setKo] = useState(true);
  useEffect(() => {
    const korean = navigator.language.toLowerCase().startsWith("ko"), failed = /^#sso=([a-z-]+)$/.exec(window.location.hash)?.[1];
    setKo(korean);
    if (failed) { setError(ssoMessage(failed, korean)); window.history.replaceState(null, "", window.location.pathname + window.location.search); }
    void fetch(`/api/oauth/authorize${window.location.search}`, { cache: "no-store" }).then(async response => { const body = await response.json(); if (!response.ok) throw new Error(body.error); setDetails(body); }).catch(problem => setError(problem instanceof Error ? problem.message : String(problem)));
  }, []);
  async function answer(allow: boolean, event?: FormEvent) {
    event?.preventDefault(); setBusy(true); setError("");
    try {
      const response = await fetch("/api/oauth/authorize", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query: window.location.search.slice(1), allow, username, password }) }), body = await response.json();
      if (!response.ok) throw new Error(body.error);
      window.location.assign(body.redirect);
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); setBusy(false); }
  }
  const app = details?.app.name || "", confirmed = details?.confirmed === true, byPassword = !confirmed && (!details?.user || details.user.hasPassword);
  return <main className="approve-page"><form className="approve-card" onSubmit={event => void answer(true, event)}>
    <Monitor size={26} />
    {!details ? error ? <><h1>{ko ? "연결할 수 없습니다" : "This cannot be connected"}</h1><p role="alert">{error}</p></> : <LoaderCircle className="spin" size={22} /> : <>
      <h1>{ko ? `${app}에서 내 컴퓨터를 쓰도록 허용할까요?` : `Let ${app} use your computer?`}</h1>
      <p>{details.computer ? <>{ko ? "컴퓨터" : "Computer"}: <strong>{details.computer.name}</strong><br /></> : null}{ko ? "연결 후 돌아갈 곳" : "Returns to"}: <strong>{details.app.returnsToApp ? (ko ? `이 기기의 앱 (${details.app.returnsTo})` : `an app on this device (${details.app.returnsTo})`) : details.app.returnsTo}</strong><br />{ko ? "앱 이름은 앱이 스스로 정한 것입니다. 돌아갈 곳이 아는 주소인지 확인하세요." : "The app chose its name itself. Check that you know the place it returns to."}</p>
      {details.error ? <p role="alert">{details.error}</p> : <>
        <ul><li>{ko ? "이 컴퓨터에서 명령을 실행하고 파일을 읽고 바꿀 수 있습니다." : "It can run commands on this computer and read and change its files."}</li><li>{ko ? "브라우저와 화면을 볼 수 있고, 로그인된 사이트도 쓸 수 있습니다." : "It can see its browser and screen, including sites you are signed in to there."}</li><li>{ko ? "설정 > 컴퓨터에서 언제든 끊을 수 있습니다." : "You can end this at any time in Settings > Computer."}</li></ul>
        <p>{ko ? "직접 연결을 시작한 것이 아니라면 취소하세요." : "If you did not start this yourself, cancel."}</p>
        {details.user ? <p>{ko ? "계정" : "Account"}: <strong>{details.user.displayName || details.user.username}</strong>{confirmed && <><br />{ko ? "SSO로 본인 확인을 마쳤습니다." : "Confirmed with SSO."}</>}</p> : <label className="field"><span>{ko ? "사용자 이름" : "Username"}</span><input autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} required autoFocus /></label>}
        {byPassword && <label className="field"><span>{ko ? "NeuralNetUI 비밀번호" : "NeuralNetUI password"}</span><input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} required autoFocus={Boolean(details.user)} /></label>}
        {!confirmed && details.sso && <SsoButton start={{ kind: "confirm", query: window.location.search.slice(1) }} label={ko ? "SSO로 본인 확인" : "Confirm with SSO"} ko={ko} className="secondary-button sso-button" disabled={busy} onDone={() => window.location.reload()} onError={setError} />}</>}
      {error && <p className="settings-notice" role="alert">{error}</p>}
      <span className="vm-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => void answer(false)}>{ko ? "취소" : "Cancel"}</button>{!details.error && <button type="submit" className="save-button" disabled={busy || !confirmed && !password}>{busy ? <LoaderCircle className="spin" size={14} /> : null}{ko ? "허용" : "Allow"}</button>}</span></>}
  </form></main>;
}
