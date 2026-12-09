import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_ROLE_TURNS, readRoleTurns, ROLE_TURNS_KEY, withRoleTurns, wrapUserTurn } from "./role-turns.ts";
import { readSystemPromptOverrides, systemPromptOverride } from "./system-prompt.ts";

test("the default markers wrap a user message as the role turn template", () => {
  assert.equal(wrapUserTurn("안녕", DEFAULT_ROLE_TURNS), "# END ASSISTANT\n# START USER\n안녕\n# END USER\n# START ASSISTANT");
  assert.equal(wrapUserTurn("hi", { before: "", after: "<|me|>" }), "hi\n<|me|>");
});

test("markers are kept per model beside the chat's prompts and survive the stored record", () => {
  const prompts = { m: { __none__: "persona" } };
  const on = withRoleTurns(prompts, "m", { enabled: true, before: "[U]", after: "[A]" });
  const stored = readSystemPromptOverrides(JSON.parse(JSON.stringify(on)));
  assert.deepEqual(readRoleTurns(stored, "m"), { enabled: true, before: "[U]", after: "[A]" });
  assert.equal(systemPromptOverride(stored, "m"), "persona");
  assert.equal(readRoleTurns(stored, "other").enabled, false);
});

test("switching the defaults off removes the entry and an unreadable one falls back to the defaults", () => {
  const on = withRoleTurns({}, "m", { ...DEFAULT_ROLE_TURNS, enabled: true });
  assert.deepEqual(withRoleTurns(on, "m", DEFAULT_ROLE_TURNS), {});
  assert.deepEqual(readRoleTurns({ m: { [ROLE_TURNS_KEY]: "{" } }, "m"), DEFAULT_ROLE_TURNS);
});
