// Single sign-on against a production build and a small OpenID Connect server made here: connecting, linking accounts,
// signing in, first-time people, groups, confirming oneself, the mobile app's way round, and people being shut out.
//
//   npm run build && node scripts/test-sso-integration.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = text => createHash("sha256").update(text).digest("base64url");
const until = async (what, check) => { for (let index = 0; index < 100; index++) { if (await check()) return; await delay(100); } throw new Error(`Never happened: ${what}`); };

// ---- the SSO server
const { publicKey, privateKey } = await generateKeyPair("RS256"), foreign = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(publicKey), kid: "k1", alg: "RS256", use: "sig" };
const people = {
  amy: { sub: randomUUID(), preferred_username: "amy", name: "Amy", login_id: "amy@example.com", tenant_id: "t1", tenant_name: "Example", groups: [] },
  mallory: { sub: randomUUID(), preferred_username: "boss", name: "Mallory", login_id: "boss@evil.example", tenant_id: "t2", tenant_name: "Evil", groups: ["nnui-admins"] },
  newbie: { sub: randomUUID(), preferred_username: "quiet", name: "New Quiet", login_id: "quiet@example.com", tenant_id: "t1", tenant_name: "Example", groups: [] },
  boss: { sub: randomUUID(), preferred_username: "theboss", name: "Boss", login_id: "theboss@example.com", tenant_id: "t1", tenant_name: "Example", groups: [] },
};
let current = "amy", signedInAt, requests = [], scopes = [];
const codes = new Map(), refreshes = new Map(), connects = new Map(), refused = new Set(), credentials = { id: "", secret: "" };
const idToken = (name, extra) => new SignJWT({ ...people[name], sid: `sid-${name}`, ...extra }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(issuer).setAudience(credentials.id).setIssuedAt().setExpirationTime("1h").sign(privateKey);
const provider = http.createServer(async (request, response) => {
  const url = new URL(request.url, issuer), send = (status, body) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(body)); };
  let text = ""; for await (const chunk of request) text += chunk;
  const form = new URLSearchParams(text);
  requests.push(url.pathname);
  if (url.pathname === "/.well-known/openid-configuration") return send(200, { issuer, authorization_endpoint: `${issuer}/oauth2/auth`, token_endpoint: `${issuer}/oauth2/token`, jwks_uri: `${issuer}/jwks`, scopes_supported: ["openid", "profile", "groups", "offline_access"], response_types_supported: ["code"], subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], code_challenge_methods_supported: ["S256"] });
  if (url.pathname === "/jwks") return send(200, { keys: [jwk] });
  if (url.pathname === "/connect/token") {
    const known = connects.get(form.get("code")); connects.delete(form.get("code"));
    if (!known || known !== hash(form.get("code_verifier") || "")) return send(400, { error: "invalid_grant" });
    Object.assign(credentials, { id: `app-${randomUUID()}`, secret: randomBytes(16).toString("hex") });
    return send(200, { issuer, client_id: credentials.id, client_secret: credentials.secret, status: "active" });
  }
  if (url.pathname === "/oauth2/token") {
    const [id, secret] = Buffer.from((request.headers.authorization || "").slice(6), "base64").toString().split(":").map(decodeURIComponent);
    if (id !== credentials.id || secret !== credentials.secret) return send(401, { error: "invalid_client" });
    let name, nonce, extra = {};
    if (form.get("grant_type") === "refresh_token") { name = refreshes.get(form.get("refresh_token")); refreshes.delete(form.get("refresh_token")); if (!name || refused.has(name)) return send(400, { error: "invalid_grant" }); }
    else {
      const known = codes.get(form.get("code")); codes.delete(form.get("code"));
      if (!known || known.challenge !== hash(form.get("code_verifier") || "") || known.redirect !== form.get("redirect_uri")) return send(400, { error: "invalid_grant" });
      ({ name, nonce } = known); extra = { signed_in_at: known.signedInAt };
    }
    const refresh = randomUUID(); refreshes.set(refresh, name);
    return send(200, { access_token: "x", token_type: "bearer", expires_in: 3600, refresh_token: refresh, id_token: await idToken(name, { ...extra, ...(nonce ? { nonce } : {}) }) });
  }
  send(404, {});
});
provider.listen(0, "127.0.0.1"); await once(provider, "listening");
const issuer = `http://127.0.0.1:${provider.address().port}`;
/** What a person's browser does at the SSO server: signs in there as `current` and is sent back. */
function visit(address) {
  const url = new URL(address);
  assert.equal(url.origin, issuer); assert.equal(url.pathname, "/oauth2/auth"); assert.equal(url.searchParams.get("code_challenge_method"), "S256"); assert.equal(url.searchParams.get("client_id"), credentials.id);
  scopes = url.searchParams.get("scope").split(" ");
  const code = randomUUID(); codes.set(code, { name: current, nonce: url.searchParams.get("nonce"), challenge: url.searchParams.get("code_challenge"), redirect: url.searchParams.get("redirect_uri"), signedInAt: signedInAt ?? Math.floor(Date.now() / 1000) });
  return { back: `${url.searchParams.get("redirect_uri")}?${new URLSearchParams({ code, state: url.searchParams.get("state") })}`, prompt: url.searchParams.get("prompt") };
}
const logoutToken = (name, { key = privateKey, extra = {} } = {}) => new SignJWT({ sid: `sid-${name}`, events: { "http://schemas.openid.net/event/backchannel-logout": {} }, ...extra }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(issuer).setAudience(credentials.id).setSubject(people[name].sub).setIssuedAt().setExpirationTime("2m").setJti(randomUUID()).sign(key);

// ---- NeuralNetUI
const probe = http.createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening"); const { port } = probe.address(); await new Promise(resolve => probe.close(resolve));
const root = `http://127.0.0.1:${port}`, data = await mkdtemp(path.join(os.tmpdir(), "neural-sso-"));
let server, logs = "";
const env = { ...process.env, NEURAL_CHAT_HOST: "127.0.0.1", PORT: String(port), NEURAL_CHAT_DATA_DIR: data }; delete env.NEURAL_CHAT_DB_PATH;
async function start() { server = spawn(process.execPath, ["scripts/start-server.mjs", "start"], { env, stdio: ["ignore", "pipe", "pipe"] }); for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-12000); }); await until("the server starts", async () => (await fetch(`${root}/api/auth/status`).catch(() => ({}))).ok); }
const stop = async () => { if (!server || server.exitCode !== null) return; server.kill(); await Promise.race([once(server, "exit"), delay(5000)]); };

/** A browser: keeps cookies, and leaves SameSite=Strict ones out when another site sent it here. */
class Browser {
  jar = new Map();
  async go(route, { method = "GET", body, crossSite = false, headers = {} } = {}) {
    const url = new URL(route, root), cookie = [...this.jar].filter(([, item]) => url.pathname.startsWith(item.path) && !(crossSite && item.strict)).map(([name, item]) => `${name}=${item.value}`).join("; ");
    const response = await fetch(url, { method, redirect: "manual", headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...rest] = line.split("; "), [name, ...value] = pair.split("="), attribute = key => rest.find(item => item.startsWith(`${key}=`))?.slice(key.length + 1);
      assert.ok(rest.includes("HttpOnly"), line);
      if (attribute("Max-Age") === "0") this.jar.delete(name); else this.jar.set(name, { value: value.join("="), path: attribute("Path"), strict: attribute("SameSite") === "Strict" });
    }
    return response;
  }
  async json(route, options) { const response = await this.go(route, options), value = await response.json().catch(() => ({})); assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(value)}`); return value; }
  async signedIn() { return (await this.json("/api/auth/status")).user?.username; }
  /** Follows a started flow through the SSO server and back, and returns where the browser ends. */
  async through(address) { const { back } = visit(address), response = await this.go(back, { crossSite: true }); return response.headers.get("location").replace(root, ""); }
  async sso(back = "/") { const response = await this.go(`/api/auth/sso/start?return=${encodeURIComponent(back)}`); assert.equal(response.status, 303); return this.through(response.headers.get("location")); }
  async ask(body) { return (await this.json("/api/auth/sso/start", { method: "POST", body })).url; }
}
const account = async browser => browser.json("/api/auth/sso/account");
const asUser = async (username, password = "User-Password-2026") => { const browser = new Browser(); await browser.json("/api/auth/login", { method: "POST", body: { username, password } }); return browser; };

try {
  await start();
  const admin = new Browser(); await admin.json("/api/auth/setup", { method: "POST", body: { username: "boss", displayName: "Boss", password: "Boss-Password-2026" } });
  for (const [username, role] of [["quiet", "user"], ["other", "user"], ["helper", "admin"]]) await admin.json("/api/users", { method: "POST", body: { username, displayName: username, password: "User-Password-2026", role } });
  const quiet = await asUser("quiet"), other = await asUser("other"), helper = await asUser("helper");
  const setting = body => admin.json("/api/system/sso", { method: "POST", body });

  // -- off by default
  assert.equal((await new Browser().json("/api/auth/status")).sso, false);
  assert.equal((await new Browser().go("/api/auth/sso/start")).headers.get("location"), "/#sso=off");
  assert.deepEqual(await account(quiet), { available: false, hasPassword: true, confirmed: false });
  assert.equal((await quiet.go("/api/system/sso")).status, 403);
  assert.equal((await helper.go("/api/system/sso", { method: "POST", body: { action: "connect", issuer, origins: [root] } })).status, 403, "an administrator who is not the super administrator cannot choose the SSO server");

  // -- connecting: the answer must be ours, and the secret is never shown
  const connect = async (change = {}) => {
    const { url } = await setting({ action: "connect", issuer, origins: [root, "https://second.example"] }), asked = new URL(url);
    assert.equal(asked.origin + asked.pathname, `${issuer}/connect`); assert.deepEqual(asked.searchParams.getAll("redirect_uri"), [`${root}/api/auth/sso/callback`, "https://second.example/api/auth/sso/callback"]);
    const code = randomUUID(); connects.set(code, asked.searchParams.get("code_challenge"));
    const response = await admin.go(`${asked.searchParams.get("return_to")}?${new URLSearchParams({ code, state: asked.searchParams.get("state"), iss: issuer, ...change })}`, { crossSite: true });
    return response.headers.get("location").replace(root, "");
  };
  const quietLogs = console.error; console.error = () => {};
  assert.equal(await connect({ state: "other" }), "/#sso=connect-failed"); assert.equal(await connect({ iss: "https://evil.example" }), "/#sso=connect-failed"); assert.equal(await connect({ code: "wrong" }), "/#sso=connect-failed");
  assert.equal(await connect({ error: "access_denied" }), "/#sso=connect-denied");
  assert.equal((await admin.json("/api/system/sso")).connected, false);
  assert.equal(await connect(), "/#sso=connected");
  const view = await admin.json("/api/system/sso");
  assert.ok(view.enabled && view.connected && !JSON.stringify(view).includes(credentials.secret) && !("clientSecret" in view));
  const db = new Database(path.join(data, "neural-chat.sqlite3"));
  assert.ok(!db.prepare("SELECT value FROM sso_settings").get().value.includes(credentials.secret), "encrypted in the database");
  assert.equal((await new Browser().json("/api/auth/status")).sso, true);

  // -- nobody is matched by name; linking is done by the person, signed in here
  current = "newbie";
  assert.equal(await new Browser().sso(), "/#sso=unlinked", "the same username proves nothing");
  assert.ok(scopes.includes("offline_access"));
  current = "amy";
  assert.equal((await new Browser().go("/api/auth/sso/start", { method: "POST", body: { kind: "link" } })).status, 401);
  assert.equal(await quiet.through(await quiet.ask({ kind: "link" })), "/#sso=linked");
  assert.equal((await account(quiet)).linked.loginId, "amy@example.com");
  assert.equal(await other.through(await other.ask({ kind: "link" })), "/#sso=taken");
  const amy = new Browser();
  assert.equal(await amy.sso("/chat/abc?x=1#computer=code"), "/chat/abc?x=1#computer=code"); assert.equal(await amy.signedIn(), "quiet");
  assert.equal(await new Browser().sso("//evil.example/x"), "/"); assert.equal(await new Browser().sso("/\\evil.example"), "/");
  people.amy.preferred_username = "renamed"; people.amy.login_id = "renamed@example.com";
  const renamed = new Browser(); await renamed.sso(); assert.equal(await renamed.signedIn(), "quiet", "a new name is still the same person"); assert.equal((await account(renamed)).linked.loginId, "renamed@example.com");

  // -- answers that do not belong
  const victim = new Browser(), begun = (await victim.go("/api/auth/sso/start")).headers.get("location"), { back } = visit(begun);
  assert.match((await new Browser().go(back, { crossSite: true })).headers.get("location"), /#sso=expired$/, "another browser");
  const changed = new URL(back); changed.searchParams.set("state", "x");
  const tampered = new Browser(); tampered.jar = new Map(victim.jar); assert.match((await tampered.go(changed.href, { crossSite: true })).headers.get("location"), /#sso=failed$/);
  const kept = new Map(victim.jar); assert.equal((await victim.go(back, { crossSite: true })).headers.get("location"), `${root}/`);
  const again = new Browser(); again.jar = kept; assert.match((await again.go(back, { crossSite: true })).headers.get("location"), /#sso=failed$/, "a code works once"); assert.equal(await again.signedIn(), undefined);
  // An address the SSO server does not know moves to the first one.
  assert.equal((await new Browser().go("/api/auth/sso/start?return=%2Fx", { headers: { "x-forwarded-host": "lan.example", "x-forwarded-proto": "https" } })).headers.get("location"), `${root}/api/auth/sso/start?return=%2Fx`);

  // -- groups: only of the chosen tenancy
  assert.equal((await admin.go("/api/system/sso", { method: "POST", body: { action: "update", adminGroup: "nnui-admins" } })).status, 409, "the tenancy comes from the administrator's own SSO account");
  current = "boss"; assert.equal(await admin.through(await admin.ask({ kind: "link" })), "/#sso=linked");
  await setting({ action: "update", adminGroup: "nnui-admins" });
  current = "mallory"; await other.through(await other.ask({ kind: "link" })); const mallory = new Browser(); await mallory.sso();
  assert.equal((await mallory.json("/api/config")).account.role, "user", "the same group name in another tenancy");
  current = "amy"; people.amy.groups = ["nnui-admins"]; await amy.sso(); assert.equal((await amy.json("/api/config")).account.role, "admin");
  people.amy.groups = []; await amy.sso(); assert.equal((await amy.json("/api/config")).account.role, "user");
  await helper.go("/api/auth/sso/account"); assert.equal((await helper.json("/api/config")).account.role, "admin");

  // -- first-time people
  current = "newbie"; await setting({ action: "update", newcomers: "request" });
  assert.equal(await new Browser().sso(), "/#sso=requested"); assert.equal(await new Browser().sso(), "/#sso=waiting");
  const [request] = (await admin.json("/api/users/signups")).requests; assert.deepEqual([request.username, request.ssoLoginId], ["quiet-2", "quiet@example.com"]);
  await admin.json("/api/users/signups", { method: "POST", body: { id: request.id, accept: true } });
  const newbie = new Browser(); assert.equal(await newbie.sso(), "/"); assert.equal(await newbie.signedIn(), "quiet-2");
  assert.equal((await account(newbie)).hasPassword, false);
  assert.equal((await new Browser().go("/api/auth/login", { method: "POST", body: { username: "quiet-2", password: "none" } })).status, 401);
  people.extra = { ...people.newbie, sub: randomUUID(), preferred_username: "한글", login_id: "x@example.com" }; current = "extra"; await setting({ action: "update", newcomers: "open" });
  const extra = new Browser(); await extra.sso(); const users = (await admin.json("/api/users")).total; await extra.sso(); assert.equal((await admin.json("/api/users")).total, users, "one account, however often they sign in");

  // -- a password for an account without one: only right after signing in again
  current = "newbie";
  const password = body => newbie.go("/api/auth/password", { method: "PUT", body });
  assert.equal((await newbie.go("/api/auth/sso/account", { method: "DELETE" })).status, 409, "the only way in stays");
  assert.equal((await password({ newPassword: "Fresh-Password-1" })).status, 403);
  signedInAt = Math.floor(Date.now() / 1000) - 3600; assert.equal(await newbie.through(await newbie.ask({ kind: "confirm" })), "/#sso=stale"); signedInAt = undefined;
  current = "amy"; assert.equal(await newbie.through(await newbie.ask({ kind: "confirm" })), "/#sso=other-account"); current = "newbie";
  const url = await newbie.ask({ kind: "confirm" }); assert.equal(visit(url).prompt, "login");
  assert.equal(await newbie.through(url), "/#sso=confirmed");

  // -- shut out while there is no password: sessions, and what runs without one
  const newbieId = db.prepare("SELECT id FROM users WHERE username = 'quiet-2'").get().id, stamp = new Date().toISOString(), computer = "pc-abcdefghij";
  const columns = db.prepare("PRAGMA table_info(computers)").all().filter(column => column.notnull && column.dflt_value === null || ["id", "user_id"].includes(column.name));
  db.prepare(`INSERT INTO computers(${columns.map(item => item.name).join(",")}, shared) VALUES (${columns.map(() => "?").join(",")}, 1)`).run(...columns.map(item => item.name === "id" ? computer : item.name === "user_id" ? newbieId : item.name === "kind" ? "full" : item.type === "INTEGER" ? 0 : stamp));
  const client = await newbie.json("/api/oauth/register", { method: "POST", body: { client_name: "Claude", redirect_uris: ["https://claude.example/cb"], token_endpoint_auth_method: "none" } }), verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://claude.example/cb", code_challenge: hash(verifier), code_challenge_method: "S256", state: "s", resource: `${root}/userapi/vm/${computer}/mcp` }).toString();
  const approve = () => newbie.go("/api/oauth/authorize", { method: "POST", body: { query, allow: true } });
  assert.deepEqual((({ sso, confirmed, user }) => [sso, confirmed, user.hasPassword])(await newbie.json(`/api/oauth/authorize?${query}`)), [true, false, false]);
  assert.equal((await approve()).status, 401, "a confirmation for the password is not one for a computer");
  assert.equal(await newbie.through(await newbie.ask({ kind: "confirm", query })), `/oauth/authorize?${query}`);
  assert.equal((await newbie.json(`/api/oauth/authorize?${query}`)).confirmed, true);
  const granted = await (await approve()).json(), code = new URL(granted.redirect).searchParams.get("code"); assert.ok(code);
  assert.equal((await approve()).status, 401, "used once");
  const token = form => fetch(`${root}/api/oauth/token`, { method: "POST", body: new URLSearchParams({ client_id: client.client_id, ...form }) }), tokens = await (await token({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: "https://claude.example/cb" })).json();
  const mcp = async () => (await fetch(`${root}/userapi/vm/${computer}/mcp`, { method: "POST", headers: { authorization: `Bearer ${tokens.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) })).status;
  assert.equal(await mcp(), 200);
  const notice = async (name, options) => (await fetch(`${root}/api/auth/sso/logout`, { method: "POST", body: new URLSearchParams({ logout_token: await logoutToken(name, options) }) })).status;
  assert.equal(await notice("newbie", { key: foreign.privateKey }), 400); assert.equal(await notice("newbie", { extra: { nonce: "x" } }), 400); assert.equal(await notice("newbie", { extra: { events: {} } }), 400);
  assert.equal(await newbie.signedIn(), "quiet-2");
  assert.equal(await notice("newbie"), 200); assert.equal(await newbie.signedIn(), undefined);
  await delay(4000); assert.equal(await mcp(), 200, "only signed out there: connected apps go on");
  refused.add("newbie"); assert.equal(await notice("newbie"), 200); await until("connected apps stop", async () => await mcp() === 401);
  assert.equal((await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })).status, 503);
  refused.delete("newbie"); await newbie.sso(); assert.equal(await mcp(), 200, "and go on once the person may sign in again");
  assert.equal(await newbie.through(await newbie.ask({ kind: "confirm" })), "/#sso=confirmed");
  assert.equal((await password({ newPassword: "Fresh-Password-1" })).status, 200); assert.equal(await (await asUser("quiet-2", "Fresh-Password-1")).signedIn(), "quiet-2"); assert.equal(await newbie.signedIn(), "quiet-2");
  await newbie.json("/api/auth/sso/account", { method: "DELETE" }); await setting({ action: "update", newcomers: "blocked" }); assert.equal(await new Browser().sso(), "/#sso=unlinked");
  // Signing in with the password does not depend on the SSO server.
  current = "amy"; await amy.sso(); assert.equal(await notice("amy"), 200); assert.equal(await amy.signedIn(), undefined); assert.equal(await quiet.signedIn(), "quiet");

  // -- the mobile app: signs in through another browser, which has to allow it
  const handoff = async (app, outside, kind, allow = true) => {
    const secret = randomBytes(32).toString("base64url"), id = hash(secret), collect = () => app.go("/api/auth/sso/app", { method: "POST", body: { secret } });
    assert.equal((await collect()).status, 202);
    const started = await outside.go(`/api/auth/sso/start?app=${id}&kind=${kind}`); assert.equal(await outside.through(started.headers.get("location")), "/sso/approve");
    assert.equal(await outside.signedIn(), undefined, "the browser itself is not signed in"); assert.equal((await collect()).status, 202, "not before it is allowed");
    assert.equal((await outside.json("/api/auth/sso/approve")).app, id);
    assert.equal((await outside.go("/api/auth/sso/approve", { method: "POST", body: { allow, app: hash("another sign-in") } })).status, 400, "the answer is for the sign-in the page showed");
    await outside.json("/api/auth/sso/approve", { method: "POST", body: { allow, app: id } });
    const answer = await collect(), body = await answer.json(); assert.deepEqual(await (await collect()).json(), body, "a lost answer can be fetched again");
    return answer.ok ? body.code : body.error;
  };
  const phone = new Browser(); assert.equal(await handoff(phone, new Browser(), "login"), ""); assert.equal(await phone.signedIn(), "quiet");
  assert.equal(await handoff(new Browser(), new Browser(), "login", false), "denied");
  current = "newbie"; const app = await asUser("quiet-2", "Fresh-Password-1"); assert.equal(await handoff(app, new Browser(), "link"), "linked"); assert.equal((await account(app)).linked.loginId, "quiet@example.com");

  // -- the account image carries the links: without them an account made through SSO could not be entered any more
  current = "extra"; const extraId = db.prepare("SELECT user_id FROM sso_identities WHERE subject = ?").get(people.extra.sub).user_id;
  const secret = { "X-Backup-Credentials": encodeURIComponent(JSON.stringify({ username: "boss", password: "Boss-Password-2026" })) }, cookie = [...admin.jar].map(([name, item]) => `${name}=${item.value}`).join("; ");
  const image = await fetch(`${root}/api/backup?scope=accounts`, { headers: { cookie, ...secret } }); assert.equal(image.status, 200); const bytes = Buffer.from(await image.arrayBuffer());
  await admin.json(`/api/users/${extraId}`, { method: "DELETE" }); assert.equal(await new Browser().sso(), "/#sso=unlinked");
  for (const mode of ["merge", "replace"]) { const restored = await fetch(`${root}/api/backup`, { method: "POST", headers: { cookie, ...secret, "X-Backup-Scope": "accounts", "X-Restore-Mode": mode }, body: bytes }); assert.equal(restored.status, 200, await restored.text()); assert.equal(await new Browser().sso(), "/", mode); }
  current = "newbie";

  // -- switched off, the connection and the links stay
  await setting({ action: "update", enabled: false });
  assert.equal((await new Browser().json("/api/auth/status")).sso, false); assert.equal((await new Browser().go("/api/auth/sso/start")).headers.get("location"), "/#sso=off"); assert.equal(await (await asUser("quiet")).signedIn(), "quiet");
  await setting({ action: "update", enabled: true }); await stop(); await start(); assert.equal(await newbie.sso(), "/", "after a restart too");

  // -- the hourly check and the sign-in routes are separate copies of the code in the build: whichever reaches the SSO
  // server first, the other must still work. Only this start runs the check's five-minute clock every half second.
  await stop(); env.NODE_OPTIONS = `--import data:text/javascript,${encodeURIComponent("const real = setInterval; globalThis.setInterval = (run, ms, ...rest) => real(run, ms === 300000 ? 500 : ms, ...rest);")}`;
  const { sub } = people.newbie, checkAgain = async what => { db.prepare("UPDATE sso_identities SET checked_at = NULL WHERE subject = ?").run(sub); await until(what, () => db.prepare("SELECT checked_at FROM sso_identities WHERE subject = ?").get(sub).checked_at); };
  await start(); await checkAgain("the check after a start"); assert.equal(await newbie.sso(), "/", "signing in after the check");
  await checkAgain("the check after a sign-in"); assert.equal(await newbie.sso(), "/", "and once more");
  await stop(); if (process.env.NODE_OPTIONS === undefined) delete env.NODE_OPTIONS; else env.NODE_OPTIONS = process.env.NODE_OPTIONS;
  await start();

  // -- a database without its key: nothing breaks, it just has to be connected again
  await stop(); await rm(path.join(data, "sso.key")); await start();
  assert.equal((await admin.json("/api/system/sso")).broken, true); assert.equal((await new Browser().json("/api/auth/status")).sso, false);
  assert.equal(await connect(), "/#sso=connected"); assert.equal(await newbie.sso(), "/");
  await setting({ action: "manual", issuer, origins: [root], clientId: credentials.id, clientSecret: credentials.secret }); assert.equal(await newbie.sso(), "/");
  await setting({ action: "disconnect" }); assert.equal((await admin.json("/api/system/sso")).connected, false); assert.equal((await fetch(`${root}/api/auth/sso/logout`, { method: "POST" })).status, 404);
  console.error = quietLogs; db.close();
  console.log("SSO integration passed: connecting, linking, sign-in, first-time people, groups, confirmation, mobile app, sign-out notices, shut-out people, account image, switching off, lost key.");
} catch (error) { console.log(logs.slice(-3000)); throw error; }
finally { await stop(); provider.close(); provider.closeAllConnections(); await rm(data, { recursive: true, force: true }); }
