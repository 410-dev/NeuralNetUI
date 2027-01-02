// A real LM Studio server, whose own protocol no stand-in speaks: progress of the prompt, reasoning on and off, tools
// and a picture. Skipped unless LM_STUDIO_URL names one (LM_STUDIO_MODEL: a model's key; else a loaded or small one).
//
//   LM_STUDIO_URL=http://localhost:1234 npm run test:integration -- --only lm-studio
import assert from "node:assert/strict";
import sharp from "sharp";
import { done, skipped, startApp, tools } from "./lib/app.mjs";

const baseUrl = (process.env.LM_STUDIO_URL || "").replace(/\/+$/, "");
if (!baseUrl) { skipped("all of it: set LM_STUDIO_URL"); process.exit(0); }

const inventory = (await (await fetch(`${baseUrl}/api/v1/models`)).json()).models.filter(model => model.type === "llm");
const chosen = process.env.LM_STUDIO_MODEL || inventory.sort((a, b) => b.loaded_instances.length - a.loaded_instances.length || a.size_bytes - b.size_bytes)[0]?.key;
const app = await startApp(), lm = { id: "lm", name: "LM Studio", driver: "lmstudio", baseUrl, apiKey: "" };
const model = (await app.json("/api/models/detect", "POST", lm)).models.find(item => item.sourceModel === chosen);
assert.ok(model, `LM Studio does not have ${chosen}`);
const on = { id: "on", name: "on", kind: "custom", effort: "on", systemPrompt: "", systemPromptMode: "append" }, off = { ...on, id: "off", name: "off", effort: "off" };
await app.connect([{ ...lm, models: [{ ...model, contextWindowTokens: 8192, visionImageMode: "max-resolution", visionMaxEdgePixels: 1024, reasoningPresets: [off, on] }] }], value => { value.harnessSettings.maxOutputTokens = 512; });
const options = { reasoningPresetId: "off" }, percent = state => state.waitPhase === "processing-prompt" && typeof state.waitProgress === "number";

const first = await app.ask("first", model.id, "Remember the word orchid. Reply with OK.", options);
assert.ok(first.states.some(percent), "the prompt's progress is shown");
const followUp = await app.ask("follow-up", model.id, [{ role: "user", content: "Remember the word orchid. Reply with OK." }, { role: "assistant", content: first.message.content }, { role: "user", content: "What word did I ask you to remember?" }], options);
assert.match(followUp.message.content, /orchid/i);

if (model.reasoningSupported) {
  const thinking = await app.ask("thinking", model.id, "What is 2+3? Explain briefly.", { reasoningPresetId: "on" });
  assert.ok(thinking.message.reasoning && thinking.message.reasoningTokens > 0);
}
const clock = await app.ask("clock", model.id, "Call the get_current_time tool to tell me the current time. Do not guess.", { ...options, tools: tools("current-time") });
const called = clock.states.findIndex(state => state.message.toolEvents?.some(event => event.name === "get_current_time" && event.status === "completed"));
assert.ok(called >= 0); assert.ok(clock.states.slice(called + 1).some(percent), "also for the request after the tool");

const long = await app.reply(await app.conversation("long", model.id, "Count from 1 to 10000 and explain each number in detail."), options);
await long.reached(state => state.message.content); await app.status("/api/chat/long", "DELETE");
assert.equal((await long.end).status, "stopped");

if (model.imageInput !== false) {
  const picture = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#d02020" } }).png().toBuffer(), form = new FormData();
  form.append("files", new File([picture], "red.png", { type: "image/png" })); form.append("thumbnail-0", new File([picture], "red-small.png", { type: "image/png" })); form.append("dimensions-0", JSON.stringify({ width: 2000, height: 1000 }));
  const { attachments } = await app.json("/api/uploads", "POST", form);
  assert.match((await app.ask("picture", model.id, [{ role: "user", content: "Which color fills this image? One word.", attachments }], options)).message.content, /red/i);
}
done(`${chosen}: progress, history, reasoning, tools, stopping, a picture`);
