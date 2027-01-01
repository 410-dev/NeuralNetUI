import assert from "node:assert/strict";
import test from "node:test";
import { activeParts, DEFAULT_PERSONALIZATION, instructionsPrompt, memoryList, memoryPrompt, namePrompt, normalizePersonalization, normalizePersonalSwitches, partAvailable } from "./personalization.ts";
import { keptPrompt, readPromptRecords, resolveChatPrompt, withoutKeptPrompt, withSystemPromptOverride, type PromptRecord } from "./system-prompt.ts";
import { ROLE_TURNS_KEY } from "./role-turns.ts";

test("unreadable settings keep their defaults, and a partial save keeps the rest", () => {
  assert.deepEqual(normalizePersonalization("x"), DEFAULT_PERSONALIZATION);
  const saved = normalizePersonalization({ name: "  호연\n님 ", nameScope: "nowhere", referenceScope: "chat" });
  assert.equal(saved.name, "호연 님"); assert.equal(saved.nameScope, "both"); assert.equal(saved.referenceScope, "chat");
  const next = normalizePersonalization({ instructionsScope: "off" }, { ...saved, instructions: "Be brief" });
  assert.equal(next.instructions, "Be brief"); assert.equal(next.instructionsScope, "off"); assert.equal(next.name, "호연 님");
  assert.deepEqual(normalizePersonalSwitches({ memory: false, name: "yes" }), { name: true, instructions: true, memory: false, reference: true });
});

test("a scope decides where a part may be used and a chat can only switch it off", () => {
  const settings = normalizePersonalization({ nameScope: "both", instructionsScope: "chat", memoryScope: "agent", referenceScope: "off" });
  const on = { name: true, instructions: true, memory: true, reference: true };
  assert.deepEqual(activeParts(settings, "chat", on), { name: true, instructions: true, memory: false, reference: false });
  assert.deepEqual(activeParts(settings, "chat", { ...on, name: false }), { name: false, instructions: true, memory: false, reference: false });
  // The agent does not follow a chat's switches.
  assert.deepEqual(activeParts(settings, "agent", { ...on, name: false }), { name: true, instructions: false, memory: true, reference: false });
  assert.equal(partAvailable(settings, "reference", "chat"), false);
});

test("empty parts say nothing, and the wording follows the language", () => {
  assert.equal(namePrompt("  ", "ko"), ""); assert.equal(instructionsPrompt("\n", "en"), ""); assert.equal(memoryPrompt("", "ko"), "");
  assert.match(namePrompt("호연", "ko"), /호연/); assert.match(namePrompt("Sam", "en"), /call them "Sam"/);
  assert.match(memoryPrompt("", "en", "chat"), /user_memory/); assert.match(memoryPrompt("- a", "ko", "agent"), /workboard_add/);
  assert.ok(!memoryPrompt("- a", "en").includes("user_memory"), "a read-only session is not told to save");
});

test("memories are listed oldest first and the oldest are left out when they do not fit", () => {
  const entries = ["2026-01-03", "2026-01-01", "2026-01-02"].map((day, index) => ({ id: `m${index}`, text: `fact ${day}`, updatedAt: `${day}T00:00:00.000Z` }));
  const all = memoryList(entries, 10_000, "en", true).split("\n");
  assert.deepEqual(all.map(line => line.slice(0, 6)), ["- [m1]", "- [m2]", "- [m0]"]);
  const some = memoryList(entries, 40, "en", false);
  assert.match(some, /^\(2 older memories/); assert.match(some, /2026-01-03/); assert.ok(!some.includes("2026-01-02"));
});

const model = { systemPrompt: "model v2" };
const record = (patch: Partial<PromptRecord> = {}): PromptRecord => ({ modelId: "m", modelName: "M", prompt: "model v1", source: "model", recordedAt: "2026-01-01T00:00:00.000Z", usedAt: "2026-01-01T00:00:00.000Z", ...patch });

test("a chat keeps its recorded prompt, and what the person wrote wins over it", () => {
  const base = { model, selectedId: "m", allowed: true };
  assert.deepEqual([resolveChatPrompt(base).prompt, resolveChatPrompt(base).outdated], ["model v2", false]);
  const kept = resolveChatPrompt({ ...base, records: [record()] });
  assert.deepEqual([kept.prompt, kept.current, kept.outdated], ["model v1", "model v2", true]);
  assert.equal(resolveChatPrompt({ ...base, records: [record({ presetId: "p" })] }).prompt, "model v2", "a record belongs to its preset");
  assert.equal(resolveChatPrompt({ ...base, personal: "mine", records: [record()] }).prompt, "mine");
  assert.equal(resolveChatPrompt({ ...base, personal: "mine v2", records: [record({ source: "personal", prompt: "mine v1" })] }).prompt, "mine v1");
  assert.equal(resolveChatPrompt({ ...base, records: [record()], session: { m: { __none__: " own " } } }).prompt, "own");
  // Once the administrator closes the model's prompt, neither the chat's nor the account's text applies.
  assert.equal(resolveChatPrompt({ ...base, allowed: false, personal: "mine", records: [record({ source: "personal", prompt: "mine" })], session: { m: { __none__: "own" } } }).prompt, "model v2");
  assert.deepEqual(readPromptRecords([{ modelId: "m" }, null, record()]).length, 1);
});

test("a prompt written for another model is offered, newest first, and deleted only on request", () => {
  let prompts = withSystemPromptOverride({}, "a", undefined, "first");
  prompts = withSystemPromptOverride(prompts, "b", "p", "second");
  assert.equal(keptPrompt(prompts, "b", "p"), undefined, "in use");
  assert.deepEqual(keptPrompt(prompts, "c", undefined), { modelId: "b", presetId: "p", prompt: "second" });
  prompts = withSystemPromptOverride(prompts, "a", undefined, "first again");
  assert.equal(keptPrompt(prompts, "c", undefined)?.prompt, "first again");
  prompts = { ...prompts, c: { [ROLE_TURNS_KEY]: "{}" } };
  assert.equal(keptPrompt(prompts, "c", undefined, [ROLE_TURNS_KEY])?.prompt, "first again");
  prompts = withoutKeptPrompt(prompts, "first again", [ROLE_TURNS_KEY]);
  assert.deepEqual(prompts, { b: { p: "second" }, c: { [ROLE_TURNS_KEY]: "{}" } });
});
