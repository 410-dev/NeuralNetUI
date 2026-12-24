"use client";

import { TicketCheck, UserPlus } from "lucide-react";
import { FormEvent, useRef, useState } from "react";
import { SectionTitle } from "./section-title";
import { UserPickerDialog, type PickedUser } from "./user-directory";

export type CreditFields = { hours: number; expiry: string; title: string };
export const emptyCredit = (): CreditFields => ({ hours: 5, expiry: "", title: "" });

/**
 * Grants a reset credit to one plan, one account, or accounts picked here. What was typed stays after granting, so
 * the same credit can be given again; the parent may keep the fields so they survive a change of plan.
 */
export function ResetCreditForm({ ko, target, fields: kept, onFields, compact = false }: { ko: boolean; target: { type: "plan" | "user"; id: string; name: string } | { type: "pick" }; fields?: CreditFields; onFields?: (value: CreditFields) => void; compact?: boolean }) {
  const [own, setOwn] = useState<CreditFields>(emptyCredit), fields = kept || own, setFields = onFields || setOwn;
  const [picked, setPicked] = useState<Map<string, PickedUser>>(new Map()), [picking, setPicking] = useState(false), [busy, setBusy] = useState(false), [notice, setNotice] = useState(""), [count, setCount] = useState(0);
  const noticeRef = useRef<HTMLParagraphElement>(null), users = [...picked.values()];
  const ready = Boolean((target.type !== "pick" || users.length) && fields.title.trim() && fields.expiry && fields.hours >= 1);
  async function grant(event: FormEvent) {
    event.preventDefault(); if (busy || !ready) return; setBusy(true); setNotice("");
    try {
      const recipients = target.type === "plan" ? { targetType: "plan", targetId: target.id } : { targetType: "user", targetIds: target.type === "user" ? [target.id] : users.map(user => user.id) };
      const response = await fetch("/api/reset-credits", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...recipients, maxWindowSeconds: Math.round(fields.hours * 3600), expiresAt: fields.expiry, title: fields.title }) }), body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || (ko ? `리셋권 지급 실패 (${response.status})` : `Grant failed (${response.status})`));
      const times = count + 1; setCount(times);
      const who = target.type === "pick" ? (ko ? `${users.length}명` : `${users.length} user(s)`) : target.name;
      setNotice(ko ? `${who}에${target.type === "plan" ? "" : "게"} 리셋권을 지급했습니다.${times > 1 ? ` (이번에 ${times}번째)` : ""}` : `Reset credit granted to ${who}.${times > 1 ? ` (${times} so far)` : ""}`);
    } catch (error) { setNotice(error instanceof Error && error.message ? error.message : (ko ? "리셋권을 지급하지 못했습니다." : "The reset credit could not be granted.")); }
    finally { setBusy(false); (document.activeElement as HTMLElement | null)?.blur?.(); requestAnimationFrame(() => noticeRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })); }
  }
  const description = target.type === "plan" ? (ko ? "이 플랜을 쓰는 모든 사용자가 받습니다. 입력한 내용은 지급한 뒤에도 남아 여러 번 줄 수 있습니다." : "Everyone on this plan receives it. What you enter stays after granting, so you can give it several times.") : target.type === "user" ? (ko ? "이 사용자에게만 지급합니다." : "Only this account receives it.") : (ko ? "고른 사용자에게만 지급합니다. 입력한 내용은 지급한 뒤에도 남습니다." : "Only the people you pick receive it. What you enter stays after granting.");
  return <form className={`reset-credit-form ${compact ? "compact" : ""}`} data-subpage={compact ? undefined : ""} onSubmit={grant}>
    {compact ? null : <SectionTitle icon={<TicketCheck size={19} />} title={ko ? "리셋권 지급" : "Grant reset credit"} description={description} />}
    {target.type === "pick" && <div className="field"><span>{ko ? "대상 사용자" : "Target users"}</span><div className="credit-recipients"><div>{users.length ? <>{users.slice(0, 6).map(user => <span className="recipient-chip" key={user.id} title={`@${user.username}`}>{user.displayName}</span>)}{users.length > 6 && <span className="recipient-chip more">{ko ? `외 ${users.length - 6}명` : `+${users.length - 6} more`}</span>}</> : <small>{ko ? "선택한 사용자가 없습니다." : "No users selected."}</small>}</div><button type="button" className="subtle-action" onClick={() => setPicking(true)}><UserPlus size={14} />{users.length ? (ko ? `${users.length}명 선택됨 · 변경` : `${users.length} selected · Change`) : (ko ? "사용자 선택" : "Choose users")}</button></div></div>}
    <div className="credit-fields"><label className="field"><span>{ko ? "초기화할 최대 구간" : "Reset windows up to"}</span><span className="unit-input"><input type="number" min={1} max={8760} value={fields.hours} onChange={event => setFields({ ...fields, hours: Number(event.target.value) })} /><em>{ko ? "시간" : "h"}</em></span></label><label className="field"><span>{ko ? "만료일 (서버 시간)" : "Expiry (server time)"}</span><input required type="datetime-local" value={fields.expiry} onChange={event => setFields({ ...fields, expiry: event.target.value })} /></label><label className="field credit-title"><span>{ko ? "제목" : "Title"}</span><input required maxLength={120} value={fields.title} onChange={event => setFields({ ...fields, title: event.target.value })} placeholder={ko ? "예: 점검 보상 리셋권" : "e.g. Maintenance make-good"} /></label></div>
    {notice && <p ref={noticeRef} className="settings-notice" role="status">{notice}</p>}
    <div className="plan-editor-actions"><button className="save-button" disabled={!ready || busy}><TicketCheck size={15} />{busy ? (ko ? "지급 중…" : "Granting…") : (ko ? "리셋권 지급" : "Grant credit")}</button></div>
    {picking && <UserPickerDialog ko={ko} initial={picked} onClose={() => setPicking(false)} onConfirm={setPicked} />}
  </form>;
}
