/**
 * Limits password guessing: five wrong passwords for an account from one address lock that pair for ten minutes, and
 * more from many addresses lock the account's sign-in as a whole. Kept in memory; a restart clears it.
 */
export const MAX_LOGIN_FAILURES = 5;
const WINDOW_MS = 10 * 60_000, MAX_PER_ACCOUNT = 25, MAX_PER_ADDRESS = 50, MAX_KEYS = 20_000;
export class LoginLimitError extends Error {
  readonly status = 429; readonly retryAfterSeconds: number;
  constructor(seconds: number) { super(`로그인에 ${MAX_LOGIN_FAILURES}회 실패해 잠시 막았습니다. ${Math.max(1, Math.ceil(seconds / 60))}분 뒤에 다시 시도해 주세요.`); this.name = "LoginLimitError"; this.retryAfterSeconds = seconds; }
}

declare global { var neuralLoginFailures: Map<string, number[]> | undefined; }
const failures = (): Map<string, number[]> => globalThis.neuralLoginFailures ??= new Map();

/** The address a request comes from, as the proxy in front of us (Cloudflare, or another) reports it. */
export function clientAddress(request: Request) {
  return (request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for")?.split(",")[0] || "").trim().slice(0, 64) || "direct";
}
const keysFor = (username: string, address: string): Array<[string, number]> => { const name = username.trim().toLowerCase().slice(0, 100); return [[`pair:${name}|${address}`, MAX_LOGIN_FAILURES], [`account:${name}`, MAX_PER_ACCOUNT], [`address:${address}`, MAX_PER_ADDRESS]]; };
const recent = (key: string, now: number) => (failures().get(key) || []).filter(at => now - at < WINDOW_MS);

export function assertLoginAllowed(username: string, address: string, now = Date.now()) {
  for (const [key, limit] of keysFor(username, address)) { const list = recent(key, now); if (list.length >= limit) throw new LoginLimitError((list[list.length - limit] + WINDOW_MS - now) / 1000); }
}
export function noteLoginFailure(username: string, address: string, now = Date.now()) {
  const store = failures();
  if (store.size > MAX_KEYS) for (const key of [...store.keys()]) if (!recent(key, now).length) store.delete(key);
  for (const [key] of keysFor(username, address)) store.set(key, [...recent(key, now), now]);
}
/** A right password clears the account's own count, not the address's: that one may be trying other accounts. */
export function noteLoginSuccess(username: string, address: string) { for (const [key] of keysFor(username, address).slice(0, 2)) failures().delete(key); }

/** Checks a password under the limit. */
export async function limited<T>(username: string, request: Request, check: () => Promise<T>, wrongPassword = 401): Promise<T> {
  const address = clientAddress(request);
  assertLoginAllowed(username, address);
  try { const result = await check(); noteLoginSuccess(username, address); return result; }
  catch (error) { if ((error as { status?: unknown })?.status === wrongPassword) noteLoginFailure(username, address); throw error; }
}
