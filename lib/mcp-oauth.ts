import { createHash, randomBytes } from "node:crypto";
import { db } from "./database.ts";
import { isGoogleAuthorization } from "./mcp-oauth-presets.ts";

/** A sign-in problem with an HTTP status and a message meant for the person (passed through as is). */
export class McpOAuthError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.name = "McpOAuthError"; this.status = status; }
}

/**
 * OAuth 2.1 sign-in for MCP connections (authorization code with PKCE), in two ways:
 *
 * - auto: what MCP clients do by default. NeuralNetUI finds the server's authorization server from the MCP URL
 *   (protected resource metadata, RFC 9728, from the 401's WWW-Authenticate or the well-known path; then the
 *   authorization server metadata, RFC 8414 / OpenID discovery), registers itself as a client there (dynamic client
 *   registration, RFC 7591) with the redirect URI the person sees, and names the MCP server as the resource
 *   (RFC 8707). Nothing has to be typed in. A new redirect URI (another address) registers again.
 * - client: the person gives a client id (and secret) and the endpoints, for servers without registration (Google).
 *
 * After sign-in the access token is kept in the connection's credential and the refresh token in its OAuth record, and
 * the access token is renewed shortly before it expires. Nothing here is shown to the browser except the sign-in state.
 */
export type McpOAuthConfig = {
  clientId: string; clientSecret?: string; authorizationUrl: string; tokenUrl: string; scopes: string[];
  refreshToken?: string; expiresAt?: number; account?: string;
  /** Discovered and registered by NeuralNetUI rather than typed in. */
  auto?: boolean;
  /** The MCP server as the resource the tokens are for (auto). */
  resource?: string;
  /** The authorization server that issued the client (auto). */
  issuer?: string;
  /** The redirect URI the client was registered with (auto). */
  redirectUri?: string;
  registrationUrl?: string;
  /** How the token endpoint wants the client to authenticate. */
  tokenAuthMethod?: "none" | "client_secret_post" | "client_secret_basic";
};
type Pending = { userId: string; connectionId: string; verifier: string; redirectUri: string; expiresAt: number; browser: string; issuer?: string };
/** A fetch that only reaches what this account may reach (the MCP network rules); set by lib/mcp.ts. */
type NetworkGuard = (userId: string) => typeof fetch;
type OAuthState = { pending: Map<string, Pending>; refreshing: Map<string, Promise<string>>; guard?: NetworkGuard };
declare global { var neuralMcpOAuth: OAuthState | undefined; }
const state: OAuthState = globalThis.neuralMcpOAuth ??= { pending: new Map(), refreshing: new Map() };
export const OAUTH_SIGN_IN_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 90_000, FETCH_MS = 15_000;

export function configureOAuthNetwork(guard: NetworkGuard) { state.guard = guard; }

export function readOAuthConfig(raw: unknown): McpOAuthConfig | undefined {
  if (typeof raw !== "string" || !raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<McpOAuthConfig>;
    // An automatic record exists before discovery and registration have filled it in.
    if (!value.auto && (!value.clientId || !value.authorizationUrl || !value.tokenUrl)) return undefined;
    const method = value.tokenAuthMethod === "none" || value.tokenAuthMethod === "client_secret_post" || value.tokenAuthMethod === "client_secret_basic" ? value.tokenAuthMethod : undefined;
    return { clientId: value.clientId || "", clientSecret: value.clientSecret || undefined, authorizationUrl: value.authorizationUrl || "", tokenUrl: value.tokenUrl || "", scopes: Array.isArray(value.scopes) ? value.scopes.filter(item => typeof item === "string") : [],
      refreshToken: value.refreshToken || undefined, expiresAt: typeof value.expiresAt === "number" ? value.expiresAt : undefined, account: value.account || undefined,
      ...(value.auto ? { auto: true } : {}), ...(value.resource ? { resource: value.resource } : {}), ...(value.issuer ? { issuer: value.issuer } : {}), ...(value.redirectUri ? { redirectUri: value.redirectUri } : {}),
      ...(value.registrationUrl ? { registrationUrl: value.registrationUrl } : {}), ...(method ? { tokenAuthMethod: method } : {}) };
  } catch { return undefined; }
}

/**
 * Writes the record unless it changed since `read`: the answer of a token endpoint can take seconds, and a sign-in or an
 * edit made meanwhile counts more than it. Returns whether it was written.
 */
function store(connectionId: string, read: string | null, config: McpOAuthConfig, credential: string) {
  return db.prepare("UPDATE mcp_connections SET credential=?, oauth=?, updated_at=? WHERE id=? AND oauth IS ?").run(credential, JSON.stringify(config), new Date().toISOString(), connectionId, read).changes > 0;
}

function saveTokens(connectionId: string, read: string | null, config: McpOAuthConfig, tokens: { access_token: string; refresh_token?: string; expires_in?: number }) {
  return store(connectionId, read, { ...config, refreshToken: tokens.refresh_token || config.refreshToken, expiresAt: Date.now() + Math.max(60, Number(tokens.expires_in) || 3600) * 1000 }, tokens.access_token);
}

/** A fetch to an OAuth endpoint: checked against the account's network rules, no redirects, bounded in time. */
async function oauthFetch(userId: string, url: string, init: RequestInit = {}) {
  const send = state.guard?.(userId);
  if (!send) throw new Error("The network rules for MCP sign-in are not set.");
  return send(url, { ...init, signal: AbortSignal.timeout(FETCH_MS), headers: { Accept: "application/json", ...init.headers } });
}

const isLoopback = (host: string) => ["localhost", "127.0.0.1", "[::1]", "::1"].includes(host);
/** Discovered endpoints must be HTTPS (plain HTTP only on this machine, for local servers). */
function endpoint(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new McpOAuthError(`MCP 서버의 OAuth 정보에 ${label}가 없습니다.`, 400);
  let url: URL;
  try { url = new URL(value); } catch { throw new McpOAuthError(`MCP 서버가 알려 준 ${label}가 올바른 주소가 아닙니다.`, 400); }
  if (url.username || url.password || !(url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname)))) throw new McpOAuthError(`MCP 서버가 알려 준 ${label}는 HTTPS여야 합니다.`, 400);
  return value;
}

/** `resource_metadata` and `scope` from a 401's WWW-Authenticate: Bearer challenge. */
export function parseBearerChallenge(header: string | null) {
  if (!header) return {};
  const values: Record<string, string> = {};
  for (const match of header.matchAll(/([a-zA-Z_]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) values[match[1].toLowerCase()] = (match[2] ?? match[3] ?? "").replace(/\\(.)/g, "$1");
  return { resourceMetadata: values.resource_metadata, scope: values.scope };
}

async function readJson(userId: string, url: string): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await oauthFetch(userId, url);
    if (!response.ok) return undefined;
    const value = await response.json();
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch (error) { if (error instanceof McpOAuthError || (error as { status?: number })?.status === 403) throw error; return undefined; }
}

/** Well-known locations for a URL with a path: the path goes after the well-known name (RFC 8414 §3.1, RFC 9728 §3.1). */
function wellKnown(base: URL, name: string) {
  const path = base.pathname.replace(/\/+$/, "");
  return [...(path ? [`${base.origin}/.well-known/${name}${path}`] : []), `${base.origin}/.well-known/${name}`];
}

/** Whether tokens for `resource` may be asked for on behalf of this MCP server: the same origin, and a path that leads to it (RFC 9728 §3.3). */
export function resourceMatches(resource: string, mcpUrl: string): boolean {
  let named: URL;
  try { named = new URL(resource); } catch { return false; }
  const target = new URL(mcpUrl), slash = (path: string) => path.endsWith("/") ? path : `${path}/`;
  return named.origin === target.origin && slash(target.pathname).startsWith(slash(named.pathname));
}
/** Two spellings of one issuer differ at most by a slash at the end. */
const sameIssuer = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

export type DiscoveredOAuth = { resource: string; issuer: string; authorizationUrl: string; tokenUrl: string; registrationUrl?: string; scopes: string[]; tokenAuthMethods: string[] };

/** Finds the authorization server of an MCP server and its endpoints. */
export async function discoverOAuth(userId: string, mcpUrl: string): Promise<DiscoveredOAuth> {
  const target = new URL(mcpUrl);
  // The server's own answer without a token names its metadata; servers that do not still publish it at the well-known path.
  let challenge: ReturnType<typeof parseBearerChallenge> = {};
  try {
    const probe = await oauthFetch(userId, mcpUrl, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "NeuralNetUI", version: "3.0.0" } } }) });
    if (probe.status === 401) challenge = parseBearerChallenge(probe.headers.get("www-authenticate"));
    await probe.body?.cancel().catch(() => undefined);
  } catch (error) { if (error instanceof McpOAuthError || (error as { status?: number })?.status === 403) throw error; }
  let resourceMeta: Record<string, unknown> | undefined;
  for (const url of [...(challenge.resourceMetadata ? [challenge.resourceMetadata] : []), ...wellKnown(target, "oauth-protected-resource")]) {
    resourceMeta = await readJson(userId, url);
    if (resourceMeta && Array.isArray(resourceMeta.authorization_servers) && resourceMeta.authorization_servers.length) break;
    resourceMeta = undefined;
  }
  // A server that names another service as its resource would get a token for that service.
  if (resourceMeta && typeof resourceMeta.resource === "string" && resourceMeta.resource && !resourceMatches(resourceMeta.resource, mcpUrl)) throw new McpOAuthError(`이 MCP 서버는 다른 서비스(${resourceMeta.resource.slice(0, 200)})의 로그인을 요구합니다. 그 서비스의 토큰이 이 서버로 전달될 수 있어 로그인을 중단했습니다. MCP 주소를 확인해 주세요.`, 400);
  // Older servers (2025-03-26) act as their own authorization server at the MCP server's origin.
  const issuer = resourceMeta ? endpoint((resourceMeta.authorization_servers as unknown[])[0], "인증 서버 주소") : target.origin;
  const issuerUrl = new URL(issuer);
  let serverMeta: Record<string, unknown> | undefined;
  for (const url of [...wellKnown(issuerUrl, "oauth-authorization-server"), ...wellKnown(issuerUrl, "openid-configuration"), ...(issuerUrl.pathname.replace(/\/+$/, "") ? [`${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`] : [])]) {
    serverMeta = await readJson(userId, url);
    if (serverMeta?.authorization_endpoint && serverMeta.token_endpoint) break;
    serverMeta = undefined;
  }
  if (!serverMeta && !resourceMeta) serverMeta = { authorization_endpoint: `${target.origin}/authorize`, token_endpoint: `${target.origin}/token`, registration_endpoint: `${target.origin}/register` };
  if (!serverMeta) throw new McpOAuthError("MCP 서버의 인증 서버 정보를 찾지 못했습니다. 고급에서 클라이언트 ID와 주소를 직접 입력해 주세요.", 400);
  if (typeof serverMeta.issuer === "string" && !sameIssuer(serverMeta.issuer, issuer)) throw new McpOAuthError(`인증 서버가 알려 준 이름(${serverMeta.issuer.slice(0, 200)})이 주소(${issuer.slice(0, 200)})와 달라 로그인을 중단했습니다.`, 400);
  const scopes = challenge.scope ? challenge.scope.split(/\s+/).filter(Boolean) : Array.isArray(resourceMeta?.scopes_supported) ? (resourceMeta!.scopes_supported as unknown[]).filter((item): item is string => typeof item === "string") : [];
  return {
    resource: typeof resourceMeta?.resource === "string" && resourceMeta.resource ? resourceMeta.resource : `${target.origin}${target.pathname}`,
    issuer, authorizationUrl: endpoint(serverMeta.authorization_endpoint, "인증 주소"), tokenUrl: endpoint(serverMeta.token_endpoint, "토큰 주소"),
    ...(serverMeta.registration_endpoint ? { registrationUrl: endpoint(serverMeta.registration_endpoint, "클라이언트 등록 주소") } : {}),
    scopes: scopes.slice(0, 50),
    tokenAuthMethods: Array.isArray(serverMeta.token_endpoint_auth_methods_supported) ? (serverMeta.token_endpoint_auth_methods_supported as unknown[]).filter((item): item is string => typeof item === "string") : [],
  };
}

/** Registers NeuralNetUI as a client of the authorization server (RFC 7591): a public client with PKCE when allowed. */
async function registerClient(userId: string, found: DiscoveredOAuth, redirectUri: string) {
  if (!found.registrationUrl) throw new McpOAuthError("이 MCP 서버는 자동 클라이언트 등록을 지원하지 않습니다. 고급에서 클라이언트 ID와 주소를 직접 입력해 주세요.", 400);
  const methods = found.tokenAuthMethods;
  const method = !methods.length || methods.includes("none") ? "none" : methods.includes("client_secret_post") ? "client_secret_post" : "client_secret_basic";
  const response = await oauthFetch(userId, found.registrationUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
    client_name: "NeuralNetUI", redirect_uris: [redirectUri], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: method,
    ...(found.scopes.length ? { scope: found.scopes.join(" ") } : {}),
  }) });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || typeof payload.client_id !== "string" || !payload.client_id) {
    const reason = [payload.error, payload.error_description].filter(item => typeof item === "string").join(": ") || `HTTP ${response.status}`;
    const hint = /redirect/i.test(reason) && redirectUri.startsWith("http://") ? " 이 서버는 HTTPS 주소(또는 localhost)로 연 NeuralNetUI에서만 로그인할 수 있습니다." : "";
    throw new McpOAuthError(`MCP 서버에 클라이언트를 등록하지 못했습니다 (${reason}).${hint}`, 400);
  }
  const returned = payload.token_endpoint_auth_method;
  return { clientId: payload.client_id, clientSecret: typeof payload.client_secret === "string" ? payload.client_secret : undefined,
    tokenAuthMethod: (returned === "none" || returned === "client_secret_post" || returned === "client_secret_basic" ? returned : method) as McpOAuthConfig["tokenAuthMethod"] };
}

async function tokenRequest(userId: string, config: McpOAuthConfig, params: Record<string, string>) {
  const basic = config.tokenAuthMethod === "client_secret_basic" && config.clientSecret;
  const body = new URLSearchParams({ ...(basic ? {} : { client_id: config.clientId }), ...(!basic && config.clientSecret && config.tokenAuthMethod !== "none" ? { client_secret: config.clientSecret } : {}), ...(config.resource ? { resource: config.resource } : {}), ...params });
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded", ...(basic ? { Authorization: `Basic ${Buffer.from(`${encodeURIComponent(config.clientId)}:${encodeURIComponent(config.clientSecret!)}`).toString("base64")}` } : {}) };
  const response = await oauthFetch(userId, config.tokenUrl, { method: "POST", headers, body });
  const payload = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || typeof payload.access_token !== "string") {
    const reason = [payload.error, payload.error_description].filter(item => typeof item === "string").join(": ") || `HTTP ${response.status}`;
    throw Object.assign(new McpOAuthError(`OAuth 토큰을 받지 못했습니다 (${reason}).`, 400), { oauthError: typeof payload.error === "string" ? payload.error : undefined });
  }
  return payload as { access_token: string; refresh_token?: string; expires_in?: number };
}

function connectionRow(connectionId: string, userId?: string) {
  return (userId ? db.prepare("SELECT user_id, url, credential, oauth FROM mcp_connections WHERE id=? AND user_id=?").get(connectionId, userId) : db.prepare("SELECT user_id, url, credential, oauth FROM mcp_connections WHERE id=?").get(connectionId)) as { user_id: string; url: string; credential: string; oauth: string | null } | undefined;
}

/**
 * Starts a sign-in: the authorization URL to open, with a one-time state bound to this account and connection, and to the
 * browser that asked for it (`browser` is the secret in its cookie): the address could be sent to somebody else, whose
 * account would then end up in this connection. An automatic connection discovers its server and registers first (again
 * when the redirect URI or the server changed).
 */
export async function startOAuth(userId: string, connectionId: string, redirectUri: string, browser: string) {
  const row = connectionRow(connectionId, userId);
  if (!row) throw new McpOAuthError("MCP 연결을 찾을 수 없습니다.", 404);
  let config = readOAuthConfig(row.oauth);
  if (!config) throw new McpOAuthError("OAuth 클라이언트 ID와 인증·토큰 주소를 먼저 저장해 주세요.", 400);
  if (config.auto && (!config.clientId || config.redirectUri !== redirectUri || !config.authorizationUrl || !config.tokenUrl || config.resource && !resourceMatches(config.resource, row.url))) {
    const found = await discoverOAuth(userId, row.url);
    const client = await registerClient(userId, found, redirectUri);
    // A new client starts signed out: the old refresh token belongs to the old client.
    config = { auto: true, clientId: client.clientId, clientSecret: client.clientSecret, tokenAuthMethod: client.tokenAuthMethod, authorizationUrl: found.authorizationUrl, tokenUrl: found.tokenUrl, registrationUrl: found.registrationUrl, scopes: found.scopes, resource: found.resource, issuer: found.issuer, redirectUri };
    if (!store(connectionId, row.oauth, config, "")) throw new McpOAuthError("로그인을 준비하는 동안 연결 설정이 바뀌었습니다. 다시 시도해 주세요.", 409);
    console.info(`MCP OAuth: registered connection ${connectionId} with ${found.issuer} as ${client.clientId}`);
  }
  for (const [key, item] of state.pending) if (item.expiresAt < Date.now()) state.pending.delete(key);
  const verifier = randomBytes(48).toString("base64url"), id = randomBytes(24).toString("base64url");
  state.pending.set(id, { userId, connectionId, verifier, redirectUri, expiresAt: Date.now() + OAUTH_SIGN_IN_MS, browser, ...(config.issuer ? { issuer: config.issuer } : {}) });
  const url = new URL(config.authorizationUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  if (config.scopes.length) url.searchParams.set("scope", config.scopes.join(" "));
  url.searchParams.set("state", id);
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  if (config.resource) url.searchParams.set("resource", config.resource);
  if (isGoogleAuthorization(config.authorizationUrl)) { url.searchParams.set("access_type", "offline"); url.searchParams.set("prompt", "consent"); url.searchParams.set("include_granted_scopes", "true"); }
  return url.toString();
}

/**
 * Finishes a sign-in from the provider's redirect: exchanges the code and stores the tokens. `issuer` is the redirect's
 * `iss`, with which an authorization server says that the code is its own (RFC 9207).
 */
export async function finishOAuth(stateId: string, code: string, { browser, issuer }: { browser: string | null; issuer?: string | null }) {
  const pending = state.pending.get(stateId);
  // Somebody else's browser changes nothing: the one that started can still finish.
  if (pending && (!browser || pending.browser !== browser)) throw new McpOAuthError("로그인을 시작한 브라우저가 아닙니다. 이 브라우저에서 NeuralNetUI를 열고 MCP 설정에서 로그인을 다시 시작해 주세요. 앱에서 시작한 로그인은 여기서 끝낼 수 없습니다.", 400);
  state.pending.delete(stateId);
  if (!pending || pending.expiresAt < Date.now()) throw new McpOAuthError("로그인 요청이 만료되었습니다. 다시 시도해 주세요.", 400);
  if (issuer && pending.issuer && !sameIssuer(issuer, pending.issuer)) throw new McpOAuthError("로그인 응답이 다른 인증 서버에서 왔습니다. 다시 시도해 주세요.", 400);
  const userId = pending.userId;
  const row = connectionRow(pending.connectionId, userId);
  const config = row ? readOAuthConfig(row.oauth) : undefined;
  if (!config || !config.clientId) throw new McpOAuthError("MCP 연결의 OAuth 설정을 찾을 수 없습니다.", 404);
  const tokens = await tokenRequest(userId, config, { grant_type: "authorization_code", code, redirect_uri: pending.redirectUri, code_verifier: pending.verifier });
  if (!tokens.refresh_token && !config.refreshToken) console.warn(`MCP connection ${pending.connectionId}: the provider returned no refresh token; it will need signing in again when the access token expires.`);
  // A renewal of the old sign-in may have been stored meanwhile; only another server or client makes these tokens useless.
  const now = connectionRow(pending.connectionId, userId), current = readOAuthConfig(now?.oauth);
  if (!now || !current || current.clientId !== config.clientId || current.tokenUrl !== config.tokenUrl || !saveTokens(pending.connectionId, now.oauth, config, tokens)) throw new McpOAuthError("로그인하는 동안 연결 설정이 바뀌었습니다. 다시 로그인해 주세요.", 409);
  return pending.connectionId;
}

/** The token of a sign-in that was finished while an old one was being renewed. */
function changedMeanwhile(connectionId: string, read?: string | null): string | undefined {
  const row = connectionRow(connectionId);
  return row && row.oauth !== read ? row.credential || undefined : undefined;
}

/** The access token to send: renewed with the refresh token shortly before it expires (one renewal at a time). */
export async function oauthAccessToken(connectionId: string): Promise<string | undefined> {
  const row = connectionRow(connectionId);
  if (!row) return undefined;
  const config = readOAuthConfig(row.oauth);
  // A connection without an OAuth client keeps working with a pasted token, as before.
  if (!config) return row.credential || undefined;
  if (!row.credential && !config.refreshToken) throw new McpOAuthError("이 MCP 연결은 아직 로그인되지 않았습니다. MCP 설정에서 로그인해 주세요.", 401);
  if (row.credential && (!config.expiresAt || config.expiresAt - REFRESH_MARGIN_MS > Date.now())) return row.credential;
  if (!config.refreshToken) throw new McpOAuthError("로그인이 만료되었습니다. MCP 설정에서 다시 로그인해 주세요.", 401);
  const running = state.refreshing.get(connectionId);
  if (running) return running;
  const refresh = tokenRequest(row.user_id, config, { grant_type: "refresh_token", refresh_token: config.refreshToken })
    .then(tokens => saveTokens(connectionId, row.oauth, config, tokens) ? tokens.access_token : changedMeanwhile(connectionId) ?? tokens.access_token)
    .catch(error => {
      // A refused refresh token (or a client the server no longer knows) cannot be used again: sign in afresh.
      const code = (error as { oauthError?: string }).oauthError, newer = changedMeanwhile(connectionId, row.oauth);
      if (newer) return newer;
      if (code === "invalid_grant" || code === "invalid_client") store(connectionId, row.oauth, { ...config, refreshToken: undefined, expiresAt: undefined, ...(code === "invalid_client" && config.auto ? { clientId: "", clientSecret: undefined } : {}) }, "");
      throw new McpOAuthError(`로그인을 갱신하지 못했습니다. MCP 설정에서 다시 로그인해 주세요. (${error instanceof Error ? error.message : String(error)})`, 401);
    })
    .finally(() => state.refreshing.delete(connectionId));
  state.refreshing.set(connectionId, refresh);
  return refresh;
}
