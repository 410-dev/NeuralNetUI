// Settings stored by an earlier (or later) version must survive this version reading them. On 2027-01-01 one new field
// that old settings lack made the whole of them "invalid", and the defaults were written over connections and models.
// Every optional place is taken out of a real server's stored settings, one at a time, and the server started on them.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const Database = createRequire(import.meta.url)("better-sqlite3");
const data = mkdtempSync(path.join(os.tmpdir(), "nnui-config-upgrade-")), port = 3124, root = `http://127.0.0.1:${port}`, file = path.join(data, "qa.sqlite3");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let log = "";
const server = spawn("node", ["scripts/start-server.mjs", "start"], { env: { ...process.env, NEURAL_CHAT_HOST: "127.0.0.1", PORT: String(port), NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_DB_PATH: file }, stdio: ["ignore", "pipe", "pipe"] });
server.stdout.on("data", chunk => { log += chunk; }); server.stderr.on("data", chunk => { log += chunk; });
try {
  for (let tries = 0; tries < 200; tries++) { try { if ((await fetch(`${root}/api/auth/status`)).ok) break; } catch { /* starting */ } await delay(150); }
  const setup = await fetch(`${root}/api/auth/setup`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "upgrade", displayName: "Upgrade", password: "Upgrade-Password-2027" }) });
  const cookie = setup.headers.get("set-cookie").split(";")[0];
  const read = async () => { const response = await fetch(`${root}/api/config`, { headers: { cookie }, cache: "no-store" }); return { status: response.status, body: await response.json() }; };
  await read();
  const db = new Database(file), stored = () => db.prepare("SELECT value FROM app_config WHERE id = 1").get().value;
  const store = value => db.prepare("UPDATE app_config SET value = ? WHERE id = 1").run(typeof value === "string" ? value : JSON.stringify(value));
  const base = JSON.parse(stored());
  delete base.customModelsInTable; // an earlier version keeps custom models among the settings, without this mark
  const model = (id, connectionId, extra = {}) => ({ id, name: id, sourceModel: id, isAlias: false, visible: true, reasoningSupported: false, reasoningPresets: [], connectionId, ...extra });
  base.connections = [{ id: "one", name: "One", driver: "openai", baseUrl: "http://127.0.0.1:9/v1", apiKey: "k1", models: [model("m1", "one"), model("m2", "one")] }, { id: "two", name: "Two", driver: "lmstudio", baseUrl: "http://127.0.0.1:9", apiKey: "k2", models: [model("m3", "two")] }];
  base.models = [...base.connections.flatMap(connection => connection.models), model("alias-1", "one", { isAlias: true, sourceModel: "m1", name: "Mine", systemPrompt: "keep me" })];
  store(base);
  const intact = value => { const config = typeof value === "string" ? JSON.parse(value) : value; return config.connections.map(item => item.id).join() === "one,two" && config.connections.every((item, index) => item.apiKey === `k${index + 1}`) && config.models.some(item => item.id === "alias-1" && item.systemPrompt === "keep me") && config.models.length === 4; };
  assert.equal((await read()).status, 200); assert.ok(intact(stored()), "a valid config is read as it is");

  // Every place outside the connections and models, two levels down and, for appearance, three.
  const places = [];
  const walk = (value, trail) => { for (const key of Object.keys(value)) { const next = [...trail, key]; if (trail.length || !["connections", "models"].includes(key)) places.push(next); if (!["connections", "models"].includes(key) && next.length < 3 && value[key] && typeof value[key] === "object" && !Array.isArray(value[key])) walk(value[key], next); } };
  const full = JSON.parse(stored()); walk(full, []);
  const change = (trail, edit) => { const copy = structuredClone(full), parent = trail.slice(0, -1).reduce((value, key) => value[key], copy); edit(parent, trail.at(-1)); return copy; };
  let salvaged = 0;
  for (const trail of places) for (const [how, edit] of [["missing", (parent, key) => { delete parent[key]; }], ["of another type", (parent, key) => { parent[key] = { unexpected: [1] }; }]]) {
    const changed = change(trail, edit), text = JSON.stringify(changed); store(text);
    const { status, body } = await read(), name = `${trail.join(".")} ${how}`;
    assert.equal(status, 200, `${name}: ${JSON.stringify(body).slice(0, 200)}`);
    assert.deepEqual(body.connections.map(item => item.id), ["one", "two"], name);
    assert.ok(body.models.some(item => item.id === "alias-1"), name);
    assert.ok(intact(stored()), `${name}: the stored settings keep connections, keys and models`);
    if (stored() === text) salvaged++;
  }
  // A list entry nobody can read: refused out loud, nothing written.
  const broken = JSON.stringify({ ...full, connections: [{ nonsense: true }, full.connections[1]] }); store(broken);
  assert.ok((await read()).status >= 400); assert.equal(stored(), broken, "unreadable settings are left alone");
  assert.ok(readdirSync(data).some(name => name.startsWith("config-refused-")), "a copy is set aside");
  store(full); assert.equal((await read()).status, 200);
  console.log(`Config upgrade integration passed: ${places.length} places missing and mistyped, ${salvaged} read without being rewritten.`);
  db.close();
} catch (error) { console.error(log.slice(-1500)); throw error; } finally { server.kill(); }
