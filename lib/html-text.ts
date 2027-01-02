/**
 * Text out of HTML from anywhere: web pages and mail bodies. The page is read once from front to back, so the time grows
 * with its length whatever it contains. Patterns over the whole page do not have that property: a megabyte of "<" kept
 * the server busy for a quarter of an hour.
 */
export type HtmlPiece = { text: string } | { tag: string; close: boolean; source: string };

/** Their content is never markup; without an end tag it reaches to the end of the page, as in a browser. */
const RAW_TEXT = new Set(["script", "style"]);

/** Calls `visit` for every text and tag. The elements in `skip` are left out with everything in them. */
export function readHtml(html: string, skip: ReadonlySet<string>, visit: (piece: HtmlPiece) => void) {
  // Where each thing was found last. The reading place only moves forward, so a place still ahead is still the next one,
  // and what was not found once is never searched for again.
  const ahead = new Map<string, number>();
  const next = (key: string, from: number, search: () => number) => {
    const known = ahead.get(key);
    if (known !== undefined && (known < 0 || known >= from)) return known;
    const at = search();
    ahead.set(key, at);
    return at;
  };
  const find = (wanted: string, from: number) => next(wanted, from, () => html.indexOf(wanted, from));
  const match = (key: string, pattern: RegExp, from: number) => next(key, from, () => { pattern.lastIndex = from; return pattern.exec(html)?.index ?? -1; });
  const endTag = (name: string, from: number) => match(`</${name}`, new RegExp(`</${name}(?![a-z0-9])`, "gi"), from);
  /** Where the tag's ">" is. One inside a quoted attribute value is not the end. */
  const tagEnd = (from: number) => {
    let at = from;
    for (;;) {
      const end = find(">", at);
      if (end < 0) return -1;
      const value = match("value", VALUE, at);
      if (value < 0 || value > end) return end;
      QUOTE.lastIndex = value;
      const quote = QUOTE.exec(html)!;
      const closing = find(quote[0], quote.index + 1);
      if (closing < 0) return end;
      at = closing + 1;
    }
  };
  let at = 0;
  while (at < html.length) {
    const open = find("<", at);
    if (open < 0) break;
    const after = html[open + 1] ?? "", comment = after === "!" && html.startsWith("<!--", open);
    const name = /[a-z/]/i.test(after) ? TAG.exec(html.slice(open, open + 40))?.[1].toLowerCase() ?? "" : "";
    // A "<" that starts no tag is an ordinary character ("a < b").
    if (!name && after !== "!" && after !== "?") { visit({ text: html.slice(at, open + 1) }); at = open + 1; continue; }
    if (open > at) visit({ text: html.slice(at, open) });
    const end = comment ? find("-->", open + 4) : name ? tagEnd(open + 1) : find(">", open);
    if (end < 0) return;
    at = end + (comment ? 3 : 1);
    if (!name) continue;
    const close = after === "/";
    if (!close && skip.has(name) && (RAW_TEXT.has(name) || html[end - 1] !== "/")) {
      const last = endTag(name, at);
      if (last >= 0) { const past = find(">", last); if (past < 0) return; at = past + 1; visit({ tag: name, close: true, source: "" }); continue; }
      if (RAW_TEXT.has(name)) return;
    }
    visit({ tag: name, close, source: html.slice(open, at) });
  }
  if (at < html.length) visit({ text: html.slice(at) });
}
const TAG = /^<\/?([a-z][a-z0-9:-]*)/i, VALUE = /=\s*["']/g, QUOTE = /["']/g;

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", zwnj: "", zwj: "", shy: "", ensp: " ", emsp: " ", thinsp: " ", hellip: "…", mdash: "—", ndash: "–", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", copy: "©", reg: "®", trade: "™" };

export function decodeEntities(text: string) {
  return text.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,10});/gi, (entity, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}
