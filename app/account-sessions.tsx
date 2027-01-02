"use client";

import { LoaderCircle, LogOut } from "lucide-react";
import { useState } from "react";
import { readApiResponse } from "@/lib/client-response";
import { useMessageDialog } from "./message-dialog";

/** For the account editor: ends every sign-in of an account and the access its apps were given, e.g. after a password leaked. */
export function SignOutEverywhere({ ko, user }: { ko: boolean; user: { id: string; displayName: string } }) {
  const { dialog, confirm } = useMessageDialog(ko), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  async function run() {
    if (!await confirm({ tone: "warning", title: ko ? "모든 기기에서 로그아웃" : "Sign out everywhere", message: ko ? `${user.displayName} 계정을 모든 기기에서 로그아웃시킬까요?` : `Sign ${user.displayName} out on every device?`,
      detail: ko ? "이 계정의 컴퓨터를 쓰도록 허용한 앱의 접근도 끝납니다. 계정과 데이터는 그대로이며, 비밀번호가 새어 나갔다면 비밀번호도 바꿔야 합니다." : "Apps allowed to use this account's computer lose their access too. The account and its data stay. If a password leaked, it must be changed as well.", confirmLabel: ko ? "로그아웃" : "Sign out" })) return;
    setBusy(true); setNotice("");
    try {
      const { sessions, apps } = await readApiResponse<{ sessions: number; apps: number }>(await fetch(`/api/users/${encodeURIComponent(user.id)}/sessions`, { method: "DELETE" }), ko ? "ko" : "en");
      setNotice(ko ? `로그인 ${sessions}개와 앱 접근 ${apps}개를 끝냈습니다.` : `Ended ${sessions} sign-in(s) and the access of ${apps} app(s).`);
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  }
  return <div className="model-visibility-row account-sessions"><div><strong>{ko ? "로그인된 기기" : "Signed-in devices"}</strong><small role="status">{notice || (ko ? "이 계정의 모든 로그인과 앱 접근을 한 번에 끝냅니다." : "Ends every sign-in of this account and its apps' access at once.")}</small></div>
    <button type="button" className="secondary-button" disabled={busy} onClick={() => void run()}>{busy ? <LoaderCircle size={14} className="spin" /> : <LogOut size={14} />}{ko ? "모든 기기에서 로그아웃" : "Sign out everywhere"}</button>{dialog}</div>;
}
