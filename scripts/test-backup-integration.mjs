// Backup images on a running server: every scope in both ways of restoring, damaged and foreign images, and moving to
// another installation. What they hold in detail is tested in lib/backup.test.ts.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { connection, done, PASSWORD, startApp } from "./lib/app.mjs";
import { backup, editImage, restore } from "./lib/backup.mjs";

const app = await startApp(), admin = await app.addUser("admin", { role: "admin" }), member = await app.addUser("member");
await app.connect([connection("mine", "http://127.0.0.1:9/v1", ["model"], { apiKey: "secret-key" })]);
const ownerId = app.sql(db => db.prepare("SELECT id FROM users WHERE username = 'owner'").get().id);

/** A chat with a second branch and a file, a deleted chat and a deleted file. */
async function fill(name, options) {
  const file = await app.upload(`${name}.txt`, Buffer.from(randomBytes(3000).toString("hex")), { options }), gone = await app.upload(`${name}-gone.bin`, randomBytes(300), { options });
  const chat = await app.conversation(`${name}-chat`, "model", [{ role: "user", content: "hello", attachments: [file] }, { role: "assistant", content: "hi", steps: [{ kind: "content", text: "hi" }] }], { options });
  const { revision } = await app.json(`/api/conversations/${chat.id}`, "GET", undefined, options), [main] = chat.branches;
  const fork = { ...main, id: `${name}-fork`, name: "Fork", parentBranchId: main.id, forkedFromMessageId: main.messages[1].id, messages: [main.messages[0], { ...main.messages[1], id: `${name}-fork-reply`, content: "another answer" }] };
  await app.json(`/api/conversations/${chat.id}`, "PUT", { ...chat, branches: [main, fork], activeBranchId: fork.id, revision }, options);
  await app.conversation(`${name}-deleted`, "model", "deleted", { options });
  await app.json(`/api/conversations/${name}-deleted`, "DELETE", undefined, options);
  await app.json("/api/storage", "DELETE", { ids: [gone.id] }, options);
}
await fill("owner"); await fill("admin", admin.options); await fill("member", member.options);

const hash = value => createHash("sha256").update(value).digest("hex"), uploads = path.join(app.data, "uploads");
/** Everything of an account, read from the database and the disk. A row's revision only counts writes. */
const personal = (userId, ignoredChat = "") => app.sql(db => {
  const chats = "SELECT id FROM conversations WHERE user_id = $user AND id <> $ignored", branches = `SELECT id FROM branches WHERE conversation_id IN (${chats})`, rows = sql => db.prepare(sql).all({ user: userId, ignored: ignoredChat });
  const conversations = db.prepare("SELECT * FROM conversations WHERE user_id = ? AND id <> ? ORDER BY id").all(userId, ignoredChat).map(({ revision, ...row }) => row);
  const files = db.prepare("SELECT * FROM uploads WHERE user_id = ? ORDER BY id").all(userId);
  return {
    profile: db.prepare("SELECT display_name, preferences FROM users WHERE id = ?").get(userId), conversations, files,
    branches: rows(`SELECT * FROM branches WHERE conversation_id IN (${chats}) ORDER BY id`), messages: rows(`SELECT * FROM messages WHERE conversation_id IN (${chats}) ORDER BY id`),
    order: rows(`SELECT * FROM branch_messages WHERE branch_id IN (${branches}) ORDER BY branch_id, position`),
    attached: rows(`SELECT * FROM message_attachments WHERE message_id IN (SELECT id FROM messages WHERE conversation_id IN (${chats})) ORDER BY message_id, position`),
    disk: files.flatMap(file => readdirSync(uploads).filter(name => name.startsWith(`${file.id}.`)).sort().map(name => `${name} ${hash(readFileSync(path.join(uploads, name)))}`)),
  };
});
assert.deepEqual([personal(member.id).conversations.length, personal(member.id).files.length, personal(member.id).disk.length], [2, 2, 2], "the comparison sees the deleted ones too");

// ---- an account's own image: replacing brings back exactly this, merging leaves the rest alone
for (const [name, id, cookie] of [["owner", ownerId, app.cookie], ["member", member.id, member.cookie]]) {
  const who = { owner: name, cookie }, before = personal(id), image = await backup(app, who);
  await app.json("/api/conversations", "DELETE", {}, { cookie });
  await restore(app, image, { ...who, mode: "replace" }); assert.deepEqual(personal(id), before, `${name}: replace`);
  await app.conversation(`${name}-later`, "model", "keep me", { options: { cookie } });
  await restore(app, image, { ...who, mode: "merge" }); assert.deepEqual(personal(id, `${name}-later`), before, `${name}: merge`);
  assert.equal(await app.status(`/api/conversations/${name}-later`, "GET", undefined, { cookie }), 200);
  await restore(app, image, { ...who, mode: "replace" }); assert.deepEqual(personal(id), before, `${name}: replace drops what came later`);
}

// ---- somebody's image, made and restored by the first administrator
const adminBefore = personal(admin.id), adminImage = await backup(app, { scope: "user", user: admin.id, owner: "admin" });
await app.json("/api/conversations", "DELETE", {}, admin.options);
for (const mode of ["replace", "merge"]) { await restore(app, adminImage, { scope: "user", mode, user: admin.id, owner: "admin" }); assert.deepEqual(personal(admin.id), adminBefore, `user ${mode}`); }
for (const scope of ["global", "accounts", `user&userId=${ownerId}`]) assert.equal(await app.status(`/api/backup?scope=${scope}`, "GET", undefined, { cookie: member.cookie, headers: { "X-Backup-Credentials": encodeURIComponent(JSON.stringify({ username: "member", password: PASSWORD })) } }), 403, scope);

// ---- the workspace's settings
const settings = () => app.sql(db => JSON.parse(db.prepare("SELECT value FROM app_config WHERE id = 1").get().value));
const settingsBefore = settings(), globalImage = await backup(app, { scope: "global" });
assert.equal(settingsBefore.connections[0].apiKey, "secret-key");
await app.config(value => { value.connections[0].name = "Renamed"; value.connections.push(connection("later", "http://127.0.0.1:9/v1", [])); });
await restore(app, globalImage, { scope: "global", mode: "merge" });
assert.deepEqual(settings().connections.map(item => item.id), ["mine", "later"]); assert.deepEqual(settings().connections[0], settingsBefore.connections[0]);
await restore(app, globalImage, { scope: "global", mode: "replace" });
assert.deepEqual([settings().connections, settings().models], [settingsBefore.connections, settingsBefore.models]);

// ---- all accounts: replacing removes those that came later, with their files
const accounts = () => app.sql(db => ["SELECT id, username, display_name, password_hash, role, preferences, storage_quota_bytes, trash_quota_bytes, audit_enabled, plan_id, created_at FROM users ORDER BY id", "SELECT id, name, storage_quota_bytes, served_model_ids, model_weights FROM plans ORDER BY id", "SELECT * FROM plan_token_limits ORDER BY id"].map(sql => db.prepare(sql).all()));
const accountsBefore = accounts(), accountsImage = await backup(app, { scope: "accounts" });
await app.json(`/api/users/${member.id}`, "PATCH", { displayName: "Renamed" });
const { plan } = await app.json("/api/plans", "POST", { name: "Later", storageQuotaBytes: 1024 ** 3, servedModelIds: [], tokenLimits: [{ durationSeconds: 3600, tokenLimit: 10, tokenScope: "both" }] });
const later = await app.addUser("later"); await fill("later", later.options);
const laterFiles = personal(later.id).disk.map(line => line.split(" ")[0]); assert.equal(laterFiles.length, 2);
await restore(app, accountsImage, { scope: "accounts", mode: "merge" });
const has = (table, id) => app.sql(db => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)));
assert.equal(app.sql(db => db.prepare("SELECT display_name FROM users WHERE id = ?").get(member.id).display_name), "member"); assert.ok(has("users", later.id) && has("plans", plan.id));
await restore(app, accountsImage, { scope: "accounts", mode: "replace" });
assert.deepEqual(accounts(), accountsBefore); assert.ok(!laterFiles.some(name => existsSync(path.join(uploads, name))));
// A name that now belongs to a new account: the image's person takes it over.
await app.json(`/api/users/${member.id}`, "DELETE"); await app.addUser("member", { displayName: "Somebody new" });
await restore(app, accountsImage, { scope: "accounts", mode: "merge" });
assert.deepEqual(app.sql(db => db.prepare("SELECT display_name FROM users WHERE username = 'member'").all()), [{ display_name: "member" }]);
await restore(app, accountsImage, { scope: "accounts", mode: "replace" });

// ---- what is refused, without a trace
const unchanged = accounts(), flipped = Uint8Array.from(accountsImage); flipped[flipped.length - 1] ^= 1;
const refused = (bytes, options, expected = 400) => restore(app, bytes, { mode: "replace", expected, ...options });
await refused(flipped, { scope: "accounts" });
await refused(accountsImage, { scope: "accounts", password: "wrong" });
await refused(accountsImage, { scope: "accounts", cookie: await app.login("admin") }, 403);
await refused(globalImage, { scope: "accounts" });
await refused(new Uint8Array(randomBytes(512)), { scope: "global" });
await refused(await editImage(globalImage, "owner", (data, manifest) => { manifest.imageVersion = 99; }), { scope: "global" });
assert.deepEqual(accounts(), unchanged);

// ---- a new installation, where every id is another; the image comes in parts
const other = await startApp({ account: "destination" });
const broken = await editImage(adminImage, "admin", data => { data.tables.branches.push({ ...data.tables.branches[0] }); });
await restore(other, broken, { owner: "admin", mode: "replace", expected: 409 });
const refusal = other.logs().length;
assert.deepEqual([other.sql(db => db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n), existsSync(path.join(other.data, "uploads")) ? readdirSync(path.join(other.data, "uploads")) : []], [0, []], "a refused image leaves nothing behind");
const session = await other.json("/api/storage/uploads", "POST", { name: "admin.nnbak", size: adminImage.length, purpose: "backup" });
for (let index = 0, part = session.chunkSize || adminImage.length; index * part < adminImage.length; index++) await other.json(`/api/storage/uploads/${session.id}/chunks/${index}`, "PUT", adminImage.subarray(index * part, (index + 1) * part), { headers: { "Content-Type": "application/octet-stream" } });
await restore(other, undefined, { owner: "admin", mode: "replace", upload: session.id });
for (const mode of ["merge", "replace"]) { await restore(other, globalImage, { scope: "global", mode, owner: "owner" }); await restore(other, accountsImage, { scope: "accounts", mode, owner: "owner" }); }
other.sql(db => {
  const local = db.prepare("SELECT id, role FROM users WHERE username = 'destination'").get(); assert.equal(local.role, "superadmin", "the one who restores stays");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE user_id = ?").get(local.id).n, adminBefore.conversations.length);
  for (const file of db.prepare("SELECT id, size FROM uploads WHERE user_id = ?").all(local.id)) assert.equal(readFileSync(path.join(other.data, "uploads", `${file.id}.original`)).length, file.size);
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});
await other.login("owner");
for (const line of `${app.logs()}${other.logs().slice(refusal)}`.split("\n")) assert.doesNotMatch(line, /EACCES|FOREIGN KEY|SQLITE_|Unhandled|TypeError/);
done("personal, user, global and accounts images merged and replaced, refused images, a move to another installation");
