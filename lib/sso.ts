import { createHash, randomUUID } from "node:crypto";
import { hasPassword, NO_PASSWORD } from "./account-state";
import { cookieValue, createSession, insertUser, sessionIdOf, sessionUser } from "./auth";
import { readConfig } from "./config";
import { db } from "./database";
import { clientAddress } from "./login-limit";
import { MAX_WAITING, quotas } from "./signup";
import { applyRole, endSsoSessions, identityFor, identityOf, linkIdentity, refreshIdentity, type Identity } from "./sso-identity";
import { beginSignIn, finishSignIn, readLogoutNotice, readSso, reason, renew, seal, SsoError, unseal, usableSso, type Handshake, type SsoPerson, type SsoSettings } from "./sso-provider";

/**
 * Signing in through the SSO server, and connecting an account to a person there.
 *
 * A flow lives in an encrypted cookie on the browser that started it. The mobile app cannot follow a sign-in on another
 * site: it opens the system browser instead, where the person signs in and confirms a short code, and the app then
 * collects the result with a secret only it has ("app" below is that secret's hash).
 */
export type SsoKind = "login" | "link" | "confirm";
type Flow = Handshake & { kind: SsoKind; back: string; sessionId: string; userId: string; purpose: string; app: string; expires: number };
const FLOW_COOKIE = "nnui_sso_flow", APPROVE_COOKIE = "nnui_sso_approve", PROOF_COOKIE = "nnui_sso_proof";
const COLLECT_AGAIN_MS = 60_000, FLOW_SECONDS = 15 * 60, PROOF_SECONDS = 10 * 60, UNCHECKED_SESSION_SECONDS = 12 * 3600;

const cookie = (name: string, value: string, seconds: number, path: string, origin: string, sameSite: "Lax" | "Strict") => `${name}=${value}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${seconds}${origin.startsWith("https:") ? "; Secure" : ""}`;
export const flowCookie = (value: object | undefined, origin: string) => cookie(FLOW_COOKIE, value ? seal({ ...value, expires: Date.now() + FLOW_SECONDS * 1000 }, "flow") : "", value ? FLOW_SECONDS : 0, "/api/auth/sso", origin, "Lax");
export function flowFrom<T>(request: Request) { const flow = unseal<T & { expires: number }>(cookieValue(request, FLOW_COOKIE), "flow"); return flow && flow.expires > Date.now() ? flow : undefined; }

export function redirect(location: string, cookies: string[] = []) {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  for (const item of cookies) headers.append("Set-Cookie", item);
  return new Response(null, { status: 303, headers });
}
/** A place inside this app to return to; anything else becomes the start page. */
export function safePath(value: unknown) {
  try { const text = String(value || "/"), url = new URL(text, "https://inside.invalid"); return text.startsWith("/") && text.length <= 1500 && url.origin === "https://inside.invalid" ? url.pathname + url.search + url.hash : "/"; } catch { return "/"; }
}
/** The result travels behind the #, where no server or proxy on the way logs it. */
export const withResult = (origin: string, code: string) => `${origin}/#sso=${code}`;
export function required() { const settings = usableSso(); if (!settings) throw new SsoError("off"); return settings; }

/** Starts a sign-in at the SSO server. `purpose` names what a confirmation may be used for. */
export async function startSso(settings: SsoSettings, origin: string, input: { kind: SsoKind; back?: unknown; sessionId?: string; purpose?: string; app?: string }) {
  const { url, handshake } = await beginSignIn(settings, origin, input.kind === "confirm");
  const flow: Omit<Flow, "expires"> = { ...handshake, kind: input.kind, back: safePath(input.back), sessionId: input.sessionId || "", userId: input.sessionId && sessionUser(input.sessionId)?.id || "", purpose: input.purpose || "", app: input.app || "" };
  return { url, cookies: [flowCookie(flow, origin)] };
}

/** The SSO server sent the browser back. */
export async function handleCallback(request: Request): Promise<Response> {
  const flow = flowFrom<Flow>(request);
  if (!flow?.verifier) { const origin = readSso().origins[0]; return redirect(origin ? withResult(origin, "expired") : "/#sso=expired"); }
  const clear = flowCookie(undefined, flow.origin);
  try {
    const { person, refreshToken } = await finishSignIn(required(), flow, new URL(request.url).search);
    // The request asked for a new sign-in, but the browser carries it and could drop that; the time cannot be forged.
    if (flow.kind === "confirm" && person.signedInAt * 1000 < flow.startedAt - 60_000) throw new SsoError("stale");
    if (flow.app) {
      const handoff = handoffs().get(flow.app);
      if (!handoff) throw new SsoError("expired");
      Object.assign(handoff, { person, refreshToken });
      return redirect(`${flow.origin}/sso/approve`, [clear, cookie(APPROVE_COOKIE, seal({ app: flow.app }, "approve"), FLOW_SECONDS, "/api/auth/sso", flow.origin, "Strict")]);
    }
    const done = await complete(request, flow, person, refreshToken, flow.origin);
    return redirect(done.code ? withResult(flow.origin, done.code) : flow.origin + flow.back, [clear, ...done.cookies]);
  } catch (error) {
    const code = failure(error, flow.kind);
    if (flow.app) { const handoff = handoffs().get(flow.app); if (handoff) handoff.failed = code; return redirect(`${flow.origin}/sso/approve#${code}`, [clear]); }
    // The page where a computer is handed to an app shows the problem itself; everywhere else the start page does.
    return redirect(flow.purpose.startsWith("app:") ? `${flow.origin}${flow.back.split("#")[0]}#sso=${code}` : withResult(flow.origin, code), [clear]);
  }
}
export function failure(error: unknown, what: string) {
  const code = error instanceof SsoError ? error.code : "failed";
  if (["failed", "unavailable", "connect-failed"].includes(code)) console.error(`SSO ${what} failed:`, reason(error));
  return code;
}

/** Does what the person came for, for the browser or app that makes this request. */
async function complete(request: Request, flow: Pick<Flow, "kind" | "sessionId" | "userId" | "purpose">, person: SsoPerson, refreshToken: string, origin: string): Promise<{ code: string; cookies: string[] }> {
  const settings = required(), user = flow.sessionId ? sessionUser(flow.sessionId) : null;
  const signIn = (userId: string) => {
    refreshIdentity(userId, person, refreshToken, true); applyRole(userId, person, settings);
    // Without a refresh token nobody tells us later that the person was shut out, so that session stays short.
    return createSession(userId, request, { sso: person, ...(refreshToken ? {} : { seconds: UNCHECKED_SESSION_SECONDS }) });
  };
  if (flow.kind === "link") {
    if (!user) throw new SsoError("expired");
    linkIdentity(user.id, person); refreshIdentity(user.id, person, refreshToken, false); applyRole(user.id, person, settings);
    return { code: "linked", cookies: [] };
  }
  const known = identityFor(person.issuer, person.subject);
  if (flow.kind === "confirm") {
    if (!known) throw new SsoError("unlinked");
    if (flow.userId && known.user_id !== flow.userId) throw new SsoError("other-account");
    const proof = cookie(PROOF_COOKIE, seal({ userId: known.user_id, purpose: flow.purpose, expires: Date.now() + PROOF_SECONDS * 1000 }, "proof"), PROOF_SECONDS, "/api", origin, "Strict");
    // Signing in again there ends the SSO session before it, and with that notice the session they had here. So they
    // get a new one in any case, whether or not the notice has arrived yet.
    if (flow.sessionId) db.prepare("DELETE FROM sessions WHERE id = ?").run(flow.sessionId);
    return { code: flow.purpose === "password" ? "confirmed" : "", cookies: [proof, signIn(known.user_id)] };
  }
  return { code: "", cookies: [signIn(known ? known.user_id : await newcomer(settings, person))] };
}

/** Someone the SSO server knows and we do not. Never matched to an account by name or e-mail. */
async function newcomer(settings: SsoSettings, person: SsoPerson) {
  if (settings.newcomers === "blocked") throw new SsoError("unlinked");
  const waiting = (db.prepare("SELECT sso FROM signup_requests WHERE sso IS NOT NULL").all() as Array<{ sso: string }>).some(row => { const item = JSON.parse(row.sso) as SsoPerson; return item.issuer === person.issuer && item.subject === person.subject; });
  if (waiting) throw new SsoError("waiting");
  const config = await readConfig(), linked = { issuer: person.issuer, subject: person.subject, loginId: person.loginId, tenantId: person.tenantId, tenantName: person.tenantName };
  const userId = db.transaction(() => {
    const username = freeUsername(person.username || person.loginId.split("@")[0]), displayName = (person.name || username).slice(0, 80);
    if (settings.newcomers === "request") {
      if ((db.prepare("SELECT COUNT(*) AS count FROM signup_requests").get() as { count: number }).count >= MAX_WAITING) throw new SsoError("full");
      db.prepare("INSERT INTO signup_requests(id, username, display_name, password_hash, created_at, sso) VALUES (?, ?, ?, ?, ?, ?)").run(randomUUID(), username, displayName, NO_PASSWORD, new Date().toISOString(), JSON.stringify(linked));
      return undefined;
    }
    const id = insertUser({ username, displayName, role: "user", passwordHash: NO_PASSWORD }, quotas(config));
    linkIdentity(id, linked);
    return id;
  })();
  if (!userId) throw new SsoError("requested");
  return userId;
}
function freeUsername(wanted: string) {
  const base = wanted.replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 34).padEnd(3, "0") || "user";
  for (let index = 1; ; index++) {
    const name = index === 1 ? base : `${base}-${index}`;
    if (!db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE UNION SELECT 1 FROM signup_requests WHERE username = ?").get(name, name)) return name;
  }
}

// ---- confirming it is really them, in place of the password

/** A recent sign-in at the SSO server, made for exactly this purpose. */
export function proofFor(request: Request, purpose: string) {
  const proof = unseal<{ userId: string; purpose: string; expires: number }>(cookieValue(request, PROOF_COOKIE), "proof");
  return proof && proof.expires > Date.now() && proof.purpose === purpose ? proof.userId : undefined;
}
export const clearProof = (origin: string) => cookie(PROOF_COOKIE, "", 0, "/api", origin, "Strict");
/** The proof for one app's request to use a computer; a confirmation given for another request does not count. */
export const appPurpose = (query: string) => `app:${createHash("sha256").update(query).digest("hex")}`;

// ---- the mobile app

type Handoff = { kind: SsoKind; purpose: string; address: string; expires: number; person?: SsoPerson; refreshToken?: string; approved?: boolean; failed?: string; done?: Promise<{ code: string; cookies: string[] }> };
declare global { var neuralSsoHandoffs: Map<string, Handoff> | undefined; }
function handoffs(): Map<string, Handoff> {
  const store: Map<string, Handoff> = globalThis.neuralSsoHandoffs ??= new Map();
  for (const [id, item] of store) if (item.expires < Date.now()) store.delete(id);
  return store;
}
export function openHandoff(request: Request, id: string, kind: SsoKind) {
  const store = handoffs(), address = clientAddress(request);
  if (!/^[A-Za-z0-9_-]{43}$/.test(id) || store.has(id)) throw new SsoError("expired");
  if (store.size >= 2000 || [...store.values()].filter(item => item.address === address).length >= 20) throw new SsoError("busy");
  store.set(id, { kind, purpose: kind === "confirm" ? "password" : "", address, expires: Date.now() + FLOW_SECONDS * 1000 });
}
const approving = (request: Request) => { const id = unseal<{ app: string }>(cookieValue(request, APPROVE_COOKIE), "approve")?.app; const handoff = id ? handoffs().get(id) : undefined; return id && handoff?.person && !handoff.done ? { id, handoff, person: handoff.person } : undefined; };
export function pendingApproval(request: Request) { const item = approving(request); if (!item) throw new SsoError("expired"); return { app: item.id, kind: item.handoff.kind, loginId: item.person.loginId }; }
/** `app` is the sign-in the page showed; one that took its place in the cookie meanwhile is not answered. */
export function answerApproval(request: Request, allow: boolean, app: unknown) { const item = approving(request); if (!item || item.id !== app) throw new SsoError("expired"); if (allow) item.handoff.approved = true; else item.handoff.failed = "denied"; }
/** The app asks whether its sign-in is ready. What it came for is then done for the app's own session. */
export async function collectHandoff(request: Request, secret: string, origin: string) {
  const id = createHash("sha256").update(secret).digest("base64url"), handoff = handoffs().get(id);
  if (!handoff || !handoff.failed && !handoff.approved) return { waiting: true as const, known: Boolean(handoff) };
  // The answer may get lost on a phone that is just switching back to the app, so it can be fetched again for a while.
  if (!handoff.done) {
    handoff.expires = Date.now() + COLLECT_AGAIN_MS;
    const sessionId = sessionIdOf(request);
    handoff.done = handoff.failed ? Promise.reject(new SsoError(handoff.failed)) : complete(request, { kind: handoff.kind, purpose: handoff.purpose, sessionId, userId: sessionId && sessionUser(sessionId)?.id || "" }, handoff.person!, handoff.refreshToken || "", origin);
  }
  return handoff.done;
}

// ---- people the SSO server shuts out

/** The SSO server says a session ended. A suspended person also loses what runs without a session, so that is checked at once. */
export async function handleLogoutNotice(token: string) {
  // Also while sign-in is switched off: sessions opened before are still there.
  const settings = readSso(), notice = await readLogoutNotice(settings, token);
  const subject = notice.subject || (db.prepare("SELECT subject FROM sso_sessions WHERE issuer = ? AND sid = ?").get(settings.issuer, notice.sid || "") as { subject: string } | undefined)?.subject;
  endSsoSessions(settings.issuer, notice);
  if (subject) setTimeout(() => { const identity = identityFor(settings.issuer, subject); if (identity) void checkIdentity(settings, identity); }, 3_000).unref();
}

/** Asks whether one person may still come in, and says whether asking about others makes sense (the server answers). */
async function checkIdentity(settings: SsoSettings, identity: Identity) {
  const token = unseal<string>(identity.refresh_token, "refresh-token");
  if (!token) return true;
  try {
    const answer = await renew(settings, token);
    // A sign-in may have brought a newer token meanwhile; that one counts then.
    if (identityOf(identity.user_id)?.refresh_token !== identity.refresh_token) return true;
    if (answer === "refused") {
      db.prepare("UPDATE sso_identities SET active = 0, refresh_token = NULL, checked_at = ? WHERE user_id = ?").run(new Date().toISOString(), identity.user_id);
      endSsoSessions(identity.issuer, { subject: identity.subject });
    } else if (answer.person) { refreshIdentity(identity.user_id, answer.person, answer.refreshToken, false); applyRole(identity.user_id, answer.person, settings); }
    else db.prepare("UPDATE sso_identities SET refresh_token = ?, checked_at = ? WHERE user_id = ?").run(seal(answer.refreshToken, "refresh-token"), new Date().toISOString(), identity.user_id);
    return true;
  } catch (error) { console.warn("Unable to check an account with the SSO server:", reason(error)); return !(error instanceof SsoError); }
}

declare global { var neuralSsoChecks: { timer?: NodeJS.Timeout; running?: boolean } | undefined; }
/** Every hour each connected account is checked again: losing access to this app brings no notice of its own. */
export function ensureSsoChecks() {
  const state = globalThis.neuralSsoChecks ??= {};
  if (state.timer) return;
  const run = async () => {
    const settings = usableSso();
    if (!settings || state.running) return;
    state.running = true;
    try {
      const due = db.prepare("SELECT * FROM sso_identities WHERE issuer = ? AND refresh_token IS NOT NULL AND (checked_at IS NULL OR checked_at < ?) ORDER BY checked_at LIMIT 500").all(settings.issuer, new Date(Date.now() - 60 * 60_000).toISOString()) as Identity[];
      for (const identity of due) if (!await checkIdentity(settings, identity)) break;
    } finally { state.running = false; }
  };
  state.timer = setInterval(() => void run(), 5 * 60_000); state.timer.unref();
}

/** What the account page shows. */
export function ssoAccount(userId: string, request: Request) {
  const settings = readSso(), identity = identityOf(userId);
  return { available: Boolean(usableSso()), linked: identity && { loginId: identity.login_id, tenantName: identity.tenant_name, linkedAt: identity.linked_at, current: identity.issuer === settings.issuer }, hasPassword: hasPassword(userId), confirmed: proofFor(request, "password") === userId };
}
