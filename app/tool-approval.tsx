"use client";

import { Cable, Check, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import type { ToolEvent } from "@/lib/types";

const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};

/**
 * A tool call that waits for the person, with everything the decision rests on: whose tool it is, what it is for and
 * exactly what it will be called with. The same card in the chat and in a task's thread.
 */
export function ToolApprovalCard({ ko, event, open = false, onDecide }: {
  ko: boolean; event: ToolEvent;
  /** Shows the arguments unfolded: for work nobody watched. */
  open?: boolean;
  /** Resolves false when the answer did not get through, so it can be given again. */
  onDecide: (decision: "approve" | "reject") => Promise<boolean>;
}) {
  const { _mcpApproval, ...args } = record(event.arguments), approval = record(_mcpApproval);
  const name = String(approval.toolName || event.name), title = ko ? "도구 사용 승인" : "Tool approval";
  const [sending, setSending] = useState<"approve" | "reject">();
  const decide = async (decision: "approve" | "reject") => { setSending(decision); if (!await onDecide(decision)) setSending(undefined); };
  const mark = (decision: "approve" | "reject", icon: React.ReactNode) => sending === decision ? <LoaderCircle size={15} className="spin" /> : icon;
  return <section className="choice-composer-card mcp-approval-card" aria-label={`${title}: ${name}`}>
    <header className="mcp-approval-head"><span className="mcp-approval-title"><Cable size={15} /><strong>{title}</strong></span>{approval.connectionName ? <small>{String(approval.connectionName)}</small> : null}</header>
    <div className="host-approval-body"><p>{ko ? `“${name}” 도구 실행을 허용할까요?` : `Allow the “${name}” tool to run?`}</p>
      {typeof approval.explanation === "string" && approval.explanation && <p className="mcp-approval-explanation">{approval.explanation}</p>}
      <details open={open}><summary>{ko ? "실행할 내용" : "What it will be called with"}</summary><pre className="structured-json"><code>{JSON.stringify(args, null, 2)}</code></pre></details></div>
    <footer className="host-approval-actions"><button type="button" disabled={Boolean(sending)} onClick={() => void decide("approve")}>{mark("approve", <Check size={15} />)}{ko ? "승인" : "Approve"}</button>
      <button type="button" disabled={Boolean(sending)} onClick={() => void decide("reject")}>{mark("reject", <X size={15} />)}{ko ? "거절" : "Reject"}</button></footer>
  </section>;
}
