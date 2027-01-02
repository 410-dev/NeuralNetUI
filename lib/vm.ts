import { createHash } from "node:crypto";
import { db } from "./database";
import { computerFetch, LINK_SCHEME } from "./computers";
import { mayReachPrivateNetwork } from "./net/accounts";
import { limitResponse, outboundFetch } from "./net/outbound";

/**
 * The account's virtual computer: an MCP connection of kind "vm" whose server also offers browser sessions and file
 * transfer next to its MCP endpoint (vm-agent/neuralnetui_vm.py).
 */
export type VmConnection = { id: string; userId: string; url: string; credential: string; enabled: boolean; name: string };

export function vmConnection(userId: string, includeDisabled = false): VmConnection | undefined {
  const row = db.prepare("SELECT id, user_id, url, credential, enabled, name FROM mcp_connections WHERE user_id = ? AND kind = 'vm'").get(userId) as { id: string; user_id: string; url: string; credential: string; enabled: number; name: string } | undefined;
  if (!row || (!includeDisabled && row.enabled !== 1)) return undefined;
  return { id: row.id, userId: row.user_id, url: row.url, credential: row.credential, enabled: row.enabled === 1, name: row.name };
}

/** The opaque id the virtual computer keys workspaces by: stable per account, without revealing the account id. */
export function vmCallerId(userId: string) {
  return createHash("sha256").update(`neuralnetui-vm:${userId}`).digest("hex").slice(0, 32);
}

export function vmHeaders(vm: Pick<VmConnection, "credential" | "userId">): Record<string, string> {
  return { ...(vm.credential ? { Authorization: `Bearer ${vm.credential}` } : {}), "X-NNUI-User": vmCallerId(vm.userId) };
}

/** The server root next to its MCP endpoint (".../mcp" → "..."). */
export function vmBaseUrl(url: string) {
  const parsed = new URL(url);
  parsed.pathname = parsed.pathname.replace(/\/mcp\/?$/, "").replace(/\/$/, "");
  parsed.search = ""; parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

/** A computer that connects to us by itself has no address of its own: requests go over its connection. */
export const isLinked = (url: string) => url.startsWith(LINK_SCHEME);
/**
 * The fetch() that reaches this virtual computer. One registered by address is an address the user typed, so it follows
 * the same network rules as an MCP server. `maxBytes` is for answers read into memory; pass Infinity when streaming to disk.
 */
export function vmFetch(vm: Pick<VmConnection, "url" | "userId">, maxBytes = 32 * 1024 * 1024): typeof fetch {
  if (!isLinked(vm.url)) return outboundFetch({ allowPrivate: mayReachPrivateNetwork(vm.userId), maxBytes });
  const send = computerFetch(vm.userId);
  return async (input, init) => limitResponse(await send(input, init), maxBytes);
}

/** Default approval for the virtual computer's own tools: reading is allowed, anything that changes the computer asks. */
export function vmDefaultPolicy(toolName: string): "always_allow" | "always_ask" | "session_ask" {
  if (toolName.startsWith("browser_") || toolName === "request_user_input" || toolName === "fill_held_input") return "always_allow";
  if (["computer_info", "shell_output", "shell_jobs", "screen_capture", "copy_to_storage"].includes(toolName)) return "always_allow";
  // Reading the desktop through the accessibility tree is like taking a screenshot; acting on it asks like mouse and keyboard.
  if (["desktop_snapshot", "desktop_find", "desktop_get", "desktop_list_apps", "desktop_list_windows", "desktop_list_surfaces", "desktop_wait"].includes(toolName)) return "always_allow";
  if (toolName === "copy_from_storage") return "session_ask";
  return "always_ask";
}
