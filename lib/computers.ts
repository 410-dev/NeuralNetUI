import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { db } from "./database.ts";
import { checkReplacement, rememberRemoved, replaceTool } from "./toolbox.ts";
import type { ComputerLink } from "./computer-link.ts";

/**
 * Computers that connect to NeuralNetUI by themselves. A person copies an install command holding a one-time code; the
 * computer trades the code for its own secret (`joinComputer`) and from then on keeps a connection open to us
 * (computer-hub.ts). Nobody types an address or a key.
 *
 * A computer's tools, permissions and on/off switch stay with an MCP connection of kind "vm", as before; its address
 * is nnui-link://<computer id>/mcp and requests to it travel over the computer's own connection (`computerFetch`).
 */
/** A problem with an HTTP status and a message meant for the person. */
export class ComputerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.name = "ComputerError"; this.status = status; }
}

export type ComputerKind = "full" | "light" | "host";
export const COMPUTER_KINDS: ComputerKind[] = ["full", "light", "host"];
export type ComputerRow = { id: string; user_id: string | null; created_by: string | null; connection_id: string | null; name: string; kind: ComputerKind; secret_hash: string; invite_hash: string | null; invite_expires_at: string | null; info: string | null; shared: number; created_at: string; last_seen_at: string | null };
export type ComputerInfo = { server_version?: string; os?: string; distribution?: string; architecture?: string; hostname?: string; environment?: string; gui?: { available: boolean; control: boolean; reason?: string | null }; browser?: { engine?: string; version?: string | null; stealth?: boolean; online?: boolean }; desktop?: boolean };
export type Computer = { id: string; name: string; kind: ComputerKind; online: boolean; info?: ComputerInfo; shared: boolean; createdAt: string; lastSeenAt?: string; connectionId?: string; enabled: boolean; toolDefinitions: string; outdated: boolean };
/** What a computer's own server reports about its load (GET /usage). */
export type ComputerUsage = { server_version: string; cpu: { percent: number | null; cores: number }; memory: { used: number; total: number }; disk: { used: number; total: number }; tabs: number | null; tab_kind: "tabs" | "sessions" };

/** The version of vm-agent/neuralnetui_vm.py that this NeuralNetUI hands out; a computer with an older one needs an update. */
export const VM_SERVER_VERSION = "1.6.0";
export function outdatedComputer(version: string | undefined) {
  if (!version) return false; // it has not told us yet
  const [have, want] = [version, VM_SERVER_VERSION].map(value => value.split(".").map(part => Number.parseInt(part, 10) || 0));
  for (let index = 0; index < 3; index++) if ((have[index] || 0) !== (want[index] || 0)) return (have[index] || 0) < (want[index] || 0);
  return false;
}

export const LINK_SCHEME = "nnui-link:";
const SETUP_MINUTES = 60, INSTALL_MINUTES = 180, INVITE_DAYS = 7, MAX_SETUPS = 20, MAX_UNCLAIMED = 20;

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789";
/** Random letters and digits without look-alikes (no I, L, O, U, 0, 1); 256 mod 30 bias is avoided by rejection. */
export function randomLetters(length: number) {
  let out = "";
  while (out.length < length) for (const byte of randomBytes(length * 2)) if (byte < 240 && out.length < length) out += ALPHABET[byte % 30];
  return out;
}
const normalCode = (value: unknown) => String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const now = () => new Date().toISOString();

// ---- the open connections, shared by every route bundle

type OpenLink = { link: ComputerLink; close: (reason: string) => void };
declare global { var neuralComputerLinks: Map<string, OpenLink> | undefined; }
export const computerLinks = (): Map<string, OpenLink> => globalThis.neuralComputerLinks ??= new Map();
export const computerOnline = (id: string) => { const entry = computerLinks().get(id); return Boolean(entry && !entry.link.closed); };

/** fetch() for a computer's nnui-link:// address, for the account that owns it. */
export function computerFetch(userId: string): typeof fetch {
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.protocol !== LINK_SCHEME) throw new ComputerError("컴퓨터 주소가 올바르지 않습니다.", 400);
    const row = db.prepare("SELECT id, name FROM computers WHERE id = ? AND user_id = ?").get(url.hostname, userId) as { id: string; name: string } | undefined;
    if (!row) throw new ComputerError("이 컴퓨터는 연결이 해제되었습니다. 설정 > 컴퓨터에서 다시 연결해 주세요.", 404);
    const entry = computerLinks().get(row.id);
    if (!entry || entry.link.closed) throw new ComputerError(`컴퓨터(${row.name})가 꺼져 있거나 인터넷에 연결되어 있지 않습니다. 켜져 있으면 잠시 뒤 자동으로 다시 연결됩니다.`, 503);
    return entry.link.fetch(`${url.pathname}${url.search}`, init as RequestInit);
  };
}

// ---- setup codes

/** A one-time code for an install command. `forOther`: the computer is for someone else, who gets a link to it. */
export function createSetup(userId: string, forOther: boolean, replaces?: unknown) {
  const replacement = forOther ? undefined : checkReplacement(userId, replaces, "vm");
  db.prepare("DELETE FROM computer_setups WHERE expires_at <= ?").run(now());
  if (!forOther && ownedComputers(userId).length) throw new ComputerError("이미 연결된 컴퓨터가 있습니다. 새 컴퓨터를 쓰려면 먼저 연결을 해제해 주세요.", 409);
  db.prepare("DELETE FROM computer_setups WHERE user_id = ? AND id NOT IN (SELECT id FROM computer_setups WHERE user_id = ? ORDER BY created_at DESC LIMIT ?)").run(userId, userId, MAX_SETUPS - 1);
  const id = randomUUID(), letters = randomLetters(12), expiresAt = inMinutes(SETUP_MINUTES);
  db.prepare("INSERT INTO computer_setups(id, code_hash, user_id, for_other, created_at, expires_at, replacement) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, sha256(letters), userId, forOther ? 1 : 0, now(), expiresAt, replacement ? JSON.stringify(replacement) : null);
  return { id, code: letters.replace(/(.{4})(?=.)/g, "$1-"), expiresAt };
}

type SetupRow = { id: string; user_id: string; for_other: number; stage: string | null; expires_at: string; replacement?: string | null };
const setupByCode = (code: unknown) => db.prepare("SELECT * FROM computer_setups WHERE code_hash = ? AND expires_at > ?").get(sha256(normalCode(code)), now()) as SetupRow | undefined;
export const listSetups = (userId: string) => (db.prepare("SELECT id, stage, for_other, expires_at FROM computer_setups WHERE user_id = ? AND expires_at > ?").all(userId, now()) as SetupRow[]).map(row => ({ id: row.id, stage: row.stage || undefined, forOther: row.for_other === 1, expiresAt: row.expires_at }));

const CODE_ERROR = "This code is not valid any more. Copy a new install command from NeuralNetUI (Settings > Computer).";

/** The installer started: the person sees it, and the code stays good long enough for a slow installation. */
export function markInstalling(code: unknown) {
  const setup = setupByCode(code);
  if (!setup) throw new ComputerError(CODE_ERROR, 404);
  if (!setup.for_other && ownedComputers(setup.user_id).length) throw new ComputerError("Your account already has a computer. Disconnect it in Settings > Computer first.", 409);
  db.prepare("UPDATE computer_setups SET stage = 'installing', expires_at = ? WHERE id = ?").run(inMinutes(INSTALL_MINUTES), setup.id);
}

const cleanName = (value: unknown, fallback: string) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60) || fallback;

/** A computer trades its code for its own id and secret. The code is spent. */
export function joinComputer(input: { code?: unknown; name?: unknown; kind?: unknown }) {
  const kind = COMPUTER_KINDS.includes(input.kind as ComputerKind) ? input.kind as ComputerKind : "host";
  return db.transaction(() => {
    const setup = setupByCode(input.code);
    if (!setup) throw new ComputerError(CODE_ERROR, 404);
    if (!setup.for_other && ownedComputers(setup.user_id).length) throw new ComputerError("Your account already has a computer. Disconnect it in Settings > Computer first.", 409);
    if (setup.for_other && (db.prepare("SELECT COUNT(*) AS count FROM computers WHERE user_id IS NULL AND created_by = ?").get(setup.user_id) as { count: number }).count >= MAX_UNCLAIMED) throw new ComputerError("Too many computers are waiting for their owner. Remove some in Settings > Computer.", 409);
    db.prepare("DELETE FROM computer_setups WHERE id = ?").run(setup.id);
    const id = `pc-${randomLetters(10).toLowerCase()}`, secret = randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO computers(id, user_id, created_by, name, kind, secret_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(id, setup.for_other ? null : setup.user_id, setup.user_id, cleanName(input.name, id), kind, sha256(secret), now());
    if (!setup.for_other) takePlace(setup.user_id, ensureConnection(id)!, setup.replacement ? JSON.parse(setup.replacement) : undefined);
    return { id, token: `${id}.${secret}`, ...(setup.for_other ? { invite: renewInvite(setup.user_id, id) } : {}) };
  })();
}

/** Which computer a link token belongs to. */
export function computerByToken(token: string): ComputerRow | undefined {
  const dot = token.indexOf(".");
  const row = dot > 0 ? db.prepare("SELECT * FROM computers WHERE id = ?").get(token.slice(0, dot)) as ComputerRow | undefined : undefined;
  if (!row) return undefined;
  const given = Buffer.from(sha256(token.slice(dot + 1)), "hex"), wanted = Buffer.from(row.secret_hash, "hex");
  return given.length === wanted.length && timingSafeEqual(given, wanted) ? row : undefined;
}

// ---- handing a computer to its owner

/** A fresh link for a computer nobody has taken yet; the earlier one stops working. */
export function renewInvite(creatorId: string, id: string) {
  const invite = randomBytes(24).toString("base64url");
  const changed = db.prepare("UPDATE computers SET invite_hash = ?, invite_expires_at = ? WHERE id = ? AND created_by = ? AND user_id IS NULL").run(sha256(invite), inMinutes(INVITE_DAYS * 1440), id, creatorId);
  if (!changed.changes) throw new ComputerError("연결을 기다리는 컴퓨터를 찾을 수 없습니다.", 404);
  return invite;
}
const byInvite = (invite: unknown) => db.prepare("SELECT * FROM computers WHERE invite_hash = ? AND invite_expires_at > ? AND user_id IS NULL").get(sha256(String(invite || "")), now()) as ComputerRow | undefined;
export function inviteInfo(invite: unknown) {
  const row = byInvite(invite);
  if (!row) throw new ComputerError("이 연결 링크는 만료되었거나 이미 사용되었습니다. 링크를 보낸 사람에게 새 링크를 요청해 주세요.", 404);
  const creator = row.created_by ? db.prepare("SELECT username, display_name FROM users WHERE id = ?").get(row.created_by) as { username: string; display_name: string } | undefined : undefined;
  return { id: row.id, name: row.name, kind: row.kind, online: computerOnline(row.id), info: parseInfo(row.info), ...(creator ? { installedBy: { username: creator.username, displayName: creator.display_name } } : {}) };
}
/** A replacement chosen earlier is dropped when that tool is gone by now; the computer still connects. */
function takePlace(userId: string, connectionId: string, replaces: unknown) {
  let replacement;
  try { replacement = checkReplacement(userId, replaces, "vm"); } catch { return; }
  if (replacement) replaceTool(userId, connectionId, replacement);
}
export function acceptInvite(userId: string, invite: unknown, replaces?: unknown) {
  return db.transaction(() => {
    const { id } = inviteInfo(invite);
    if (ownedComputers(userId).length) throw new ComputerError("이미 연결된 컴퓨터가 있습니다. 새 컴퓨터를 쓰려면 먼저 연결을 해제해 주세요.", 409);
    db.prepare("UPDATE computers SET user_id = ?, invite_hash = NULL, invite_expires_at = NULL WHERE id = ?").run(userId, id);
    takePlace(userId, ensureConnection(id)!, replaces);
    return id;
  })();
}

// ---- an account's computers

const ownedComputers = (userId: string) => db.prepare("SELECT * FROM computers WHERE user_id = ? ORDER BY created_at").all(userId) as ComputerRow[];
export function ownedComputer(userId: string, id: string) {
  const row = db.prepare("SELECT * FROM computers WHERE id = ? AND user_id = ?").get(id, userId) as ComputerRow | undefined;
  if (!row) throw new ComputerError("컴퓨터를 찾을 수 없습니다.", 404);
  return row;
}

/** The MCP connection behind a computer; made again when something else (a restored backup) removed it. */
function ensureConnection(id: string) {
  const row = db.prepare("SELECT * FROM computers WHERE id = ?").get(id) as ComputerRow;
  if (!row.user_id) return undefined;
  if (row.connection_id && db.prepare("SELECT 1 FROM mcp_connections WHERE id = ? AND user_id = ?").get(row.connection_id, row.user_id)) return row.connection_id;
  if (db.prepare("SELECT 1 FROM mcp_connections WHERE user_id = ? AND kind = 'vm'").get(row.user_id)) throw new ComputerError("주소와 키로 등록한 컴퓨터가 이미 있습니다. 먼저 그 연결을 삭제해 주세요.", 409);
  const connectionId = randomUUID(), stamp = now();
  let name = "가상 컴퓨터";
  for (let suffix = 2; db.prepare("SELECT 1 FROM mcp_connections WHERE user_id = ? AND name = ?").get(row.user_id, name); suffix++) name = `가상 컴퓨터 ${suffix}`;
  db.prepare("INSERT INTO mcp_connections(id, user_id, name, description, url, auth_type, credential, enabled, tool_timeout_seconds, kind, tool_definitions, created_at, updated_at) VALUES (?, ?, ?, '', ?, 'none', '', 1, 600, 'vm', 'on_demand', ?, ?)")
    .run(connectionId, row.user_id, name, `${LINK_SCHEME}//${id}/mcp`, stamp, stamp);
  db.prepare("UPDATE computers SET connection_id = ? WHERE id = ?").run(connectionId, id);
  return connectionId;
}

export function parseInfo(raw: string | null): ComputerInfo | undefined { try { return raw ? JSON.parse(raw) as ComputerInfo : undefined; } catch { return undefined; } }

export function listComputers(userId: string): Computer[] {
  return ownedComputers(userId).map(row => {
    const connectionId = ensureConnection(row.id);
    const connection = db.prepare("SELECT enabled, tool_definitions FROM mcp_connections WHERE id = ?").get(connectionId) as { enabled: number; tool_definitions: string };
    const info = parseInfo(row.info);
    return { id: row.id, name: row.name, kind: row.kind, online: computerOnline(row.id), info, outdated: outdatedComputer(info?.server_version), shared: row.shared === 1, createdAt: row.created_at, ...(row.last_seen_at ? { lastSeenAt: row.last_seen_at } : {}), connectionId, enabled: connection.enabled === 1, toolDefinitions: connection.tool_definitions };
  });
}
/** Whether the account has a computer, and whether it is connected (unknown for one registered by address and key). */
export function computerPresence(userId: string): { online?: boolean } | undefined {
  const row = db.prepare("SELECT url FROM mcp_connections WHERE user_id = ? AND kind = 'vm'").get(userId) as { url: string } | undefined;
  return row && (row.url.startsWith(LINK_SCHEME) ? { online: computerOnline(new URL(row.url).hostname) } : {});
}
/** Computers this account installed for someone who has not opened the link yet. */
export const listUnclaimed = (userId: string) => (db.prepare("SELECT * FROM computers WHERE created_by = ? AND user_id IS NULL ORDER BY created_at").all(userId) as ComputerRow[]).map(row => ({ id: row.id, name: row.name, kind: row.kind, online: computerOnline(row.id), createdAt: row.created_at, inviteExpiresAt: row.invite_expires_at || undefined }));

export function updateComputer(userId: string, id: string, input: Record<string, unknown>) {
  const row = ownedComputer(userId, id), connectionId = ensureConnection(id);
  db.transaction(() => {
    if (input.name !== undefined) db.prepare("UPDATE computers SET name = ? WHERE id = ?").run(cleanName(input.name, row.name), id);
    if (typeof input.shared === "boolean") db.prepare("UPDATE computers SET shared = ? WHERE id = ?").run(input.shared ? 1 : 0, id);
    if (typeof input.enabled === "boolean") db.prepare("UPDATE mcp_connections SET enabled = ?, updated_at = ? WHERE id = ?").run(input.enabled ? 1 : 0, now(), connectionId);
    if (["full", "trimmed", "on_demand"].includes(String(input.toolDefinitions))) db.prepare("UPDATE mcp_connections SET tool_definitions = ?, updated_at = ? WHERE id = ?").run(input.toolDefinitions, now(), connectionId);
  })();
}

/** Disconnects a computer for good: its secret, its tools' permissions and every app's access go with it. */
export function removeComputer(userId: string, id: string) {
  const row = db.prepare("SELECT * FROM computers WHERE id = ? AND (user_id = ? OR (user_id IS NULL AND created_by = ?))").get(id, userId, userId) as ComputerRow | undefined;
  if (!row) throw new ComputerError("컴퓨터를 찾을 수 없습니다.", 404);
  db.transaction(() => {
    if (row.connection_id && row.user_id) rememberRemoved(row.user_id, row.connection_id);
    if (row.connection_id) db.prepare("DELETE FROM mcp_connections WHERE id = ? AND kind = 'vm'").run(row.connection_id);
    db.prepare("DELETE FROM computers WHERE id = ?").run(id);
  })();
  computerLinks().get(id)?.close("This computer was disconnected in NeuralNetUI.");
}

export function saveComputerInfo(id: string, info: unknown) {
  const text = JSON.stringify(info);
  if (info && typeof info === "object" && text.length < 16_000) db.prepare("UPDATE computers SET info = ?, last_seen_at = ? WHERE id = ?").run(text, now(), id);
}
export const touchComputer = (id: string) => db.prepare("UPDATE computers SET last_seen_at = ? WHERE id = ?").run(now(), id);
