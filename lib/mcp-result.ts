/**
 * Makes MCP tool results smaller before they reach the model (and the stored tool events).
 *
 * - JSON is re-serialized without indentation or escapes (`<`), which roughly halves pretty-printed results.
 * - Mail bodies: an HTML body is dropped when the message has a plain-text body, and turned into text when it does not.
 *   Gmail's get_thread returned HTML next to the plain text even without asking for it (2026-11-27), at 10-20 times
 *   the size.
 * - Long runs of encoded data (base64, data: URLs) are replaced by a note.
 * - Each call's text is capped, with a note asking for a narrower request.
 */

import { decodeEntities, readHtml } from "./html-text.ts";

/** Characters of text one MCP call may hand the model (about 12-15k tokens). */
export const MAX_MODEL_RESULT_CHARS = 50_000;
const ENCODED_MIN_CHARS = 2_000;

const HTML_KEYS = ["htmlBody", "html_body", "bodyHtml", "body_html"];
const TEXT_KEYS = ["plaintextBody", "plainTextBody", "textBody", "text_body", "bodyText", "body_text"];

const NOT_TEXT = new Set(["head", "style", "script", "noscript", "title", "svg"]);
const BREAKS = new Set(["br", "hr"]), CELLS = new Set(["td", "th"]);
const BLOCKS = new Set(["p", "div", "tr", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "blockquote", "section", "article", "header", "footer"]);

/** Readable text of an HTML document: no head, styles, scripts, comments or tags; links keep their address. */
export function htmlToText(html: string) {
  const out: string[] = [];
  let link: { href: string; from: number } | undefined;
  readHtml(html, NOT_TEXT, piece => {
    if ("text" in piece) { out.push(piece.text); return; }
    const { tag, close, source } = piece;
    if (tag === "a") {
      if (link && close) {
        const text = out.splice(link.from).join("").replace(/\s+/g, " ").trim(), { href } = link;
        if (text) out.push(/^(https?:|mailto:)/i.test(href) && !text.includes(href) && href.length <= 200 ? `${text} (${href})` : text);
      }
      const href = close ? undefined : /\bhref\s*=\s*["']([^"']+)["']/i.exec(source.slice(0, 4000))?.[1];
      link = href ? { href, from: out.length } : undefined;
    }
    else if (BREAKS.has(tag) || close && BLOCKS.has(tag)) out.push("\n");
    else if (!close && CELLS.has(tag)) out.push(" ");
  });
  return decodeEntities(out.join(""))
    .replace(/[​-‍⁠﻿͏]/g, "")
    .replace(/[ \t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function encodedNote(value: string) {
  if (value.length < ENCODED_MIN_CHARS) return undefined;
  if (/^data:[^,]{1,100},/.test(value)) return `[${value.slice(5, value.indexOf(","))} data, ${value.length} characters omitted]`;
  return /^[A-Za-z0-9+/=_-]+$/.test(value) ? `[encoded data, ${value.length} characters omitted]` : undefined;
}

/** A copy of a JSON value with mail HTML and encoded blobs reduced as described above. */
export function slimJson(value: unknown): unknown {
  if (typeof value === "string") return encodedNote(value) ?? value;
  if (Array.isArray(value)) return value.map(slimJson);
  if (!value || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const htmlKey = HTML_KEYS.find(key => typeof source[key] === "string" && source[key]);
  const hasText = TEXT_KEYS.some(key => typeof source[key] === "string" && (source[key] as string).trim());
  for (const [key, item] of Object.entries(source)) {
    if (key === htmlKey) {
      // Kept in place of the HTML, so the model can tell the body came from it.
      if (!hasText) out[`${key}AsText`] = htmlToText(item as string);
      continue;
    }
    out[key] = slimJson(item);
  }
  return out;
}

/** The JSON value in a text result, if the whole text is JSON. */
export function parseJsonText(text: string): { value: unknown } | undefined {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return undefined;
  try { return { value: JSON.parse(trimmed) }; } catch { return undefined; }
}

/** Compact, slimmed JSON text; other text as it is. */
export function slimText(text: string) {
  const json = parseJsonText(text);
  return json ? JSON.stringify(slimJson(json.value)) : text;
}

/** Shares MAX_MODEL_RESULT_CHARS among the parts of one call, in order. */
export function resultBudget(limit = MAX_MODEL_RESULT_CHARS) {
  let left = limit;
  return (text: string) => {
    if (text.length <= left) { left -= text.length; return text; }
    const kept = Math.max(0, left); left = 0;
    return `${text.slice(0, kept)}\n[Result truncated: showing ${kept.toLocaleString("en-US")} of ${text.length.toLocaleString("en-US")} characters. For the rest, ask for less at a time: filters, a smaller page, one item, or a plain-text or summary format.]`;
  };
}
