import assert from "node:assert/strict";
import test from "node:test";
import { copyTitle } from "./conversation-duplicate.ts";

test("copies are numbered from 2, taking the first free number", () => {
  assert.equal(copyTitle("Plans", ["Plans"]), "Plans-2");
  assert.equal(copyTitle("Plans", ["Plans", "Plans-2", "Plans-3"]), "Plans-4");
  assert.equal(copyTitle("Plans", ["Plans", "Plans-3"]), "Plans-2");
  assert.equal(copyTitle("Plans-2", ["Plans", "Plans-2"]), "Plans-3");
});

test("a number that belongs to the name stays", () => {
  assert.equal(copyTitle("2026-12", ["2026-12"]), "2026-12-2");
  assert.equal(copyTitle("Plans-2", ["Plans-2"]), "Plans-2-2");
});

test("a long name keeps its number within the limit", () => {
  const long = "가".repeat(200), first = copyTitle(long, [long]), second = copyTitle(long, [long, first]);
  assert.equal(first.length, 200); assert.ok(first.endsWith("-2")); assert.ok(second.endsWith("-3"));
});
