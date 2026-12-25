"use client";

import { useState } from "react";
import { ChevronDown, KeyRound, TriangleAlert } from "lucide-react";
import type { Locale, ProviderFailure } from "@/lib/types";
import { Collapse } from "./motion";

/** One line of a CLI error, without the advice the CLI appends ("Run `claude auth login` ..."). */
function shortReason(failure: ProviderFailure, ko: boolean) {
  if (failure.auth) return ko ? "로그인이 만료되었거나 끊겼습니다" : "Its login expired or was lost";
  if (failure.rateLimited) return ko ? "사용 한도에 걸렸습니다" : "It hit its usage limit";
  const first = failure.error.split(/\r?\n/).find(line => line.trim())?.trim() || failure.error;
  return first.length > 160 ? `${first.slice(0, 157)}…` : first;
}

/**
 * Shown above a reply when the model server (LMFuseFramework) tried accounts that failed. A lost login gets a
 * sign-in notice naming the accounts; other failures are listed as the accounts the route passed over. The full
 * error of each account opens below.
 */
export function ProviderFailureCard({ failures, locale, answered }: { failures?: ProviderFailure[]; locale: Locale; answered: boolean }) {
  const [open, setOpen] = useState(false);
  if (!failures?.length) return null;
  const ko = locale === "ko";
  const login = failures.filter(item => item.auth);
  const accounts = [...new Set(login.map(item => item.provider))];
  const title = login.length
    ? (ko ? "다시 로그인해야 하는 계정이 있습니다" : "An account needs to sign in again")
    : answered ? (ko ? "일부 계정이 실패해 다른 계정이 답했습니다" : "Some accounts failed; another one answered")
      : (ko ? "계정이 요청을 처리하지 못했습니다" : "The account could not take the request");
  const lead = login.length
    ? (ko ? `${accounts.join(", ")} 계정의 로그인이 끊겼습니다. LMFuseFramework 서버에서 다시 로그인하세요${answered ? ". 이번 답은 다른 계정이 했습니다." : "."}`
      : `${accounts.join(", ")} lost ${accounts.length > 1 ? "their logins" : "its login"}. Sign in again on the LMFuseFramework server${answered ? ". Another account answered this time." : "."}`)
    : undefined;
  return <div className={`provider-failure-card ${login.length ? "login" : ""}`} role={login.length ? "alert" : "status"}>
    <div className="provider-failure-head">
      <span className="provider-failure-icon" aria-hidden="true">{login.length ? <KeyRound size={15} /> : <TriangleAlert size={15} />}</span>
      <div className="provider-failure-text">
        <strong>{title}</strong>
        {lead && <p>{lead}</p>}
        {login.length > 0 && <code className="provider-failure-command">{accounts.map(name => `lmfctl account login ${name}`).join("\n")}</code>}
      </div>
    </div>
    <ul className="provider-failure-list">
      {failures.map((item, index) => <li key={`${item.provider}-${index}`}><span className={`provider-failure-dot ${item.auth ? "auth" : ""}`} aria-hidden="true" /><strong>{item.label}</strong><span>{shortReason(item, ko)}</span></li>)}
    </ul>
    <button type="button" className="provider-failure-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
      {ko ? "오류 내용" : "Error details"}<ChevronDown size={13} className={open ? "open" : ""} />
    </button>
    <Collapse open={open} lazy>
      <div className="provider-failure-details">
        {failures.map((item, index) => <div key={`${item.provider}-${index}`}><strong>{item.label}</strong><pre>{item.error}</pre></div>)}
      </div>
    </Collapse>
  </div>;
}
