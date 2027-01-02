"use client";

import type { Conversation } from "@/lib/types";
import { Download, FileJson, FileText, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useModalTransition } from "@/lib/use-modal-focus";
import { readApiResponse } from "@/lib/client-response";
import { withoutReasoning } from "@/lib/transcript";
import { localeOf, type CopySet } from "./chat-copy";

export function ExportDialog({ c, conversation, initialIncludeReasoning, onClose, onPreference }: { c: CopySet; conversation?: Conversation; initialIncludeReasoning: boolean; onClose: () => void; onPreference: (value: boolean) => void }) {
  const { ref, close, closing } = useModalTransition(onClose);
  const [includeReasoning, setIncludeReasoning] = useState(initialIncludeReasoning);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  function save(content: BlobPart, type: string, filename: string) {
    const url = URL.createObjectURL(new Blob([content], { type })); const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; anchor.click(); URL.revokeObjectURL(url);
  }
  // With no chat open the whole history is the subject, and one archive is the only shape that
  // keeps every chat separable afterwards.
  async function downloadArchive() {
    if (busy) return;
    setBusy(true); setNotice("");
    try {
      const response = await fetch(`/api/conversations?download=archive&reasoning=${includeReasoning ? "1" : "0"}`, { cache: "no-store" });
      if (!response.ok) await readApiResponse(response, localeOf(c));
      save(await response.blob(), "application/zip", `neuralnetui-chats-${new Date().toISOString().slice(0, 10)}.zip`);
      onPreference(includeReasoning); close();
    } catch (error) { setNotice(error instanceof Error ? error.message : c.exportAllFailed); }
    finally { setBusy(false); }
  }
  function download(format: "json" | "markdown") {
    if (!conversation) return;
    const active = conversation.branches.find((branch) => branch.id === conversation.activeBranchId) || conversation.branches[0];
    let content: string; let type: string; let extension: string;
    if (format === "json") {
      const { scheduledSeq: _seq, revision: _revision, ...saved } = conversation;
      const exported = { ...saved, branches: conversation.branches.map((branch) => ({ ...branch, messages: branch.messages.map((message) => includeReasoning ? message : withoutReasoning(message)) })) };
      content = JSON.stringify(exported, null, 2); type = "application/json"; extension = "json";
    } else {
      content = `# ${conversation.title}\n\nBranch: ${active.name}\n\n` + active.messages.map((message) => `${message.role === "user" ? "## User" : "## Assistant"}\n\n${includeReasoning && message.reasoning ? `> Reasoning\n> ${message.reasoning.replaceAll("\n", "\n> ")}\n\n` : ""}${message.content}`).join("\n\n---\n\n");
      type = "text/markdown"; extension = "md";
    }
    save(content, type, `${conversation.title.replace(/[^a-z0-9가-힣_-]+/gi, "-")}.${extension}`); onPreference(includeReasoning); close();
  }
  return createPortal(<div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={conversation ? c.exportConversation : c.exportAllChats} className={`mini-dialog-layer ${closing ? "modal-closing" : ""}`}><button className="settings-backdrop" tabIndex={-1} onClick={() => close()} aria-label={c.close} /><section className="export-dialog"><header><div><Download size={18} /><h3>{conversation ? c.exportConversation : c.exportAllChats}</h3></div><button onClick={() => close()} aria-label={c.close}><X size={18} /></button></header><p>{conversation ? c.exportDescription : c.exportAllDescription}</p><label className="export-reasoning"><span><strong>{c.includeReasoning}</strong><small>{c.includeReasoningDesc}</small></span><button role="switch" aria-checked={includeReasoning} className={`toggle ${includeReasoning ? "on" : ""}`} onClick={() => setIncludeReasoning(!includeReasoning)}><i /></button></label>{notice && <p className="settings-notice" role="alert">{notice}</p>}<div className="export-actions">{conversation
    ? <><button onClick={() => download("markdown")}><FileText size={17} /> Markdown</button><button onClick={() => download("json")}><FileJson size={17} /> JSON · {c.allBranches}</button></>
    : <button disabled={busy} onClick={() => void downloadArchive()}>{busy ? <LoaderCircle className="spin" size={17} /> : <FileJson size={17} />} {busy ? c.exportingAllChats : c.exportAllChatsAction}</button>}</div></section></div>, document.body);
}
