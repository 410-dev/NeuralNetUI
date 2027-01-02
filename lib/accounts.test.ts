import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { cookieOf, request } from "./testing/app-loader.ts";

const { dataDir, db } = await import("./database.ts");
const auth = await import("./auth.ts");
const plans = await import("./plans.ts");
const { readConfig, writeConfig } = await import("./config.ts");
const { signUp } = await import("./signup.ts");
const { auditLogPage } = await import("./audit-log.ts");
const routes = {
  setup: await import("../app/api/auth/setup/route.ts"), login: await import("../app/api/auth/login/route.ts"), password: await import("../app/api/auth/password/route.ts"),
  config: await import("../app/api/config/route.ts"), users: await import("../app/api/users/route.ts"), user: await import("../app/api/users/[id]/route.ts"), sessions: await import("../app/api/users/[id]/sessions/route.ts"),
  log: await import("../app/api/system/audit-log/route.ts"), plan: await import("../app/api/plans/[id]/route.ts"), plans: await import("../app/api/plans/route.ts"),
};
const PASSWORD = "Correct-Horse-1", stamp = new Date().toISOString();
const post = (url: string, body: unknown, cookie?: string, address?: string) => request(url, { method: "POST", body, cookie, address });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const login = (username: string, password = PASSWORD, address?: string) => routes.login.POST(post("/api/auth/login", { username, password }, undefined, address));
const idOf = (username: string) => (db.prepare("SELECT id FROM users WHERE username = ?").get(username) as { id: string } | undefined)?.id || "";

test("the first account needs the code from the server", async () => {
  const create = (setupCode?: string) => routes.setup.POST(post("/api/auth/setup", { username: "root", password: PASSWORD, setupCode }));
  for (const wrong of [undefined, "", "AAAA-BBBB-CCCC"]) { const response = await create(wrong); assert.deepEqual([response.status, (await response.json()).code], [403, "setup-code"]); }
  const file = path.join(dataDir, "setup-code.txt"), code = readFileSync(file, "utf8").trim();
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal((await create(code.toLowerCase().replaceAll("-", " "))).status, 201);
  assert.equal(existsSync(file), false);
  assert.equal((await create(code)).status, 409);
});

const cookies: Record<string, string> = {};
test("administrators and users for the tests below", async () => {
  cookies.root = cookieOf(await login("root"));
  for (const [username, role] of [["adam", "admin"], ["auditor", "admin"], ["alice", "user"], ["bob", "user"]]) assert.equal((await routes.users.POST(post("/api/users", { username, password: PASSWORD, role }, cookies.root))).status, 201);
  db.prepare("UPDATE users SET audit_enabled = 1 WHERE username = 'auditor'").run();
  for (const name of ["adam", "auditor", "alice"]) cookies[name] = cookieOf(await login(name));
});

test("guesses sent together are limited like guesses one after the other", async () => {
  const guesses = await Promise.all(Array.from({ length: 30 }, (_, index) => login("bob", index === 29 ? PASSWORD : `wrong-${index}`, "9.9.9.9")));
  assert.deepEqual([401, 429, 200].map(status => guesses.filter(response => response.status === status).length), [5, 25, 0]);
  assert.equal((await login("bob", PASSWORD, "8.8.8.8")).status, 200);
});

test("an unknown name costs as much as a wrong password", async () => {
  const time = async (name: string, address: string) => { const start = performance.now(); assert.equal((await login(name, "wrong-password", address)).status, 401); return performance.now() - start; };
  await time("alice", "7.7.7.1");
  const known = await time("alice", "7.7.7.2"), unknown = await time("nobody-here", "7.7.7.3");
  assert.ok(unknown > known / 4, `${unknown} ms against ${known} ms`);
});

test("sign-ups count before they are checked, also those that only ask for a name", async () => {
  await writeConfig({ ...await readConfig(), policies: { ...(await readConfig()).policies, signup: "open" } });
  const together = await Promise.allSettled(Array.from({ length: 12 }, (_, index) => signUp({ username: `new-${index}`, password: PASSWORD }, "5.5.5.5")));
  assert.equal(together.filter(item => item.status === "fulfilled").length, 5);
  for (let index = 0; index < 20; index++) await assert.rejects(signUp({ username: "alice", password: PASSWORD }, "5.5.5.6"), /사용 중/);
  await assert.rejects(signUp({ username: "alice", password: PASSWORD }, "5.5.5.6"), /너무 많습니다/);
  await assert.rejects(signUp({ username: "short-pass", password: "x" }, "5.5.5.7"), /8자/);
  db.prepare("INSERT INTO signup_requests(id, username, display_name, password_hash, created_at) VALUES ('w', 'waiting', 'W', ?, ?)").run(await auth.hashPassword(PASSWORD), stamp);
  assert.deepEqual([(await login("waiting")).status, (await login("waiting", "wrong-password")).status], [403, 401]);
});

function connectApp(user: string) {
  const id = idOf(user);
  db.prepare("INSERT OR IGNORE INTO oauth_clients(id, name, redirect_uris, auth_method, created_at) VALUES ('c', 'App', '[]', 'none', ?)").run(stamp);
  db.pragma("foreign_keys = OFF");
  db.prepare("INSERT INTO computer_grants(id, user_id, computer_id, client_id, app_name, refresh_hash, refresh_expires_at, created_at) VALUES (?, ?, 'pc', 'c', 'App', 'h', '2999', ?)").run(`grant-${user}`, id, stamp);
  db.pragma("foreign_keys = ON");
  return () => (db.prepare("SELECT (SELECT COUNT(*) FROM computer_grants WHERE user_id = @id) AS apps, (SELECT COUNT(*) FROM sessions WHERE user_id = @id) AS sessions").get({ id }) as { apps: number; sessions: number });
}
test("a new password ends the sign-ins and the connected apps", async () => {
  const left = connectApp("alice");
  const response = await routes.password.PUT(request("/api/auth/password", { method: "PUT", body: { currentPassword: PASSWORD, newPassword: `${PASSWORD}-2` }, cookie: cookies.alice }));
  assert.equal(response.status, 200); assert.deepEqual(left(), { apps: 0, sessions: 0 });
});

test("an administrator can sign an account out, but not someone above", async () => {
  await login("bob", PASSWORD, "8.8.8.8");
  const left = connectApp("bob"), end = async (who: string, target: string) => (await routes.sessions.DELETE(request("/", { method: "DELETE", cookie: cookies[who] }), params(idOf(target)))).status;
  assert.equal(await end("adam", "bob"), 200); assert.deepEqual(left(), { apps: 0, sessions: 0 });
  assert.deepEqual([await end("adam", "root"), await end("adam", "auditor"), await end("alice", "bob")], [403, 403, 401]);
});

test("only the superadmin deletes an auditor; the log names who is gone and their files go too", async () => {
  const remove = async (who: string, target: string) => (await routes.user.DELETE(request("/", { method: "DELETE", cookie: cookies[who] }), params(idOf(target)))).status;
  assert.equal(await remove("adam", "auditor"), 403);
  const bob = idOf("bob"), profile = path.join(dataDir, "browser-profiles", bob, "app-1"), cookieFile = path.join(dataDir, "youtube-cookies", `${bob}.txt`);
  mkdirSync(profile, { recursive: true }); mkdirSync(path.dirname(cookieFile), { recursive: true }); writeFileSync(path.join(profile, "cookies"), "x"); writeFileSync(cookieFile, "x");
  assert.equal(await remove("adam", "bob"), 200);
  assert.deepEqual([existsSync(path.dirname(profile)), existsSync(cookieFile)], [false, false]);
  const [entry] = auditLogPage({ query: "user.delete" }).entries;
  assert.deepEqual([entry.actor?.username, entry.target, JSON.parse(entry.detail!)], ["adam", null, { id: bob, username: "bob", role: "user" }]);
});

test("the log is paged, searchable and the superadmin's only", async () => {
  const read = (who: string, query = "") => routes.log.GET(request(`/api/system/audit-log${query}`, { cookie: cookies[who] }));
  assert.equal((await read("adam")).status, 403);
  const first = await (await read("root", "?pageSize=2&page=1")).json(), second = await (await read("root", "?pageSize=2&page=2")).json();
  assert.ok(first.total > 4 && first.pageCount === Math.ceil(first.total / 2)); assert.equal(first.entries.length, 2); assert.ok(first.entries[1].id > second.entries[0].id);
  const created = await (await read("root", `?q=user.create&userId=${idOf("auditor")}`)).json();
  assert.deepEqual(created.entries.map((entry: { target: { username: string } }) => entry.target.username), ["auditor"]);
  assert.equal((await (await read("root", "?q=%25")).json()).total, 0, "% is a character, not a wildcard");
});

test("editing a plan leaves individual storage alone, and the log shows what changed", async () => {
  const [plan] = plans.listPlans(), id = idOf("alice"), adam = idOf("adam"), MB = 1024 ** 2;
  const quota = (user: string) => (db.prepare("SELECT storage_quota_bytes AS bytes FROM users WHERE id = ?").get(user) as { bytes: number }).bytes;
  const save = async (change: object) => (await routes.plan.PUT(request("/", { method: "PUT", body: { ...plans.getPlan(plan.id)!, ...change }, cookie: cookies.root }), params(plan.id))).status;
  db.prepare("UPDATE users SET storage_quota_bytes = ? WHERE id = ?").run(5000 * MB, id);
  db.prepare("INSERT INTO uploads(id, name, mime_type, size, created_at, user_id) VALUES ('big', 'big', 'x/y', ?, ?, ?)").run(2000 * MB, stamp, id);
  assert.equal(await save({ name: "Renamed" }), 200, "someone above the plan's size does not block other edits");
  assert.equal(quota(id), 5000 * MB);
  assert.equal(await save({ storageQuotaBytes: 700 * MB }), 200);
  assert.deepEqual([quota(id), quota(adam)], [5000 * MB, 700 * MB]);
  db.prepare("INSERT INTO uploads(id, name, mime_type, size, created_at, user_id) VALUES ('mid', 'mid', 'x/y', ?, ?, ?)").run(650 * MB, stamp, adam);
  assert.equal(await save({ storageQuotaBytes: 600 * MB }), 409);
  assert.equal(await save({}), 200);
  const changes = auditLogPage({ query: "plan.update" }).entries.map(entry => JSON.parse(entry.detail!).changed);
  assert.deepEqual(changes, [{ storageQuotaBytes: 700 * MB }, { name: "Renamed" }], "a save without a change is not logged");
});

test("token use is added up per model with the plan's weights, and slots do not outlive the server", () => {
  const [plan] = plans.listPlans(), id = idOf("alice");
  plans.savePlan({ ...plan, servedModelIds: ["m"], modelWeights: { m: 2 }, tokenLimits: [{ durationSeconds: 3600, tokenLimit: 100, tokenScope: "both" }] }, plan.id);
  for (let index = 0; index < 3; index++) plans.recordTokenUsage(id, index ? "m" : "other", 5, 10);
  const status = plans.assertPlanAccess(id, "m");
  assert.equal(status.windows[0].usedTokens, 15 + 2 * 30);
  assert.equal(plans.remainingPlanOutputTokens(id, "m", status), Math.floor(25 / 2));
  plans.acquirePlanAdmission(id, "m");
  assert.throws(() => plans.acquirePlanAdmission(id, "m"), /진행 중/);
  assert.equal(plans.releaseAllPlanAdmissions(), 1);
  assert.doesNotThrow(() => plans.acquirePlanAdmission(id, "m"));
});
