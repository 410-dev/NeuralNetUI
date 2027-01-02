import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { ComputerError, sha256, type ComputerRow } from "./computers.ts";
import { accountPaused } from "./account-state.ts";
import { db } from "./database.ts";

/**
 * Other AI apps (Claude, ChatGPT) using an account's computer through NeuralNetUI: a small OAuth 2.1 authorization
 * server (dynamic client registration, authorization code with PKCE, rotating refresh tokens) whose access tokens
 * open exactly one computer's MCP address, /userapi/vm/<computer>/mcp. Tokens and codes are stored as hashes only.
 */
const CODE_SECONDS = 300, ACCESS_SECONDS = 3600, REFRESH_DAYS = 60;
/** Apps register themselves without signing in: how many there may be, and how many one address may add in an hour. */
const MAX_CLIENTS = 1000, CLIENTS_PER_ADDRESS = 20, HOUR_MS = 3_600_000;
/** A client that lost our answer may repeat its last refresh for a moment; later reuse means the token leaked. */
const REFRESH_GRACE_MS = 60_000;

export class OAuthError extends Error {
  readonly code: string; readonly status: number;
  constructor(code: string, message: string, status = 400) { super(message); this.name = "OAuthError"; this.code = code; this.status = status; }
}
export const oauthErrorResponse = (error: unknown) => {
  if (error instanceof OAuthError) return Response.json({ error: error.code, error_description: error.message }, { status: error.status, headers: { "Cache-Control": "no-store" } });
  console.error("OAuth request failed", error);
  return Response.json({ error: "server_error" }, { status: 500 });
};

const now = () => new Date().toISOString();
const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();
const sameHash = (left: string, right: string) => left.length === right.length && timingSafeEqual(Buffer.from(left), Buffer.from(right));

export const RESOURCE_PATH = /^\/userapi\/vm\/(pc-[a-z0-9]{10})\/mcp\/?$/;
export const resourceUrl = (origin: string, computerId: string) => `${origin}/userapi/vm/${computerId}/mcp`;

export const serverMetadata = (origin: string) => ({
  issuer: origin,
  authorization_endpoint: `${origin}/oauth/authorize`,
  token_endpoint: `${origin}/api/oauth/token`,
  registration_endpoint: `${origin}/api/oauth/register`,
  revocation_endpoint: `${origin}/api/oauth/revoke`,
  response_types_supported: ["code"],
  response_modes_supported: ["query"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
  scopes_supported: ["computer"],
  authorization_response_iss_parameter_supported: true,
});
export const resourceMetadata = (origin: string, computerId: string) => ({ resource: resourceUrl(origin, computerId), authorization_servers: [origin], bearer_methods_supported: ["header"], scopes_supported: ["computer"], resource_name: "NeuralNetUI computer" });

// ---- clients

type ClientRow = { id: string; name: string; redirect_uris: string; auth_method: string; secret_hash: string | null };
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
function redirectAllowed(value: string) {
  try {
    const url = new URL(value);
    if (url.hash || url.username || url.password) return false;
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:") return LOOPBACK.has(url.hostname);
    return /^[a-z][a-z0-9+-]*(\.[a-z0-9+-]+)+:$/.test(url.protocol); // an app's own scheme, e.g. com.example.app:
  } catch { return false; }
}
function redirectMatches(registered: string, given: string) {
  if (registered === given) return true;
  try { // RFC 8252: a program on the person's computer listens on whichever port is free
    const a = new URL(registered), b = new URL(given);
    return a.protocol === "http:" && b.protocol === "http:" && LOOPBACK.has(a.hostname) && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search && !b.username && !b.password && !b.hash;
  } catch { return false; }
}

declare global { var neuralClientRegistrations: Map<string, number[]> | undefined; }
function countRegistration(address: string) {
  const store: Map<string, number[]> = globalThis.neuralClientRegistrations ??= new Map(), at = Date.now();
  const recent = (store.get(address) || []).filter(time => at - time < HOUR_MS);
  if (recent.length >= CLIENTS_PER_ADDRESS) throw new OAuthError("temporarily_unavailable", "Too many apps were registered from this address. Try again in an hour.", 429);
  if (store.size > 10_000) store.clear();
  store.set(address, [...recent, at]);
}

export function registerClient(input: Record<string, unknown>, address = "direct") {
  const uris = Array.isArray(input.redirect_uris) ? input.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 10 || uris.some(uri => uri.length > 1000 || !redirectAllowed(uri))) throw new OAuthError("invalid_redirect_uri", "redirect_uris must be 1 to 10 HTTPS, loopback or app-scheme addresses.");
  const method = String(input.token_endpoint_auth_method || "client_secret_basic");
  if (!["none", "client_secret_post", "client_secret_basic"].includes(method)) throw new OAuthError("invalid_client_metadata", "Unsupported token_endpoint_auth_method.");
  countRegistration(address);
  // Anyone may register, so clients nobody ever approved are cleared away: after a day, and when there is no room left
  // after an hour. Younger ones may belong to somebody who is on the approval page right now.
  const clear = (seconds: number) => db.prepare("DELETE FROM oauth_clients WHERE created_at < ? AND id NOT IN (SELECT client_id FROM computer_grants) AND id NOT IN (SELECT client_id FROM oauth_codes)").run(later(-seconds));
  const full = () => (db.prepare("SELECT COUNT(*) AS count FROM oauth_clients").get() as { count: number }).count >= MAX_CLIENTS;
  clear(86_400);
  if (full()) clear(3600);
  if (full()) throw new OAuthError("temporarily_unavailable", "Too many clients are registered. Try again later.", 503);
  const id = `nnc_${randomBytes(12).toString("base64url")}`, secret = method === "none" ? undefined : randomBytes(32).toString("base64url");
  const name = String(input.client_name || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80) || "MCP app";
  db.prepare("INSERT INTO oauth_clients(id, name, redirect_uris, auth_method, secret_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, name, JSON.stringify(uris), method, secret ? sha256(secret) : null, now());
  return { client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}), client_name: name, redirect_uris: uris, token_endpoint_auth_method: method, grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], scope: "computer" };
}
const clientById = (id: string) => db.prepare("SELECT * FROM oauth_clients WHERE id = ?").get(id) as ClientRow | undefined;

function authenticateClient(form: URLSearchParams, authorization: string | null) {
  let id = form.get("client_id") || "", secret = form.get("client_secret") || "";
  if (authorization?.startsWith("Basic ")) {
    const [user, ...rest] = Buffer.from(authorization.slice(6), "base64").toString("utf8").split(":");
    try { id = decodeURIComponent(user); secret = decodeURIComponent(rest.join(":")); } catch { throw new OAuthError("invalid_client", "Malformed client credentials.", 401); }
  }
  const client = clientById(id);
  if (!client || client.auth_method !== "none" && (!client.secret_hash || !sameHash(sha256(secret), client.secret_hash))) throw new OAuthError("invalid_client", "Unknown client or wrong secret.", 401);
  return client;
}

// ---- the person's approval

export type AuthorizationRequest = { client: ClientRow; redirectUri: string; challenge: string; state?: string; computerId?: string };

/** Checks an authorization request. Problems before the redirect address is trusted are thrown, never redirected. */
export function readAuthorization(params: URLSearchParams): AuthorizationRequest {
  const client = clientById(params.get("client_id") || "");
  if (!client) throw new ComputerError("연결을 요청한 앱을 알 수 없습니다. 앱에서 커넥터를 지우고 다시 추가해 주세요.", 400);
  const registered = JSON.parse(client.redirect_uris) as string[];
  const redirectUri = params.get("redirect_uri") || (registered.length === 1 ? registered[0] : "");
  if (!redirectAllowed(redirectUri) || !registered.some(uri => redirectMatches(uri, redirectUri))) throw new ComputerError("앱이 등록하지 않은 주소로 돌아가려고 해서 연결을 멈췄습니다.", 400);
  const challenge = params.get("code_challenge") || "";
  if (params.get("response_type") !== "code" || params.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new ComputerError("이 앱의 로그인 방식은 지원하지 않습니다.", 400);
  let computerId: string | undefined;
  const resource = params.get("resource");
  if (resource) { try { computerId = RESOURCE_PATH.exec(new URL(resource).pathname)?.[1]; } catch { /* reported below */ } if (!computerId) throw new ComputerError("컴퓨터 주소가 올바르지 않습니다. 설정 > 컴퓨터에서 주소를 다시 복사해 주세요.", 400); }
  return { client, redirectUri, challenge, state: params.get("state") || undefined, computerId };
}

/** The computer a request is for: the one its address names, or the account's only shared one. */
export function requestedComputer(userId: string, request: AuthorizationRequest) {
  const rows = db.prepare("SELECT * FROM computers WHERE user_id = ?").all(userId) as ComputerRow[];
  const row = request.computerId ? rows.find(item => item.id === request.computerId) : rows.filter(item => item.shared === 1)[0];
  if (!row) throw new ComputerError("이 컴퓨터는 지금 로그인한 계정의 것이 아닙니다. 컴퓨터를 연결한 계정으로 로그인해 주세요.", 403);
  if (row.shared !== 1) throw new ComputerError("이 컴퓨터는 다른 앱에서 쓰도록 허용되어 있지 않습니다. 설정 > 컴퓨터에서 'Claude·ChatGPT에서 사용'을 켜 주세요.", 403);
  return row;
}

export function redirectBack(request: AuthorizationRequest, origin: string, answer: Record<string, string>) {
  const url = new URL(request.redirectUri);
  for (const [key, value] of Object.entries({ ...answer, ...(request.state !== undefined ? { state: request.state } : {}), iss: origin })) url.searchParams.set(key, value);
  return url.toString();
}

export function approveAuthorization(userId: string, request: AuthorizationRequest, origin: string) {
  const computer = requestedComputer(userId, request), code = randomBytes(32).toString("base64url");
  db.prepare("DELETE FROM oauth_codes WHERE expires_at <= ?").run(now());
  db.prepare("INSERT INTO oauth_codes(code_hash, client_id, user_id, computer_id, redirect_uri, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(sha256(code), request.client.id, userId, computer.id, request.redirectUri, request.challenge, later(CODE_SECONDS));
  return redirectBack(request, origin, { code });
}

// ---- tokens

type GrantRow = { id: string; user_id: string; computer_id: string; client_id: string; app_name: string; refresh_hash: string; previous_refresh_hash: string | null; rotated_at: string | null; refresh_expires_at: string; created_at: string; last_used_at: string | null };

function accessToken(grantId: string) {
  const token = `nna_${randomBytes(32).toString("base64url")}`;
  db.prepare("DELETE FROM computer_grant_tokens WHERE expires_at <= ?").run(now());
  db.prepare("INSERT INTO computer_grant_tokens(token_hash, grant_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), grantId, later(ACCESS_SECONDS));
  return token;
}
const tokenAnswer = (access: string, refresh: string) => ({ access_token: access, token_type: "Bearer", expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: "computer" });
/**
 * The refresh token each grant got last, for the moment in which its previous one may be used again: two workers of one
 * app that renew together then both hold the token that counts. In memory only; what is stored are hashes.
 */
declare global { var neuralRecentRefreshes: Map<string, { refresh: string; until: number }> | undefined; }
const recentRefreshes = (): Map<string, { refresh: string; until: number }> => {
  const store: Map<string, { refresh: string; until: number }> = globalThis.neuralRecentRefreshes ??= new Map();
  for (const [id, item] of store) if (item.until < Date.now()) store.delete(id);
  return store;
};
const newRefresh = () => `nnr_${randomBytes(32).toString("base64url")}`;

export function exchangeToken(form: URLSearchParams, authorization: string | null) {
  const client = authenticateClient(form, authorization);
  const result = db.transaction(() => {
    if (form.get("grant_type") === "authorization_code") {
      const hash = sha256(form.get("code") || "");
      const code = db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").get(hash) as { client_id: string; user_id: string; computer_id: string; redirect_uri: string; code_challenge: string; expires_at: string } | undefined;
      db.prepare("DELETE FROM oauth_codes WHERE code_hash = ?").run(hash); // whatever happens, a code is tried once
      const challenge = createHash("sha256").update(form.get("code_verifier") || "").digest("base64url");
      if (!code || code.client_id !== client.id || code.expires_at <= now() || !sameHash(challenge, code.code_challenge) || form.get("redirect_uri") && form.get("redirect_uri") !== code.redirect_uri) return undefined;
      const id = randomUUID(), refresh = newRefresh();
      // Connecting the same app again replaces its earlier access.
      db.prepare("DELETE FROM computer_grants WHERE user_id = ? AND computer_id = ? AND client_id = ?").run(code.user_id, code.computer_id, client.id);
      db.prepare("INSERT INTO computer_grants(id, user_id, computer_id, client_id, app_name, refresh_hash, refresh_expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, code.user_id, code.computer_id, client.id, client.name, sha256(refresh), later(REFRESH_DAYS * 86_400), now());
      db.prepare("UPDATE oauth_clients SET last_used_at = ? WHERE id = ?").run(now(), client.id);
      return tokenAnswer(accessToken(id), refresh);
    }
    if (form.get("grant_type") === "refresh_token") {
      const hash = sha256(form.get("refresh_token") || "");
      const grant = db.prepare("SELECT * FROM computer_grants WHERE client_id = ? AND (refresh_hash = ? OR previous_refresh_hash = ?)").get(client.id, hash, hash) as GrantRow | undefined;
      if (!grant || grant.refresh_expires_at <= now()) return undefined;
      // Temporary, so that the app keeps its token and goes on once the person may sign in again.
      if (accountPaused(grant.user_id)) throw new OAuthError("temporarily_unavailable", "This account cannot be used at the moment.", 503);
      if (grant.refresh_hash !== hash && Date.now() - Date.parse(grant.rotated_at || "") > REFRESH_GRACE_MS) { db.prepare("DELETE FROM computer_grants WHERE id = ?").run(grant.id); return undefined; }
      const repeated = grant.refresh_hash !== hash, known = repeated ? recentRefreshes().get(grant.id)?.refresh : undefined;
      if (known && sha256(known) === grant.refresh_hash) return tokenAnswer(accessToken(grant.id), known);
      const refresh = newRefresh();
      // A repeat does not extend the moment it is allowed in, or an old token could be used forever.
      db.prepare("UPDATE computer_grants SET previous_refresh_hash = ?, refresh_hash = ?, rotated_at = ?, refresh_expires_at = ? WHERE id = ?").run(hash, sha256(refresh), repeated ? grant.rotated_at : now(), later(REFRESH_DAYS * 86_400), grant.id);
      recentRefreshes().set(grant.id, { refresh, until: Date.now() + REFRESH_GRACE_MS });
      return tokenAnswer(accessToken(grant.id), refresh);
    }
    throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  })();
  if (!result) throw new OAuthError("invalid_grant", "The code or token is not valid any more.");
  return result;
}

export function revokeToken(form: URLSearchParams, authorization: string | null) {
  const client = authenticateClient(form, authorization), hash = sha256(form.get("token") || "");
  db.prepare("DELETE FROM computer_grants WHERE client_id = ? AND (refresh_hash = ? OR id IN (SELECT grant_id FROM computer_grant_tokens WHERE token_hash = ?))").run(client.id, hash, hash);
}

/** Where the browser goes after the approval, as the person can check it: a website's host, or the program a scheme opens. */
export function returnsTo(redirectUri: string) {
  const url = new URL(redirectUri);
  return /^https?:$/.test(url.protocol) ? { returnsTo: url.host, returnsToApp: false } : { returnsTo: url.protocol.slice(0, -1), returnsToApp: true };
}

/** The approval behind an access token, for exactly this computer. */
export function grantFor(authorization: string | null, computerId: string) {
  const token = /^Bearer (\S+)$/i.exec(authorization || "")?.[1];
  if (!token) return undefined;
  const grant = db.prepare("SELECT g.*, c.shared FROM computer_grant_tokens t JOIN computer_grants g ON g.id = t.grant_id JOIN computers c ON c.id = g.computer_id AND c.user_id = g.user_id WHERE t.token_hash = ? AND t.expires_at > ? AND g.computer_id = ?").get(sha256(token), now(), computerId) as (GrantRow & { shared: number }) | undefined;
  return grant && !accountPaused(grant.user_id) ? grant : undefined;
}

// ---- what the owner sees

export const listComputerApps = (userId: string, computerId: string) => (db.prepare("SELECT * FROM computer_grants WHERE user_id = ? AND computer_id = ? ORDER BY created_at").all(userId, computerId) as GrantRow[]).map(row => ({ id: row.id, name: row.app_name, createdAt: row.created_at, lastUsedAt: row.last_used_at || undefined }));
/** The last requests of other apps, from the same log the computer's dashboard shows (lib/computer-calls.ts). */
export const listComputerCalls = (computerId: string) => (db.prepare("SELECT l.source, l.tool, l.created_at FROM computer_calls l JOIN computers c ON c.connection_id = l.connection_id WHERE c.id = ? AND l.source <> '' ORDER BY l.id DESC LIMIT 20").all(computerId) as Array<{ source: string; tool: string; created_at: string }>).map(row => ({ app: row.source, tool: row.tool, at: row.created_at }));
export function revokeComputerApp(userId: string, computerId: string, grantId: string) {
  if (!db.prepare("DELETE FROM computer_grants WHERE id = ? AND computer_id = ? AND user_id = ?").run(grantId, computerId, userId).changes) throw new ComputerError("연결된 앱을 찾을 수 없습니다.", 404);
}
/** When an app last used its access. The request itself is in lib/computer-calls.ts; neither may fail the call. */
export function noteAppUse(grantId: string) {
  try { db.prepare("UPDATE computer_grants SET last_used_at = ? WHERE id = ?").run(now(), grantId); }
  catch (error) { console.error("The use of a connected app could not be recorded", error); }
}
