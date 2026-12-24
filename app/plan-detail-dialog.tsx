"use client";

import { X } from "lucide-react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/use-modal-focus";

/** One long list of a plan (its models, its tools) on a screen of its own. */
export function PlanDetailDialog({ ko, title, description, onClose, children }: { ko: boolean; title: string; description: string; onClose: () => void; children: ReactNode }) {
  const ref = useModalFocus(onClose);
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer directory-layer" role="dialog" aria-modal="true" aria-label={title}><button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-label={ko ? "닫기" : "Close"} /><section className="harness-dialog directory-dialog plan-detail-dialog plan-settings"><header><div><h2>{title}</h2><p>{description}</p></div><button type="button" onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header><div className="plan-detail-scroll">{children}</div><footer className="directory-footer"><button type="button" className="save-button" onClick={onClose}>{ko ? "완료" : "Done"}</button></footer></section></div>, document.body);
}
