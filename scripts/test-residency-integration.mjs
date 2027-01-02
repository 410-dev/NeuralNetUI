// Which models a server holds: a chat waits for its turn, makes room, loads its model and says so meanwhile. Models in
// use stay, the least used one goes. Servers without a limit are asked for nothing but the answer.
import assert from "node:assert/strict";
import { connection, delay, delta, done, freePort, model, modelServer, startApp, until } from "./lib/app.mjs";

const loaded = new Set(["a"]), held = new Map();
const server = await modelServer({
  models: ["a", "b", "c"],
  async route(request, body, response) {
    if (request.url === "/api/v1/models") response.end(JSON.stringify({ models: ["a", "b", "c"].map(key => ({ key, type: "llm", loaded_instances: loaded.has(key) ? [{ id: key }] : [], capabilities: {} })) }));
    else if (request.url === "/api/v1/models/unload") { await delay(150); loaded.delete(body.instance_id); response.end("{}"); }
    else if (request.url === "/api/v1/models/load") { await delay(150); loaded.add(body.model); response.end(JSON.stringify({ status: "loaded", instance_id: body.model })); }
    else return false;
    return true;
  },
  /** "hold-…" is answered when the test says so. */
  async answer(body, { send }) {
    const content = body.messages.at(-1).content;
    send(delta({ role: "assistant" }));
    if (content.startsWith("hold")) await new Promise(resolve => held.set(content, resolve));
    return "Done";
  },
});
const app = await startApp();
const config = await app.connect([connection("server", server.root, ["a", "b", "c"].map(id => model(id, "server")), { driver: "lmstudio", maxResidentModels: 1, modelWaitPolicy: "capacity" })], value => {
  value.models.push({ ...value.models[0], id: "alias", isAlias: true });
});
const asked = what => server.requests.filter(request => request.url.endsWith(`/${what}`));
// An account has one running reply at a time, so chats side by side belong to different people.
const ann = (await app.addUser("ann")).options, ben = (await app.addUser("ben")).options;
let sequence = 0;
const chat = async (modelId, content = "test", options = undefined) => app.reply(await app.conversation(`resident-${++sequence}`, modelId, content, { options }), { options });
const hold = async (modelId, content, options) => { const running = await chat(modelId, content, options); await until(`${content} arrives`, () => held.has(content)); return running; };
const waiting = (running, phase) => running.reached(state => state.waitPhase === phase);
const completed = async running => assert.equal((await running.end).status, "completed");
const settings = (maxResidentModels, modelWaitPolicy, driver = "lmstudio") => app.config(value => { Object.assign(value.connections[0], { driver, baseUrl: driver === "openai" ? server.url : server.root, maxResidentModels, modelWaitPolicy }); });

for (const maxResidentModels of [-1, 1.5, 129]) assert.equal(await app.status("/api/config", "PUT", { ...config, connections: [{ ...config.connections[0], maxResidentModels }] }), 400);

// ---- room for one: the next model waits until nobody uses the first, also through a custom model
const active = await hold("a", "hold-a", ann), alias = await hold("alias", "hold-alias"), queued = await chat("b", "test", ben);
await waiting(queued, "waiting-session");
held.get("hold-a")(); await completed(active); await delay(200);
assert.equal(asked("unload").length, 0, "the custom model still uses it");
held.get("hold-alias")(); await completed(alias); await completed(queued);
for (const phase of ["waiting-session", "freeing-space", "loading-model", "preparing-response"]) assert.ok(queued.states.some(state => state.waitPhase === phase), phase);
assert.equal(queued.states.at(-1).waitPhase, undefined); assert.deepEqual([...loaded], ["b"]);

// ---- one at a time: a chat that is stopped while it waits loads nothing
await settings(2, "serial"); loaded.add("a");
const serial = await hold("b", "hold-serial", ann), next = await chat("a", "test", ben); await waiting(next, "waiting-session");
const cancelled = await chat("c"); await waiting(cancelled, "waiting-session");
await app.status(`/api/chat/${cancelled.id}`, "DELETE"); assert.equal((await cancelled.end).status, "stopped");
held.get("hold-serial")(); await completed(serial); await completed(next);
assert.ok(!asked("load").some(request => request.body.model === "c"));

// ---- the least used model makes room
await settings(2, "capacity");
await completed(await chat("a")); await completed(await chat("a")); await completed(await chat("c"));
assert.deepEqual([...loaded].sort(), ["a", "c"]);

// ---- an OpenAI connection: managed when its server can do it, and only with a limit
await settings(2, "capacity", "openai");
await completed(await chat("b")); assert.ok(loaded.has("b"));
await settings(undefined, "capacity", "openai");
server.requests.length = 0;
await completed(await chat("b"));
assert.deepEqual(server.requests.map(request => request.url), ["/v1/chat/completions"]);

// ---- an unreachable server: the chat waits and can be stopped
const nobody = await freePort();
await app.config(value => { value.connections[0].baseUrl = `http://127.0.0.1:${nobody}/v1`; });
const lost = await chat("b"); await delay(300);
assert.equal(await app.status(`/api/chat/${lost.id}`, "DELETE"), 202); assert.equal((await lost.end).status, "stopped");
done("waiting, making room and loading with their phases, serial policy, cancelling, least used model, unmanaged servers");
