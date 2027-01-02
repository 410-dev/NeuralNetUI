"use client";

import { RotateCcw, TriangleAlert } from "lucide-react";
import { Component, type ReactNode } from "react";

type Props = {
  ko: boolean; children: ReactNode;
  /** What could not be shown, e.g. "이 메시지" / "This message". */
  label?: string;
  /** A new value (another chat, a changed message) tries again by itself. */
  resetKey?: unknown;
  /** Goes to the boundary's box, for places that need one of their own size. */
  className?: string;
};

/** Keeps a part that cannot be drawn (often something a model wrote) from taking the rest of the app with it. */
export class ErrorBoundary extends Component<Props, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error("A part of the page could not be drawn.", error); }
  componentDidUpdate(previous: Props) { if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false }); }
  render() {
    if (!this.state.failed) return this.props.children;
    const { ko, label, className = "" } = this.props;
    return <div className={`part-failed ${className}`} role="alert"><TriangleAlert size={15} aria-hidden="true" /><span>{ko ? `${label || "이 부분"}을(를) 표시할 수 없습니다.` : `${label || "This part"} could not be displayed.`}</span>
      <button type="button" className="subtle-action" onClick={() => this.setState({ failed: false })}><RotateCcw size={13} />{ko ? "다시 시도" : "Try again"}</button></div>;
  }
}
