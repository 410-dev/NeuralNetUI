import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { APP_VERSION } from "./version.ts";

test("the supplied NeuralNetUI artwork drives the favicon", async () => {
  assert.deepEqual(await readFile("app/icon.png"), await readFile("neuralnetui.png"));
});

test("the version shown in the app is the package's", async () => {
  assert.equal(APP_VERSION, JSON.parse(await readFile("package.json", "utf8")).version);
});
