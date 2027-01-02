import { randomUUID } from "node:crypto";
import { AuthError, hashPassword, insertUser } from "./auth";
import { readConfig } from "./config";
import { db } from "./database";
import { linkIdentity, ssoLoginOf } from "./sso-identity";
import { effectivePolicies } from "./policies";

/** People making their own account, when Settings > Policies lets them: at once, or after an administrator accepts. */
export const MAX_WAITING = 200;
const PER_ADDRESS = 5, NAMES_PER_ADDRESS = 20, WINDOW_MS = 60 * 60_000;
type RequestRow = { id: string; username: string; display_name: string; password_hash: string; created_at: string; sso: string | null };
declare global { var neuralSignups: Map<string, number[]> | undefined; }

export const quotas = (config: Awaited<ReturnType<typeof readConfig>>) => ({ storage: config.userStorageSettings.defaultQuotaBytes, trash: config.userStorageSettings.defaultTrashQuotaBytes });

/** Counts an attempt and returns what takes it back, or refuses. Nothing may be awaited between the check and the count. */
function countAttempt(key: string, limit: number) {
  const attempts: Map<string, number[]> = globalThis.neuralSignups ??= new Map(), now = Date.now();
  const recent = (attempts.get(key) || []).filter(at => now - at < WINDOW_MS);
  if (recent.length >= limit) throw new AuthError("가입 시도가 너무 많습니다. 한 시간 뒤에 다시 시도해 주세요.", 429);
  if (attempts.size > 10_000) attempts.clear();
  attempts.set(key, [...recent, now]);
  return () => { const list = attempts.get(key), index = list ? list.indexOf(now) : -1; if (index >= 0) attempts.set(key, list!.toSpliced(index, 1)); };
}

export async function signUp(input: Record<string, unknown>, address: string): Promise<{ status: "created"; userId: string } | { status: "requested" }> {
  const config = await readConfig(), mode = effectivePolicies(config).signup;
  if (mode === "blocked") throw new AuthError("가입이 닫혀 있습니다. 관리자에게 계정을 요청해 주세요.", 403);
  const username = String(input.username || "").trim(), displayName = String(input.displayName || username).trim();
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) throw new AuthError("사용자 이름은 영문, 숫자, ., _, -로 3~40자여야 합니다.", 400);
  if (!displayName || displayName.length > 80) throw new AuthError("표시 이름을 확인해 주세요.", 400);
  // The next answer tells whether a name is taken, so asking is limited too, a little more generously.
  countAttempt(`names ${address}`, NAMES_PER_ADDRESS);
  if (db.prepare("SELECT 1 FROM users WHERE username = ? COLLATE NOCASE UNION SELECT 1 FROM signup_requests WHERE username = ?").get(username, username)) throw new AuthError("이미 사용 중인 사용자 이름입니다.", 409);
  const takeBack = countAttempt(address, PER_ADDRESS);
  try {
    const passwordHash = await hashPassword(String(input.password || ""));
    if (mode === "open") return { status: "created", userId: insertUser({ username, displayName, role: "user", passwordHash }, quotas(config)) };
    if ((db.prepare("SELECT COUNT(*) AS count FROM signup_requests").get() as { count: number }).count >= MAX_WAITING) throw new AuthError("가입 신청이 너무 많이 쌓여 있습니다. 관리자에게 문의해 주세요.", 503);
    try { db.prepare("INSERT INTO signup_requests(id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(randomUUID(), username, displayName, passwordHash, new Date().toISOString()); }
    catch (error) { if (String(error).includes("UNIQUE")) throw new AuthError("이미 사용 중인 사용자 이름입니다.", 409); throw error; }
    return { status: "requested" };
  } catch (error) { takeBack(); throw error; }
}

/** The password of a sign-up under this name that still waits. */
export const waitingPasswordHash = (username: string) => (db.prepare("SELECT password_hash FROM signup_requests WHERE username = ?").get(username.trim()) as { password_hash: string } | undefined)?.password_hash;

export const listSignups = () => (db.prepare("SELECT * FROM signup_requests ORDER BY created_at").all() as RequestRow[]).map(row => ({ id: row.id, username: row.username, displayName: row.display_name, createdAt: row.created_at, ssoLoginId: ssoLoginOf(row.sso) }));
export async function acceptSignup(id: string) {
  const defaults = quotas(await readConfig());
  return db.transaction(() => {
    const row = db.prepare("SELECT * FROM signup_requests WHERE id = ?").get(id) as RequestRow | undefined;
    if (!row) throw new AuthError("가입 신청을 찾을 수 없습니다.", 404);
    const userId = insertUser({ username: row.username, displayName: row.display_name, role: "user", passwordHash: row.password_hash }, defaults);
    if (row.sso) linkIdentity(userId, JSON.parse(row.sso));
    db.prepare("DELETE FROM signup_requests WHERE id = ?").run(id);
    return userId;
  })();
}
export function rejectSignup(id: string) { if (!db.prepare("DELETE FROM signup_requests WHERE id = ?").run(id).changes) throw new AuthError("가입 신청을 찾을 수 없습니다.", 404); }
