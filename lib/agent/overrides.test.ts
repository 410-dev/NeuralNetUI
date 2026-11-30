import assert from "node:assert/strict";
import test from "node:test";
import { scheduleToolState } from "./overrides.ts";

test("a schedule without a tool list keeps the agent's switches", () => {
  const base = { version: 2 as const, providers: { "web-search": { enabled: true } } };
  assert.equal(scheduleToolState(base, undefined, ["web-search", "storage"]), base);
});

test("a schedule's tool list switches exactly those providers on and keeps their options", () => {
  const base = { version: 2 as const, providers: { "web-search": { enabled: true, options: { depth: 3 } }, "mcp:a": { enabled: true } } };
  const state = scheduleToolState(base, ["mcp:a", "page-visit"], ["web-search", "page-visit", "storage"])!;
  assert.deepEqual(state.providers, {
    "web-search": { enabled: false, options: { depth: 3 } },
    "page-visit": { enabled: true },
    storage: { enabled: false },
    "mcp:a": { enabled: true },
  });
});
