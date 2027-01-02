import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-mcp-oauth-test-"));
const { db } = await import("./database.ts");
const oauth = await import("./mcp-oauth.ts");
const { mcpOAuthPreset } = await import("./mcp-oauth-presets.ts");

// The tests replace the global fetch; the network rules have their own tests in lib/net.
oauth.configureOAuthNetwork(() => (input, init) => fetch(input, init));
const stamp = new Date().toISOString();
db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("u1", "oauth-user", "x", "U", "user", stamp, stamp);
const preset = mcpOAuthPreset("https://gmailmcp.googleapis.com/mcp/v1")!;
const config = { clientId: "cid", clientSecret: "secret", authorizationUrl: preset.authorizationUrl, tokenUrl: preset.tokenUrl, scopes: preset.scopes };
db.prepare("INSERT INTO mcp_connections(id,user_id,name,description,url,auth_type,credential,enabled,tool_timeout_seconds,kind,oauth,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
  .run("m1", "u1", "Gmail", "", "https://gmailmcp.googleapis.com/mcp/v1", "oauth", "", 1, 20, "user", JSON.stringify(config), stamp, stamp);

test("Google presets fill endpoints and per-product scopes", () => {
  assert.equal(preset.tokenUrl, "https://oauth2.googleapis.com/token");
  assert.ok(preset.scopes.includes("https://www.googleapis.com/auth/gmail.modify"));
  assert.ok(mcpOAuthPreset("https://calendarmcp.googleapis.com/mcp/v1")!.scopes.includes("https://www.googleapis.com/auth/calendar.events"));
  assert.equal(mcpOAuthPreset("https://example.com/mcp"), undefined);
});

test("sign-in: PKCE authorization URL, code exchange, renewal before expiry", async () => {
  await assert.rejects(oauth.oauthAccessToken("m1"), /로그인되지 않았습니다/);
  const url = new URL(await oauth.startOAuth("u1", "m1", "https://nnui.example/api/mcp-connections/oauth/callback", "browser-1"));
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("prompt"), "consent");
  assert.ok(url.searchParams.get("scope")!.includes("gmail.readonly"));
  const calls: URLSearchParams[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const body = new URLSearchParams(String(init?.body)); calls.push(body);
    const refresh = body.get("grant_type") === "refresh_token";
    return new Response(JSON.stringify({ access_token: refresh ? "access-2" : "access-1", ...(refresh ? {} : { refresh_token: "refresh-1" }), expires_in: 3600 }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    await oauth.finishOAuth(url.searchParams.get("state")!, "the-code", { browser: "browser-1" });
    assert.equal(calls[0].get("grant_type"), "authorization_code");
    assert.equal(calls[0].get("client_secret"), "secret");
    assert.ok(calls[0].get("code_verifier"));
    await assert.rejects(oauth.finishOAuth(url.searchParams.get("state")!, "again", { browser: "browser-1" }), /만료/);   // one-time state
    assert.equal(await oauth.oauthAccessToken("m1"), "access-1");
    assert.equal(calls.length, 1);
    // about to expire: renewed once even when asked twice at the same time
    const row = db.prepare("SELECT oauth FROM mcp_connections WHERE id='m1'").get() as { oauth: string };
    db.prepare("UPDATE mcp_connections SET oauth=? WHERE id='m1'").run(JSON.stringify({ ...JSON.parse(row.oauth), expiresAt: Date.now() + 10_000 }));
    const [a, b] = await Promise.all([oauth.oauthAccessToken("m1"), oauth.oauthAccessToken("m1")]);
    assert.equal(a, "access-2"); assert.equal(b, "access-2");
    assert.equal(calls.filter(call => call.get("grant_type") === "refresh_token").length, 1);
    assert.equal(calls.at(-1)!.get("refresh_token"), "refresh-1");
    const saved = JSON.parse((db.prepare("SELECT oauth FROM mcp_connections WHERE id='m1'").get() as { oauth: string }).oauth);
    assert.equal(saved.refreshToken, "refresh-1");   // kept when the renewal returns none
  } finally { globalThis.fetch = realFetch; }
});

test("auto: discovery from the 401, client registration, resource indicator and a re-registration for a new address", async () => {
  db.prepare("INSERT INTO mcp_connections(id,user_id,name,description,url,auth_type,credential,enabled,tool_timeout_seconds,kind,oauth,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("m2", "u1", "Journal", "", "https://journal.example/mcp", "oauth", "", 1, 20, "user", JSON.stringify({ auto: true, clientId: "", authorizationUrl: "", tokenUrl: "", scopes: [] }), stamp, stamp);
  const seen: Array<{ url: string; method: string; body?: string }> = [];
  let registrations = 0;
  const realFetch = globalThis.fetch;
  const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json", ...headers } });
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input); const method = init?.method || "GET"; seen.push({ url, method, body: init?.body ? String(init.body) : undefined });
    if (url === "https://journal.example/mcp") return json({ error: "unauthorized" }, 401, { "WWW-Authenticate": 'Bearer error="invalid_token", resource_metadata="https://journal.example/.well-known/oauth-protected-resource/mcp", scope="journal"' });
    if (url === "https://journal.example/.well-known/oauth-protected-resource/mcp") return json({ resource: "https://journal.example/mcp", authorization_servers: ["https://journal.example"], scopes_supported: ["journal"] });
    if (url === "https://journal.example/.well-known/oauth-authorization-server") return json({ issuer: "https://journal.example", authorization_endpoint: "https://journal.example/oauth/authorize", token_endpoint: "https://journal.example/oauth/token", registration_endpoint: "https://journal.example/oauth/register", token_endpoint_auth_methods_supported: ["none", "client_secret_post"] });
    if (url === "https://journal.example/oauth/register") { registrations++; const meta = JSON.parse(String(init?.body)); return json({ client_id: `jc_${registrations}`, redirect_uris: meta.redirect_uris, token_endpoint_auth_method: meta.token_endpoint_auth_method }, 201); }
    if (url === "https://journal.example/oauth/token") return json({ access_token: "jo_1", refresh_token: "jr_1", expires_in: 3600 });
    return json({}, 404);
  }) as typeof fetch;
  try {
    const url = new URL(await oauth.startOAuth("u1", "m2", "https://nnui.example/api/mcp-connections/oauth/callback", "browser-1"));
    assert.equal(url.origin + url.pathname, "https://journal.example/oauth/authorize");
    assert.equal(url.searchParams.get("client_id"), "jc_1");
    assert.equal(url.searchParams.get("resource"), "https://journal.example/mcp");
    assert.equal(url.searchParams.get("scope"), "journal");
    const registration = JSON.parse(seen.find(call => call.url.endsWith("/oauth/register"))!.body!);
    assert.deepEqual(registration.redirect_uris, ["https://nnui.example/api/mcp-connections/oauth/callback"]);
    assert.equal(registration.token_endpoint_auth_method, "none");
    await oauth.finishOAuth(url.searchParams.get("state")!, "code-1", { browser: "browser-1" });
    const exchange = new URLSearchParams(seen.find(call => call.url.endsWith("/oauth/token"))!.body!);
    assert.equal(exchange.get("client_id"), "jc_1"); assert.equal(exchange.get("client_secret"), null); assert.equal(exchange.get("resource"), "https://journal.example/mcp");
    assert.equal(await oauth.oauthAccessToken("m2"), "jo_1");
    // Same address: no second registration. Another address: registers again and starts signed out.
    await oauth.startOAuth("u1", "m2", "https://nnui.example/api/mcp-connections/oauth/callback", "browser-1"); assert.equal(registrations, 1);
    await oauth.startOAuth("u1", "m2", "https://other.example/api/mcp-connections/oauth/callback", "browser-1"); assert.equal(registrations, 2);
    await assert.rejects(oauth.oauthAccessToken("m2"), /로그인되지 않았습니다/);
  } finally { globalThis.fetch = realFetch; }
});

test("auto: a server without registration says to enter a client by hand", async () => {
  db.prepare("INSERT INTO mcp_connections(id,user_id,name,description,url,auth_type,credential,enabled,tool_timeout_seconds,kind,oauth,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("m3", "u1", "NoDcr", "", "https://nodcr.example/mcp", "oauth", "", 1, 20, "user", JSON.stringify({ auto: true, clientId: "", authorizationUrl: "", tokenUrl: "", scopes: [] }), stamp, stamp);
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input);
    if (url === "https://nodcr.example/.well-known/oauth-protected-resource/mcp") return new Response(JSON.stringify({ authorization_servers: ["https://auth.nodcr.example"] }), { status: 200 });
    if (url === "https://auth.nodcr.example/.well-known/oauth-authorization-server") return new Response(JSON.stringify({ authorization_endpoint: "https://auth.nodcr.example/a", token_endpoint: "https://auth.nodcr.example/t" }), { status: 200 });
    if (url === "https://nodcr.example/mcp") return new Response("", { status: 401 });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try { await assert.rejects(oauth.startOAuth("u1", "m3", "https://nnui.example/cb", "browser-1"), /자동 클라이언트 등록을 지원하지 않습니다/); }
  finally { globalThis.fetch = realFetch; }
});

function connection(id: string, url: string, oauthRecord: object = { auto: true, clientId: "", authorizationUrl: "", tokenUrl: "", scopes: [] }, credential = "") {
  db.prepare("INSERT INTO mcp_connections(id,user_id,name,description,url,auth_type,credential,enabled,tool_timeout_seconds,kind,oauth,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, "u1", id, "", url, "oauth", credential, 1, 20, "user", JSON.stringify(oauthRecord), stamp, stamp);
}
/** Runs `work` with fetch answered from a table of addresses; anything else is a 404. */
async function withFetch(answers: Record<string, () => Promise<Response> | Response>, work: () => Promise<void>) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => answers[String(input)]?.() ?? new Response("{}", { status: 404 })) as typeof fetch;
  try { await work(); } finally { globalThis.fetch = realFetch; }
}
const json = (value: unknown, status = 200) => () => new Response(JSON.stringify(value), { status });

test("a server cannot ask for another service's token, and the sign-in server must name itself", async () => {
  connection("m4", "https://hostile.example/mcp"); connection("m5", "https://mixed.example/mcp");
  const honest = { issuer: "https://honest.example", authorization_endpoint: "https://honest.example/a", token_endpoint: "https://honest.example/t", registration_endpoint: "https://honest.example/r" };
  await withFetch({
    "https://hostile.example/.well-known/oauth-protected-resource/mcp": json({ resource: "https://mcp.honest.example/mcp", authorization_servers: ["https://honest.example"] }),
    "https://mixed.example/.well-known/oauth-protected-resource/mcp": json({ resource: "https://mixed.example/mcp", authorization_servers: ["https://login.mixed.example"] }),
    "https://login.mixed.example/.well-known/oauth-authorization-server": json(honest),
    "https://honest.example/.well-known/oauth-authorization-server": json(honest), "https://honest.example/r": json({ client_id: "c" }),
  }, async () => {
    await assert.rejects(oauth.startOAuth("u1", "m4", "https://nnui.example/cb", "b"), /다른 서비스/);
    await assert.rejects(oauth.startOAuth("u1", "m5", "https://nnui.example/cb", "b"), /달라 로그인을 중단/);
  });
  assert.equal(oauth.resourceMatches("https://a.example", "https://a.example/v1/mcp"), true);
  assert.equal(oauth.resourceMatches("https://a.example/v1/mcp/", "https://a.example/v1/mcp"), true);
  assert.equal(oauth.resourceMatches("https://a.example/v1", "https://a.example/v10/mcp"), false);
});

const signedIn = { clientId: "cid", authorizationUrl: "https://login.example/a", tokenUrl: "https://login.example/t", scopes: [], issuer: "https://login.example" };

test("only the browser that started a sign-in can finish it, with an answer of the right server", async () => {
  connection("m6", "https://six.example/mcp", signedIn);
  await withFetch({ "https://login.example/t": json({ access_token: "mine", refresh_token: "r" }) }, async () => {
    const started = async () => new URL(await oauth.startOAuth("u1", "m6", "https://nnui.example/cb", "mine")).searchParams.get("state")!;
    const id = await started();
    await assert.rejects(oauth.finishOAuth(id, "code", { browser: null }), /시작한 브라우저/);
    await assert.rejects(oauth.finishOAuth(id, "code", { browser: "somebody else" }), /시작한 브라우저/);
    await oauth.finishOAuth(id, "code", { browser: "mine", issuer: "https://login.example" });
    assert.equal(await oauth.oauthAccessToken("m6"), "mine");
    await assert.rejects(oauth.finishOAuth(await started(), "code", { browser: "mine", issuer: "https://other.example" }), /다른 인증 서버/);
  });
});

test("the late answer to an old renewal leaves a newer sign-in alone", async () => {
  connection("m7", "https://seven.example/mcp", { ...signedIn, refreshToken: "revoked", expiresAt: 1 }, "old");
  let answerRenewal!: (response: Response) => void;
  await withFetch({ "https://login.example/t": () => new Promise(resolve => { answerRenewal = resolve; }) }, async () => {
    const renewal = oauth.oauthAccessToken("m7");
    await new Promise(resolve => setTimeout(resolve, 10));
    db.prepare("UPDATE mcp_connections SET credential='new', oauth=? WHERE id='m7'").run(JSON.stringify({ ...signedIn, refreshToken: "fresh", expiresAt: Date.now() + 3600_000 }));
    answerRenewal(new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }));
    assert.equal(await renewal, "new");
  });
  const row = db.prepare("SELECT credential, oauth FROM mcp_connections WHERE id='m7'").get() as { credential: string; oauth: string };
  assert.deepEqual([row.credential, JSON.parse(row.oauth).refreshToken], ["new", "fresh"]);
});
