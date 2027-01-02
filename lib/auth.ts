import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { hasPassword } from "./account-state";
import { db } from "./database";
import { chatsCount, usedStorageBytes } from "./storage-usage";
import { discardChatJobs } from "./chat-disposal";
import { deleteUploadFiles } from "./uploads";
import type { AccountInfo, UserRole, UserSummary } from "./types";
import { resolvedQuota } from "./quota-defaults";
import { removeOwnedConfigEntries } from "./custom-models";

const scrypt = promisify(scryptCallback);
const COOKIE_NAME = "neural_chat_session";
const SESSION_DAYS = 30;

type UserRow = {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role: UserRole;
  preferences: string;
  storage_quota_bytes: number;
  trash_quota_bytes: number;
  storage_quota_uses_default: number;
  trash_quota_uses_default: number;
  audit_enabled: number;
  plan_id: string | null;
  created_at: string;
};

export type AuthUser = AccountInfo & { preferences: Record<string, unknown> };

export class AuthError extends Error {
  readonly status: number;
  /** A short word the browser acts on ("stale", "setup-code"); the message is for the person. */
  readonly code?: string;
  constructor(message = "Authentication required.", status = 401, code?: string) { super(message); this.status = status; this.code = code; }
}

function accountFrom(row: UserRow): AuthUser {
  let preferences: Record<string, unknown> = {};
  try { preferences = JSON.parse(row.preferences || "{}"); } catch { /* use defaults */ }
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role, canAudit: row.role === "superadmin" || row.role === "admin" && row.audit_enabled === 1, preferences, ...(row.plan_id ? { planId: row.plan_id } : {}) };
}

export function cookieValue(request: Request, name: string) {
  const cookie = request.headers.get("cookie") || "";
  for (const part of cookie.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return "";
}

function tokenHash(token: string) { return createHash("sha256").update(token).digest("hex"); }

/**
 * scrypt is slow on purpose and runs on the few threads that also read files, so only two run at once. The others wait
 * their turn; when too many wait, new ones are refused instead of holding up everything else.
 */
const MAX_SCRYPT = 2, MAX_SCRYPT_WAITING = 60;
let scryptRunning = 0;
const scryptWaiting: Array<() => void> = [];
async function slowHash(password: string, salt: string, length: number) {
  if (scryptRunning >= MAX_SCRYPT) {
    if (scryptWaiting.length >= MAX_SCRYPT_WAITING) throw new AuthError("로그인 요청이 많습니다. 잠시 뒤에 다시 시도해 주세요.", 503);
    await new Promise<void>(resolve => scryptWaiting.push(resolve));
  } else scryptRunning++;
  try { return await scrypt(password, salt, length) as Buffer; }
  // The place goes straight to the next one in line.
  finally { const next = scryptWaiting.shift(); if (next) next(); else scryptRunning--; }
}

export async function hashPassword(password: string) {
  if (password.length < 8 || password.length > 200) throw new AuthError("비밀번호는 8자 이상이어야 합니다.", 400);
  const salt = randomBytes(16).toString("hex");
  const derived = await slowHash(password, salt, 64);
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

export async function verifyPassword(password: string, encoded: string) {
  const [kind, salt, expectedHex] = encoded.split("$");
  if (kind !== "scrypt" || !salt || !expectedHex) return false;
  const expected = Buffer.from(expectedHex, "hex");
  const actual = await slowHash(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Nobody's password. Checked when there is no account, so that the answer takes as long as for a real one. */
const DUMMY_HASH = `scrypt$${"0".repeat(32)}$${"0".repeat(128)}`;

export function setupRequired() {
  return !(db.prepare("SELECT 1 FROM users LIMIT 1").get());
}

export function getUser(request: Request): AuthUser | null {
  const token = cookieValue(request, COOKIE_NAME);
  if (!token) return null;
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
  const row = db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?
  `).get(tokenHash(token), new Date().toISOString()) as UserRow | undefined;
  return row ? accountFrom(row) : null;
}

/** The session behind a request, for a flow that comes back without the (SameSite=Strict) session cookie. */
export const sessionIdOf = (request: Request) => (db.prepare("SELECT id FROM sessions WHERE token_hash = ? AND expires_at > ?").get(tokenHash(cookieValue(request, COOKIE_NAME)), new Date().toISOString()) as { id: string } | undefined)?.id || "";
export function sessionUser(sessionId: string) {
  const row = db.prepare("SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?").get(sessionId, new Date().toISOString()) as UserRow | undefined;
  return row ? accountFrom(row) : null;
}

export function requireUser(request: Request) {
  const user = getUser(request);
  if (!user) throw new AuthError();
  return user;
}

export function requireAdmin(request: Request) {
  const user = requireUser(request);
  if (user.role !== "admin" && user.role !== "superadmin") throw new AuthError("Administrator access required.", 403);
  return user;
}

export function requireAuditor(request: Request) {
  const user = requireAdmin(request);
  if (!user.canAudit) throw new AuthError("Audit permission required.", 403);
  return user;
}

export function authErrorResponse(error: unknown) {
  if (error instanceof AuthError) return Response.json({ error: error.message, ...(error.code ? { code: error.code } : {}) }, { status: error.status });
  const status=(error as {name?:unknown})?.name==="ZodError"?400:typeof (error as {status?:unknown})?.status==="number"?Math.max(400,Math.min(599,Number((error as {status:number}).status))):500;
  const message=(error as {name?:unknown;issues?:Array<{message?:string}>})?.name==="ZodError"?(error as {issues?:Array<{message?:string}>}).issues?.[0]?.message:error instanceof Error?error.message:"요청을 처리하지 못했습니다.";
  return Response.json({ error: message||"입력값을 확인해 주세요." }, { status });
}

/** `sso`: the person's session at the SSO server, which ends this one when it ends. */
export function createSession(userId: string, request: Request, { sso, seconds = SESSION_DAYS * 86400 }: { sso?: { issuer: string; subject: string; sid: string }; seconds?: number } = {}) {
  const token = randomBytes(32).toString("base64url"), id = randomUUID();
  const createdAt = new Date();
  const expiresAt = new Date(createdAt.getTime() + seconds * 1000);
  db.prepare("INSERT INTO sessions(id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(id, userId, tokenHash(token), expiresAt.toISOString(), createdAt.toISOString());
  if (sso) db.prepare("INSERT INTO sso_sessions(session_id, issuer, subject, sid) VALUES (?, ?, ?, ?)").run(id, sso.issuer, sso.subject, sso.sid);
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure}`;
}

export function clearSession(request: Request) {
  const token = cookieValue(request, COOKIE_NAME);
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash(token));
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure}`;
}

export async function createFirstUser(
  input: { username?: string; displayName?: string; password?: string },
  defaults = { storage: 512 * 1024 ** 2, trash: 1024 * 1024 ** 2 },
) {
  if (!setupRequired()) throw new AuthError("Initial setup is already complete.", 409);
  const username = String(input.username || "").trim();
  const displayName = String(input.displayName || username).trim();
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new AuthError("사용자 이름은 영문, 숫자, ., _, -로 3~40자여야 합니다.", 400);
  if (!displayName || displayName.length > 80) throw new AuthError("표시 이름을 확인해 주세요.", 400);
  const passwordHash = await hashPassword(String(input.password || ""));
  const id = randomUUID(); const stamp = new Date().toISOString();
  const defaultPlan=(db.prepare("SELECT id,storage_quota_bytes AS storage,trash_quota_bytes AS trash FROM plans ORDER BY created_at LIMIT 1").get() as {id:string;storage:number;trash:number}|undefined);
  db.transaction(() => {
    if (!setupRequired()) throw new AuthError("Initial setup is already complete.", 409);
    db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, preferences, storage_quota_bytes, trash_quota_bytes, storage_quota_uses_default, trash_quota_uses_default, plan_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'superadmin', '{}', ?, ?, 0, ?, ?, ?, ?)")
      .run(id, username, displayName, passwordHash, defaultPlan?.storage||defaults.storage, defaultPlan?.trash||defaults.trash, defaultPlan?0:1, defaultPlan?.id||null, stamp, stamp);
    db.prepare("UPDATE conversations SET user_id = ? WHERE user_id IS NULL").run(id);
    db.prepare("UPDATE uploads SET user_id = ? WHERE user_id IS NULL").run(id);
    // Models and templates without an owner become theirs when the configuration is read next (lib/config.ts).
  })();
  return id;
}

/** `waitingHash`: the password of a sign-up of this name that still waits. Its owner is told so, with the right password only. */
export async function authenticate(username: string, password: string, waitingHash?: string) {
  const row = db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username.trim()) as UserRow | undefined;
  // One check in every case: a quick answer would tell which usernames exist.
  const hash = [row ? row.password_hash : waitingHash].find(value => value?.startsWith("scrypt$"));
  const right = await verifyPassword(password, hash || DUMMY_HASH) && Boolean(hash);
  if (right && !row) throw new AuthError("가입 신청을 확인하는 중입니다. 관리자가 허용하면 로그인할 수 있습니다.", 403);
  if (!right || !row) throw new AuthError("사용자 이름 또는 비밀번호가 올바르지 않습니다.", 401);
  return accountFrom(row);
}

/** One account as the sign-in sees it, or nothing. */
export function accountById(userId: string): AuthUser | undefined {
  const row = db.prepare("SELECT * FROM users WHERE id = ?").get(userId) as UserRow | undefined;
  return row && accountFrom(row);
}

type SummaryRow = Omit<UserRow, "password_hash" | "preferences"> & { storage_used_bytes: number; trash_used_bytes: number; chat_bytes: number };
function summaries(userId?: string): UserSummary[] {
  const chats = chatsCount() ? "COALESCE((SELECT SUM(s.bytes) FROM conversations c JOIN conversation_sizes s ON s.conversation_id = c.id WHERE c.user_id = u.id AND c.deleted_at IS NULL), 0)" : "0";
  const rows = db.prepare(`
    SELECT ${chats} AS chat_bytes, u.id, u.username, u.display_name, u.role, u.created_at, u.storage_quota_bytes, u.trash_quota_bytes, u.audit_enabled, u.storage_quota_uses_default, u.trash_quota_uses_default, u.plan_id,
           COALESCE(SUM(CASE WHEN up.deleted_at IS NULL THEN up.size ELSE 0 END), 0) AS storage_used_bytes,
           COALESCE(SUM(CASE WHEN up.deleted_at IS NOT NULL THEN up.size ELSE 0 END), 0) AS trash_used_bytes
    FROM users u LEFT JOIN uploads up ON up.user_id = u.id
    ${userId === undefined ? "" : "WHERE u.id = ?"}
    GROUP BY u.id ORDER BY u.created_at
  `).all(...(userId === undefined ? [] : [userId])) as SummaryRow[];
  return rows.map(row => ({
    id: row.id, username: row.username, displayName: row.display_name, role: row.role, createdAt: row.created_at,
    canAudit: row.role === "superadmin" || row.role === "admin" && row.audit_enabled === 1, auditEnabled: row.audit_enabled === 1,
    storageQuotaBytes: row.storage_quota_bytes, storageUsedBytes: row.storage_used_bytes + row.chat_bytes, storageQuotaUsesDefault: row.storage_quota_uses_default === 1,
    trashQuotaBytes: row.trash_quota_bytes, trashUsedBytes: row.trash_used_bytes, trashQuotaUsesDefault: row.trash_quota_uses_default === 1,
    ...(row.plan_id ? { planId: row.plan_id } : {}),
  }));
}
export const listUsers = () => summaries();
export const userSummary = (userId: string): UserSummary | undefined => summaries(userId)[0];

export async function createUser(input: { username?: string; displayName?: string; password?: string; role?: string }, defaults = {storage:512*1024**2,trash:1024*1024**2}) {
  const username = String(input.username || "").trim(); const displayName = String(input.displayName || username).trim();
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new AuthError("사용자 이름은 영문, 숫자, ., _, -로 3~40자여야 합니다.", 400);
  if (!displayName || displayName.length > 80) throw new AuthError("표시 이름을 확인해 주세요.", 400);
  const role: UserRole = input.role === "admin" ? "admin" : "user";
  return insertUser({ username, displayName, role, passwordHash: await hashPassword(String(input.password || "")) }, defaults);
}

/** Adds an account whose password is already hashed (created by an administrator, or an accepted sign-up). */
export function insertUser({ username, displayName, role, passwordHash }: { username: string; displayName: string; role: UserRole; passwordHash: string }, defaults = {storage:512*1024**2,trash:1024*1024**2}) {
  const id = randomUUID(), stamp = new Date().toISOString();
  const defaultPlan=(db.prepare("SELECT id,storage_quota_bytes AS storage,trash_quota_bytes AS trash FROM plans ORDER BY created_at LIMIT 1").get() as {id:string;storage:number;trash:number}|undefined);
  try {
    db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, preferences, storage_quota_bytes, trash_quota_bytes, storage_quota_uses_default, trash_quota_uses_default, audit_enabled, plan_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, ?, 0, ?, 0, ?, ?, ?)")
      .run(id, username, displayName, passwordHash, role, defaultPlan?.storage||defaults.storage, defaultPlan?.trash||defaults.trash, defaultPlan?0:1, defaultPlan?.id||null, stamp, stamp);
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new AuthError("이미 사용 중인 사용자 이름입니다.", 409);
    throw error;
  }
  return id;
}

export function updateManagedUser(actor: AuthUser, userId: string, input: { displayName?: string; role?: string; storageQuotaBytes?: number; trashQuotaBytes?: number; auditEnabled?: boolean; planId?: string }, defaults:{storage:number;trash:number}) {
  if (actor.id === userId && (input.displayName !== undefined || input.role !== undefined)) throw new AuthError("현재 로그인한 계정의 이름이나 권한은 여기에서 변경할 수 없습니다.", 409);
  const target = db.prepare("SELECT display_name, role, storage_quota_bytes, trash_quota_bytes, storage_quota_uses_default, trash_quota_uses_default, audit_enabled, plan_id FROM users WHERE id = ?").get(userId) as { display_name: string; role: UserRole; storage_quota_bytes: number; trash_quota_bytes:number; storage_quota_uses_default:number; trash_quota_uses_default:number; audit_enabled:number; plan_id:string|null } | undefined;
  if (!target) throw new AuthError("사용자를 찾을 수 없습니다.", 404);
  const displayName = input.displayName === undefined ? target.display_name : String(input.displayName).trim();
  if (!displayName || displayName.length > 80) throw new AuthError("표시 이름을 확인해 주세요.", 400);
  if (input.role !== undefined && input.role !== "admin" && input.role !== "user" && input.role !== "superadmin") {
    throw new AuthError("사용자 권한을 확인해 주세요.", 400);
  }
  const role = input.role === undefined ? target.role : input.role as UserRole;
  if (target.role === "superadmin" && role !== "superadmin") throw new AuthError("최고 관리자의 권한은 변경할 수 없습니다.", 409);
  if (target.role !== "superadmin" && role === "superadmin") throw new AuthError("최고 관리자 권한은 부여할 수 없습니다.", 409);
  const storage=resolvedQuota(input.storageQuotaBytes===undefined?undefined:Number(input.storageQuotaBytes),{bytes:target.storage_quota_bytes,usesDefault:target.storage_quota_uses_default===1},defaults.storage);
  const storageUsesDefault=storage.usesDefault;const quota=storage.bytes;
  if (!Number.isSafeInteger(quota) || quota < 1024 * 1024 || quota > 10 * 1024 ** 4) throw new AuthError("저장소 할당량은 1MB~10TB 사이여야 합니다.", 400);
  const trash=resolvedQuota(input.trashQuotaBytes===undefined?undefined:Number(input.trashQuotaBytes),{bytes:target.trash_quota_bytes,usesDefault:target.trash_quota_uses_default===1},defaults.trash);
  const trashUsesDefault=trash.usesDefault;const trashQuota=trash.bytes;
  if (!Number.isSafeInteger(trashQuota) || trashQuota < 1024 * 1024 || trashQuota > 20 * 1024 ** 4) throw new AuthError("휴지통 할당량은 1MB~20TB 사이여야 합니다.", 400);
  if (input.auditEnabled !== undefined && actor.role !== "superadmin") throw new AuthError("최고 관리자만 감사 권한을 변경할 수 있습니다.", 403);
  if (input.role !== undefined || input.displayName !== undefined) assertMayManage(actor, target, "감사 권한이 있는 관리자는 최고 관리자만 변경할 수 있습니다.");
  const auditEnabled = role === "admin" && (input.auditEnabled === undefined ? target.audit_enabled === 1 : input.auditEnabled === true);
  let planId=input.planId===undefined?target.plan_id:String(input.planId||"");
  if(planId&&!db.prepare("SELECT 1 FROM plans WHERE id=?").get(planId))throw new AuthError("플랜을 찾을 수 없습니다.",404);
  if(!planId)planId=null;
  db.transaction(() => {
    // Serialize the usage check with upload quota reservations so an upload
    // cannot commit between this check and a quota reduction.
    const used = usedStorageBytes(userId);
    // An account whose chats have outgrown its quota can still be edited; only a smaller quota is refused.
    if (quota < used && quota < target.storage_quota_bytes) throw new AuthError("현재 사용 중인 용량보다 할당량을 작게 설정할 수 없습니다.", 409);
    let assignedQuota=quota,assignedTrash=trashQuota;
    if(input.planId!==undefined&&planId){const plan=db.prepare("SELECT storage_quota_bytes AS bytes,trash_quota_bytes AS trash FROM plans WHERE id=?").get(planId) as {bytes:number;trash:number};if(plan.bytes<used)throw new AuthError("플랜 저장소 용량이 현재 사용량보다 작습니다.",409);assignedQuota=plan.bytes;assignedTrash=plan.trash;}
    const result = db.prepare("UPDATE users SET display_name = ?, role = ?, storage_quota_bytes = ?, trash_quota_bytes = ?, storage_quota_uses_default=?, trash_quota_uses_default=?, audit_enabled = ?, plan_id=?, updated_at = ? WHERE id = ?")
      .run(displayName, role, assignedQuota, assignedTrash,input.planId!==undefined&&planId?0:Number(storageUsesDefault),input.planId!==undefined&&planId?0:Number(trashUsesDefault), Number(auditEnabled),planId, new Date().toISOString(), userId);
    if (!result.changes) throw new AuthError("사용자를 찾을 수 없습니다.", 404);
    // A role set by hand is no longer the SSO group's to take back.
    if (role !== target.role) db.prepare("UPDATE sso_identities SET role_from_sso = 0 WHERE user_id = ?").run(userId);
  })();
  logAdminAudit(actor.id, userId, "user.settings.update", JSON.stringify({ role, storageQuotaBytes: quota, trashQuotaBytes: trashQuota,storageUsesDefault,trashUsesDefault,auditEnabled,planId }));
}

/** `targetUserId` is null for something that is no account (a plan) or an account that is gone; the detail names it then. */
export function logAdminAudit(actorUserId: string, targetUserId: string | null, action: string, detail?: string) {
  db.prepare("INSERT INTO admin_audit_log(actor_user_id, target_user_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(actorUserId, targetUserId, action.slice(0, 120), detail?.slice(0, 4000) || null, new Date().toISOString());
}

/** What only the superadmin may do to an administrator who may read other people's records. */
function assertMayManage(actor: AuthUser, target: { audit_enabled: number }, message: string) {
  if (actor.role !== "superadmin" && target.audit_enabled === 1) throw new AuthError(message, 403);
}

export async function deleteManagedUser(actor: AuthUser, userId: string) {
  if (actor.id === userId) throw new AuthError("현재 로그인한 계정은 삭제할 수 없습니다.", 409);
  const target = db.prepare("SELECT username, role, audit_enabled FROM users WHERE id = ?").get(userId) as { username: string; role: UserRole; audit_enabled: number } | undefined;
  if (!target) throw new AuthError("사용자를 찾을 수 없습니다.", 404);
  if (target.role === "superadmin") throw new AuthError("최고 관리자 계정은 삭제할 수 없습니다.", 409);
  assertMayManage(actor, target, "감사 권한이 있는 관리자는 최고 관리자만 삭제할 수 있습니다.");

  const idsOf = (table: "uploads" | "conversations") => (db.prepare(`SELECT id FROM ${table} WHERE user_id = ?`).all(userId) as Array<{ id: string }>).map(row => row.id);
  const uploadIds = idsOf("uploads"), conversationIds = idsOf("conversations");
  db.transaction(() => {
    // Remove conversations first so message attachment references cannot block
    // deletion of the user's upload rows.
    db.prepare("DELETE FROM conversations WHERE user_id = ?").run(userId);
    db.prepare("DELETE FROM uploads WHERE user_id = ?").run(userId);

    removeOwnedConfigEntries(userId);

    const deleted = db.prepare("DELETE FROM users WHERE id = ? AND role != 'superadmin'").run(userId);
    if (!deleted.changes) throw new AuthError("최고 관리자 계정은 삭제할 수 없습니다.", 409);
    logAdminAudit(actor.id, null, "user.delete", JSON.stringify({ id: userId, username: target.username, role: target.role }));
  })();

  discardChatJobs(userId);
  // Loaded here because the tools themselves need this module.
  const { releaseAccountFiles } = await import("./account-disposal");
  const cleanup = await Promise.allSettled([deleteUploadFiles(uploadIds), releaseAccountFiles(userId, conversationIds)]);
  for (const result of cleanup) if (result.status === "rejected") console.error("Unable to remove a deleted account's files", result.reason);
}

/** Ends every sign-in of an account, and the access of the apps that may use its computers. */
export function endAccountAccess(userId: string) {
  return db.transaction(() => {
    db.prepare("DELETE FROM oauth_codes WHERE user_id = ?").run(userId);
    return {
      sessions: db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId).changes,
      apps: db.prepare("DELETE FROM computer_grants WHERE user_id = ?").run(userId).changes,
    };
  })();
}
/** The administrators' answer to a stolen account: whoever is signed in anywhere has to sign in again. */
export function endManagedAccess(actor: AuthUser, userId: string) {
  const target = db.prepare("SELECT role, audit_enabled FROM users WHERE id = ?").get(userId) as { role: UserRole; audit_enabled: number } | undefined;
  if (!target) throw new AuthError("사용자를 찾을 수 없습니다.", 404);
  if (target.role === "superadmin" && actor.role !== "superadmin") throw new AuthError("최고 관리자의 로그인은 끝낼 수 없습니다.", 403);
  assertMayManage(actor, target, "감사 권한이 있는 관리자의 로그인은 최고 관리자만 끝낼 수 있습니다.");
  const ended = endAccountAccess(userId);
  logAdminAudit(actor.id, userId, "user.sessions.end", JSON.stringify(ended));
  return ended;
}

/** The first password of an account made through SSO. The caller has just had the person confirm themselves there. */
export async function setFirstPassword(user: AuthUser, password: string) {
  if (hasPassword(user.id)) throw new AuthError("이미 비밀번호가 있습니다. 현재 비밀번호를 입력해 변경해 주세요.", 409);
  const passwordHash = await hashPassword(password);
  db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash, new Date().toISOString(), user.id);
}

export async function changePassword(user: AuthUser, currentPassword: string, nextPassword: string) {
  const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(user.id) as { password_hash: string } | undefined;
  if (!row || !(await verifyPassword(currentPassword, row.password_hash))) throw new AuthError("현재 비밀번호가 올바르지 않습니다.", 400);
  const passwordHash = await hashPassword(nextPassword);
  db.transaction(() => {
    db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(passwordHash, new Date().toISOString(), user.id);
    // Whoever knew the old password may have let an app of their own onto the person's computer.
    endAccountAccess(user.id);
  })();
}

/**
 * Writes some of an account's preferences and leaves the others alone; `undefined` removes one, so that the account
 * follows the workspace value again. With `displayName` the name is saved too.
 */
export function mergeUserPreferences(userId: string, values: Record<string, unknown>, displayName?: string) {
  db.transaction(() => {
    const row = db.prepare("SELECT display_name, preferences FROM users WHERE id = ?").get(userId) as { display_name: string; preferences: string } | undefined;
    if (!row) throw new AuthError("사용자를 찾을 수 없습니다.", 404);
    let stored: Record<string, unknown> = {};
    try { stored = JSON.parse(row.preferences || "{}"); } catch { /* unreadable preferences start again */ }
    const next = JSON.stringify({ ...stored, ...values });
    // Every request of the account reads them.
    if (next.length > MAX_PREFERENCES_LENGTH && next.length > row.preferences.length) throw new AuthError("개인 설정이 너무 큽니다. 모델별 프롬프트를 줄여 주세요.", 413);
    db.prepare("UPDATE users SET display_name = ?, preferences = ?, updated_at = ? WHERE id = ?").run(displayName ?? row.display_name, next, new Date().toISOString(), userId);
  })();
}
const MAX_PREFERENCES_LENGTH = 4_000_000;
export const mergeUserPreference = (userId: string, key: string, value: unknown) => mergeUserPreferences(userId, { [key]: value });

/** One account's saved preferences, or none when the account no longer exists. */
export function readUserPreferences(userId: string): Record<string, unknown> {
  const row = db.prepare("SELECT preferences FROM users WHERE id = ?").get(userId) as { preferences: string } | undefined;
  try { return JSON.parse(row?.preferences || "{}"); } catch { return {}; }
}
