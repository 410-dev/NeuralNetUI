import assert from "node:assert/strict";
import test from "node:test";
import { readServerEvents } from "./client-events.ts";

test("server-sent events are read whole, however the connection cuts them", async () => {
  const bytes = new TextEncoder().encode('data: {"text":"가나"}\n\nevent: update\r\ndata: one\r\n\r\n: ping\n\ndata: a\ndata: b\n\ndata: cut off');
  for (const size of [1, 7, bytes.length]) {
    const body = new ReadableStream<Uint8Array>({ start(controller) { for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size)); controller.close(); } });
    const read = []; for await (const event of readServerEvents(body)) read.push(event);
    assert.deepEqual(read, [{ event: "message", data: '{"text":"가나"}' }, { event: "update", data: "one" }, { event: "message", data: "a\nb" }]);
  }
});

test("leaving the loop closes the connection", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("data: 1\n\n")); }, cancel() { cancelled = true; } });
  for await (const { data } of readServerEvents(body)) { assert.equal(data, "1"); break; }
  assert.ok(cancelled);
});
