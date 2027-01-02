// A chat's way from the request to the saved answer: which server gets it and with which values, what happens when the
// server fails in the middle, questions to the person, and chats deleted while their answer is written.
import assert from "node:assert/strict";
import { changeModel, connection, delay, delta, done, model, modelServer, stamp, startApp, toolCall, tools, until } from "./lib/app.mjs";

const loaded = ["model-a", "model-b"].map(key => ({ key, type: "llm", max_context_length: 262144, loaded_instances: [{ id: key, config: { context_length: 4096 } }] }));
const server = await modelServer({
  route(request, body, response) {
    if (request.method !== "GET" || !/\/api\/v1\/models$/.test(request.url)) return request.url.endsWith("/unload") ? (response.end("{}"), true) : false;
    response.end(JSON.stringify({ models: loaded })); return true;
  },
  async answer(body, { send, response }) {
    const content = body.messages.at(-1).content;
    if (content === "error") return [{ error: { message: "Context exceeded" } }];
    if (content === "malformed") { response.setHeader("Content-Type", "text/event-stream"); response.end("data: {bad\n\n"); return; }
    if (content === "truncated") { send(delta({ content: "Partial" })); response.end(); return; }
    if (content === "choice") return [delta(toolCall("ask_multiple_choice", { questions: [{ question: "Color?", type: "single_select", options: ["Blue", "Red"] }] }), "tool_calls")];
    if (content === "slow") { send(delta({ content: "Slowly" })); await delay(1500); if (response.destroyed) return; }
    return "Response";
  },
});
const app = await startApp();
const last = () => server.calls.at(-1);

// ---- templates of served models are the administrators': each keeps their own, whoever saves
const high = { id: "high", name: "High", kind: "builtin", effort: "high" };
let config = await app.connect([
  connection("a", server.root, [model("model-a", "a", { reasoningPresets: [high] })], { driver: "lmstudio" }),
  connection("b", `${server.root}/second`, [model("model-b", "b", { reasoningPresets: [high] })], { driver: "lmstudio" }),
]);
const addOwn = value => { value.models[0].reasoningPresets.push({ id: "own", name: "Own", kind: "custom" }); };
const hasOwn = value => value.models[0].reasoningPresets.some(preset => preset.id === "own");
const member = await app.addUser("member"), second = await app.addUser("second", { role: "admin" });
assert.ok(!hasOwn(await app.config(addOwn, member.options)), "a standard account does not change served models");
assert.ok(hasOwn(await app.config(addOwn, second.options)));
assert.ok(!hasOwn(await app.config(value => { changeModel(value, "model-a", { name: "Model A" }); })), "another administrator does not see it");
config = await app.config(undefined, second.options);
assert.ok(hasOwn(config), "and keeps it when saving"); assert.equal(config.models[0].name, "Model A");

// ---- routing: a custom model goes to the server of the model it is made from
config = await app.config(value => { value.models.push({ ...value.models[0], id: "alias", sourceModel: "model-b", isAlias: true }); });
assert.equal(config.models.find(item => item.id === "alias").connectionId, "b", "a wrong connection of a custom model is corrected");
await app.ask("routed", "alias", "hello");
assert.equal(server.requests.filter(request => request.url.endsWith("/chat/completions")).at(-1).url, "/second/v1/chat/completions");
assert.equal(last().model, "model-b");
await app.config(value => { value.connections[0].apiKey = "fake-test-key"; });
assert.equal((await app.json("/api/models/context", "POST", { modelId: "model-a" })).apiContextWindowTokens, 4096, "the loaded length counts, not the model's maximum");
assert.equal(server.requests.at(-1).headers.authorization, "Bearer fake-test-key");
config = await app.config(value => { value.connections[0].clearApiKey = true; });
assert.equal(config.connections[0].hasApiKey, false);
await app.json("/api/models/context", "POST", { modelId: "model-a" });
assert.equal(server.requests.at(-1).headers.authorization, undefined, "a removed key is not sent any more");

// ---- a stream that breaks is an error, and what came stays
for (const content of ["error", "malformed", "truncated"]) await app.ask(content, "model-a", content, { expected: "error" });
assert.equal((await app.json("/api/conversations/truncated")).branches[0].messages.at(-1).content, "Partial");

// ---- history: an answered question is told to the model, an effort the model does not know is not
const answered = { id: "history-choice", name: "ask_multiple_choice", status: "completed", startedAt: stamp(), arguments: { questions: [] }, result: { answers: [{ selections: ["Blue"] }] } };
await app.ask("history", "model-a", [{ role: "user", content: "Color?" }, { role: "assistant", content: "Saved", toolEvents: [answered] }, { role: "user", content: "Remember?" }], { reasoningPresetId: "high" });
assert.ok(last().messages.some(message => message.role === "tool" && message.content.includes("Blue")));
assert.equal(last().reasoning_effort, undefined);

// ---- deleting a chat while its answer is written
const slow = await app.reply(await app.conversation("slow", "model-a", "slow"));
await slow.reached(state => state.message.content);
assert.equal(await app.status("/api/inference/unload", "POST", { modelId: "model-a" }), 200);
assert.ok(server.requests.some(request => request.url.endsWith("/unload")), "a model in use can be unloaded on purpose");
assert.equal(await app.status("/api/conversations/slow", "DELETE"), 204);
await slow.end; await delay(1800);
assert.equal(await app.status("/api/conversations/slow"), 404, "the answer does not bring the chat back");
assert.equal(await app.status("/api/chat/slow"), 404);

// ---- questions to the person: stopped while waiting, or left behind by a server that ended
const choice = await app.reply(await app.conversation("choice", "model-a", "choice"), { tools: tools("multiple-choice") });
await choice.reached(state => state.status === "waiting");
assert.equal(await app.status("/api/chat/choice", "DELETE"), 202);
assert.equal((await choice.end).status, "stopped");
const question = async id => (await app.json(`/api/conversations/${id}`)).branches[0].messages.at(-1).toolEvents[0].status;
await until("the stopped question is saved", async () => await question("choice") === "error");
await app.conversation("orphan", "model-a", [{ role: "assistant", content: "", toolEvents: [{ ...answered, id: "orphan-tool", status: "waiting", result: undefined }] }]);
assert.equal(await question("orphan"), "error", "a question nobody waits for any more is over");

// ---- finished replies are kept for a while, but not without end
for (let index = 0; index < 66; index++) await app.ask(`cache-${index}`, "model-a", "Cache");
await until("the first finished reply is forgotten", async () => await app.status("/api/chat/cache-0") === 404, { timeout: 5000 });
assert.equal(await app.status("/api/chat/cache-65"), 200);

// ---- templates of a custom model: their effort is sent as it was typed, and the three ways to combine prompts
const modes = { replace: "Custom prompt", prepend: "Custom prompt\n\nBase prompt", append: "Base prompt\n\nCustom prompt" };
const templates = Object.keys(modes).map(mode => ({ id: mode, name: mode, kind: "custom", effort: `effort-${mode}`, systemPrompt: "Custom prompt", systemPromptMode: mode }));
for (const reasoningSupported of [true, false]) {
  await app.config(value => {
    changeModel(value, "model-b", { reasoningSupported, reasoningEfforts: reasoningSupported ? ["off", "on"] : [] });
    Object.assign(value.models.find(item => item.id === "alias"), { systemPrompt: "Base prompt", reasoningPresets: templates });
  });
  for (const [mode, prompt] of Object.entries(modes)) {
    await app.ask(`${mode}-${reasoningSupported}`, "alias", "template", { reasoningPresetId: mode });
    assert.equal(last().reasoning_effort, reasoningSupported ? `effort-${mode}` : undefined, "a custom model reasons only when its base does");
    const system = last().messages.find(message => message.role === "system").content;
    assert.ok(system.startsWith(prompt), `${mode}: ${system}`); assert.equal(system.includes("Base prompt"), mode !== "replace");
  }
}
done("templates survive every save, routing and keys, broken streams, history, deletion, questions, bounded cache, reasoning templates");
