import assert from "node:assert/strict";
import test from "node:test";
import { coverElements } from "./modal-stack.ts";

test("the page is usable again when a dialog and the one inside it close together, whichever goes first", () => {
  for (const outerFirst of [true, false]) {
    const app = { inert: false }, outer = { inert: false };
    const releaseOuter = coverElements([app]), releaseInner = coverElements([app, outer]);
    assert.deepEqual([app.inert, outer.inert], [true, true]);
    for (const release of outerFirst ? [releaseOuter, releaseInner] : [releaseInner, releaseOuter]) release();
    assert.deepEqual([app.inert, outer.inert], [false, false]);
  }
});

test("closing the inner dialog gives the outer one back and keeps the page covered", () => {
  const app = { inert: false }, outer = { inert: false };
  const releaseOuter = coverElements([app]), releaseInner = coverElements([app, outer]);
  releaseInner(); releaseInner();
  assert.deepEqual([app.inert, outer.inert], [true, false]);
  releaseOuter();
  assert.equal(app.inert, false);
});

test("what was inert before a dialog opened stays inert after it", () => {
  const snapshot = { inert: true };
  coverElements([snapshot])();
  assert.equal(snapshot.inert, true);
});
