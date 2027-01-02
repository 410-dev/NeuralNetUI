import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-computers-test-"));
const { db } = await import("./database.ts");
const computers = await import("./computers.ts");
const apps = await import("./computer-apps.ts");
const stamp = new Date().toISOString();
for (const id of ["u1", "u2", "u3"]) db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, 'x', ?, 'user', ?, ?)").run(id, id, id, stamp, stamp);
const origin = "https://nnui.example";

test("a code connects one computer to the account that made it, once", () => {
  const { code } = computers.createSetup("u1", false);
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  computers.markInstalling(code);
  assert.equal(computers.listSetups("u1")[0].stage, "installing");
  const joined = computers.joinComputer({ code: code.toLowerCase(), name: "box\u0000", kind: "full" });
  assert.throws(() => computers.joinComputer({ code }), /not valid/);
  assert.equal(computers.computerByToken(joined.token)?.id, joined.id);
  assert.equal(computers.computerByToken(`${joined.id}.wrong`), undefined);
  const [computer] = computers.listComputers("u1");
  assert.deepEqual([computer.name, computer.kind, computer.enabled, computer.online], ["box", "full", true, false]);
  assert.equal((db.prepare("SELECT url FROM mcp_connections WHERE id = ?").get(computer.connectionId) as { url: string }).url, `nnui-link://${joined.id}/mcp`);
  assert.equal(computers.listComputers("u2").length, 0);
  assert.throws(() => computers.createSetup("u1", false), /이미 연결된/);
});

test("requests reach only the owner's computer, and say so when it is off", async () => {
  const id = computers.listComputers("u1")[0].id;
  await assert.rejects(computers.computerFetch("u1")(`nnui-link://${id}/mcp`), /꺼져 있거나/);
  await assert.rejects(computers.computerFetch("u2")(`nnui-link://${id}/mcp`), /해제되었습니다/);
});

test("a computer installed for someone else goes to whoever opens its link first", () => {
  const joined = computers.joinComputer({ code: computers.createSetup("u1", true).code, name: "for a colleague", kind: "light" });
  assert.equal(computers.listUnclaimed("u1").length, 1);
  assert.equal(computers.inviteInfo(joined.invite).name, "for a colleague");
  assert.deepEqual(computers.inviteInfo(joined.invite).installedBy, { username: "u1", displayName: "u1" }, "the receiver sees who installed it");
  const renewed = computers.renewInvite("u1", joined.id);
  assert.throws(() => computers.acceptInvite("u2", joined.invite), /만료/);
  assert.throws(() => computers.acceptInvite("u1", renewed), /이미 연결된/);
  assert.equal(computers.acceptInvite("u2", renewed), joined.id);
  assert.throws(() => computers.acceptInvite("u3", renewed), /만료/);
  assert.throws(() => computers.removeComputer("u1", joined.id), /찾을 수 없습니다/, "the installer has no more say");
  assert.equal(computers.listUnclaimed("u1").length, 0);
});

const pkce = () => { const verifier = randomBytes(32).toString("base64url"); return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") }; };
const authorize = (client: string, challenge: string, computer: string, redirect = "https://claude.ai/cb") => new URLSearchParams({ response_type: "code", client_id: client, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state: "s", resource: apps.resourceUrl(origin, computer) });

test("an allowed app gets access to one computer, until it is revoked", () => {
  const id = computers.listComputers("u1")[0].id, other = computers.listComputers("u2")[0].id;
  const client = apps.registerClient({ client_name: "Claude", redirect_uris: ["https://claude.ai/cb"], token_endpoint_auth_method: "none" }).client_id;
  const { verifier, challenge } = pkce(), request = apps.readAuthorization(authorize(client, challenge, id));
  assert.throws(() => apps.approveAuthorization("u1", request, origin), /허용되어 있지 않습니다/, "sharing is off by default");
  computers.updateComputer("u1", id, { shared: true });
  assert.throws(() => apps.approveAuthorization("u2", request, origin), /계정의 것이 아닙니다/);
  const back = new URL(apps.approveAuthorization("u1", request, origin));
  assert.deepEqual([back.origin, back.searchParams.get("state"), back.searchParams.get("iss")], ["https://claude.ai", "s", origin]);
  const form = (value: Record<string, string>) => new URLSearchParams({ client_id: client, ...value });
  const code = back.searchParams.get("code")!, exchange = { grant_type: "authorization_code", code, redirect_uri: "https://claude.ai/cb" };
  assert.throws(() => apps.exchangeToken(form({ ...exchange, code_verifier: "wrong" }), null), /not valid/);
  assert.throws(() => apps.exchangeToken(form({ ...exchange, code_verifier: verifier }), null), /not valid/, "a code is tried once");
  const again = new URL(apps.approveAuthorization("u1", request, origin)).searchParams.get("code")!;
  const tokens = apps.exchangeToken(form({ ...exchange, code: again, code_verifier: verifier }), null);
  const grant = apps.grantFor(`Bearer ${tokens.access_token}`, id)!;
  assert.equal(grant.app_name, "Claude");
  assert.equal(apps.grantFor(`Bearer ${tokens.access_token}`, other), undefined, "the token opens no other computer");
  const next = apps.exchangeToken(form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }), null);
  const renew = (token: string) => apps.exchangeToken(form({ grant_type: "refresh_token", refresh_token: token }), null);
  const repeated = renew(tokens.refresh_token); // a lost answer, or a second worker, at the same moment
  assert.equal(repeated.refresh_token, next.refresh_token, "both hold the token that counts");
  const rotated = () => (db.prepare("SELECT rotated_at FROM computer_grants").get() as { rotated_at: string }).rotated_at;
  const at = new Date(Date.now() - 50_000).toISOString();
  db.prepare("UPDATE computer_grants SET rotated_at = ?").run(at); globalThis.neuralRecentRefreshes?.clear();
  renew(tokens.refresh_token);
  assert.equal(rotated(), at, "using the old token does not extend the time it may be used in");
  db.prepare("UPDATE computer_grants SET rotated_at = '2020-01-01T00:00:00.000Z'").run();
  assert.throws(() => apps.exchangeToken(form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }), null), /not valid/);
  assert.equal(apps.grantFor(`Bearer ${next.access_token}`, id), undefined, "a reused old refresh token ends the access");
});

test("apps cannot send people to addresses they did not register", () => {
  assert.throws(() => apps.registerClient({ redirect_uris: ["javascript:alert(1)"] }), /redirect_uris/);
  assert.throws(() => apps.registerClient({ redirect_uris: ["http://evil.example/cb"] }), /redirect_uris/);
  const id = computers.listComputers("u1")[0].id;
  const client = apps.registerClient({ redirect_uris: ["http://127.0.0.1/cb"], token_endpoint_auth_method: "none" }).client_id;
  assert.equal(apps.readAuthorization(authorize(client, pkce().challenge, id, "http://127.0.0.1:5123/cb")).redirectUri, "http://127.0.0.1:5123/cb");
  assert.throws(() => apps.readAuthorization(authorize(client, pkce().challenge, id, "https://claude.ai/cb")), /등록하지 않은/);
});

test("one address cannot use up the places for new apps", () => {
  const register = (address: string) => apps.registerClient({ redirect_uris: ["https://a.example/cb"], token_endpoint_auth_method: "none" }, address);
  for (let index = 0; index < 20; index++) register("6.6.6.6");
  assert.throws(() => register("6.6.6.6"), /this address/);
  const insert = db.prepare("INSERT INTO oauth_clients(id, name, redirect_uris, auth_method, created_at) VALUES (?, 'x', '[]', 'none', ?)");
  const count = () => (db.prepare("SELECT COUNT(*) AS count FROM oauth_clients").get() as { count: number }).count;
  const old = new Date(Date.now() - 2 * 3_600_000).toISOString();
  for (let index = 0; count() < 1000; index++) insert.run(`old-${index}`, old);
  register("6.6.6.7");
  assert.ok(count() < 100, "apps nobody approved within an hour make room");
  for (let index = 0; count() < 1000; index++) insert.run(`new-${index}`, stamp.replace(/^\d{4}/, "2999"));
  assert.throws(() => register("6.6.6.8"), /Too many clients/, "younger ones stay");
  db.prepare("DELETE FROM oauth_clients WHERE id LIKE 'new-%'").run();
});

test("the approval page shows where the answer really goes", () => {
  assert.deepEqual(apps.returnsTo("com.evil.app://claude.ai/callback"), { returnsTo: "com.evil.app", returnsToApp: true });
  assert.deepEqual(apps.returnsTo("https://claude.ai/callback"), { returnsTo: "claude.ai", returnsToApp: false });
});

test("the requests of other apps come from the computer's own log", async () => {
  const { recordComputerCall } = await import("./computer-calls.ts");
  const { id, connectionId } = computers.listComputers("u1")[0];
  recordComputerCall(connectionId!, "shell_run", true, 5); recordComputerCall(connectionId!, "screen_capture", true, 5, "Claude");
  assert.deepEqual(apps.listComputerCalls(id).map(call => [call.app, call.tool]), [["Claude", "screen_capture"]]);
  assert.doesNotThrow(() => apps.noteAppUse("gone"));
});

test("disconnecting removes the tools, the permissions and every app", () => {
  const { id, connectionId } = computers.listComputers("u1")[0];
  computers.removeComputer("u1", id);
  assert.equal(db.prepare("SELECT 1 FROM mcp_connections WHERE id = ?").get(connectionId), undefined);
  assert.equal(computers.listComputers("u1").length, 0);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM computer_grants").get() as { count: number }).count, 0);
});

test("the version NeuralNetUI expects is the one it hands out, and older computers are told apart", async () => {
  const { readFileSync } = await import("node:fs");
  const { outdatedComputer, VM_SERVER_VERSION } = await import("./computers.ts");
  assert.equal(/^VERSION = "([^"]+)"$/m.exec(readFileSync(new URL("../vm-agent/neuralnetui_vm.py", import.meta.url), "utf8"))?.[1], VM_SERVER_VERSION);
  assert.deepEqual(["1.4.0", "1.4.12", VM_SERVER_VERSION, "2.0.0", undefined].map(outdatedComputer), [true, true, false, false, false]);
});
