import assert from "node:assert/strict";
import test from "node:test";
import { contextOverflowDetails } from "./harness.ts";
import { describeModelError, ModelServerError, providerMessage } from "./model-errors.ts";

test("only administrators read a provider's own words", () => {
  const body = JSON.stringify({ error: { message: "Incorrect API key provided: sk-pro***1234. Organization org-abc", type: "invalid_request_error" } });
  const error = new ModelServerError(body, 401, body);
  const user = describeModelError(error, { admin: false, language: "en" });
  assert.match(user, /rejected the workspace's API key.*401/); assert.ok(!/sk-|org-|\{/.test(user));
  const admin = describeModelError(error, { admin: true, language: "ko" });
  assert.match(admin, /API 키를 거부.*Incorrect API key provided/); assert.ok(!admin.includes("{"));
  assert.match(describeModelError(new ModelServerError("x", 503, "x"), { admin: false, language: "en" }), /had an error/);
  assert.equal(describeModelError(new Error("Our own text."), { admin: false, language: "en" }), "Our own text.");
});

test("the code still reads a context overflow from the original text", () => {
  const body = '{"error":{"message":"request exceeds the available context size","n_prompt_tokens":9000,"n_ctx":8192}}';
  assert.deepEqual(contextOverflowDetails(new ModelServerError(body, 400, body)), { promptTokens: 9000, contextWindow: 8192 });
});

test("messages are found in the shapes providers use, and are bounded", () => {
  assert.equal(providerMessage('[{"error":{"code":400,"message":"API key not valid"}}]'), "API key not valid");
  assert.equal(providerMessage('{"error":"no such model"}'), "no such model");
  assert.equal(providerMessage("null"), "null");
  assert.equal(providerMessage("x".repeat(9000)).length, 500);
});
