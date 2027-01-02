import type { ToolEvent } from "../types.ts";

/**
 * Opening a web address also sends something out: the address itself. Once a run has private text in front of it (mail,
 * files, past chats), an address nobody gave it may carry that text away, so it asks first.
 */
const ADDRESS = /https?:\/\/[^\s<>"'`\\)\]}]+/gi, BARE_DOMAIN = /(?<![\w@/.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s<>"'`\\)\]}]*)?/gi;

/** One form per address: no fragment, no closing slash or punctuation. Undefined when it is not a web address. */
function plainAddress(value: string) {
  try {
    const url = new URL(value.replace(/[.,;:!?]+$/, ""));
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.hash = "";
    return url.href.replace(/^http:/, "https:").replace(/\/$/, "");
  } catch { return undefined; }
}

/** The web addresses a text names, with or without https:// in front. */
export function addressesIn(text: string): string[] {
  const named = [...text.matchAll(ADDRESS)].map(match => match[0]), bare = [...text.replace(ADDRESS, " ").matchAll(BARE_DOMAIN)].map(match => `https://${match[0]}`);
  return [...new Set([...named, ...bare].map(plainAddress).filter((item): item is string => Boolean(item)))].slice(0, 500);
}

/** The addresses a call would open: page visits and the browser, whether it runs here or on the person's computer. */
export function openedAddresses(providerId: string, sourceName: string, args: Record<string, unknown>): string[] {
  if (providerId !== "page-visit" && providerId !== "browser" && !(providerId.startsWith("mcp:") && sourceName.startsWith("browser_"))) return [];
  return [args.url, ...(Array.isArray(args.urls) ? args.urls : [])].filter((item): item is string => typeof item === "string" && Boolean(item.trim())).map(item => plainAddress(item.trim()) ?? item.trim());
}

type Call = Pick<ToolEvent, "id" | "name" | "status" | "result">;
const PRIVATE_TOOLS = new Set(["storage_access", "search_past_chats", "read_past_chat"]);
/** A connected tool's own functions (mail, calendars, files…); the computer's browser and the tool list are not private text. */
const CONNECTED_TOOL = /^mcp_[A-Za-z0-9]{1,8}_(?!browser_|get_tool_details)/;
const didRun = (call: Call) => call.status === "completed" && (call.result as { executed?: unknown } | undefined)?.executed !== false;

/** Whether one of these addresses must be asked about, given what the session read and found so far. */
export function unknownAddress(addresses: string[], history: readonly Call[], given: readonly string[]): string | undefined {
  if (!addresses.length || !history.some(call => didRun(call) && (PRIVATE_TOOLS.has(call.name) || CONNECTED_TOOL.test(call.name)))) return undefined;
  const known = new Set([...given, ...history.filter(call => call.name === "internet_search" && didRun(call)).flatMap(call => addressesIn(JSON.stringify(call.result ?? "")))]);
  return addresses.find(address => !known.has(address));
}
