import assert from "node:assert/strict";
import test from "node:test";
import { ComputerLink, decodeFrame, encodeFrame, FRAME, WINDOW_BYTES } from "./computer-link.ts";

const json = (value: unknown) => Buffer.from(JSON.stringify(value));
/** A stand-in for the computer: records frames and answers by hand. */
function pair() {
  const sent: Array<{ type: number; stream: number; payload: Buffer }> = [];
  let onFrame: (frame: { type: number; stream: number; payload: Buffer }) => void = () => undefined;
  const link = new ComputerLink(frame => { const decoded = decodeFrame(frame); sent.push(decoded); queueMicrotask(() => onFrame(decoded)); });
  return { link, sent, on: (handler: typeof onFrame) => { onFrame = handler; }, answer: (type: number, stream: number, payload?: Uint8Array) => link.receive(encodeFrame(type, stream, payload)) };
}

test("a request and its answer travel as frames; our own secrets do not", async () => {
  const { link, sent, on, answer } = pair();
  on(({ type, stream }) => { if (type !== FRAME.END) return; answer(FRAME.HEAD, stream, json({ status: 201, headers: { "content-type": "application/json" } })); answer(FRAME.DATA, stream, Buffer.from('{"ok":')); answer(FRAME.DATA, stream, Buffer.from("true}")); answer(FRAME.END, stream); });
  const response = await link.fetch("/mcp", { method: "POST", body: "hello", headers: { Authorization: "Bearer x", Cookie: "a=b", "X-NNUI-User": "u" } });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { ok: true });
  const open = JSON.parse(sent[0].payload.toString()) as { path: string; headers: Record<string, string> };
  assert.equal(open.path, "/mcp");
  assert.deepEqual(open.headers, { "content-length": "5", "x-nnui-user": "u" });
  assert.equal(link.streams.size, 0);
});

test("a large upload waits for the computer to take it", async () => {
  const { link, sent, on, answer } = pair();
  const total = WINDOW_BYTES * 2 + 10; let received = 0;
  const pending = link.fetch("/files", { method: "PUT", body: new Uint8Array(total) });
  await new Promise(resolve => setTimeout(resolve, 10));
  received = sent.filter(frame => frame.type === FRAME.DATA).reduce((sum, frame) => sum + frame.payload.length, 0);
  assert.equal(received, WINDOW_BYTES, "no more than the window without credit");
  on(({ type, stream }) => { if (type === FRAME.END) { answer(FRAME.HEAD, stream, json({ status: 200, headers: {} })); answer(FRAME.END, stream); } });
  const credit = Buffer.alloc(4); credit.writeUInt32BE(WINDOW_BYTES * 2);
  answer(FRAME.WINDOW, 1, credit);
  assert.equal((await pending).status, 200);
});

test("credit is given back only for what the reader took", async () => {
  const { link, sent, on, answer } = pair();
  on(({ type, stream }) => { if (type === FRAME.END) { answer(FRAME.HEAD, stream, json({ status: 200, headers: {} })); for (let index = 0; index < 16; index++) answer(FRAME.DATA, stream, new Uint8Array(65_536)); } });
  const response = await link.fetch("/files");
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(sent.filter(frame => frame.type === FRAME.WINDOW).length, 0);
  const reader = response.body!.getReader();
  for (let index = 0; index < 4; index++) await reader.read();
  assert.ok(sent.some(frame => frame.type === FRAME.WINDOW));
  await reader.cancel();
  assert.ok(sent.some(frame => frame.type === FRAME.RESET), "a reader that leaves stops the transfer");
});

test("a lost connection and an abort end what was running", async () => {
  const { link, on, answer } = pair();
  const waiting = link.fetch("/mcp");
  const abort = new AbortController(), aborted = link.fetch("/mcp", { signal: abort.signal });
  abort.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  on(() => undefined); answer(FRAME.HEAD, 1, json({ status: 200, headers: {} }));
  const text = (await waiting).text();
  link.close("gone");
  await assert.rejects(text, /gone/);
  await assert.rejects(link.fetch("/mcp"), /not connected/);
});
