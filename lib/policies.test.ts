import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_POLICIES, effectivePolicies, policiesFor } from "./policies.ts";
import { assertLoginAllowed, clientAddress, limited, noteLoginFailure } from "./login-limit.ts";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-policies-test-"));
const { db } = await import("./database.ts");
const usage = await import("./storage-usage.ts");

test("organization mode closes exports and downloads unless an administrator chose otherwise", () => {
  assert.deepEqual(effectivePolicies({ organizationMode: false }), { ...DEFAULT_POLICIES, allowChatExport: true, allowStorageExport: true, allowStorageDownload: true });
  const strict = effectivePolicies({ organizationMode: true, policies: { ...DEFAULT_POLICIES, allowStorageDownload: true } });
  assert.deepEqual([strict.allowChatExport, strict.allowStorageExport, strict.allowStorageDownload], [false, false, true]);
  assert.equal(policiesFor({ organizationMode: true }, "admin").allowChatExport, true);
});

test("the fifth wrong password locks that account from that address", async () => {
  const request = (ip: string) => new Request("http://x/", { headers: { "x-nnui-client-address": ip } });
  const wrong = () => limited("Kim", request("1.1.1.1"), async () => { throw Object.assign(new Error("wrong"), { status: 401 }); });
  for (let index = 0; index < 5; index++) await assert.rejects(wrong(), /wrong/);
  await assert.rejects(wrong(), /5회 실패/);
  await assert.rejects(limited("kim", request("1.1.1.1"), async () => "right"), /5회 실패/, "even the right one waits");
  assert.equal(await limited("kim", request("2.2.2.2"), async () => "right"), "right", "the owner elsewhere is not locked out");
  assert.doesNotThrow(() => assertLoginAllowed("kim", "1.1.1.1", Date.now() + 11 * 60_000));
  for (let index = 0; index < 25; index++) noteLoginFailure("lee", `9.9.9.${index}`);
  assert.throws(() => assertLoginAllowed("lee", "8.8.8.8"), /실패/, "guessing from many addresses");
  assert.equal(clientAddress(new Request("http://x/")), "direct");
});

test("chat sizes follow inserts, edits and deletions, and count toward the quota", () => {
  const stamp = new Date().toISOString();
  db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, storage_quota_bytes, created_at, updated_at) VALUES ('u', 'u', 'x', 'u', 'user', 1048576, ?, ?)").run(stamp, stamp);
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO conversations(id, title, model_id, active_branch_id, created_at, updated_at, user_id) VALUES ('c', 't', 'm', 'b', ?, ?, 'u')").run(stamp, stamp);
  const add = (id: string, content: string) => db.prepare("INSERT INTO messages(id, conversation_id, revision_group_id, role, content, created_at) VALUES (?, 'c', ?, 'user', ?, ?)").run(id, id, content, stamp);
  add("1", "안녕"); add("2", "abc");
  const base = usage.chatBytes("u");
  assert.ok(base >= 9);
  db.prepare("UPDATE messages SET content = 'abcdef' WHERE id = '2'").run(); assert.equal(usage.chatBytes("u"), base + 3);
  db.prepare("DELETE FROM messages WHERE id = '2'").run(); assert.equal(usage.chatBytes("u"), base - 3);
  assert.doesNotThrow(() => usage.assertRoomForChat("u"));
  add("3", "x".repeat(1024 * 1024)); assert.throws(() => usage.assertRoomForChat("u"), /가득/);
  db.prepare("INSERT INTO app_config(id, value, updated_at) VALUES (1, ?, ?)").run(JSON.stringify({ policies: { chatsCountTowardStorage: false } }), stamp);
  assert.equal(usage.usedStorageBytes("u"), 0); assert.doesNotThrow(() => usage.assertRoomForChat("u"));
  db.pragma("foreign_keys = ON");
  db.prepare("DELETE FROM conversations WHERE id = 'c'").run();
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM conversation_sizes").get() as { n: number }).n, 0);
});
