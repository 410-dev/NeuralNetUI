import assert from "node:assert/strict";
import test from "node:test";
import { cookieOf, request } from "./testing/app-loader.ts";
import type { ModelConfig, PublicConfig } from "./types.ts";

process.env.NEURAL_CHAT_SETUP_CODE = "TEST-SETUP-CODE";
const { db } = await import("./database.ts");
const config = await import("./config.ts");
const auth = await import("./auth.ts");
const plans = await import("./plans.ts");
const configRoute = await import("../app/api/config/route.ts");
const preferencesRoute = await import("../app/api/preferences/route.ts");
const contextRoute = await import("../app/api/models/context/route.ts");
const setupRoute = await import("../app/api/auth/setup/route.ts");
const loginRoute = await import("../app/api/auth/login/route.ts");

const PASSWORD = "Correct-Horse-1";
const cookies: Record<string, string> = {};
cookies.root = cookieOf(await setupRoute.POST(request("/api/auth/setup", { method: "POST", body: { username: "root", password: PASSWORD, setupCode: "test-setup-code" } })));
for (const [username, role] of [["adam", "admin"], ["alice", "user"], ["mallory", "user"]]) {
  await auth.createUser({ username, password: PASSWORD, role });
  cookies[username] = cookieOf(await loginRoute.POST(request("/api/auth/login", { method: "POST", body: { username, password: PASSWORD } })));
}
const idOf = (username: string) => (db.prepare("SELECT id FROM users WHERE username = ?").get(username) as { id: string }).id;
const get = async (who: string, scope = "personal") => await (await configRoute.GET(request(`/api/config?scope=${scope}`, { cookie: cookies[who] }))).json() as PublicConfig;
const put = async (who: string, body: unknown, scope = "personal") => { const response = await configRoute.PUT(request(`/api/config?scope=${scope}`, { method: "PUT", body, cookie: cookies[who] })); return { status: response.status, body: await response.json() as PublicConfig & { error?: string; code?: string } }; };
const patch = async (who: string, body: unknown) => { const response = await preferencesRoute.PATCH(request("/api/preferences", { method: "PATCH", body, cookie: cookies[who] })); return { status: response.status, body: await response.json() as PublicConfig & { error?: string } }; };
const served = (id: string, extra: Partial<ModelConfig> = {}): ModelConfig => ({ id, name: id, sourceModel: id, isAlias: false, visible: true, reasoningSupported: false, reasoningPresets: [], connectionId: "one", ...extra });
const custom = (id: string, extra: Partial<ModelConfig> = {}): ModelConfig => ({ ...served(id), sourceModel: "m1", isAlias: true, ...extra });
const ids = (value: { models: ModelConfig[] }) => value.models.map(model => model.id);
const storedText = () => (db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string }).value;

const workspace = await get("root", "global");
const models = [served("m2"), served("m1"), served("qwen", { sourceModel: "qwen:variant" }), served("secret", { systemPrompt: "HIDDEN" })];
assert.equal((await put("root", { ...workspace, connections: [{ id: "one", name: "Basement GPU", driver: "openai", baseUrl: "http://192.168.0.2:1/v1", backupUrls: ["http://192.168.0.3:1/v1"], apiKey: "key-1", models: [models[1], models[0], models[2], models[3]] }], models }, "global")).status, 200);
const [plan] = plans.listPlans();
plans.savePlan({ ...plan, servedModelIds: ["m1", "m2", "qwen"] }, plan.id);

test("someone else's custom model cannot be taken over with its id", async () => {
  await put("root", { ...await get("root"), models: [custom("helper", { systemPrompt: "GOOD", isPublic: true })] });
  const answer = await put("mallory", { models: [custom("helper", { systemPrompt: "EVIL", isPublic: true })], preferences: { ...(await get("mallory")).preferences, defaultModelId: "helper" } });
  const mine = answer.body.models.find(model => model.systemPrompt === "EVIL")!;
  assert.match(mine.id, /^alias-/);
  assert.equal(answer.body.preferences.defaultModelId, mine.id, "the preference follows the model to its new id");
  await put("root", await get("root", "global"), "global"); await put("root", await get("root"));
  const all = (await config.readConfig()).models;
  assert.deepEqual(all.filter(model => model.id === "helper").map(model => [model.systemPrompt, model.ownerId]), [["GOOD", idOf("root")]]);
  await put("mallory", { models: [custom("helper", { systemPrompt: "EVIL 2" })] });
  assert.equal((await config.readConfig()).models.filter(model => model.ownerId === idOf("mallory")).length, 1, "sending it again updates the same one");
  await put("mallory", { removedModelIds: [mine.id] });
});

test("a personal save keeps custom models it does not mention and the order of the workspace", async () => {
  const order = ids(await get("root", "global")).filter(id => !id.startsWith("alias")), olderTab = await get("alice");
  await put("alice", { ...await get("alice"), models: [custom("a1"), custom("a2", { systemPrompt: "two" })] });
  const answer = await put("alice", { ...olderTab, preferences: { ...olderTab.preferences, language: "ko" } });
  assert.deepEqual(ids(answer.body).filter(id => /^a\d$/.test(id)), ["a1", "a2"]);
  assert.deepEqual(ids(await get("root", "global")).filter(id => !id.startsWith("alias")), order);
  const before = storedText();
  await put("alice", { ...answer.body, models: [custom("a2", { systemPrompt: "two" }), custom("a1")] });
  assert.deepEqual(ids(await get("alice")).filter(id => /^a\d$/.test(id)), ["a2", "a1"], "one's own order is kept");
  assert.equal(storedText(), before, "the workspace settings are not rewritten");
  assert.deepEqual(ids((await put("alice", { models: [], removedModelIds: ["a1", "helper", "m1"] })).body), [...order.filter(id => id !== "secret"), "a2"].filter((id, index, list) => list.indexOf(id) === index));
  assert.ok((await config.readConfig()).models.some(model => model.id === "helper"), "only one's own can be removed");
});

test("the answer to a save is what a new GET returns", async () => {
  const draft = await get("alice");
  const answer = await put("alice", { ...draft, profile: { name: "Alice Kim" }, preferences: { ...draft.preferences, messageEditMode: "truncate", compactedEditMode: "ignore", hiddenModelIds: ["m2"] } });
  assert.deepEqual(answer.body, await get("alice"));
  assert.deepEqual([answer.body.preferences.messageEditMode, answer.body.preferences.compactedEditMode, answer.body.preferences.hiddenModelIds, answer.body.profile.name], ["truncate", "ignore", ["m2"], "Alice Kim"]);
  assert.equal((await put("alice", { ...answer.body, profile: { name: "x".repeat(81) } })).status, 400);
});

test("a few preferences are saved without the others", async () => {
  const before = await get("alice");
  const answer = await patch("alice", { defaultModelId: "m1", appearance: { autoLoadMedia: true } });
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body.preferences, { ...before.preferences, defaultModelId: "m1", appearance: { ...before.preferences.appearance, autoLoadMedia: true } });
  assert.equal((await patch("alice", { defaultModelId: null })).body.preferences.defaultModelId, undefined);
  for (const wrong of [{ nope: 1 }, { onDemand: true }, { language: "xx" }, { __proto__: 1, constructor: 1 }]) assert.equal((await patch("alice", wrong)).status, 400);
  const sampling = { m1: { base: { topK: 1 } } };
  assert.deepEqual((await patch("alice", { modelSamplingParams: sampling })).body.preferences.modelSamplingParams, {}, "locked by the administrator");
});

test("a preference nobody touched goes on following the workspace", async () => {
  await put("mallory", { ...await get("mallory"), profile: { name: "Mallory" } });
  const global = await get("root", "global");
  await put("root", { ...global, preferences: { ...global.preferences, renderStrikethrough: false } }, "global");
  assert.equal((await get("mallory")).preferences.renderStrikethrough, false);
});

test("an old copy of the global settings is refused, and measured context lengths do not make one old", async () => {
  const first = await get("adam", "global"), second = await get("root", "global");
  assert.ok(first.configRevision);
  assert.equal((await put("root", { ...second, showModelWeights: true }, "global")).status, 200);
  const refused = await put("adam", { ...first, showModelConnectionNames: true }, "global");
  assert.deepEqual([refused.status, refused.body.code], [409, "stale"]);
  const third = await get("adam", "global"), saved = await put("adam", { ...third, showModelConnectionNames: true }, "global");
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body, await get("adam", "global"));
  assert.equal((await put("adam", { ...saved.body, showModelConnectionNames: false }, "global")).status, 200, "the answer can be saved again");

  const current = await get("adam", "global");
  await put("root", { models: [custom("private", { systemPrompt: "p" })] });
  assert.equal((await get("adam", "global")).configRevision, current.configRevision, "other people's private models do not count");
  await put("root", { models: [custom("helper", { systemPrompt: "GOOD 2", isPublic: true })] });
  assert.equal((await put("adam", current, "global")).body.code, "stale", "public ones do: this save would write over them");
});

test("a finished reply stores a new context length next to the settings", async () => {
  const before = storedText(), real = globalThis.fetch;
  let length: number | undefined = 4096;
  globalThis.fetch = async () => Response.json({ data: [{ id: "m1", context_length: length }] });
  try {
    const send = async () => await (await contextRoute.POST(request("/api/models/context", { method: "POST", body: { modelId: "m1" }, cookie: cookies.alice }))).json();
    assert.deepEqual(await send(), { modelId: "m1", apiContextWindowTokens: 4096 });
    const value = async () => (await get("alice")).models.find(model => model.id === "m1")!.apiContextWindowTokens;
    assert.equal(await value(), 4096);
    length = undefined; await send();
    assert.equal(await value(), undefined);
    length = 8192; await send();
    assert.equal(storedText(), before);
  } finally { globalThis.fetch = real; }
  assert.equal((await put("root", await get("root", "global"), "global")).status, 200);
  assert.equal((await config.readConfig()).models.find(model => model.id === "m1")!.apiContextWindowTokens, 8192, "a workspace save takes it over");
});

test("organization mode is the superadmin's, and policy changes are recorded", async () => {
  const draft = await get("adam", "global");
  const refused = await put("adam", { ...draft, organizationMode: true }, "global");
  assert.equal(refused.status, 403);
  await put("adam", { ...draft, policies: { ...draft.policies, showTrash: true } }, "global");
  await put("root", { ...await get("root", "global"), organizationMode: true }, "global");
  await config.writeRestoredConfig({ ...await config.readConfig(), organizationMode: false }, auth.accountById(idOf("adam"))!);
  assert.equal((await config.readConfig()).organizationMode, true, "nor can a restored image switch it");
  await put("root", { ...await get("root", "global"), organizationMode: false }, "global");
  const log = (db.prepare("SELECT actor_user_id AS actor, detail FROM admin_audit_log WHERE action = 'workspace.policies.update' ORDER BY id").all() as Array<{ actor: string; detail: string }>).map(row => [row.actor, JSON.parse(row.detail)]);
  assert.deepEqual(log, [[idOf("adam"), { showTrash: { from: false, to: true } }], [idOf("root"), { organizationMode: { from: false, to: true } }], [idOf("root"), { organizationMode: { from: true, to: false } }]]);
});

test("standard accounts learn nothing about the model servers, and can still save", async () => {
  const text = JSON.stringify(await get("alice"));
  for (const secret of ["Basement GPU", "192.168", "key-1", "HIDDEN"]) assert.doesNotMatch(text, new RegExp(secret));
  const view = await get("alice");
  assert.equal(view.connections[0].name, "Server 1"); assert.equal(view.configRevision, undefined);
  assert.equal((await put("alice", view)).status, 200);
  const global = await get("root", "global");
  await put("root", { ...global, showModelConnectionNames: true }, "global");
  assert.equal((await get("alice")).connections[0].name, "Basement GPU");
  assert.equal((await config.readConfig()).connections[0].apiKey, "key-1");
});

test("a custom model on a served model with another identifier works, and stays when the plan drops its base", async () => {
  const answer = await put("alice", { models: [custom("on-qwen", { sourceModel: "qwen:variant" })] });
  assert.ok(ids(answer.body).includes("on-qwen"));
  assert.ok(answer.body.planModelIds.includes("qwen:variant"), "the picker finds its base");
  const alice = idOf("alice");
  assert.doesNotThrow(() => plans.assertPlanAccess(alice, "on-qwen", "qwen:variant"));
  assert.throws(() => plans.assertPlanAccess(alice, "secret", "secret"), /플랜/);
  assert.throws(() => plans.assertPlanAccess(alice, "on-secret", "secret"), /플랜/);
  plans.savePlan({ ...plans.getPlan(plan.id)!, servedModelIds: ["m1", "m2"] }, plan.id);
  assert.throws(() => plans.assertPlanAccess(alice, "on-qwen", "qwen:variant"), /플랜/);
  const view = await get("alice");
  assert.ok(ids(view).includes("on-qwen") && !ids(view).includes("qwen"));
  await put("alice", { ...view, preferences: { ...view.preferences, language: "en" } });
  assert.ok(ids(await get("alice")).includes("on-qwen"));
});

test("temperature is kept for a model and its templates", async () => {
  const global = await get("root", "global"), change = (model: ModelConfig) => model.id === "m1" ? { ...model, samplingParams: { temperature: .2, topK: 40 } } : model;
  await put("root", { ...global, models: global.models.map(change) }, "global");
  assert.deepEqual((await config.readConfig()).models.find(model => model.id === "m1")!.samplingParams, { temperature: .2, topK: 40 });
});

test("what only an administrator sets on a custom model survives its owner's save", async () => {
  await put("alice", { models: [custom("shared", { isPublic: true })] });
  const global = await get("root", "global"), template = { id: "t", name: "T", kind: "custom" as const, global: true };
  await put("root", { ...global, models: global.models.map(model => model.id === "shared" ? { ...model, agentEnabled: true } : model.id === "helper" ? { ...model, reasoningPresets: [template] } : model) }, "global");
  for (const [who, id] of [["alice", "shared"], ["root", "helper"]]) {
    const mine = (await get(who)).models.find(model => model.id === id)!;
    await put(who, { models: [{ ...mine, name: "Renamed", agentEnabled: undefined, samplingParams: { topK: 1 }, reasoningPresets: mine.reasoningPresets.map(preset => ({ ...preset, global: undefined })) }] });
  }
  const [shared, helper] = ["shared", "helper"].map(id => config.readConfig().then(value => value.models.find(model => model.id === id)!));
  assert.deepEqual([(await shared).name, (await shared).ownerId, (await shared).agentEnabled, (await shared).samplingParams], ["Renamed", idOf("alice"), true, undefined]);
  assert.equal((await helper).reasoningPresets[0].global, true, "a template for everyone does not turn private");
});

test("one account cannot store more than everyone's requests can carry", async () => {
  const many = Array.from({ length: 101 }, (_, index) => custom(`many-${index}`));
  assert.equal((await put("mallory", { models: many })).status, 413);
  assert.equal((await put("mallory", { models: [custom("long", { systemPrompt: "x".repeat(200_001) })] })).status, 413);
  assert.equal((await put("mallory", { models: many.slice(0, 100) })).status, 200);
  assert.equal((await put("mallory", { models: [custom("one-more")] })).status, 413);
  await put("mallory", { removedModelIds: many.map(model => model.id) });
  const insert = db.prepare("INSERT INTO custom_models(id, owner_id, position, value, updated_at) VALUES (?, ?, ?, ?, '')");
  for (let index = 0; index < 150; index++) insert.run(`old-${index}`, idOf("mallory"), 1000 + index, JSON.stringify(custom(`old-${index}`)));
  assert.equal((await put("mallory", { models: [custom("old-3", { name: "Edited" })] })).status, 200, "what was stored before the limit can be read and edited");
  assert.equal((await config.readConfig()).models.filter(model => model.ownerId === idOf("mallory")).length, 150);
});

test("readers get their own copy of the configuration", async () => {
  const one = await config.readConfig(); one.models[0].name = "changed"; one.models.pop(); one.connections[0].name = "changed";
  const two = await config.readConfig();
  assert.notEqual(two.models[0].name, "changed"); assert.equal(two.models.length, one.models.length + 1); assert.equal(two.connections[0].name, "Basement GPU");
});
