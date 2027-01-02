"use client";

import { SyntaxHighlightedCode } from "./syntax-highlighted-code";
import { Check, Copy } from "lucide-react";
import {
  Children, cloneElement, createContext, CSSProperties, isValidElement, memo, ReactNode, useContext, useLayoutEffect, useMemo,
  useRef, useState,
} from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { copyTextToClipboard } from "@/lib/client-clipboard";
import { literalStrikethroughSource } from "@/lib/markdown-rendering";
import type { CopySet } from "./chat-copy";
import { RemoteMedia } from "./remote-media";

/** Whether the text around is still being written. Not a prop of the renderers: changing those remounts what they drew. */
const LiveText = createContext(false);

function CodeSnippet({ c, children, fadeDurationMs = 0 }: { c: CopySet; children: ReactNode; fadeDurationMs?: number }) {
  const live = useContext(LiveText);
  const [wrapping, setWrapping] = useState(false);
  const [copied, setCopied] = useState(false);
  const previousCode = useRef("");
  const codeElement = isValidElement<{ className?: string; children?: ReactNode }>(children) ? children : null;
  const code = String(codeElement?.props.children ?? children).replace(/\n$/, "");
  const language = codeElement?.props.className?.match(/language-([^\s]+)/)?.[1];
  const fadeFrom = fadeDurationMs > 0 && code.startsWith(previousCode.current) ? previousCode.current.length : code.length;
  useLayoutEffect(() => { previousCode.current = code; }, [code]);

  async function copySnippet() {
    if (await copyTextToClipboard(code)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  // Finding out the language tries a dozen grammars on the whole block, so it waits until the text is finished.
  return <div className={`code-snippet ${wrapping ? "wrap" : ""}`}>
    <div className="code-snippet-toolbar">
      <span className="code-language">{language || "code"}</span>
      <div className="code-snippet-actions">
        <label><span>{c.useWrapping}</span><button type="button" role="switch" aria-label={c.useWrapping} aria-checked={wrapping} className={`toggle code-wrap-toggle ${wrapping ? "on" : ""}`} onClick={() => setWrapping((value) => !value)}><i /></button></label>
        <button type="button" className="copy-snippet" onClick={() => void copySnippet()} aria-label={c.copy} title={c.copy}>{copied ? <Check size={13} /> : <Copy size={13} />}<span>{copied ? c.copied : c.copy}</span></button>
      </div>
    </div>
    <pre className={fadeFrom < code.length ? "syntax-streaming" : undefined} style={{ "--stream-fade-duration": `${fadeDurationMs}ms` } as CSSProperties}><SyntaxHighlightedCode code={code} language={language || (live ? "text" : undefined)} className={codeElement?.props.className} /></pre>
  </div>;
}

function renderedText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(renderedText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return renderedText(node.props.children);
  return "";
}

/** Wrap only the appended part of a rendered Markdown block, leaving every settled token alone. */
function fadeAfterOffset(node: ReactNode, offset: number, cursor: { value: number }, durationMs: number, key: { value: number }): ReactNode {
  if (typeof node === "string" || typeof node === "number") {
    const text = String(node), start = cursor.value, end = start + text.length;
    cursor.value = end;
    if (end <= offset || !text) return node;
    const split = Math.max(0, offset - start), prefix = text.slice(0, split), suffix = text.slice(split);
    return <>{prefix}<span key={`stream-${key.value++}`} className="stream-token" style={{ "--stream-fade-duration": `${durationMs}ms` } as CSSProperties}>{suffix}</span></>;
  }
  if (Array.isArray(node)) return Children.map(node, child => fadeAfterOffset(child, offset, cursor, durationMs, key));
  if (isValidElement<{ children?: ReactNode }>(node) && node.props.children !== undefined) {
    return cloneElement(node, undefined, fadeAfterOffset(node.props.children, offset, cursor, durationMs, key));
  }
  return node;
}

function StreamingTextElement({ as, children, fadeDurationMs, ...props }: { as: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "blockquote" | "td" | "th"; children?: ReactNode; fadeDurationMs: number; [key: string]: unknown }) {
  const previous = useRef("");
  const current = renderedText(children);
  const fadeFrom = fadeDurationMs > 0 && current.startsWith(previous.current) ? previous.current.length : current.length;
  useLayoutEffect(() => { previous.current = current; }, [current]);
  const Tag = as;
  const decorated = fadeFrom < current.length ? fadeAfterOffset(children, fadeFrom, { value: 0 }, fadeDurationMs, { value: 0 }) : children;
  return <Tag {...props}>{decorated}</Tag>;
}

/**
 * Keeps react-markdown's custom element types stable across parent scroll-state renders. Replacing
 * the renderer functions would remount large images; authenticated no-store sources would then be
 * downloaded again, which is especially visible under mobile memory pressure.
 *
 * Parsing Markdown and formulas is the slow part of a chat, so an unchanged text is not parsed again.
 */
export const ChatMarkdown = memo(function ChatMarkdown({ text, c, renderStrikethrough, onImagePreview, fadeDurationMs = 0, live = false }: {
  text: string; c: CopySet; renderStrikethrough: boolean; onImagePreview: (value: { src: string; alt: string }) => void; fadeDurationMs?: number;
  /** The text is still being written. */
  live?: boolean;
}) {
  const sourceRef = useRef(text);
  sourceRef.current = text;
  const components = useMemo(() => ({
    a: (props) => <a {...props} target="_blank" rel="noreferrer" />,
    img: ({ src, alt, ...props }) => {
      const source = typeof src === "string" ? src : "";
      const open = () => source && onImagePreview({ src: source, alt: alt || "" });
      return <RemoteMedia url={source}><img {...props} src={source} alt={alt || ""} role="button" tabIndex={0} className="chat-expandable-image" onClick={open} onKeyDown={event => { if (source && (event.key === "Enter" || event.key === " ")) { event.preventDefault(); open(); } }} /></RemoteMedia>;
    },
    pre: ({ children }) => <CodeSnippet c={c} fadeDurationMs={fadeDurationMs}>{children}</CodeSnippet>,
    p: ({ node: _node, children, ...props }) => <StreamingTextElement as="p" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h1: ({ node: _node, children, ...props }) => <StreamingTextElement as="h1" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h2: ({ node: _node, children, ...props }) => <StreamingTextElement as="h2" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h3: ({ node: _node, children, ...props }) => <StreamingTextElement as="h3" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h4: ({ node: _node, children, ...props }) => <StreamingTextElement as="h4" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h5: ({ node: _node, children, ...props }) => <StreamingTextElement as="h5" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    h6: ({ node: _node, children, ...props }) => <StreamingTextElement as="h6" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    li: ({ node: _node, children, ...props }) => <StreamingTextElement as="li" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    blockquote: ({ node: _node, children, ...props }) => <StreamingTextElement as="blockquote" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    td: ({ node: _node, children, ...props }) => <StreamingTextElement as="td" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    th: ({ node: _node, children, ...props }) => <StreamingTextElement as="th" fadeDurationMs={fadeDurationMs} {...props}>{children}</StreamingTextElement>,
    del: ({ node, children, ...props }) => renderStrikethrough ? <del {...props}>{children}</del> : <>{literalStrikethroughSource(sourceRef.current, node, String(children))}</>,
  } satisfies Components), [c, fadeDurationMs, onImagePreview, renderStrikethrough]);
  return <LiveText.Provider value={live}><ReactMarkdown remarkPlugins={[[remarkGfm, { singleTilde: true }], remarkMath]} rehypePlugins={[rehypeKatex]} components={components}>{text}</ReactMarkdown></LiveText.Provider>;
});
