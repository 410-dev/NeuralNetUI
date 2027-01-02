import assert from "node:assert/strict";
import test from "node:test";
import "./testing/app-loader.ts";
import type { ModelConfig } from "./types.ts";

const { db } = await import("./database.ts");
const { readConfig, writeConfig, writeConfigForUser } = await import("./config.ts");
const auth = await import("./auth.ts");
const { customModelRows, CUSTOM_MODELS_MARK } = await import("./custom-models.ts");

const model = (id: string, extra: Partial<ModelConfig> = {}): ModelConfig => ({ id, name: id, sourceModel: "m1", isAlias: true, visible: true, reasoningSupported: false, reasoningPresets: [], ...extra });
const stored = () => JSON.parse((db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string }).value);
const store = (value: unknown) => db.prepare("UPDATE app_config SET value = ? WHERE id = 1").run(JSON.stringify(value));
const ids = async () => (await readConfig()).models.map(item => item.id);

await readConfig();
const root = await auth.createFirstUser({ username: "root", password: "Correct-Horse-1" }), alice = await auth.createUser({ username: "alice", password: "Correct-Horse-1" });
const aliceUser = () => auth.accountById(alice)!;
const served = model("m1", { isAlias: false, connectionId: "one" }), second = model("m2", { isAlias: false, sourceModel: "m2", connectionId: "one" });
/** Settings as the version before wrote them: custom models among the others, no mark. */
const older = (models: ModelConfig[]) => { const { [CUSTOM_MODELS_MARK]: _mark, ...rest } = stored(); return { ...rest, connections: [{ id: "one", name: "One", driver: "openai", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k", models: [served, second] }], models }; };

test("custom models of the version before move to their table, in their places, without losing one", async () => {
  store(older([model("first", { ownerId: root }), second, model("double", { ownerId: root, systemPrompt: "real" }), served, model("double", { ownerId: alice, systemPrompt: "copy" }), model("nobody's")]));
  const config = await readConfig();
  assert.deepEqual(config.models.filter(item => item.id !== "first" && item.systemPrompt !== "copy").map(item => item.id), ["m2", "double", "m1", "nobody's"]);
  assert.equal(config.models[0].id, "first");
  assert.equal(config.models.find(item => item.id === "double")!.systemPrompt, "real", "the one every lookup found keeps the id");
  assert.equal(config.models.find(item => item.systemPrompt === "copy")!.ownerId, alice);
  assert.equal(config.models.find(item => item.id === "nobody's")!.ownerId, root, "models from before accounts go to the superadmin");
  assert.equal(customModelRows().length, 4);
  assert.equal(stored()[CUSTOM_MODELS_MARK], true);
  assert.equal(stored().models.filter((item: ModelConfig) => item.isAlias).length, 4, "the version before still finds them after a rollback");
  assert.deepEqual(await readConfig(), config);
});

test("after a rollback and back, what the version before saved counts and nothing is lost", async () => {
  await writeConfigForUser({ models: [model("made-here", { ownerId: alice })] }, aliceUser(), "personal");
  const { [CUSTOM_MODELS_MARK]: _mark, ...settings } = stored();
  store({ ...settings, models: [...settings.models.map((item: ModelConfig) => item.id === "first" ? { ...item, name: "Renamed there" } : item), model("made-there", { ownerId: alice })] });
  const config = await readConfig(), all = config.models.map(item => item.id);
  assert.equal(config.models.find(item => item.id === "first")!.name, "Renamed there");
  assert.ok(all.includes("made-there") && all.includes("made-here"));
  assert.equal(new Set(all).size, all.length);
});

test("one unreadable custom model hides only itself and is not deleted by saves", async () => {
  db.prepare("INSERT INTO custom_models(id, owner_id, position, value, updated_at) VALUES ('broken', ?, 3, '{\"name\":5}', '')").run(alice);
  assert.ok(!(await ids()).includes("broken") && (await ids()).includes("m1"));
  await writeConfigForUser({ models: [model("made-here", { ownerId: alice, name: "Edited" })] }, aliceUser(), "personal");
  await writeConfig(await readConfig());
  assert.ok(customModelRows().some(row => row.id === "broken"));
  db.prepare("DELETE FROM custom_models WHERE id = 'broken'").run();
});

test("settings this version refuses in part are not rewritten by a personal save, which still counts", async () => {
  const refused = { ...stored(), policies: { ...stored().policies, signup: "a later choice" } }; store(refused);
  await writeConfigForUser({ models: [model("made-here", { ownerId: alice, name: "In the rescue" })] }, aliceUser(), "personal");
  assert.equal(stored().policies.signup, "a later choice");
  const config = await readConfig();
  assert.equal(config.policies.signup, "blocked");
  assert.equal(config.models.find(item => item.id === "made-here")!.name, "In the rescue");
  // The same when those settings also come from the version before.
  const { [CUSTOM_MODELS_MARK]: _mark, ...unmarked } = refused; store(unmarked);
  await writeConfigForUser({ models: [model("made-here", { ownerId: alice, name: "Again" })] }, aliceUser(), "personal");
  assert.equal((await readConfig()).models.find(item => item.id === "made-here")!.name, "Again");
  assert.equal(stored().policies.signup, "a later choice");
  await writeConfig(await readConfig());
});

test("a departing account takes its custom models and private templates along", async () => {
  const config = await readConfig();
  await writeConfig({ ...config, models: config.models.map(item => item.id === "first" || item.id === "m1" ? { ...item, reasoningPresets: [{ id: `t-${item.id}`, name: "Alice's", kind: "custom", ownerId: alice }, { id: `g-${item.id}`, name: "Everyone's", kind: "custom", ownerId: alice, global: true }] } : item) });
  await auth.deleteManagedUser(auth.accountById(root)!, alice);
  const after = await readConfig();
  assert.equal(after.models.some(item => item.ownerId === alice), false);
  for (const id of ["first", "m1"]) assert.deepEqual(after.models.find(item => item.id === id)!.reasoningPresets.map(preset => preset.id), [`g-${id}`]);
  assert.equal(JSON.stringify(stored()).includes("made-here"), false, "also from the copy in the settings");
});
