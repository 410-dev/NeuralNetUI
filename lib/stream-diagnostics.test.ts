import assert from "node:assert/strict";
import test from "node:test";
import { createStreamStats, describeStreamFailure, errorChain, noteChunk, noteRecord } from "./stream-diagnostics.ts";

test("stream stats count keep-alives, payloads and the longest gap", () => {
  const stats = createStreamStats(0);
  stats.headersAt = 300;
  noteChunk(stats, 120, 400); noteRecord(stats, 'data: {"choices":[]}', 400);
  noteChunk(stats, 14, 15_400); noteRecord(stats, ": keep-alive", 15_400);
  noteChunk(stats, 14, 30_400); noteRecord(stats, ": keep-alive", 30_400);
  noteRecord(stats, "", 30_400);
  assert.equal(stats.bytes, 148);
  assert.equal(stats.chunks, 3);
  assert.equal(stats.keepAlives, 2);
  assert.equal(stats.payloads, 1);
  assert.equal(stats.firstPayloadAt, 400);
  assert.equal(stats.maxGapMs, 15_000);
});

test("error chain follows causes and codes", () => {
  const socket = Object.assign(new Error("other side closed"), { name: "SocketError", code: "UND_ERR_SOCKET" });
  const error = new TypeError("terminated", { cause: socket });
  assert.equal(errorChain(error), "TypeError: terminated <- SocketError: other side closed [UND_ERR_SOCKET]");
  assert.equal(errorChain("plain"), "plain");
});

test("failure line carries timing and context", () => {
  const stats = createStreamStats(1_000);
  stats.headersAt = 1_500;
  noteChunk(stats, 10, 2_000); noteRecord(stats, "data: {}", 2_000);
  const line = describeStreamFailure(stats, new TypeError("terminated"), { conversation: "c1", lmfSession: undefined, sawPayload: true }, 128_000);
  assert.match(line, /^Model stream failed: conversation=c1 sawPayload=true elapsed=127\.0s headers=0\.5s firstPayload=1\.0s sinceLastByte=126\.0s maxGap=0\.5s bytes=10 chunks=1 payloads=1 keepAlives=0 /);
  assert.ok(!line.includes("lmfSession"));
  assert.match(line, /error="TypeError: terminated"$/);
});
