import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import "./testing/app-loader.ts";

const { db } = await import("./database.ts");
const mcp = await import("./mcp.ts");

/** The settings screen sends the whole form. */
const check = (input: object) => mcp.testMcpConnection("u", input);
const seen: Array<{ method: string; authorization?: string }> = [];
let silent = false;
const listener = async (incoming: http.IncomingMessage, response: http.ServerResponse) => {
  let raw = ""; for await (const piece of incoming) raw += piece;
  if (silent) return;
  const message = raw ? JSON.parse(raw) as { id?: number; method: string; params?: { protocolVersion?: string } } : undefined;
  seen.push({ method: message?.method ?? incoming.method!, authorization: incoming.headers.authorization });
  if (message?.id === undefined) { response.writeHead(message ? 202 : 405); return response.end(); }
  const result = message.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } } : { tools: [{ name: "echo", inputSchema: { type: "object" } }] };
  if (!["initialize", "tools/list"].includes(message.method)) { response.writeHead(200, { "Content-Type": "application/json" }); return response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "no" } })); }
  response.writeHead(200, { "Content-Type": "application/json" }); response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
};
const servers = [http.createServer(listener), http.createServer(listener)];
const urls: string[] = [];
for (const server of servers) { server.listen(0, "127.0.0.1"); await once(server, "listening"); urls.push(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`); }
after(() => { for (const server of servers) { server.closeAllConnections(); server.close(); } setTimeout(() => process.exit(), 100).unref(); });
const stamp = new Date().toISOString();
db.prepare("INSERT INTO plans(id, name, storage_quota_bytes, served_model_ids, mcp_enabled, max_mcp_connections, created_at, updated_at) VALUES ('p', 'p', 536870912, '[]', 1, 9, ?, ?)").run(stamp, stamp);
// Only administrators may reach servers on this machine.
db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, plan_id, created_at, updated_at) VALUES ('u', 'u', 'u', 'x', 'superadmin', 'p', ?, ?)").run(stamp, stamp);

test("a saved key goes only to the server it was entered for", async () => {
  const saved = mcp.createMcpConnection("u", { name: "One", url: urls[0], authType: "api_key", credential: "KEY" });
  await check({ id: saved.id, name: "One", url: urls[0], authType: "api_key", credential: "" });
  assert.equal(seen.at(-1)?.authorization, "Bearer KEY");
  const before = seen.length;
  await assert.rejects(check({ id: saved.id, name: "One", url: urls[1], authType: "api_key", credential: "" }), { status: 400 });
  assert.throws(() => mcp.updateMcpConnection("u", saved.id, { name: "One", url: urls[1], authType: "api_key", credential: "" }), { status: 400 });
  assert.equal(seen.length, before, "the other server heard nothing");
  mcp.updateMcpConnection("u", saved.id, { name: "One", url: urls[0].replace("/mcp", "/v2/mcp"), authType: "api_key", credential: "" });
  await check({ id: saved.id, name: "One", url: urls[1], authType: "api_key", credential: "NEW" });
  assert.equal(seen.at(-1)?.authorization, "Bearer NEW");
});

test("a server's tools are asked for once, until the connection changes", async () => {
  const input = { name: "Two", url: urls[0], authType: "none" }, saved = mcp.createMcpConnection("u", input);
  const lists = () => seen.filter(item => item.method === "tools/list").length, before = lists();
  for (let round = 0; round < 3; round++) assert.equal((await mcp.mcpConnectionBindings("u", saved.id)).length, 1);
  assert.equal(lists(), before + 1);
  await new Promise(resolve => setTimeout(resolve, 5));
  mcp.updateMcpConnection("u", saved.id, { ...input, url: urls[1] });
  await mcp.mcpConnectionBindings("u", saved.id);
  assert.equal(lists(), before + 2);
  // The settings screen always asks.
  await mcp.listMcpTools("u", saved.id);
  assert.equal(lists(), before + 3);
});

test("a server that keeps silent is waited for once, not before every reply", { timeout: 60_000 }, async () => {
  const saved = mcp.createMcpConnection("u", { name: "Three", url: urls[0], authType: "none" });
  silent = true;
  try {
    await assert.rejects(mcp.mcpConnectionBindings("u", saved.id));
    const started = Date.now();
    await assert.rejects(mcp.mcpConnectionBindings("u", saved.id));
    assert.ok(Date.now() - started < 1_000);
  } finally { silent = false; }
});
