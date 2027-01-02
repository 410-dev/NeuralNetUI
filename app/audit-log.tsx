"use client";

import { ChevronRight, LoaderCircle, ScrollText, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { AuditLogAccount, AuditLogPage } from "@/lib/audit-log";
import { readApiResponse } from "@/lib/client-response";
import { useModalTransition } from "@/lib/use-modal-focus";
import { Pager } from "./pager";

/** What the recorded actions mean. One that is not listed is shown by its own name. */
const ACTIONS: Record<string, [string, string]> = {
  "user.create": ["계정 생성", "Created an account"], "user.delete": ["계정 삭제", "Deleted an account"], "user.settings.update": ["계정 설정 변경", "Changed account settings"],
  "user.signup.accept": ["가입 승인", "Accepted a sign-up"], "user.sessions.end": ["모든 기기에서 로그아웃시킴", "Signed out everywhere"], "user.response-admission.release": ["응답 대기 해제", "Released stuck replies"],
  "user.audit.unlock": ["감사 시작", "Opened records for review"], "user.audit.inspect": ["감사 화면 열람", "Opened the review screen"],
  "user.audit.conversations.inspect": ["채팅 목록 열람", "Viewed the chat list"], "user.audit.conversation.inspect": ["채팅 열람", "Read a chat"],
  "user.audit.conversations.export": ["모든 채팅 내보내기", "Exported every chat"], "user.audit.conversation.export": ["채팅 내보내기", "Exported a chat"],
  "user.audit.files.inspect": ["파일 목록 열람", "Viewed the file list"], "user.audit.media.download": ["파일 다운로드", "Downloaded a file"], "user.audit.media.export": ["모든 파일 내보내기", "Exported every file"],
  "user.audit.conversation.restore": ["채팅 복원", "Restored a chat"], "user.audit.conversation.purge": ["채팅 영구 삭제", "Deleted a chat for good"], "user.audit.file.restore": ["파일 복원", "Restored a file"], "user.audit.file.purge": ["파일 영구 삭제", "Deleted a file for good"],
  "workspace.policies.update": ["정책 변경", "Changed the policies"], "plan.create": ["플랜 생성", "Created a plan"], "plan.update": ["플랜 변경", "Changed a plan"], "plan.delete": ["플랜 삭제", "Deleted a plan"], "reset-credit.create": ["리셋권 지급", "Granted a reset credit"],
  "backup.global": ["전역 설정 백업", "Backed up the global settings"], "backup.accounts": ["모든 계정 백업", "Backed up every account"], "backup.user": ["사용자 백업", "Backed up a user"],
  "restore.global": ["전역 설정 복원", "Restored the global settings"], "restore.accounts": ["모든 계정 복원", "Restored every account"], "restore.user": ["사용자 복원", "Restored a user"],
  "sso.connect": ["SSO 연결", "Connected SSO"], "sso.manual": ["SSO 직접 설정", "Set up SSO by hand"], "sso.update": ["SSO 설정 변경", "Changed the SSO settings"], "sso.disconnect": ["SSO 연결 해제", "Disconnected SSO"],
  "sso.role.admin": ["SSO 그룹으로 관리자 지정", "Made administrator by SSO group"], "sso.role.user": ["SSO 그룹으로 관리자 해제", "Administrator role removed by SSO group"],
  "storage.add": ["디스크 추가", "Added a disk"], "storage.remove": ["디스크 제거", "Removed a disk"], "storage.move": ["데이터 위치 이동 예약", "Planned moving data"], "storage.cancel": ["데이터 이동 취소", "Cancelled moving data"],
  "storage.delete-leftover": ["이전 데이터 사본 삭제", "Deleted an old copy of the data"], "storage.restart": ["서버 재시작", "Restarted the server"],
  "push.firebase.upload": ["Firebase 키 올림", "Uploaded the Firebase key"], "push.firebase.remove": ["Firebase 키 삭제", "Removed the Firebase key"], yt_dlp_updated: ["yt-dlp 설치·업데이트", "Installed or updated yt-dlp"], yt_dlp_removed: ["yt-dlp 삭제", "Removed yt-dlp"],
};

/** What administrators did, newest first: only the superadmin sees it, because it is how administrators answer for what they do. */
function AuditLogDialog({ ko, onClose }: { ko: boolean; onClose: () => void }) {
  const { ref, close, closing } = useModalTransition(onClose);
  const [query, setQuery] = useState(""), [search, setSearch] = useState(""), [page, setPage] = useState(1);
  const [state, setState] = useState<AuditLogPage>(), [error, setError] = useState("");
  const title = ko ? "관리 기록" : "Administration log";
  useEffect(() => { const timer = window.setTimeout(() => { setSearch(query.trim()); setPage(1); }, 200); return () => window.clearTimeout(timer); }, [query]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/system/audit-log?${new URLSearchParams({ page: String(page), pageSize: "25", q: search })}`, { cache: "no-store", signal: controller.signal }).then(response => readApiResponse<AuditLogPage>(response, ko ? "ko" : "en"))
      .then(body => { setState(body); setError(""); if (body.page !== page) setPage(body.page); }).catch(problem => { if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : String(problem)); });
    return () => controller.abort();
  }, [page, search, ko]);
  const name = (account: AuditLogAccount) => account ? <span title={account.id}>{account.displayName}{account.username && account.username !== account.displayName ? ` (@${account.username})` : ""}</span> : <span>{ko ? "삭제된 계정" : "Deleted account"}</span>;
  return createPortal(<div ref={ref} tabIndex={-1} className={`harness-modal-layer directory-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
    <button className="settings-backdrop" tabIndex={-1} onClick={() => close()} aria-label={ko ? "닫기" : "Close"} />
    <section className="harness-dialog directory-dialog audit-log-dialog">
      <header><div><h2>{title}</h2><p>{ko ? "관리자가 한 일을 최근 것부터 보여 줍니다. 지울 수 없습니다." : "What administrators did, newest first. Entries cannot be deleted."}</p></div><button type="button" onClick={() => close()} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      <div className="user-directory-toolbar"><label className="user-search-field"><Search size={16} /><input data-autofocus value={query} onChange={event => setQuery(event.target.value)} placeholder={ko ? "사용자 이름, 작업 또는 내용 검색" : "Search usernames, actions or details"} aria-label={ko ? "기록 검색" : "Search the log"} />
        {query && <button type="button" aria-label={ko ? "검색어 지우기" : "Clear search"} onClick={() => setQuery("")}><X size={14} /></button>}</label></div>
      {error && <p className="settings-notice" role="alert">{error}</p>}
      <div className="directory-list audit-log-list">{!state ? !error && <div className="audit-loading"><LoaderCircle className="spin" size={20} /></div> : state.entries.map(entry => <article key={entry.id}>
        <div><strong>{ACTIONS[entry.action]?.[ko ? 0 : 1] ?? entry.action}</strong><time dateTime={entry.at}>{new Date(entry.at).toLocaleString(ko ? "ko-KR" : "en-US")}</time></div>
        <small>{name(entry.actor)}{entry.target && entry.target.id !== entry.actor?.id && <> → {name(entry.target)}</>}</small>
        {entry.detail && <details><summary>{ko ? "자세히" : "Details"}</summary><code>{entry.detail}</code></details>}
      </article>)}{state && !state.entries.length && <p className="audit-empty">{search ? (ko ? "검색 결과가 없습니다." : "Nothing matches.") : (ko ? "기록이 없습니다." : "No entries yet.")}</p>}</div>
      {state && <Pager ko={ko} page={state.page} pageCount={state.pageCount} total={state.total} onPage={setPage} />}
    </section></div>, document.body);
}

/** The row that opens the log. Show it to the superadmin only; the server refuses everyone else. */
export function AuditLogLauncher({ ko }: { ko: boolean }) {
  const [open, setOpen] = useState(false);
  return <><button type="button" className="user-manager-launch" onClick={() => setOpen(true)}><ScrollText size={17} /><span>{ko ? "관리 기록 보기" : "Open the administration log"}</span><ChevronRight size={17} /></button>{open && <AuditLogDialog ko={ko} onClose={() => setOpen(false)} />}</>;
}
