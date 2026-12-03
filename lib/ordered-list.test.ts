import assert from "node:assert/strict";
import test from "node:test";
import { applyPreferredOrder, moveItemById, moveItemsById, nudgeItemById } from "./ordered-list.ts";

const items = [{ id: "a" }, { id: "b" }, { id: "c" }];

test("moves an item to a dropped item's position", () => {
  assert.deepEqual(moveItemById(items, "c", "a").map(({ id }) => id), ["c", "a", "b"]);
  assert.deepEqual(moveItemById(items, "missing", "a"), items);
});

test("nudges an item by one position and respects boundaries", () => {
  assert.deepEqual(nudgeItemById(items, "b", -1).map(({ id }) => id), ["b", "a", "c"]);
  assert.deepEqual(nudgeItemById(items, "c", 1), items);
});

test("applies saved order while leaving newly discovered items stable at the end", () => {
  assert.deepEqual(applyPreferredOrder(items, ["c", "a"]).map(({ id }) => id), ["c", "a", "b"]);
});

test("moves several items as one contiguous block in their original order", () => {
  const list = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
  const ids = (result: { id: string }[]) => result.map(({ id }) => id).join("");
  assert.equal(ids(moveItemsById(list, ["b", "d"], "f")), "acefbd");
  assert.equal(ids(moveItemsById(list, ["e", "c"], "a")), "ceabdf");
  assert.equal(ids(moveItemsById(list, ["b", "e"], "c")), "acbedf");
  assert.equal(ids(moveItemsById(list, ["b", "e"], "d")), "acdbef");
  assert.equal(ids(moveItemsById(list, ["a", "c", "f"], "c")), "bacfde");
  assert.equal(ids(moveItemsById(list, ["c"], "a")), "cabdef");
  assert.equal(ids(moveItemsById(list, ["b", "d"], "missing")), "abcdef");
});
