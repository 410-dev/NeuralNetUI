import { lookup as resolve } from "node:dns";
import { isIP, type LookupFunction } from "node:net";
import { Agent, fetch as undiciFetch } from "undici";
import { classifyAddress, type AddressClass } from "./addresses.ts";

/**
 * Every request to an address that a user, a model or another server chose goes through here. The rules are applied to
 * the address the socket really connects to, so a name that resolves differently the second time (DNS rebinding) or a
 * redirect cannot lead somewhere else. Requests to the administrator's own model servers do not need this.
 */
export type OutboundRules = {
  /** Loopback, LAN and Tailscale addresses: only for administrators. Link-local and reserved ones are always refused. */
  allowPrivate: boolean;
  /** Most bytes the (decompressed) answer may have before reading it fails. Infinity when the caller counts while it writes to disk. */
  maxBytes?: number;
};

export class OutboundError extends Error {
  readonly reason: "private" | "blocked" | "unresolved" | "scheme" | "too-large";
  constructor(reason: OutboundError["reason"], message: string) { super(message); this.name = "OutboundError"; this.reason = reason; }
}

const DEFAULT_MAX_BYTES = 32 * 1024 * 1024;
const refusal = (kind: AddressClass) => kind === "blocked"
  ? new OutboundError("blocked", "Link-local or reserved addresses cannot be reached.")
  : new OutboundError("private", "Private or local network addresses can be reached only by administrator accounts.");
const refused = (address: string, allowPrivate: boolean) => { const kind = classifyAddress(address); return kind === "blocked" || (kind === "private" && !allowPrivate) ? refusal(kind) : undefined; };

/** dns.lookup that fails when any address of the name is out of bounds: the connection uses exactly what was checked. */
export const guardedLookup = (allowPrivate: boolean): LookupFunction => (hostname, options, callback) => {
  resolve(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    const problem = addresses.length ? addresses.map(item => refused(item.address, allowPrivate)).find(Boolean) : new OutboundError("unresolved", "The host could not be resolved.");
    if (problem) return callback(problem, "", 0);
    if (options.all) return (callback as unknown as (error: null, addresses: unknown) => void)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

declare global { var neuralOutboundAgents: Map<boolean, Agent> | undefined; }
function agent(allowPrivate: boolean) {
  const agents = globalThis.neuralOutboundAgents ??= new Map();
  let found = agents.get(allowPrivate);
  // No body timeout: event streams of MCP servers stay quiet for long. Callers pass their own signal.
  if (!found) agents.set(allowPrivate, found = new Agent({ connect: { lookup: guardedLookup(allowPrivate), timeout: 15_000 }, bodyTimeout: 0 }));
  return found;
}

/** Checks what can be checked without connecting: the scheme, credentials in the address and literal addresses. */
export function assertOutboundUrl(raw: string | URL, allowPrivate: boolean) {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new OutboundError("scheme", "Only HTTP(S) addresses can be reached.");
  if (url.username || url.password) throw new OutboundError("scheme", "Credential-bearing URLs are not allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const problem = isIP(host) ? refused(host, allowPrivate) : undefined;
  if (problem) throw problem;
  return url;
}

/** Resolves a host and applies the rules, for a clear error before a connection is saved. The request checks again. */
export async function assertOutboundHost(raw: string | URL, allowPrivate: boolean) {
  const url = assertOutboundUrl(raw, allowPrivate), host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host)) await new Promise<void>((done, fail) => guardedLookup(allowPrivate)(host, { all: true }, error => error ? fail(error instanceof OutboundError ? error : new OutboundError("unresolved", "The host could not be resolved.")) : done()));
  return url;
}

/** The same answer with a body that fails once more than `maxBytes` were read, whatever Content-Length claimed. */
export function limitResponse(response: Response, maxBytes: number): Response {
  const tooLarge = () => new OutboundError("too-large", `The answer exceeds ${Math.max(1, Math.round(maxBytes / 1024 / 1024))} MB.`);
  if (!response.body || maxBytes === Infinity) return response;
  let size = 0;
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) { size += chunk.byteLength; if (size > maxBytes) controller.error(tooLarge()); else controller.enqueue(chunk); },
  }));
  const limited = new Response(body, { status: response.status, statusText: response.statusText, headers: new Headers([...response.headers]) });
  Object.defineProperty(limited, "url", { value: response.url });
  Object.defineProperty(limited, "redirected", { value: response.redirected });
  return limited;
}

/**
 * A fetch() under these rules. Redirects are refused unless the caller asks for "manual" and follows them itself with
 * this same function. A refusal is thrown as OutboundError, not hidden in the cause of "fetch failed".
 */
export function outboundFetch(rules: OutboundRules): typeof fetch {
  return async (input, init) => {
    const url = assertOutboundUrl(typeof input === "string" || input instanceof URL ? input : input.url, rules.allowPrivate);
    const request = typeof input === "string" || input instanceof URL ? init : { method: input.method, headers: input.headers, body: input.body, signal: input.signal, ...(input.body ? { duplex: "half" } : {}), ...init };
    try {
      const response = await undiciFetch(url, { ...request, headers: [...new Headers(request?.headers)], redirect: request?.redirect === "manual" ? "manual" : "error", dispatcher: agent(rules.allowPrivate) } as Parameters<typeof undiciFetch>[1]);
      return limitResponse(response as unknown as Response, rules.maxBytes ?? DEFAULT_MAX_BYTES);
    } catch (error) {
      for (let cause: unknown = error, depth = 0; cause && depth < 5; cause = (cause as { cause?: unknown }).cause, depth++) if (cause instanceof OutboundError) throw cause;
      throw error;
    }
  };
}
