import assert from "node:assert/strict";
import test from "node:test";
import { nextComposerExpanded, shouldExpandComposer } from "./composer-layout.ts";

test("the composer expands before text reaches the inline wrap boundary", () => {
  assert.equal(shouldExpandComposer(false, "draft", 200, 181), false);
  assert.equal(shouldExpandComposer(false, "draft", 200, 182), true);
  assert.equal(shouldExpandComposer(false, "draft", 200, 199), true);
});

test("stacked content, explicit newlines, and cramped controls still expand the composer", () => {
  assert.equal(shouldExpandComposer(true, "draft", 300, 30), true);
  assert.equal(shouldExpandComposer(false, "a\nb", 300, 30), true);
  assert.equal(shouldExpandComposer(false, "draft", 149, 30), true);
});

test("an open composer folds back only when the field is empty", () => {
  assert.equal(nextComposerExpanded(false, false, "draft", 200, 30), false);
  assert.equal(nextComposerExpanded(false, false, "draft", 200, 190), true);
  assert.equal(nextComposerExpanded(true, false, "d", 200, 8), true);
  assert.equal(nextComposerExpanded(true, false, " ", 200, 4), true);
  assert.equal(nextComposerExpanded(true, false, "", 200, 0), false);
  assert.equal(nextComposerExpanded(true, true, "", 200, 0), true);
});
