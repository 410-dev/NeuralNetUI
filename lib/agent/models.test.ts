import test from "node:test";
import assert from "node:assert/strict";
import { agentModelAllowed } from "./models.ts";

test("only models an administrator switched on are usable by the agent; aliases follow their base", () => {
  const models = [
    { id: "auto", sourceModel: "auto", isAlias: false, agentEnabled: true },
    { id: "gemma", sourceModel: "gemma-31b", isAlias: false },
    { id: "alias-a", sourceModel: "auto", isAlias: true },
    { id: "alias-b", sourceModel: "gemma-31b", isAlias: true, agentEnabled: true },
  ];
  assert.deepEqual(models.map(model => agentModelAllowed(model, models)), [true, false, true, false]);
});
