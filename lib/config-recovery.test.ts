import assert from "node:assert/strict";
import test from "node:test";
import { salvageConfig, type ConfigCheck } from "./config-recovery.ts";

type Shape = { connections: Array<{ id: string; note?: string }>; preferences: { appearance: { pinned?: string[]; glow: boolean } } };
const defaults: Shape = { connections: [{ id: "default" }], preferences: { appearance: { pinned: ["a"], glow: true } } };
const stored = { connections: [{ id: "one" }, { id: "two" }], preferences: { appearance: { glow: false } } };
const check = (value: unknown): ConfigCheck<Shape> => {
  const config = value as Shape, issues: Array<{ path: PropertyKey[] }> = [];
  config.connections.forEach((item, index) => { if (!item?.id) issues.push({ path: ["connections", index] }); if (item?.note !== undefined && typeof item.note !== "string") issues.push({ path: ["connections", index, "note"] }); });
  if (!Array.isArray(config.preferences?.appearance?.pinned)) issues.push({ path: ["preferences", "appearance", "pinned"] });
  return issues.length ? { success: false, issues } : { success: true, data: config };
};

test("a field added since costs nothing else", () => {
  const result = salvageConfig(stored, defaults, check)!;
  assert.deepEqual(result.config, { ...stored, preferences: { appearance: { glow: false, pinned: ["a"] } } });
  assert.deepEqual(result.replaced, ["preferences.appearance.pinned"]);
  assert.equal("pinned" in stored.preferences.appearance, false, "the stored object is not changed");
});

test("a group of another shape falls back as a whole, and nothing beside it", () => {
  const strict = (value: unknown): ConfigCheck<Shape> => { const config = value as Shape & { extra?: { mode?: string } }; return config.extra && typeof config.extra.mode !== "string" ? { success: false, issues: [{ path: ["extra", "mode"] }, { path: ["extra", "level"] }] } : check(value); };
  const result = salvageConfig({ ...stored, extra: { other: 1 } }, defaults, strict)!;
  assert.equal("extra" in result.config, false);
  assert.deepEqual(result.config.connections, stored.connections);
});

test("a refused value inside an entry is unset; the entry stays", () => {
  const result = salvageConfig({ ...stored, connections: [{ id: "one", note: 5 }, { id: "two" }] }, defaults, check)!;
  assert.deepEqual(result.config.connections, [{ id: "one" }, { id: "two" }]);
});

test("a refused entry or an unreadable whole is left for a person", () => {
  assert.equal(salvageConfig({ ...stored, connections: [{}, { id: "two" }] }, defaults, check), undefined);
  assert.equal(salvageConfig({ ...stored, connections: [{ other: 1 }, { id: "two" }] }, defaults, value => (value as Shape).connections[0].id ? check(value) : { success: false, issues: [{ path: ["connections", 0, "id"] }] }), undefined, "no default entry is mixed in");
  assert.equal(salvageConfig([], defaults, check), undefined);
  assert.equal(salvageConfig("x", defaults, check), undefined);
  assert.equal(salvageConfig(stored, {}, () => ({ success: false, issues: [{ path: ["preferences", "appearance", "glow"] }] })), undefined, "checks that never pass end");
});
