import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import { request } from "./testing/app-loader.ts";

const { db } = await import("./database.ts");
const auth = await import("./auth.ts");
const { connectTo, seal } = await import("./sso-provider.ts");
const { linkIdentity } = await import("./sso-identity.ts");
const sso = await import("./sso.ts");
const appRoute = await import("../app/api/auth/sso/app/route.ts");
const startRoute = await import("../app/api/auth/sso/start/route.ts");
const systemRoute = await import("../app/api/system/sso/route.ts");
const { awaitHandoff } = await import("./client-sso.ts");

const person = { issuer: "https://sso.example", subject: "s1", sid: "sid", loginId: "kim", username: "kim", name: "Kim", tenantId: "", tenantName: "", groups: [], signedInAt: 0 };
const root = await auth.createFirstUser({ username: "root", password: "Correct-Horse-1" }), kim = await auth.createUser({ username: "kim", password: "Correct-Horse-1" });
linkIdentity(kim, person);
const collect = async (secret: string) => { const response = await appRoute.POST(request("/api/auth/sso/app", { method: "POST", body: { secret } })); return { status: response.status, cookie: response.headers.get("set-cookie"), body: await response.json() }; };
const open = () => { const secret = randomBytes(32).toString("base64url"), id = createHash("sha256").update(secret).digest("base64url"); sso.openHandoff(request("/"), id, "login"); return { secret, handoff: globalThis.neuralSsoHandoffs!.get(id)! }; };

test("when SSO is off, the page gets a code it can say in its own language", async () => {
  const response = await startRoute.POST(request("/api/auth/sso/start", { method: "POST", body: { kind: "link" } }));
  assert.deepEqual([response.status, (await response.json()).code], [400, "off"]);
});

test("a finished sign-in can be collected again when the answer was lost", async () => {
  connectTo({ issuer: person.issuer, internalUrl: "", origins: ["http://localhost"], clientId: "c", clientSecret: seal("s", "client-secret"), status: "active" });
  const { secret, handoff } = open();
  assert.deepEqual((await collect(secret)).body, { waiting: true, known: true });
  Object.assign(handoff, { person, refreshToken: "", approved: true });
  const first = await collect(secret), again = await collect(secret);
  assert.equal(first.status, 200); assert.match(first.cookie!, /^neural_chat_session=.+/); assert.equal(again.cookie, first.cookie);
  assert.equal((db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?").get(kim) as { count: number }).count, 1);
  handoff.expires = 0;
  assert.deepEqual((await collect(secret)).body, { waiting: true, known: false });
  const refused = open(); refused.handoff.failed = "denied";
  for (let index = 0; index < 2; index++) assert.deepEqual((await collect(refused.secret)).body, { error: "denied" });
});

test("allowing answers the sign-in the page showed, not one that took its place", async () => {
  const approveRoute = await import("../app/api/auth/sso/approve/route.ts");
  const shown = open(), other = open(); for (const item of [shown, other]) Object.assign(item.handoff, { person });
  const idOf = (secret: string) => createHash("sha256").update(secret).digest("base64url"), cookie = `nnui_sso_approve=${seal({ app: idOf(other.secret) }, "approve")}`;
  const answer = (body: object) => approveRoute.POST(request("/api/auth/sso/approve", { method: "POST", body, cookie }));
  for (const body of [{ allow: true, app: idOf(shown.secret) }, { allow: true }]) assert.equal((await answer(body)).status, 400);
  assert.equal(other.handoff.approved, undefined);
  assert.equal((await answer({ allow: true, app: idOf(other.secret) })).status, 200); assert.equal(other.handoff.approved, true);
  globalThis.neuralSsoHandoffs!.clear();
});

test("the app stops waiting when the server does not know its sign-in any more", { timeout: 20_000 }, async () => {
  const real = globalThis.fetch, answers = [{ waiting: true, known: false }, { waiting: true, known: true }, { waiting: true, known: false }];
  globalThis.fetch = async () => Response.json(answers.shift(), { status: 202 });
  try { await assert.rejects(awaitHandoff({ secret: "s", app: "a" }, new AbortController().signal), /expired/); assert.equal(answers.length, 0); } finally { globalThis.fetch = real; }
});

test("leaving an SSO server ends the sign-ins it opened, except the one that leaves it", async () => {
  const session = (user: string) => auth.createSession(user, request("/"), { sso: { ...person, subject: user } }).split(";")[0];
  const mine = session(root); session(kim); auth.createSession(kim, request("/"));
  const response = await systemRoute.POST(request("/api/system/sso", { method: "POST", body: { action: "disconnect" }, cookie: mine }));
  assert.equal(response.status, 200);
  const left = (user: string) => (db.prepare("SELECT COUNT(*) AS count FROM sessions WHERE user_id = ?").get(user) as { count: number }).count;
  assert.deepEqual([left(root), left(kim)], [1, 1]);
});
