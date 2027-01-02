import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "./testing/app-loader.ts";
import type { ModelConfig } from "./types.ts";

const { db, dataDir } = await import("./database.ts");
const { readConfig, writeConfig, writeConfigForUser, writeRestoredConfig } = await import("./config.ts");
const auth = await import("./auth.ts");
const { listPlans, savePlan } = await import("./plans.ts");
const { createBackupImage, restoreBackupImage } = await import("./backup.ts");

const PASSWORD = "Correct-Horse-1", model = (id: string, extra: Partial<ModelConfig> = {}): ModelConfig => ({ id, name: id, sourceModel: id, isAlias: false, visible: true, reasoningSupported: false, reasoningPresets: [], connectionId: "one", ...extra });
const custom = (id: string, ownerId?: string, extra: Partial<ModelConfig> = {}) => model(id, { sourceModel: "open", isAlias: true, ownerId, ...extra });
await readConfig();
const root = auth.accountById(await auth.createFirstUser({ username: "root", password: PASSWORD }))!, alice = auth.accountById(await auth.createUser({ username: "alice", password: PASSWORD }))!;
const models = [model("locked", { systemPrompt: "LOCKED PROMPT" }), model("open", { systemPrompt: "OPEN PROMPT", systemPromptEditable: true }), model("other-plan", { systemPrompt: "OTHER PLAN", systemPromptEditable: true })];
await writeConfig({ ...await readConfig(), connections: [{ id: "one", name: "One", driver: "openai", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k", models }], models: [...models, custom("roots", root.id, { isPublic: true })] });
savePlan({ ...listPlans()[0], servedModelIds: ["locked", "open"] }, listPlans()[0].id);
await writeConfigForUser({ models: [custom("alices", undefined, { systemPrompt: "MINE" })] }, alice, "personal");
const image = async (actor: typeof root, scope: "personal" | "global") => {
  const made = await createBackupImage(actor, "test", { scope, credentials: { username: actor.username, password: PASSWORD }, request: new Request("http://localhost/api/backup") }), kept = path.join(dataDir, `${scope}.nnbak`);
  copyFileSync(made.path, kept); await made.cleanup();
  return kept;
};
const restore = (actor: typeof root, file: string, scope: "personal" | "global", mode: "merge" | "replace") => restoreBackupImage(actor, { scope, mode, credentials: { username: actor.username, password: PASSWORD }, request: new Request("http://localhost/api/backup", { method: "POST", body: readFileSync(file) }) }, work => work());
const byId = async (id: string) => (await readConfig()).models.find(item => item.id === id);

test("a personal image brings back deleted custom models and nothing of the workspace", { skip: !["linux", "darwin"].includes(os.platform()) }, async () => {
  const file = await image(alice, "personal");
  await writeConfigForUser({ removedModelIds: ["alices"] }, alice, "personal");
  await writeConfigForUser({ models: [custom("newer")] }, alice, "personal");
  const settings = () => (db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string }).value, before = settings();
  const result = await restore(alice, file, "personal", "merge");
  assert.equal(result.modelSettings?.status, "restored");
  assert.equal((await byId("alices"))?.systemPrompt, "MINE"); assert.ok(await byId("newer"));
  await restore(alice, file, "personal", "replace");
  assert.ok(await byId("alices")); assert.equal(await byId("newer"), undefined); assert.ok(await byId("roots"));
  assert.equal(settings(), before, "a standard account's restore does not write the workspace settings");
});

test("a global image carries every custom model as it is now, and takes older images without their table", async () => {
  const file = await image(root, "global");
  await writeConfigForUser({ models: [custom("alices", alice.id, { systemPrompt: "CHANGED" }), custom("later")] }, alice, "personal");
  await restore(root, file, "global", "merge");
  assert.equal((await byId("alices"))?.systemPrompt, "MINE"); assert.ok(await byId("later"), "merging keeps what the image does not know");
  await restore(root, file, "global", "replace");
  assert.equal(await byId("later"), undefined);
  const older = JSON.parse(JSON.stringify(await readConfig()));
  older.models.push(custom("from-old-image", alice.id));
  await writeRestoredConfig(older, root);
  assert.equal((await byId("from-old-image"))?.ownerId, alice.id);
});

test("an image holds only what the account may see", async () => {
  const { modelsForAccount } = await import("./config.ts"), { modelSettingsImage } = await import("./model-settings-backup.ts");
  const carried = async (user: typeof root) => JSON.stringify(modelSettingsImage(await modelsForAccount(user.id), { id: user.id, admin: user.role !== "user" }, {}));
  const mine = await carried(alice);
  for (const hidden of ["LOCKED PROMPT", "OTHER PLAN"]) { assert.ok(!mine.includes(hidden)); assert.ok((await carried(root)).includes(hidden)); }
  assert.ok(mine.includes("OPEN PROMPT") && mine.includes("MINE"));
});
