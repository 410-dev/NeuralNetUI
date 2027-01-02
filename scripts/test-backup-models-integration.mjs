// The model settings inside a personal image: custom models and templates come back with their owner, follow into
// another account under an id of their own, and an image from another version restores what this one understands.
import assert from "node:assert/strict";
import { changeModel, connection, done, startApp } from "./lib/app.mjs";
import { backup, editImage, restore } from "./lib/backup.mjs";

const app = await startApp(), member = await app.addUser("member"), peer = await app.addUser("peer");
await app.connect([connection("qa", "http://127.0.0.1:9/v1", ["served", "second"])]);
const template = id => ({ id, name: id, kind: "custom", effort: "", systemPrompt: "Be brief", systemPromptMode: "append" });
const custom = (id, preset) => ({ id, name: `Name of ${id}`, sourceModel: "served", isAlias: true, visible: true, reasoningSupported: false, reasoningPresets: [template(preset)] });
/** As stored: custom models have a table of their own. */
const stored = () => app.sql(db => {
  const value = JSON.parse(db.prepare("SELECT value FROM app_config WHERE id = 1").get().value);
  return { connections: value.connections, served: value.models.filter(model => !model.isAlias), custom: db.prepare("SELECT value FROM custom_models ORDER BY position").all().map(row => JSON.parse(row.value)) };
});
const preferences = id => app.sql(db => JSON.parse(db.prepare("SELECT preferences FROM users WHERE id = ?").get(id).preferences));
const ownerId = app.sql(db => db.prepare("SELECT id FROM users WHERE username = 'owner'").get().id);
const mine = id => stored().custom.find(model => model.id === id), templates = model => model.reasoningPresets.filter(preset => preset.kind === "custom").map(preset => preset.id);

await app.config(value => {
  changeModel(value, "served", { name: "Saved name", description: "Saved description", reasoningPresets: [template("owner-template")] });
  value.models.push(custom("owner-model", "owner-model-template")); value.preferences.defaultModelId = "owner-model";
});
await app.config(value => { value.models.push(custom("member-model", "member-template")); Object.assign(value.preferences, { defaultModelId: "member-model", defaultReasoningPresetId: "member-template" }); }, member.options);
await app.conversation("member-chat", "member-model", "hello", { options: member.options });
const by = { owner: "member", cookie: member.cookie }, memberImage = await backup(app, by), ownerImage = await backup(app);
await editImage(memberImage, "member", ({ modelSettings }) => {
  assert.deepEqual(modelSettings.ownedModelIds, ["member-model"]);
  assert.ok(!modelSettings.settings.models.some(model => model.id === "owner-model"), "nobody else's custom model is in it");
});

// ---- deleted by mistake and merged back, without touching the served models
await app.config(value => { value.models = value.models.filter(model => model.id !== "member-model"); value.removedModelIds = ["member-model"]; value.preferences.defaultModelId = "served"; delete value.preferences.defaultReasoningPresetId; }, member.options);
assert.equal(mine("member-model"), undefined);
assert.deepEqual((await restore(app, memberImage, by)).modelSettings, { status: "restored", aliases: 1, presets: 0, servedModels: 0, skipped: 0 });
assert.equal(mine("member-model").ownerId, member.id); assert.deepEqual(mine("member-model").reasoningPresets.map(preset => [preset.id, preset.ownerId]), [["member-template", member.id]]);
const view = await app.config(undefined, member.options);
assert.equal(view.preferences.defaultModelId, "member-model"); assert.ok(view.models.some(model => model.id === "member-model"));
assert.equal(stored().served[0].name, "Saved name");

// ---- an administrator's image also brings back the served models' names, templates and order
await app.config(value => {
  changeModel(value, "served", { name: "Changed", description: "", reasoningPresets: [template("later-template")] });
  value.models = value.models.filter(model => model.id !== "owner-model").sort((a, b) => Number(a.id === "served") - Number(b.id === "served"));
});
assert.deepEqual(stored().served.map(model => model.id), ["second", "served"]); assert.equal(mine("owner-model"), undefined);
const replaced = (await restore(app, ownerImage, { mode: "replace" })).modelSettings;
assert.deepEqual([replaced.status, replaced.aliases, replaced.presets, replaced.servedModels], ["restored", 1, 1, 2]);
const [first, second] = stored().served;
assert.deepEqual([first.id, first.name, first.description, templates(first), second.id], ["served", "Saved name", "Saved description", ["owner-template"], "second"]);
assert.equal(mine("owner-model").ownerId, ownerId); assert.equal(mine("member-model").ownerId, member.id, "other people's stay");
assert.equal(stored().connections[0].models.find(model => model.id === "served").name, "Saved name");

// ---- into another account: a copy under its own id, which the chat and the defaults follow; twice makes no second one
for (let round = 0; round < 2; round++) assert.equal((await restore(app, memberImage, { scope: "user", user: peer.id, owner: "member" })).modelSettings.aliases, 1);
const copies = stored().custom.filter(model => model.ownerId === peer.id), [copy] = copies;
assert.equal(copies.length, 1); assert.match(copy.id, /^alias-[0-9a-f]{24}$/); assert.equal(copy.name, "Name of member-model");
assert.deepEqual([preferences(peer.id).defaultModelId, preferences(peer.id).defaultReasoningPresetId], [copy.id, "member-template"]);
assert.deepEqual(app.sql(db => db.prepare("SELECT model_id FROM conversations WHERE user_id = ?").all(peer.id)), [{ model_id: copy.id }]);
assert.equal(mine("member-model").ownerId, member.id);

// ---- images of other versions: without model settings, with unknown things in them, unreadable, naming a lost model
const edited = async (image, owner, change) => (await restore(app, await editImage(image, owner, change), owner === "member" ? by : {})).modelSettings;
assert.equal((await edited(memberImage, "member", data => { delete data.modelSettings; })).status, "absent");
const future = await edited(ownerImage, "owner", ({ modelSettings }) => {
  Object.assign(modelSettings.settings, { version: 99, futureField: { enabled: true } });
  modelSettings.settings.models[0].unknownSetting = 5;
  modelSettings.settings.models.push({ id: "not-here", sourceModel: "missing/model", name: "Missing", isAlias: false }, { name: "no id" });
});
assert.deepEqual([future.status, future.skipped], ["restored", 2]); assert.ok(!stored().served.some(model => model.id === "not-here"));
assert.equal((await edited(memberImage, "member", data => { data.modelSettings = { settings: "garbage" }; })).status, "invalid");
await edited(memberImage, "member", ({ profile }) => { profile.preferences = JSON.stringify({ ...JSON.parse(profile.preferences), defaultModelId: "deleted-model" }); });
assert.ok(!("defaultModelId" in preferences(member.id)), "a default that is gone gives way to the workspace's");
done("custom models and templates merged and replaced, served models by an administrator, another account, other versions");
