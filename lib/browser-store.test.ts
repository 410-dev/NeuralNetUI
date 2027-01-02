import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";
import { artifactKey, forgetStoredChats, forgetStoredData, formKey, readStored, sweepStoredData, writeStored } from "./browser-store.ts";

/** Local Storage with a limit, as browsers have. */
function storage(limit: number) {
  const values = new Map<string, string>();
  const size = () => [...values].reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  return {
    get length() { return values.size; }, key: (at: number) => [...values.keys()][at] ?? null,
    getItem: (key: string) => values.get(key) ?? null, removeItem: (key: string) => void values.delete(key),
    setItem(key: string, value: string) { const before = values.get(key); values.set(key, value); if (size() > limit) { if (before === undefined) values.delete(key); else values.set(key, before); throw new Error("QuotaExceededError"); } },
  };
}
const use = (limit = 100_000) => { (globalThis as { localStorage?: unknown }).localStorage = storage(limit); };
beforeEach(() => use());

test("forms and artifact data go with their chat and leave the others", () => {
  writeStored(formKey("a", "s"), "1", "a"); writeStored(formKey("b", "s"), "2", "b");
  writeStored(artifactKey("me", "event:1"), "3", "a"); writeStored(artifactKey("me", "file:1"), "4");
  localStorage.setItem("neural-sidebar-collapsed", "true");
  forgetStoredChats(["a"]);
  assert.deepEqual([formKey("a", "s"), formKey("b", "s"), artifactKey("me", "event:1"), artifactKey("me", "file:1")].map(readStored), [null, "2", null, "4"]);
  forgetStoredData();
  assert.equal(readStored(formKey("b", "s")), null); assert.equal(readStored(artifactKey("me", "file:1")), null);
  assert.equal(readStored("neural-sidebar-collapsed"), "true");
});

test("old forms and those without an index entry are swept", () => {
  localStorage.setItem(formKey("old-version", "s"), '{"model":{"pw":"hunter2"}}');
  writeStored(formKey("a", "s"), "1", "a");
  sweepStoredData();
  assert.equal(readStored(formKey("old-version", "s")), null); assert.equal(readStored(formKey("a", "s")), "1");
  sweepStoredData(Date.now() + 15 * 86_400_000);
  assert.equal(readStored(formKey("a", "s")), null);
});

test("a full browser storage drops the oldest entries first and says when nothing is left to drop", async () => {
  use(900);
  writeStored(artifactKey("me", "1"), "x".repeat(300));
  await new Promise(resolve => setTimeout(resolve, 3));
  writeStored(artifactKey("me", "2"), "y".repeat(200));
  await new Promise(resolve => setTimeout(resolve, 3));
  assert.equal(writeStored(artifactKey("me", "3"), "z".repeat(300)), true);
  assert.equal(readStored(artifactKey("me", "1")), null); assert.equal(readStored(artifactKey("me", "2")), "y".repeat(200));
  assert.equal(writeStored(artifactKey("me", "4"), "w".repeat(5000)), false);
});
