import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Conversation } from "./types.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "neural-chat-routes-test-"));
process.env.NEURAL_CHAT_DATA_DIR = path.join(root, "data"); process.env.NEURAL_CHAT_SECRETS_DIR = path.join(root, "secrets");
await import("./testing/app-modules.ts");
const { db } = await import("./database.ts");
const { createSession } = await import("./auth" as string) as typeof import("./auth");
type Handler = (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;
const list = await import("../app/api/conversations/route" as string) as Record<"GET" | "POST" | "DELETE", Handler>;
const one = await import("../app/api/conversations/[id]/route" as string) as Record<"GET" | "PUT" | "PATCH" | "DELETE", Handler>;
const file = await import("../app/api/uploads/[id]/route" as string) as Record<"GET", Handler>;
const audit = await import("../app/api/users/[id]/audit/route" as string) as Record<"GET", Handler>;
const { saveTextFile } = await import("./uploads.ts");
test.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

const stamp = new Date().toISOString();
const cookieOf = (id: string, role = "user") => {
  db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?, ?)").run(id, id, id, role, stamp, stamp);
  const session = createSession(id, new Request("http://localhost/")) as unknown;
  const text = typeof session === "string" ? session : JSON.stringify(session);
  return /neural_chat_session=[^;"]+/.exec(text)?.[0] ?? `neural_chat_session=${(session as { token?: string }).token}`;
};
const cookie = cookieOf("owner"), boss = cookieOf("boss", "superadmin");
const call = async (handler: Handler, id: string, { body, query = "", as = cookie, method = "GET" }: { body?: unknown; query?: string; as?: string; method?: string } = {}) => {
  const response = await handler(new Request(`http://localhost/x${query}`, { method, headers: { cookie: as, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { params: Promise.resolve({ id }) });
  return { status: response.status, headers: response.headers, body: response.status === 204 ? undefined : await response.clone().json().catch(() => response.text()) };
};
const chat = (id: string, content: string, extra: Partial<Conversation> = {}): Conversation => ({ id, title: id, modelId: "m", activeBranchId: `${id}-b`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `${id}-b`, name: "Main", messages: [{ id: `${id}-1`, role: "user", content, createdAt: stamp }], createdAt: stamp, updatedAt: stamp }], ...extra });

test("a page saves with the revision it loaded, and is told when that is old", async () => {
  const created = await call(list.POST, "", { body: chat("c1", "one"), method: "POST" });
  assert.equal(created.status, 201); assert.equal(created.body.revision, 1);
  const loaded = (await call(one.GET, "c1")).body; assert.equal(loaded.revision, 1);
  const saved = await call(one.PUT, "c1", { body: { ...loaded, modelId: "n" }, method: "PUT" });
  assert.equal(saved.status, 200); assert.equal(saved.body.revision, 2);
  for (const revision of [1, undefined, "2", 99]) {
    const refused = await call(one.PUT, "c1", { body: { ...loaded, revision }, method: "PUT" });
    assert.equal(refused.status, 409); assert.equal(refused.body.code, "stale"); assert.ok(refused.body.error);
  }
  assert.equal((await call(list.POST, "", { body: chat("c1", "again"), method: "POST" })).body.code, "stale", "creating is no way around it");
  assert.equal((await call(one.PUT, "c2", { body: chat("c2", "new"), method: "PUT" })).status, 200);
  assert.equal((await call(one.PATCH, "c1", { body: { pinned: true }, method: "PATCH" })).body.revision, 2);
  assert.equal((await call(one.PATCH, "c1", { body: { systemPromptOverrides: { m: { p: "x" } } }, method: "PATCH" })).body.revision, 3);
});

test("nothing is saved over a running reply", async () => {
  const jobs = (globalThis as { neuralChatJobs?: Map<string, unknown> }).neuralChatJobs!;
  jobs.set("c1", { status: "running", userId: "owner" });
  try {
    const refused = await call(one.PUT, "c1", { body: (await call(one.GET, "c1")).body, method: "PUT" });
    assert.deepEqual([refused.status, refused.body.code], [409, "replying"]);
  } finally { jobs.delete("c1"); }
});

test("loading the list leaves another tab's temporary chat; deleting it ends it", async () => {
  await call(list.POST, "", { body: chat("t1", "x", { temporary: true }), method: "POST" });
  const ids = (await call(list.GET, "", { query: "?keepTemporary=other" })).body.conversations.map((item: { id: string }) => item.id).sort();
  assert.deepEqual(ids, ["c1", "c2"]); assert.equal((await call(one.GET, "t1")).status, 200);
  assert.equal((await call(one.DELETE, "t1", { method: "DELETE" })).status, 204); assert.equal((await call(one.GET, "t1")).status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) FROM conversations WHERE id = 't1'").pluck().get(), 0);
});

test("an SVG that got into storage is a download for its owner and for the auditor", async () => {
  const stored = await saveTextFile("x.txt", "text", "<svg/>", "owner"); db.prepare("UPDATE uploads SET mime_type = 'image/svg+xml' WHERE id = ?").run(stored.id);
  db.prepare("INSERT INTO audit_unlocks(id, actor_user_id, target_user_id, reason, created_at, expires_at) VALUES ('a', 'boss', 'owner', 'r', ?, ?)").run(stamp, new Date(Date.now() + 60_000).toISOString());
  for (const reply of [await call(file.GET, stored.id), await call(audit.GET, "owner", { query: `?download=media-file&uploadId=${stored.id}&inline=1`, as: boss })]) {
    assert.equal(reply.status, 200); assert.match(reply.headers.get("content-disposition")!, /^attachment/); assert.match(reply.headers.get("content-security-policy")!, /sandbox/);
  }
  assert.equal((await call(audit.GET, "owner", { query: `?download=media-file&uploadId=${stored.id}&inline=1` })).status, 403);
});

test("all chats are exported one by one, with the index first", async () => {
  const response = await list.GET(new Request("http://localhost/x?download=archive&reasoning=0", { headers: { cookie } }), { params: Promise.resolve({ id: "" }) });
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.equal(response.status, 200); assert.equal(bytes.length, Number(response.headers.get("content-length")));
  assert.ok(bytes.indexOf("chats.json") > 0 && bytes.indexOf("chats.json") < bytes.indexOf("chats/c1-c1.json"));
});

test("a bulk deletion that finds another number of chats than the person agreed to deletes nothing", async () => {
  const mine = cookieOf("cleaner");
  for (const id of ["k1", "k2", "k3"]) assert.equal((await call(list.POST, "", { body: chat(id, "x"), method: "POST", as: mine })).status, 201);
  const left = async () => (await call(list.GET, "", { query: "?manage=1", as: mine })).body.total;
  const refused = await call(list.DELETE, "", { body: { filter: { query: "", inactiveHours: 0 }, expected: 1 }, method: "DELETE", as: mine });
  assert.deepEqual([refused.status, refused.body.code, await left()], [409, "changed", 3]);
  const done = await call(list.DELETE, "", { body: { filter: { query: "", inactiveHours: 0 }, expected: 3 }, method: "DELETE", as: mine });
  assert.deepEqual([done.status, done.body.deleted, [...done.body.ids].sort(), await left()], [200, 3, ["k1", "k2", "k3"], 0]);
});
