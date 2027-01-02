"use client";

import { useState } from "react";
import { readApiResponse } from "@/lib/client-response";
import { isGoodSsoResult, ssoMessage, ssoResultPlace } from "@/lib/sso-messages";
import { useMessageDialog } from "./message-dialog";
import { SsoButton } from "./sso-button";

export type SsoAccount = { available: boolean; linked?: { loginId: string; tenantName: string; linkedAt: string; current: boolean }; hasPassword: boolean; confirmed: boolean };

/** Settings > Account: the SSO account behind this one. Nothing is shown while SSO is off and nothing is connected. */
export function AccountSso({ ko, sso, result, onChanged, reload }: { ko: boolean; sso: SsoAccount; result: string; onChanged: (sso: SsoAccount) => void; reload: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false), shown = result && ssoResultPlace(result) === "account" ? result : "";
  const [notice, setNotice] = useState(shown ? { good: isGoodSsoResult(shown), text: ssoMessage(shown, ko) } : undefined);
  const { dialog, confirm } = useMessageDialog(ko);
  if (!sso.available && !sso.linked) return null;
  const { linked } = sso, fail = (text: string) => setNotice(text ? { good: false, text } : undefined);
  async function unlink() {
    if (!await confirm({ tone: "warning", title: ko ? "SSO 연결 끊기" : "Disconnect SSO", message: ko ? "이 SSO 계정으로는 더 이상 로그인할 수 없습니다. 채팅과 파일은 그대로 남습니다." : "You can no longer sign in with this SSO account. Your chats and files stay.", confirmLabel: ko ? "연결 끊기" : "Disconnect" })) return;
    setBusy(true); setNotice(undefined);
    try { onChanged(await readApiResponse<SsoAccount>(await fetch("/api/auth/sso/account", { method: "DELETE" }), ko ? "ko" : "en")); setNotice({ good: true, text: ko ? "SSO 연결을 끊었습니다." : "SSO is disconnected." }); }
    catch (error) { fail(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  }
  const status = !linked ? (ko ? "SSO 계정을 연결하면 로그인 화면에서 SSO로 로그인할 수 있습니다. 기존 비밀번호도 그대로 쓸 수 있습니다." : "Connect your SSO account to sign in with it. Your password keeps working.")
    : !linked.current ? (ko ? "지금은 쓰지 않는 SSO 서버의 계정입니다. 다시 연결해 주세요." : "This belongs to an SSO server that is no longer used. Connect again.")
    : !sso.available ? (ko ? "관리자가 SSO 로그인을 꺼 두었습니다." : "An administrator has switched SSO sign-in off.")
    : `${linked.tenantName ? `${linked.tenantName} · ` : ""}${ko ? `${new Date(linked.linkedAt).toLocaleDateString("ko-KR")}에 연결` : `Connected ${new Date(linked.linkedAt).toLocaleDateString("en-US")}`}`;
  return <div className="account-card account-sso">{dialog}
    <div className="account-sso-row"><div className="account-sso-text"><strong>{linked ? `SSO · ${linked.loginId}` : (ko ? "SSO 계정" : "SSO account")}</strong><small>{status}</small></div>
      {linked && <button type="button" className="secondary-button" disabled={busy || !sso.hasPassword} title={sso.hasPassword ? undefined : (ko ? "먼저 아래에서 비밀번호를 설정해 주세요." : "Set a password below first.")} onClick={() => void unlink()}>{ko ? "연결 끊기" : "Disconnect"}</button>}
      {sso.available && !linked?.current && <SsoButton start={{ kind: "link" }} label={ko ? "SSO 연결" : "Connect SSO"} ko={ko} className="save-button sso-button" onError={fail} onDone={code => { setNotice({ good: true, text: ssoMessage(code, ko) }); void reload(); }} />}</div>
    {notice && <p className={`settings-notice ${notice.good ? "" : "bad"}`} role={notice.good ? "status" : "alert"}>{notice.text}</p>}</div>;
}
