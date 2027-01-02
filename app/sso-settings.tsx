"use client";

import { LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SsoAdminView } from "@/app/api/system/sso/route";
import { readApiResponse } from "@/lib/client-response";
import type { SsoNewcomers } from "@/lib/sso-provider";
import { isGoodSsoResult, ssoMessage, ssoResultPlace } from "@/lib/sso-messages";
import { useMessageDialog } from "./message-dialog";
import { Rule } from "./policy-settings";

/** Settings > Policies > Single sign-on. Every change here applies at once, apart from the page's own Save button. */
export function SsoSettings({ ko, result }: { ko: boolean; result: string }) {
  const [view, setView] = useState<SsoAdminView>(), [busy, setBusy] = useState(false), [editing, setEditing] = useState(false);
  const shown = result && ssoResultPlace(result) === "policies" ? result : "";
  const [notice, setNotice] = useState(shown ? { good: isGoodSsoResult(shown), text: ssoMessage(shown, ko) } : undefined);
  const [issuer, setIssuer] = useState(""), [origins, setOrigins] = useState(""), [internalUrl, setInternalUrl] = useState(""), [clientId, setClientId] = useState(""), [clientSecret, setClientSecret] = useState(""), [adminGroup, setAdminGroup] = useState("");
  const { dialog, confirm } = useMessageDialog(ko);
  const apply = useCallback((next: SsoAdminView) => { setView(next); setIssuer(next.issuer); setInternalUrl(next.internalUrl); setOrigins((next.origins.length ? next.origins : [next.origin]).join("\n")); setAdminGroup(next.adminGroup); setClientId(""); setClientSecret(""); }, []);
  useEffect(() => { void fetch("/api/system/sso", { cache: "no-store" }).then(response => readApiResponse<SsoAdminView>(response)).then(apply).catch(error => setNotice({ good: false, text: error instanceof Error ? error.message : String(error) })); }, [apply]);
  // Coming back from the SSO server, this part of a long page is what the person was at.
  const box = useRef<HTMLDivElement>(null), returned = useRef(Boolean(shown));
  useEffect(() => { if (view && returned.current) { returned.current = false; box.current?.closest(".settings-group")?.scrollIntoView({ block: "start" }); } }, [view]);
  async function act(body: Record<string, unknown>, done?: string) {
    setBusy(true); setNotice(undefined);
    try {
      const response = await fetch("/api/system/sso", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), answer = await readApiResponse<SsoAdminView & { url?: string }>(response, ko ? "ko" : "en");
      if (answer.url) { window.location.assign(answer.url); return; }
      apply(answer); setEditing(false); if (done) setNotice({ good: true, text: done });
    } catch (error) { setNotice({ good: false, text: error instanceof Error ? error.message : String(error) }); }
    setBusy(false);
  }
  const message = notice && <p className={`settings-notice ${notice.good ? "" : "bad"}`} role={notice.good ? "status" : "alert"}>{notice.text}</p>;
  if (!view) return <div className="sso-settings">{message || <LoaderCircle className="spin" size={18} />}</div>;
  const server = () => ({ issuer, internalUrl, origins: origins.split(/[\s,]+/).filter(Boolean) });
  const lost = view.ssoOnly > 0 ? (ko ? `비밀번호 없이 SSO로만 로그인하는 계정 ${view.ssoOnly}개는 다시 켤 때까지 로그인할 수 없습니다.` : `${view.ssoOnly} account(s) without a password cannot sign in until it is on again.`) : "";
  async function toggle(enabled: boolean) {
    if (!enabled && lost && !await confirm({ tone: "warning", title: ko ? "SSO 로그인 끄기" : "Switch SSO off", message: lost, confirmLabel: ko ? "끄기" : "Switch off" })) return;
    await act({ action: "update", enabled });
  }
  async function disconnect() {
    if (await confirm({ tone: "danger", title: ko ? "SSO 서버 연결 해제" : "Disconnect the SSO server", message: `${ko ? "SSO 로그인이 꺼지고 연결 정보가 지워집니다. 같은 SSO 서버에 다시 연결하면 사용자들의 연결은 그대로 이어집니다." : "SSO sign-in stops and the connection is forgotten. Connecting to the same server again keeps everyone's links."} ${lost}`, confirmLabel: ko ? "연결 해제" : "Disconnect" })) await act({ action: "disconnect" }, ko ? "SSO 서버 연결을 해제했습니다." : "The SSO server is disconnected.");
  }
  const newcomers: Array<{ id: SsoNewcomers; label: string; help: string }> = [
    { id: "blocked", label: ko ? "연결된 계정만" : "Connected only", help: ko ? "이미 있는 계정에 SSO를 연결한 사람만 로그인할 수 있습니다." : "Only people who connected SSO to an account they already have can sign in." },
    { id: "request", label: ko ? "신청 후 승인" : "By request", help: ko ? "계정이 없는 사람이 SSO로 로그인하면 가입 신청으로 등록됩니다. 사용자 설정에서 허용하거나 거절합니다." : "Someone new becomes a sign-up request that you accept or decline in the user settings." },
    { id: "open", label: ko ? "자동으로 만들기" : "Create at once", help: ko ? "SSO에서 이 앱을 쓸 수 있는 사람이면 첫 로그인 때 계정을 만들고 첫 번째 플랜을 줍니다." : "Anyone the SSO server lets into this app gets an account on the first plan when they first sign in." }];
  const form = view.canEdit && (!view.connected || view.broken || editing) && <div className="account-card">
    <label className="field"><span>{ko ? "SSO 서버 주소" : "SSO server address"}</span><input value={issuer} placeholder="https://auth.example.com" inputMode="url" autoCapitalize="none" spellCheck={false} onChange={event => setIssuer(event.target.value)} /></label>
    <label className="field"><span>{ko ? "NeuralNetUI 주소 (한 줄에 하나)" : "Addresses of this NeuralNetUI (one per line)"}</span><textarea value={origins} rows={2} spellCheck={false} onChange={event => setOrigins(event.target.value)} /></label>
    <small>{ko ? "사람들이 접속하는 https:// 주소를 모두 적어 주세요. 다른 주소에서 SSO를 누르면 첫 번째 주소로 옮겨 갑니다." : "List every https:// address people use. Starting SSO anywhere else moves to the first one."}</small>
    <div className="sso-actions"><button type="button" className="save-button" disabled={busy || !issuer.trim()} onClick={() => void act({ action: "connect", ...server() })}>{ko ? "SSO 연결" : "Connect SSO"}</button>{editing && <button type="button" className="secondary-button" disabled={busy} onClick={() => { setEditing(false); apply(view); }}>{ko ? "취소" : "Cancel"}</button>}</div>
    <small>{ko ? "SSO 서버의 승인 화면으로 이동합니다. 서버 관리자나 개발자로 로그인해 승인하면 비밀값은 서버끼리 주고받고 자동으로 켜집니다." : "This opens the SSO server's approval page. Approve it there as a server administrator or developer; the servers exchange the secret themselves and SSO turns on."}</small>
    <details><summary>{ko ? "고급: 직접 등록, 내부 주소" : "Advanced: register by hand, internal address"}</summary><div>
      <label className="field"><span>{ko ? "SSO 내부 주소 (선택)" : "Internal SSO address (optional)"}</span><input value={internalUrl} placeholder="http://10.0.0.5:8480" autoCapitalize="none" spellCheck={false} onChange={event => setInternalUrl(event.target.value)} /></label>
      <small>{ko ? "이 서버가 SSO의 공개 주소에 닿지 못할 때만 입력하세요." : "Only when this server cannot reach the SSO's public address."}</small>
      <small>{ko ? "SSO 관리 콘솔에서 앱을 직접 등록했다면 아래 주소를 넣고, 받은 값을 입력하세요. 비밀값 전송 방식은 client_secret_basic입니다." : "If you registered the app in the SSO console yourself, use these addresses there and enter what you received. The secret is sent as client_secret_basic."}</small>
      <dl><dt>{ko ? "리디렉션 URI" : "Redirect URI"}</dt><dd>{server().origins.map(origin => <div key={origin}>{origin.replace(/\/+$/, "") + view.paths.callback}</div>)}</dd><dt>{ko ? "로그아웃 알림 URI" : "Back-channel logout URI"}</dt><dd>{(server().origins[0] || "").replace(/\/+$/, "") + view.paths.logout}</dd></dl>
      <label className="field"><span>{ko ? "클라이언트 ID" : "Client ID"}</span><input value={clientId} autoComplete="off" spellCheck={false} onChange={event => setClientId(event.target.value)} /></label>
      <label className="field"><span>{ko ? "클라이언트 비밀값" : "Client secret"}</span><input type="password" value={clientSecret} autoComplete="new-password" onChange={event => setClientSecret(event.target.value)} /></label>
      <div className="sso-actions"><button type="button" className="secondary-button" disabled={busy || !issuer.trim() || !clientId.trim() || !clientSecret.trim()} onClick={() => void act({ action: "manual", ...server(), clientId, clientSecret }, ssoMessage("connected", ko))}>{ko ? "이 값으로 연결" : "Connect with these"}</button></div></div></details></div>;
  return <div className="sso-settings" ref={box}>{dialog}
    {view.connected && <Rule title={ko ? "SSO 로그인" : "Sign in with SSO"} on={view.enabled && !view.broken} help={ko ? "로그인 화면에 SSO 버튼이 나오고, 사용자가 설정 > 계정에서 자기 계정을 SSO에 연결할 수 있습니다. 꺼도 연결 정보는 남습니다. 비밀번호 로그인은 언제나 쓸 수 있습니다." : "The sign-in page offers SSO, and people can connect their account in Settings > Account. Switching it off keeps the connection. Passwords always work."} onChange={value => { if (view.canEdit && !busy) void toggle(value); }} />}
    {!view.connected && <p className="settings-notice">{ko ? "조직의 SSO(OpenID Connect) 서버에 연결하면 사용자가 SSO 계정으로 로그인할 수 있습니다." : "Connect your organization's SSO (OpenID Connect) server so that people can sign in with it."}</p>}
    {message}
    {view.broken && <p className="settings-notice bad" role="alert">{ko ? "저장된 비밀값을 열 수 없습니다. data/sso.key 없이 데이터베이스만 옮긴 경우입니다. SSO에 다시 연결해 주세요." : "The stored secret cannot be opened, as when the database was moved without data/sso.key. Connect again."}</p>}
    {view.connected && view.status === "testing" && <p className="settings-notice bad">{ko ? "SSO에서 아직 테스트 상태로 등록된 앱입니다. 연결한 본인만 로그인할 수 있고, SSO 서버 관리자가 공개를 승인하면 다른 사람도 쓸 수 있습니다." : "The SSO server lists this app as in testing: only the person who connected it can sign in until its administrator approves it."}</p>}
    {!view.canEdit && <p className="settings-notice">{ko ? "SSO 연동은 최고 관리자만 바꿀 수 있습니다." : "Only the super administrator can change the SSO connection."}</p>}
    {form}
    {view.connected && !view.broken && !editing && <>
      <div className="general-setting-card segmented-setting"><div><strong>{ko ? "SSO로 처음 온 사람" : "People new to NeuralNetUI"}</strong><small>{newcomers.find(item => item.id === view.newcomers)?.help}</small></div><div className="segmented-control" role="radiogroup" aria-label={ko ? "SSO로 처음 온 사람" : "People new to NeuralNetUI"}>{newcomers.map(item => <button key={item.id} type="button" role="radio" aria-checked={view.newcomers === item.id} disabled={busy || !view.canEdit} className={view.newcomers === item.id ? "active" : ""} onClick={() => void act({ action: "update", newcomers: item.id })}>{item.label}</button>)}</div></div>
      <div className="account-card"><label className="field"><span>{ko ? "관리자 그룹 (선택)" : "Administrator group (optional)"}</span><input value={adminGroup} disabled={!view.canEdit || !view.adminGroup && !view.myTenant} placeholder={ko ? "예: nnui-admins" : "e.g. nnui-admins"} autoCapitalize="none" spellCheck={false} onChange={event => setAdminGroup(event.target.value)} /></label>
        <small>{view.adminGroup ? (ko ? `${view.adminTenantName || view.adminTenantId} 테넌시의 '${view.adminGroup}' 그룹에 있는 사람은 관리자가 되고, 그룹에서 빠지면 일반 사용자로 돌아갑니다. 여기에서 직접 지정한 관리자는 바뀌지 않습니다.` : `People in '${view.adminGroup}' of ${view.adminTenantName || view.adminTenantId} are administrators, and stop being so when they leave it. Administrators you chose here stay.`)
          : view.myTenant ? (ko ? `내 테넌시(${view.myTenant.name || view.myTenant.id})의 이 그룹에 있는 사람을 관리자로 만듭니다. SSO의 앱 접근 설정에서도 이 그룹을 골라야 합니다.` : `Makes people in this group of your tenancy (${view.myTenant.name || view.myTenant.id}) administrators. Choose the group in the SSO's app access too.`)
          : (ko ? "그룹으로 관리자를 정하려면 먼저 설정 > 계정에서 내 계정을 SSO에 연결해 주세요. 그 계정의 테넌시에 있는 그룹만 인정합니다." : "To choose administrators by group, first connect your own account in Settings > Account. Only groups of that account's tenancy count.")}</small>
        {view.canEdit && adminGroup.trim() !== view.adminGroup && <div className="sso-actions"><button type="button" className="save-button" disabled={busy} onClick={() => void act({ action: "update", adminGroup }, ko ? "저장했습니다. 다음 로그인이나 한 시간 이내의 확인 때 적용됩니다." : "Saved. It takes effect at the next sign-in or hourly check.")}>{ko ? "그룹 저장" : "Save group"}</button></div>}</div>
      <div className="account-card"><dl><dt>{ko ? "SSO 서버" : "SSO server"}</dt><dd>{view.issuer}</dd><dt>{ko ? "클라이언트 ID" : "Client ID"}</dt><dd>{view.clientId}</dd><dt>{ko ? "NeuralNetUI 주소" : "This NeuralNetUI"}</dt><dd>{view.origins.map(origin => <div key={origin}>{origin}</div>)}</dd><dt>{ko ? "연결한 계정" : "Accounts"}</dt><dd>{ko ? `${view.linked}개` : view.linked}{view.ssoOnly ? (ko ? ` (SSO로만 로그인 ${view.ssoOnly}개)` : ` (${view.ssoOnly} with SSO only)`) : ""}</dd></dl>
        {view.canEdit && <div className="sso-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setEditing(true)}>{ko ? "다시 연결·주소 변경" : "Reconnect or change addresses"}</button><button type="button" className="danger-button" disabled={busy} onClick={() => void disconnect()}>{ko ? "연결 해제" : "Disconnect"}</button></div>}</div></>}
  </div>;
}
