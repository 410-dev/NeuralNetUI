import { CLIENT_ADDRESS_HEADER } from "./server-gate.ts";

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

/** The address lib/server-gate.ts decided on. An IPv6 customer owns a whole /64, so that is what counts. */
export function clientAddress(request: Request) {
  const address = request.headers.get(CLIENT_ADDRESS_HEADER) || "direct";
  if (!address.includes(":")) return address;
  const [head, tail] = address.split("::");
  const groups = head.split(":").filter(Boolean), rest = tail === undefined ? [] : tail.split(":").filter(Boolean);
  return [...groups, ...Array(Math.max(0, 8 - groups.length - rest.length)).fill("0"), ...rest].slice(0, 4).join(":");
}
const keysFor = (username: string, address: string): Array<[string, number]> => { const name = username.trim().toLowerCase().slice(0, 100); return [[`pair:${name}|${address}`, MAX_LOGIN_FAILURES], [`account:${name}`, MAX_PER_ACCOUNT], [`address:${address}`, MAX_PER_ADDRESS]]; };
const recent = (key: string, now: number) => (failures().get(key) || []).filter(at => now - at < WINDOW_MS);

export function assertLoginAllowed(username: string, address: string, now = Date.now()) {
  for (const [key, limit] of keysFor(username, address)) { const list = recent(key, now); if (list.length >= limit) throw new LoginLimitError((list[list.length - limit] + WINDOW_MS - now) / 1000); }
}
/** Counts one attempt as a failure. Returns what takes it back. */
export function noteLoginFailure(username: string, address: string, now = Date.now()) {
  const store = failures();
  if (store.size > MAX_KEYS) for (const key of [...store.keys()]) if (!recent(key, now).length) store.delete(key);
  const keys = keysFor(username, address).map(([key]) => key);
  for (const key of keys) store.set(key, [...recent(key, now), now]);
  return () => { for (const key of keys) { const list = store.get(key), index = list ? list.indexOf(now) : -1; if (index >= 0) store.set(key, list!.toSpliced(index, 1)); } };
}
/** A right password clears the account's own count, not the address's: that one may be trying other accounts. */
export function noteLoginSuccess(username: string, address: string) { for (const [key] of keysFor(username, address).slice(0, 2)) failures().delete(key); }

/**
 * Checks a password under the limit. The attempt counts from the moment it starts: checking takes a while, and a
 * hundred guesses sent together would otherwise all begin before the first one has failed.
 */
export async function limited<T>(username: string, request: Request, check: () => Promise<T>, wrongPassword = 401): Promise<T> {
  const address = clientAddress(request);
  assertLoginAllowed(username, address);
  const takeBack = noteLoginFailure(username, address);
  try { const result = await check(); takeBack(); noteLoginSuccess(username, address); return result; }
  catch (error) { if ((error as { status?: unknown })?.status !== wrongPassword) takeBack(); throw error; }
}
