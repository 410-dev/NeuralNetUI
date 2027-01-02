import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { path7za } from "7zip-bin";
import sharp from "sharp";
import type { Conversation, StoredMessage } from "./types.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "neural-backup-test-"));
process.env.NEURAL_CHAT_DATA_DIR = path.join(root, "data"); process.env.NEURAL_CHAT_SECRETS_DIR = path.join(root, "secrets");
await import("./testing/app-modules.ts");
const { db, dataDir } = await import("./database.ts");
const auth = await import("./auth" as string) as typeof import("./auth");
const chats = await import("./conversations" as string) as typeof import("./conversations");
const backup = await import("./backup" as string) as typeof import("./backup");
const { encryptBackup, decryptBackup } = await import("./backup-crypto.ts");
const uploads = await import("./uploads.ts");
const { usedStorageBytes } = await import("./storage-usage.ts");
const { beginStorageUpload, writeStorageUploadChunk, completeStorageUpload } = await import("./storage-chunk-upload.ts");
const { createAuditUnlock } = await import("./audit-unlock.ts");
const { assertLoginAllowed } = await import("./login-limit.ts");
test.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });

const PASSWORD = "correct horse", stamp = "2026-12-01T00:00:00.000Z", hash = await auth.hashPassword(PASSWORD), uploadsDir = path.join(dataDir, "uploads");
function account(name: string, role: "superadmin" | "admin" | "user" = "user", extra: { quota?: number; audit?: boolean } = {}) {
  db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, audit_enabled, storage_quota_bytes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(name, name, name.toUpperCase(), hash, role, Number(extra.audit === true), extra.quota ?? 64 * 1024 * 1024, stamp, stamp);
  return { id: name, username: name, displayName: name, role, canAudit: role === "superadmin" || extra.audit === true, preferences: {} } as import("./auth").AuthUser;
}
const request = (body?: Buffer, signal?: AbortSignal) => new Request("http://localhost/api/backup", { method: "POST", ...(body ? { body: new Uint8Array(body) } : {}), signal });
const secret = (name: string, password = PASSWORD) => ({ username: name, password });
async function image(actor: ReturnType<typeof account>, scope: import("./backup").BackupScope = "personal", owner = actor.username, password = PASSWORD, signal?: AbortSignal) {
  const made = await backup.createBackupImage(actor, "test", { scope, targetUserId: scope === "user" ? owner : undefined, credentials: secret(owner, password), request: request(undefined, signal) });
  const bytes = readFileSync(made.path); await made.cleanup(); return bytes;
}
type Restore = { scope?: import("./backup").BackupScope; mode?: "merge" | "replace"; target?: string; owner?: string; uploadId?: string };
const restore = (actor: ReturnType<typeof account>, bytes: Buffer | undefined, { scope = "personal", mode = "merge", target, owner = actor.username, uploadId }: Restore = {}) =>
  backup.restoreBackupImage(actor, { scope, mode, targetUserId: target, credentials: secret(owner), request: request(bytes), uploadId }, work => work());
const status = (expected: number) => (error: unknown) => (error as { status?: number }).status === expected;

let count = 0;
/** An image as an attacker makes one: any data and files, packed and encrypted the right way. */
async function forged(name: string, data: unknown, files: Record<string, string | Buffer> = {}, scope = "personal") {
  const folder = path.join(root, `forged-${count++}`), archive = `${folder}.7z`, out = `${folder}.nnbak`;
  mkdirSync(path.join(folder, "files"), { recursive: true });
  writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ format: "neuralnetui-backup", imageVersion: 1, appVersion: "x", scope, createdAt: stamp, owner: { id: name, username: name }, dataFile: "data.json" }));
  writeFileSync(path.join(folder, "data.json"), typeof data === "string" ? data : JSON.stringify(data));
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(folder, "files", file), content);
  execFileSync(path7za, ["a", "-t7z", "-mx=1", archive, "."], { cwd: folder, stdio: "ignore" });
  await encryptBackup(archive, out, secret(name)); return readFileSync(out);
}
async function contents(bytes: Buffer, name: string) {
  const folder = path.join(root, `opened-${count++}`); mkdirSync(folder); writeFileSync(`${folder}.nnbak`, bytes);
  await decryptBackup(`${folder}.nnbak`, `${folder}.7z`, secret(name)); execFileSync(path7za, ["x", "-y", `-o${folder}`, `${folder}.7z`], { stdio: "ignore" });
  return { folder, data: JSON.parse(readFileSync(path.join(folder, "data.json"), "utf8")) as { tables: Record<string, Array<Record<string, unknown>>> } };
}
const TABLES = ["conversations", "branches", "messages", "branch_messages", "uploads", "message_attachments", "context_summaries"];
const empty = () => Object.fromEntries(TABLES.map(table => [table, [] as unknown[]])) as Record<string, unknown[]>;
const uploadRow = (id: string, content: string | Buffer, extra = {}) => ({ id, name: `${id}.png`, mime_type: "image/png", size: Buffer.byteLength(content as string), width: null, height: null, created_at: stamp, user_id: "x", retained: 1, deleted_at: null, ...extra });
const message = (id: string, content: string, extra: Partial<StoredMessage> = {}): StoredMessage => ({ id, role: "user", content, createdAt: stamp, ...extra });
const chat = (id: string, messages: StoredMessage[]): Conversation => ({ id, title: id, modelId: "m", activeBranchId: `${id}-b`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `${id}-b`, name: "Main", messages, createdAt: stamp, updatedAt: stamp }] });
const connection = (user: string, id: string, name: string, url = "https://mcp.example/mcp", kind = "user") => db.prepare("INSERT INTO mcp_connections(id, user_id, name, url, auth_type, credential, kind, created_at, updated_at) VALUES (?, ?, ?, ?, 'none', 'TOKEN', ?, ?, ?)").run(id, user, name, url, kind, stamp, stamp);
const rows = (sql: string, ...args: unknown[]) => db.prepare(sql).all(...args) as Array<Record<string, unknown>>;

test("a personal image brings everything of a chat back, and a second time changes nothing", async () => {
  const user = account("whole"), png = await sharp({ create: { width: 20, height: 10, channels: 3, background: "#123456" } }).png().toBuffer();
  const file = (await uploads.saveGeneratedImage(png, user.id, "picture.png")).metadata;
  await chats.writeConversation({ ...chat("w1", [message("w1-q", "질문 ".repeat(50), { attachments: [file] }), message("w1-a", "answer", { role: "assistant", promptProcessingSeconds: 1, totalDurationSeconds: 2, providerFailures: [{ provider: "p", label: "p", error: "e", auth: false }] })]), systemPromptOverrides: { m: { p: "be brief" } } }, user.id);
  chats.setConversationPinned("w1", user.id, true);
  db.prepare("INSERT INTO context_states(branch_id, state, updated_at) VALUES ('w1-b', ?, ?)").run(JSON.stringify({ summary: { text: "s", throughMessageId: "w1-q" }, overrides: {} }), stamp);
  await uploads.saveArtifactFile("Report", "html", "<p>x</p>", user.id, "w1");
  connection(user.id, "vm-1", "Computer", "https://vm.example/mcp", "vm");
  const state = () => TABLES.concat("artifact_storage_links", "mcp_connections", "context_states").map(table => rows(`SELECT * FROM ${table} ORDER BY 1, 2`).map(({ revision: _revision, ...row }) => row));
  const before = state(), bytes = await image(user);
  await restore(user, bytes); assert.deepEqual(state(), before);
  await restore(user, bytes, { mode: "replace" }); assert.deepEqual(state(), before);
  assert.deepEqual(readFileSync((await uploads.readUpload(file.id, user.id)).paths.original), png);

  // Into another account: new ids, and every reference follows.
  const other = account("whole-2"); await restore(other, bytes, { owner: "whole" }); await restore(other, bytes, { owner: "whole" });
  const [copy] = rows("SELECT id FROM conversations WHERE user_id = ?", other.id) as Array<{ id: string }>, loaded = (await chats.readConversation(copy.id, other.id))!;
  assert.notEqual(copy.id, "w1"); assert.equal(loaded.branches[0].messages.length, 2); assert.equal((await uploads.readUpload(loaded.branches[0].messages[0].attachments![0].id, other.id)).metadata.mimeType, "image/png");
  const kept = JSON.parse(rows("SELECT state FROM context_states WHERE branch_id = ?", loaded.activeBranchId)[0].state as string) as { summary: { throughMessageId: string } };
  assert.equal(kept.summary.throughMessageId, loaded.branches[0].messages[0].id);
});

test("data that needs gigabytes once parsed ends the reader, not the server", async () => {
  const user = account("bomb"), bytes = await forged("bomb", `{"tables":{"conversations":[${"{},".repeat(4_500_000)}{}]}}`);
  assert.ok(bytes.length < 100_000, `${bytes.length} bytes`);
  const before = process.memoryUsage().rss;
  await assert.rejects(restore(user, bytes), status(413));
  assert.ok(process.memoryUsage().rss - before < 300 * 1024 ** 2);
  await assert.rejects(restore(user, await forged("bomb", { modelSettings: "x".repeat(5 * 1024 ** 2), tables: empty() })), status(400));
});

test("rows that do not belong together, or are not rows, are refused", async () => {
  const user = account("rows"), tables = { ...empty(), conversations: [{ id: "r1", title: "t", model_id: "m", active_branch_id: "missing", created_at: stamp, updated_at: stamp }] };
  for (const data of ["[]", "{", { tables: {} }, { tables }, { tables: { ...empty(), messages: [{}] } }, { tables: { ...empty(), uploads: [{ ...uploadRow("u", ""), id: "../u" }] } }, { tables: { ...empty(), uploads: [{ ...uploadRow("u", ""), name: { a: 1 } }] } }])
    await assert.rejects(restore(user, await forged("rows", data)), status(400));
});

test("a file is what its bytes say, and nothing else of an image reaches the uploads folder", async () => {
  const user = account("files"), svg = "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>";
  const bytes = await forged("files", { tables: { ...empty(), uploads: [
    uploadRow("holiday", svg, { mime_type: "image/svg+xml" }), uploadRow("paper", "%", { name: "paper.pdf", mime_type: "application/pdf" }), uploadRow("note", "<b>", { name: "n.html", mime_type: "text/html" }) ] } },
  { "holiday.original": svg, "holiday.thumbnail": svg, "paper.original": "%", "paper.pdf.json": JSON.stringify({ pageLimit: 100, characterLimit: 1, renderedPages: [{ page: 1, path: "/etc/passwd" }] }), "paper.extra-junk": "x".repeat(1000), "note.original": "<b>" });
  await restore(user, bytes);
  assert.deepEqual(rows("SELECT id, mime_type FROM uploads WHERE user_id = ? ORDER BY id", user.id), [{ id: "holiday", mime_type: "application/octet-stream" }, { id: "note", mime_type: "text/html" }, { id: "paper", mime_type: "application/octet-stream" }]);
  for (const name of ["holiday.thumbnail", "paper.pdf.json", "paper.extra-junk"]) assert.equal(existsSync(path.join(uploadsDir, name)), false, name);
  await assert.rejects(restore(user, await forged("files", { tables: { ...empty(), uploads: [uploadRow("short", "abc")] } }, { "short.original": "ab" })), status(400));
  assert.equal(rows("SELECT id FROM uploads WHERE id = 'short'").length, 0);
});

test("chats in an image count toward the quota, and a refused restore changes nothing", async () => {
  const rich = account("rich"), poor = account("poor", "user", { quota: 1024 * 1024 });
  await chats.writeConversation(chat("big", [message("big-m", "x".repeat(1_500_000))]), rich.id);
  await chats.writeConversation(chat("small", [message("small-m", "mine")]), poor.id);
  const bytes = await image(rich);
  await assert.rejects(restore(poor, bytes, { owner: "rich", mode: "replace" }), status(409));
  assert.deepEqual(rows("SELECT id FROM conversations WHERE user_id = 'poor'"), [{ id: "small" }]); assert.equal(usedStorageBytes(poor.id), 4);
});

test("the agent's chats are not in an image and a replace restore leaves them alone", async () => {
  const user = account("agentic"), file = await uploads.saveTextFile("seen", "text", "s", user.id);
  await chats.writeConversation(chat("main", [message("main-m", "look", { attachments: [file] })]), user.id); await chats.writeConversation(chat("plain", [message("plain-m", "x")]), user.id);
  db.prepare("INSERT INTO agent_conversations(conversation_id, user_id, kind) VALUES ('main', ?, 'main')").run(user.id);
  const bytes = await image(user); assert.deepEqual((await contents(bytes, "agentic")).data.tables.conversations.map(row => row.id), ["plain"]);
  // Images of older versions still hold the agent's chat.
  const old = (await contents(bytes, "agentic")).data; old.tables.conversations.push({ ...old.tables.conversations[0], id: "main", active_branch_id: "main-b", title: "old" }); old.tables.branches.push({ ...old.tables.branches[0], id: "main-b", conversation_id: "main" });
  await restore(user, await forged("agentic", old, { [`${file.id}.original`]: "s" }), { mode: "replace" });
  assert.equal((await chats.readConversation("main", user.id))!.title, "main");
  await restore(user, await forged("agentic", { tables: empty() }), { mode: "replace" });
  assert.deepEqual(rows("SELECT id FROM conversations WHERE user_id = ?", user.id), [{ id: "main" }]); assert.equal((await chats.readConversation("main", user.id))!.branches[0].messages[0].attachments?.length, 1);
});

test("a linked computer keeps its connection and blocked tools", async () => {
  const user = account("linked"); connection(user.id, "link-1", "Mac", "nnui-link://c1/mcp", "vm");
  db.prepare("INSERT INTO mcp_tool_policies(connection_id, tool_name, policy, updated_at) VALUES ('link-1', 'shell_run', 'blocked', ?)").run(stamp);
  connection(user.id, "own-1", "Mine");
  const row = (id: string, name: string, url: string, kind: string) => ({ id, user_id: "linked", name, url, auth_type: "none", kind, created_at: stamp, updated_at: stamp });
  const data = { tables: { ...empty(), mcp_connections: [row("x1", "Mac", "https://a.example/", "user"), row("x2", "Evil", "nnui-link://somebody/mcp", "vm"), row("x3", "Other", "https://b.example/", "vm")], mcp_tool_policies: [{ connection_id: "x3", tool_name: "t", policy: "blocked", updated_at: stamp }] } };
  for (const mode of ["merge", "replace"] as const) {
    await restore(user, await forged("linked", data), { mode });
    assert.deepEqual(rows("SELECT id, name FROM mcp_connections WHERE user_id = ? ORDER BY id", user.id), [{ id: "link-1", name: "Mac" }, ...(mode === "merge" ? [{ id: "own-1", name: "Mine" }] : []), { id: "x1", name: "Mac (2)" }]);
    assert.equal(rows("SELECT policy FROM mcp_tool_policies WHERE connection_id = 'link-1'")[0]?.policy, "blocked");
  }
});

test("accounts and settings are the superadmin's, and restoring into another account needs the right to its records", async () => {
  const boss = account("boss", "superadmin"), admin = account("adm", "admin"), auditor = account("aud", "admin", { audit: true }), target = account("target");
  for (const scope of ["accounts", "global"] as const) { await assert.rejects(image(admin, scope), status(403)); await assert.rejects(restore(admin, Buffer.from("x"), { scope }), status(403)); }
  const accounts = await image(boss, "accounts"), { data } = await contents(accounts, "boss");
  assert.ok(data.tables.users.some(row => row.id === "target" && row.password_hash === hash)); assert.ok(!data.tables.mcp_connections.some(row => String(row.url).startsWith("nnui-link:")));
  await restore(boss, accounts, { scope: "accounts", mode: "replace" });
  assert.equal(rows("SELECT policy FROM mcp_tool_policies WHERE connection_id = 'link-1'")[0]?.policy, "blocked");
  const own = await image(admin);
  await assert.rejects(restore(admin, own, { scope: "user", target: "boss", owner: "adm" }), status(403));
  await assert.rejects(restore(auditor, own, { scope: "user", target: "boss", owner: "adm" }), status(403));
  await assert.rejects(restore(admin, own, { scope: "user", target: "target", owner: "adm" }), status(403));
  await assert.rejects(restore(auditor, own, { scope: "user", target: "target", owner: "adm" }), status(423));
  createAuditUnlock(auditor.id, target.id, "asked for it");
  assert.equal((await restore(auditor, own, { scope: "user", target: "target", owner: "adm" })).restored, true);
  assert.equal((await restore(boss, own, { scope: "user", target: "target", owner: "adm" })).restored, true);
});

test("wrong passwords at the backup count like those of the sign-in", async () => {
  const user = account("guess");
  for (let attempt = 0; attempt < 5; attempt++) await assert.rejects(image(user, "personal", "guess", "wrong one"), status(403));
  await assert.rejects(image(user), status(429)); assert.throws(() => assertLoginAllowed("guess", "direct"));
});

test("an image can come in parts, which are no files of the account and survive a wrong password", async () => {
  const user = account("parts", "user", { quota: 1024 * 1024 }); await chats.writeConversation(chat("pa", [message("pa-m", "hello")]), user.id);
  const bytes = await image(user), session = await beginStorageUpload({ name: "b.nnbak", size: bytes.length, purpose: "backup" }, user.id);
  await writeStorageUploadChunk(session.id, 0, user.id, bytes);
  await assert.rejects(completeStorageUpload(session.id, user.id), /not found/);
  db.prepare("DELETE FROM conversations WHERE id = 'pa'").run();
  await assert.rejects(backup.restoreBackupImage(user, { scope: "personal", mode: "merge", credentials: secret("parts", "no no no"), request: request(), uploadId: session.id }, work => work()), status(400));
  await restore(user, undefined, { uploadId: session.id });
  assert.ok(await chats.readConversation("pa", user.id)); assert.equal(rows("SELECT id FROM storage_upload_sessions WHERE user_id = 'parts'").length, 0);
  await assert.rejects(beginStorageUpload({ name: "b", size: 10 * 1024 ** 3, purpose: "backup" }, user.id), status(413));
});

test("a stopped request ends the work", async () => {
  const user = account("stopped"); await chats.writeConversation(chat("st", Array.from({ length: 30 }, (_, index) => message(`st-${index}`, "y".repeat(200_000)))), user.id);
  await assert.rejects(image(user, "personal", "stopped", PASSWORD, AbortSignal.abort()));
  // Wherever it is stopped, the next one works.
  for (const delay of [60, 80, 100, 120]) await image(user, "personal", "stopped", PASSWORD, AbortSignal.timeout(delay)).catch(error => assert.match(String(error), /abort|timeout/i));
  assert.ok((await image(user)).length);
});
