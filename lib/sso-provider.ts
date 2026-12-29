import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createRemoteJWKSet, customFetch as keyFetch, jwtVerify } from "jose";
import * as oidc from "openid-client";
import { dataDir, db } from "./database.ts";

/**
 * The OpenID Connect side of single sign-on: which SSO server this workspace is connected to, and the exchanges with
 * it. Who a person is here (accounts, sessions) is lib/sso.ts. Only the authorization code flow with PKCE is used.
 */
export type SsoNewcomers = "blocked" | "request" | "open";
export type SsoSettings = {
  enabled: boolean; issuer: string; clientId: string;
  /** Encrypted with data/sso.key, so that a copy of the database alone does not open it. */
  clientSecret: string;
  /** Where the server itself reaches the SSO when the public address does not work from here. The issuer stays the public one. */
  internalUrl: string;
  /** Addresses of this NeuralNetUI that the SSO server knows; sign-in elsewhere moves to the first. */
  origins: string[];
  newcomers: SsoNewcomers;
  /** People in this group of this tenancy become administrators. A group name alone proves nothing: every tenancy can have one. */
  adminGroup: string; adminTenantId: string; adminTenantName: string;
  /** "testing": only the person who registered the app can sign in, until the SSO's administrator opens it. */
  status: "active" | "testing";
};
export const NO_SSO: SsoSettings = { enabled: false, issuer: "", clientId: "", clientSecret: "", internalUrl: "", origins: [], newcomers: "blocked", adminGroup: "", adminTenantId: "", adminTenantName: "", status: "active" };
export const CALLBACK_PATH = "/api/auth/sso/callback", LOGOUT_PATH = "/api/auth/sso/logout", CONNECTED_PATH = "/api/auth/sso/connected";

/** A problem the person is told about; the code picks the text (lib/sso-messages.ts). */
export class SsoError extends Error {
  readonly code: string; readonly status = 400;
  constructor(code: string, detail?: string) { super(detail || code); this.name = "SsoError"; this.code = code; }
}

// ---- sealed values

function key() {
  const file = path.join(/* turbopackIgnore: true */ dataDir, "sso.key");
  try { const value = readFileSync(/* turbopackIgnore: true */ file); if (value.length === 32) return value; throw new Error("data/sso.key is damaged."); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const made = randomBytes(32);
  try { writeFileSync(/* turbopackIgnore: true */ file, made, { mode: 0o600, flag: "wx" }); return made; } catch { return readFileSync(/* turbopackIgnore: true */ file); }
}
/** Encrypts a value for one purpose: a value sealed for another purpose does not open. */
export function seal(value: unknown, purpose: string) {
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key(), iv).setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}
export function unseal<T>(text: string | undefined | null, purpose: string): T | undefined {
  if (!text) return undefined;
  try {
    const raw = Buffer.from(text, "base64url"), cipher = createDecipheriv("aes-256-gcm", key(), raw.subarray(0, 12)).setAAD(Buffer.from(purpose)).setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString("utf8")) as T;
  } catch { return undefined; }
}

// ---- settings

export function readSso(): SsoSettings {
  const row = db.prepare("SELECT value FROM sso_settings WHERE id = 1").get() as { value: string } | undefined;
  try { return { ...NO_SSO, ...JSON.parse(row?.value || "{}") }; } catch { return NO_SSO; }
}
export function writeSso(patch: Partial<SsoSettings>) {
  const next = { ...readSso(), ...patch };
  db.prepare("INSERT INTO sso_settings(id, value, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(JSON.stringify(next), new Date().toISOString());
  return next;
}
/** Another SSO server than before has other people and groups, so what was trusted there does not carry over. */
export const connectTo = (server: Pick<SsoSettings, "issuer" | "internalUrl" | "origins" | "clientId" | "clientSecret" | "status">) => writeSso({ ...server, enabled: true, ...(readSso().issuer === server.issuer ? {} : { adminGroup: "", adminTenantId: "", adminTenantName: "" }) });
export const isConnected = (settings: SsoSettings) => Boolean(settings.issuer && settings.clientId && settings.clientSecret && settings.origins.length);
const secretOf = (settings: SsoSettings) => unseal<string>(settings.clientSecret, "client-secret");
/** Connected, but the secret does not open (the database came here without its key): it must be connected again. */
export const isBroken = (settings: SsoSettings) => isConnected(settings) && !secretOf(settings);
export function usableSso() { const settings = readSso(); return settings.enabled && isConnected(settings) && !isBroken(settings) ? settings : undefined; }

const local = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
/** An origin as people type it ("auth.example.com/"), or an error. HTTPS, except on this very computer. */
export function webAddress(input: unknown, what: string, { origin = false, anyHttp = false } = {}) {
  const text = String(input || "").trim().replace(/\/+$/, "");
  let url: URL;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new SsoError("address", `${what} 주소를 확인해 주세요.`); }
  if (url.username || url.password || url.search || url.hash || !text || text.length > 300) throw new SsoError("address", `${what} 주소를 확인해 주세요.`);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (anyHttp || local(url)))) throw new SsoError("address", `${what} 주소는 https://로 시작해야 합니다.`);
  return origin ? url.origin : url.href.replace(/\/+$/, "");
}
export function originList(input: unknown) {
  const list = [...new Set((Array.isArray(input) ? input : []).filter(item => String(item || "").trim()).map(item => webAddress(item, "NeuralNetUI", { origin: true })))];
  if (!list.length || list.length > 10) throw new SsoError("address", "NeuralNetUI 주소를 1~10개 입력해 주세요.");
  return list;
}

// ---- requests to the SSO server

/** Sends requests for the issuer to the internal address, when there is one. */
const fetcher = (settings: Pick<SsoSettings, "issuer" | "internalUrl">) => (url: string | URL, options?: object) => {
  const address = String(url), inside = settings.internalUrl && (address === settings.issuer || address.startsWith(`${settings.issuer}/`)) ? settings.internalUrl + address.slice(settings.issuer.length) : address;
  return fetch(inside, { signal: AbortSignal.timeout(15_000), ...options } as RequestInit);
};

type Provider = { config: oidc.Configuration; keys: ReturnType<typeof createRemoteJWKSet>; at: number };
/**
 * Kept in this module, not on globalThis: the build puts openid-client into the server twice (for the routes and for
 * instrumentation.ts, which checks accounts every hour), and one copy refuses a Configuration the other one made.
 */
let cached: { id: string; provider: Promise<Provider> } | undefined;
async function discover(settings: SsoSettings): Promise<Provider> {
  const secret = secretOf(settings);
  if (!secret) throw new SsoError("unavailable", "The client secret cannot be read.");
  const request = fetcher(settings);
  const config = await oidc.discovery(new URL(settings.issuer), settings.clientId, undefined, oidc.ClientSecretBasic(secret), { [oidc.customFetch]: request as oidc.CustomFetch, timeout: 15, ...(settings.issuer.startsWith("http:") || settings.internalUrl.startsWith("http:") ? { execute: [oidc.allowInsecureRequests] } : {}) });
  oidc.enableNonRepudiationChecks(config); // check the ID token's signature too, not only that it came over TLS
  const jwks = config.serverMetadata().jwks_uri;
  if (!jwks) throw new Error("The SSO server publishes no keys.");
  return { config, keys: createRemoteJWKSet(new URL(jwks), { [keyFetch]: request as typeof fetch }), at: Date.now() };
}
async function provider(settings: SsoSettings) {
  const id = createHash("sha256").update(JSON.stringify([settings.issuer, settings.clientId, settings.clientSecret, settings.internalUrl])).digest("hex");
  let known = cached;
  if (known?.id === id) { const ready = await known.provider.catch(() => undefined); if (ready && Date.now() - ready.at < 60 * 60_000) return ready; }
  known = cached = { id, provider: discover(settings) };
  try { return await known.provider; }
  catch (error) { if (cached === known) cached = undefined; if (error instanceof SsoError) throw error; throw new SsoError("unavailable", `Discovery failed: ${reason(error)}`); }
}
export function reason(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const answer = error as { error?: unknown; error_description?: unknown }; // what the SSO server itself said
  return [error.message, answer.error, answer.error_description, error.cause instanceof Error && error.cause.message].filter(item => typeof item === "string" && item).join(": ").slice(0, 600);
}

/** Whether these settings lead to a working SSO server. */
export const checkProvider = async (settings: SsoSettings) => { await provider(settings); };

// ---- signing in

export type Handshake = { state: string; nonce: string; verifier: string; origin: string; startedAt: number };
/** Who came back from the SSO server. (issuer, subject) is the person; everything else can change. */
export type SsoPerson = { issuer: string; subject: string; sid: string; loginId: string; username: string; name: string; tenantId: string; tenantName: string; groups: string[]; signedInAt: number };

function personFrom(claims: oidc.IDToken): SsoPerson {
  const text = (value: unknown) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200) : "";
  const username = text(claims.preferred_username), name = text(claims.name);
  return { issuer: claims.iss, subject: claims.sub, sid: text(claims.sid), username, name: name || username, loginId: text(claims.login_id) || username || text(claims.email) || name || claims.sub, tenantId: text(claims.tenant_id), tenantName: text(claims.tenant_name) || text(claims.tenant_domain), groups: Array.isArray(claims.groups) ? claims.groups.filter(group => typeof group === "string") : [], signedInAt: Number(claims.signed_in_at ?? claims.auth_time ?? 0) || 0 };
}

export async function beginSignIn(settings: SsoSettings, origin: string, again: boolean): Promise<{ url: string; handshake: Handshake }> {
  const { config } = await provider(settings), offered = config.serverMetadata().scopes_supported;
  const handshake = { state: oidc.randomState(), nonce: oidc.randomNonce(), verifier: oidc.randomPKCECodeVerifier(), origin, startedAt: Date.now() };
  const scope = ["openid", "profile", "groups", "offline_access"].filter((item, index) => !index || (offered ? offered.includes(item) : item === "profile")).join(" ");
  const url = oidc.buildAuthorizationUrl(config, { redirect_uri: origin + CALLBACK_PATH, scope, state: handshake.state, nonce: handshake.nonce, code_challenge: await oidc.calculatePKCECodeChallenge(handshake.verifier), code_challenge_method: "S256", ...(again ? { prompt: "login" } : {}) });
  return { url: url.href, handshake };
}

export async function finishSignIn(settings: SsoSettings, handshake: Handshake, search: string): Promise<{ person: SsoPerson; refreshToken: string }> {
  const { config } = await provider(settings);
  try {
    const tokens = await oidc.authorizationCodeGrant(config, new URL(handshake.origin + CALLBACK_PATH + search), { pkceCodeVerifier: handshake.verifier, expectedState: handshake.state, expectedNonce: handshake.nonce, idTokenExpected: true });
    return { person: personFrom(tokens.claims()!), refreshToken: tokens.refresh_token || "" };
  } catch (error) { throw new SsoError((error as { error?: unknown }).error === "access_denied" ? "denied" : "failed", reason(error)); }
}

/** Asks whether a person may still come in. "refused" is the SSO server's own answer; anything else throws. */
export async function renew(settings: SsoSettings, refreshToken: string): Promise<{ person?: SsoPerson; refreshToken: string } | "refused"> {
  const { config } = await provider(settings);
  try { const tokens = await oidc.refreshTokenGrant(config, refreshToken), claims = tokens.claims(); return { person: claims && personFrom(claims), refreshToken: tokens.refresh_token || refreshToken }; }
  catch (error) { if (["invalid_grant", "access_denied"].includes(String((error as { error?: unknown }).error))) return "refused"; throw error; }
}

/** Reads a back-channel logout notice. Anyone can call that address, so only the signature counts. */
export async function readLogoutNotice(settings: SsoSettings, token: string): Promise<{ sid?: string; subject?: string }> {
  const { keys } = await provider(settings);
  const { payload } = await jwtVerify(token, keys, { issuer: settings.issuer, audience: settings.clientId, algorithms: ["RS256", "PS256", "ES256", "EdDSA"], requiredClaims: ["iat", "events"], maxTokenAge: "10m", clockTolerance: 60 });
  const events = payload.events as Record<string, unknown> | undefined;
  if (!events || typeof events !== "object" || !events["http://schemas.openid.net/event/backchannel-logout"] || "nonce" in payload || !(payload.sid || payload.sub)) throw new Error("Not a logout notice.");
  return { sid: typeof payload.sid === "string" ? payload.sid : undefined, subject: payload.sub };
}

// ---- connecting this workspace: an administrator approves at the SSO, and our server collects the credentials

export type ConnectRequest = { issuer: string; internalUrl: string; origins: string[]; origin: string; state: string; verifier: string };
export function beginConnect(input: Omit<ConnectRequest, "state" | "verifier">) {
  const request: ConnectRequest = { ...input, state: randomBytes(32).toString("base64url"), verifier: randomBytes(32).toString("base64url") };
  const url = new URL(`${request.issuer}/connect`);
  url.searchParams.set("name", "NeuralNetUI"); url.searchParams.set("launch_url", `${request.origin}/`);
  for (const origin of request.origins) url.searchParams.append("redirect_uri", origin + CALLBACK_PATH);
  url.searchParams.set("backchannel_logout_uri", request.origins[0] + LOGOUT_PATH);
  url.searchParams.set("return_to", request.origin + CONNECTED_PATH); url.searchParams.set("state", request.state);
  url.searchParams.set("code_challenge", createHash("sha256").update(request.verifier).digest("base64url"));
  return { url: url.href, request };
}
export async function finishConnect(request: ConnectRequest, answer: URLSearchParams): Promise<Pick<SsoSettings, "issuer" | "internalUrl" | "origins" | "clientId" | "clientSecret" | "status">> {
  if (answer.get("state") !== request.state || answer.get("iss") !== request.issuer) throw new SsoError("connect-failed", "The answer does not belong to this request.");
  if (answer.get("error")) throw new SsoError(answer.get("error") === "access_denied" ? "connect-denied" : "connect-failed", answer.get("error")!);
  const response = await fetcher(request)(`${request.issuer}/connect/token`, { method: "POST", redirect: "error", body: new URLSearchParams({ code: answer.get("code") || "", code_verifier: request.verifier }) }).catch(error => { throw new SsoError("connect-failed", reason(error)); });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || body.issuer !== request.issuer || typeof body.client_id !== "string" || typeof body.client_secret !== "string" || !body.client_id || !body.client_secret) throw new SsoError("connect-failed", `The SSO server answered ${response.status} ${String(body.error || "")}`);
  return { issuer: request.issuer, internalUrl: request.internalUrl, origins: request.origins, clientId: body.client_id, clientSecret: seal(body.client_secret, "client-secret"), status: body.status === "testing" ? "testing" : "active" };
}
