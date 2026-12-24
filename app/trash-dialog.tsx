"use client";

import { ChevronLeft, ChevronRight, FileText, LoaderCircle, MessageSquare, RotateCcw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { readApiResponse } from "@/lib/client-response";
import { useModalFocus } from "@/lib/use-modal-focus";
import { sizeText } from "./disk-usage";

type Item = { id: string; name?: string; title?: string; size?: number; deletedAt?: string };
type Page = { items: Item[]; page: number; pageCount: number; total: number; retentionDays: number };

/** The account's own deleted files and chats, to put back (only when Settings > Policies shows the trash). */
export function TrashDialog({ ko, onClose, onRestored }: { ko: boolean; onClose: () => void; onRestored: (kind: "files" | "chats") => void }) {
  const ref = useModalFocus(onClose), [kind, setKind] = useState<"files" | "chats">("files"), [page, setPage] = useState(1), [state, setState] = useState<Page>(), [notice, setNotice] = useState(""), [busy, setBusy] = useState(""), [revision, setRevision] = useState(0);
  const lang = ko ? "ko" : "en";
  useEffect(() => { const controller = new AbortController(); setState(undefined); void fetch(`/api/trash?kind=${kind}&page=${page}`, { cache: "no-store", signal: controller.signal }).then(response => readApiResponse<Page>(response, lang)).then(setState).catch(error => { if (error?.name !== "AbortError") setNotice(error instanceof Error ? error.message : String(error)); }); return () => controller.abort(); }, [kind, page, revision, lang]);
  async function restore(item: Item) { setBusy(item.id); setNotice(""); try { await readApiResponse(await fetch("/api/trash", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, id: item.id }) }), lang); setNotice(ko ? "복원했습니다." : "Restored."); onRestored(kind); setRevision(value => value + 1); } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); } finally { setBusy(""); } }
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer trash-layer" role="dialog" aria-modal="true" aria-label={ko ? "휴지통" : "Trash"}><button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-label={ko ? "닫기" : "Close"} /><section className="harness-dialog trash-dialog">
    <header><div><h2>{ko ? "휴지통" : "Trash"}</h2><p>{state ? (ko ? `삭제한 지 ${state.retentionDays}일이 지나거나 휴지통 용량을 넘으면 완전히 사라집니다.` : `Items disappear for good ${state.retentionDays} days after deletion, or earlier when the trash is full.`) : " "}</p></div><button onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
    <div className="segmented-control" role="tablist">{(["files", "chats"] as const).map(item => <button key={item} type="button" role="tab" aria-selected={kind === item} className={kind === item ? "active" : ""} onClick={() => { setKind(item); setPage(1); setNotice(""); }}>{item === "files" ? (ko ? "파일" : "Files") : (ko ? "채팅" : "Chats")}</button>)}</div>
    {notice && <p className="settings-notice" role="status">{notice}</p>}
    {!state ? <div className="storage-loading"><LoaderCircle className="spin" size={20} /></div> : <div className="trash-list">{state.items.map(item => <article key={item.id}>{kind === "files" ? <FileText size={18} /> : <MessageSquare size={18} />}<div><strong>{item.name || item.title}</strong><small>{item.size !== undefined ? `${sizeText(item.size)} · ` : ""}{item.deletedAt ? (ko ? `${new Date(item.deletedAt).toLocaleString("ko-KR")} 삭제` : `Deleted ${new Date(item.deletedAt).toLocaleString()}`) : ""}</small></div><button type="button" className="subtle-action" disabled={Boolean(busy)} onClick={() => void restore(item)}>{busy === item.id ? <LoaderCircle className="spin" size={14} /> : <RotateCcw size={14} />}{ko ? "복원" : "Restore"}</button></article>)}{!state.items.length && <p className="storage-empty">{ko ? "비어 있습니다." : "Nothing here."}</p>}</div>}
    {state && state.pageCount > 1 && <nav className="audit-pager"><button disabled={state.page <= 1} aria-label={ko ? "이전" : "Previous"} onClick={() => setPage(state.page - 1)}><ChevronLeft size={16} /></button><span>{state.page} / {state.pageCount}<small>{ko ? `총 ${state.total}개` : `${state.total} total`}</small></span><button disabled={state.page >= state.pageCount} aria-label={ko ? "다음" : "Next"} onClick={() => setPage(state.page + 1)}><ChevronRight size={16} /></button></nav>}
  </section></div>, document.body);
}
