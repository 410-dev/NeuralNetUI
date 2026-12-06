import assert from "node:assert/strict";
import test from "node:test";
import { templateEffortFallback } from "./provider-requests.ts";

const jinja = '{"error":{"code":500,"message":"\\n------------\\nWhile executing CallExpression ...\\nError: Jinja Exception: Unexpected reasoning effort on. Supported efforts are xhigh, high, low and off.","type":"server_error"}}';
const levels = '{"error":{"code":400,"message":"reasoning_effort \\"medium\\" is not supported by the chat template, supported levels: low, high, xhigh","type":"invalid_request_error"}}';

test("a chat template's refused effort falls back to the nearest supported value", () => {
  assert.equal(templateEffortFallback(jinja, "on"), "high");
  assert.equal(templateEffortFallback(levels, "medium"), "high");
  assert.equal(templateEffortFallback(levels, "minimal"), "low");
  assert.equal(templateEffortFallback(levels, "max"), "xhigh");
  assert.equal(templateEffortFallback(jinja, "none"), "off");
  assert.equal(templateEffortFallback(levels, "off"), "low");
  assert.equal(templateEffortFallback('{"error":"model not loaded"}', "on"), undefined);
  assert.equal(templateEffortFallback("Unexpected reasoning effort on. Supported efforts are on.", "on"), null);
});
