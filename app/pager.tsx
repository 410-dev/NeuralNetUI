"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";

/** The page buttons under every paged list. */
export function Pager({ ko, page, pageCount, total, onPage, unit = "개" }: { ko: boolean; page: number; pageCount: number; total: number; onPage: (page: number) => void; unit?: "개" | "명" }) {
  return <nav className="audit-pager" aria-label={ko ? "페이지" : "Pages"}>
    <button type="button" aria-label={ko ? "이전 페이지" : "Previous page"} disabled={page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft size={16} /></button>
    <span>{page} / {pageCount}<small>{ko ? `총 ${total}${unit}` : `${total} total`}</small></span>
    <button type="button" aria-label={ko ? "다음 페이지" : "Next page"} disabled={page >= pageCount} onClick={() => onPage(page + 1)}><ChevronRight size={16} /></button></nav>;
}
