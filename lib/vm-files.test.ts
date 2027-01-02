import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "./testing/app-modules.ts";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-vm-files-"));
const { db } = await import("./database.ts");
const computers = await import("./computers.ts");
const { ComputerLink, decodeFrame, encodeFrame, FRAME } = await import("./computer-link.ts");
const { runVmFileTool } = await import("./vm-files.ts");

test("a file refused for its size ends its transfer on the computer", async () => {
  const stamp = new Date().toISOString();
  db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, storage_quota_bytes, created_at, updated_at) VALUES ('u', 'u', 'x', 'u', 'user', 1048576, ?, ?)").run(stamp, stamp);
  const { id } = computers.joinComputer({ code: computers.createSetup("u", false).code, kind: "light" });
  const sent: number[] = [];
  const link = new ComputerLink(frame => {
    const { type, stream } = decodeFrame(frame); sent.push(type);
    if (type === FRAME.END) queueMicrotask(() => { link.receive(encodeFrame(FRAME.HEAD, stream, Buffer.from(JSON.stringify({ status: 200, headers: { "content-length": "5000000000" } })))); link.receive(encodeFrame(FRAME.DATA, stream, new Uint8Array(65_536))); });
  });
  computers.computerLinks().set(id, { link, close: reason => link.close(reason) });
  await assert.rejects(runVmFileTool("u", "copy_to_storage", { path: "big.bin" }, new AbortController().signal), /larger than/);
  assert.equal(link.streams.size, 0);
  assert.ok(sent.includes(FRAME.RESET));
});
