import type { IncomingMessage, ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";

/**
 * The door every HTTP request passes before Next.js sees it (installed by lib/computer-hub.ts, next to the WebSocket
 * paths). Three rules that no single route has to remember:
 *   1. A body has a size limit, small where nobody is signed in. Without one, a single request can use up the memory
 *      of the one process that serves everybody.
 *   2. A change made with a cookie must come from our own pages, not from another site or port.
 *   3. The client's address is decided here, from the socket or from a proxy we trust, never from what a client claims.
 */
const KB = 1024, MB = 1024 * KB;
export const CLIENT_ADDRESS_HEADER = "x-nnui-client-address";

/** First match wins. `undefined`: the route streams the body and enforces its own limit. */
const BODY_LIMITS: Array<[RegExp, number | undefined]> = [
  [/^\/api\/(auth|oauth)\//, 64 * KB],
  [/^\/api\/computers\/join$/, 64 * KB],
  [/^\/userapi\//, 32 * MB],
  [/^\/api\/(backup|harness\/browser)$/, undefined],
  [/^\/api\/storage\/uploads\/[^/]+\/chunks\//, undefined],
  // Attachments: the route checks each file; this is the most a whole message may bring.
  [/^\/api\/uploads$/, 512 * MB],
  [/^\/api\/uploads\//, 20 * MB],
  // Chats carry their whole history.
  [/^\/api\/(chat|conversations)(\/|$)/, 64 * MB],
];
const DEFAULT_LIMIT = 8 * MB;
export function bodyLimit(path: string) { const rule = BODY_LIMITS.find(([pattern]) => pattern.test(path)); return rule ? rule[1] : DEFAULT_LIMIT; }

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const first = (value: string | string[] | undefined) => String(Array.isArray(value) ? value[0] : value || "").split(",")[0].trim();

/** Browsers say where a request comes from; a page of another site or port may not change anything with our cookie. */
export function foreignChange(method: string, headers: IncomingMessage["headers"]) {
  if (SAFE_METHODS.has(method) || !headers.cookie) return false;
  const site = first(headers["sec-fetch-site"]);
  if (site) return site !== "same-origin" && site !== "none";
  const origin = first(headers.origin);
  if (!origin) return false;
  try { return new URL(origin).host !== (first(headers["x-forwarded-host"]) || first(headers.host)); } catch { return true; }
}

/** Proxies whose word about the client counts: loopback always, others through NEURAL_CHAT_TRUSTED_PROXIES (addresses or CIDR). */
function trustedProxies(setting = process.env.NEURAL_CHAT_TRUSTED_PROXIES || "") {
  const list = new BlockList();
  list.addSubnet("127.0.0.0", 8, "ipv4"); list.addAddress("::1", "ipv6");
  for (const entry of setting.split(/[\s,]+/).filter(Boolean)) {
    const [address, prefix] = entry.split("/"), version = isIP(address);
    if (!version) { console.error(`NEURAL_CHAT_TRUSTED_PROXIES: "${entry}" is not an address.`); continue; }
    list.addSubnet(address, prefix === undefined ? (version === 4 ? 32 : 128) : Number(prefix), version === 4 ? "ipv4" : "ipv6");
  }
  return list;
}
let proxies: BlockList | undefined;

export function clientAddressOf(peer: string | undefined, headers: IncomingMessage["headers"], trusted = proxies ??= trustedProxies()) {
  const socket = (peer || "").replace(/^::ffff:(?=\d+\.)/, "");
  const version = isIP(socket);
  if (!version) return "direct";
  if (!trusted.check(socket, version === 4 ? "ipv4" : "ipv6")) return socket;
  // Cloudflare sets its header itself. In X-Forwarded-For only the last entry was written by the proxy we trust.
  const claimed = first(headers["cf-connecting-ip"]) || String(headers["x-forwarded-for"] || "").split(",").pop()!.trim();
  return isIP(claimed) ? claimed : socket;
}

/** True when the request was answered here and must not go on. */
export function guardRequest(request: IncomingMessage, response: ServerResponse) {
  request.headers[CLIENT_ADDRESS_HEADER] = clientAddressOf(request.socket?.remoteAddress, request.headers);
  const method = request.method || "GET", path = (request.url || "").split("?")[0];
  const answer = (status: number, error: string) => {
    response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", Connection: "close" });
    response.end(JSON.stringify({ error }));
    return true;
  };
  if (foreignChange(method, request.headers)) return answer(403, "This request did not come from a NeuralNetUI page.");
  const limit = SAFE_METHODS.has(method) ? 64 * KB : bodyLimit(path);
  if (limit === undefined) return false;
  if (Number(request.headers["content-length"]) > limit) return answer(413, "The request is too large.");
  // A body sent in chunks announces no size: count what the parser hands over.
  let size = 0;
  const push = request.push;
  request.push = ((chunk: unknown, ...rest: unknown[]) => {
    if (chunk) size += (chunk as Buffer).length;
    if (size <= limit) return Reflect.apply(push, request, [chunk, ...rest]);
    if (!response.headersSent) answer(413, "The request is too large.");
    request.destroy();
    return false;
  }) as typeof request.push;
  return false;
}
