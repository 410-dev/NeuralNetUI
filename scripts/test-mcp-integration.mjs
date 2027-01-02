// Connections to MCP servers: testing one, keys that never come back out, the plan's limits, tool permissions, and both
// surviving a personal backup.
import assert from "node:assert/strict";
import http from "node:http";
import { done, listen, startApp } from "./lib/app.mjs";
import { backup, restore } from "./lib/backup.mjs";

const seenAuthorization = [];
const mcp = http.createServer(async (request, response) => {
  if (request.method === "DELETE") { response.writeHead(200).end(); return; }
  if (request.method !== "POST" || request.url !== "/mcp") { response.writeHead(404).end(); return; }
  seenAuthorization.push(request.headers.authorization || "");
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const message = JSON.parse(raw);
  if (message.id === undefined) { response.writeHead(202).end(); return; }
  let result;
  if (message.method === "initialize") result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Neural MCP QA", version: "1.0.0" } };
  else if (message.method === "tools/list") result = { tools: [{ name: "echo", description: "Echo text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }] };
  else { response.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Unknown method" } })); return; }
  response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
});
const address = `http://127.0.0.1:${await listen(mcp)}/mcp`, app = await startApp(), { json, request } = app;
await app.plan({ mcpEnabled: true, maxMcpConnections: 2 });

const base = { name: "QA MCP", description: "integration", url: address, authType: "api_key", credential: "qa-secret", enabled: true };
const tested = await json("/api/mcp-connections/test", "POST", base);
assert.equal(tested.toolCount, 1); assert.deepEqual(tested.tools, ["echo"]);
assert.ok(seenAuthorization.length >= 2); assert.ok(seenAuthorization.every(value => value === "Bearer qa-secret"));

const first = (await json("/api/mcp-connections", "POST", base)).connection;
assert.equal(first.hasCredential, true); assert.equal("credential" in first, false);
assert.equal(first.toolTimeoutSeconds, 20, "new connections default to a 20 second tool timeout");
assert.equal((await json(`/api/mcp-connections/${first.id}`, "PUT", { ...base, id: first.id, credential: "", toolTimeoutSeconds: 90 })).connection.toolTimeoutSeconds, 90);
assert.equal((await request(`/api/mcp-connections/${first.id}`, "PUT", { ...base, id: first.id, credential: "", toolTimeoutSeconds: 4 })).status, 400, "tool timeout below the minimum is rejected");
await json("/api/mcp-connections", "POST", { ...base, name: "QA MCP 2", authType: "none", credential: "" });
const overLimit = await request("/api/mcp-connections", "POST", { ...base, name: "QA MCP 3" });
assert.equal(overLimit.status, 409);
const listed = await json("/api/mcp-connections");
assert.equal(listed.connections.length, 2); assert.ok(listed.connections.every(item => !("credential" in item)));
const toolInventory=await json(`/api/mcp-connections/${first.id}/tools`);
assert.equal(toolInventory.tools[0].policy,"session_ask");
await json(`/api/mcp-connections/${first.id}/tools`,"PUT",{tools:[{name:"echo",policy:"always_allow"}]});
assert.equal((await json(`/api/mcp-connections/${first.id}/tools`)).tools[0].policy,"always_allow");

const image = await backup(app);
for (const connection of listed.connections) assert.equal((await request(`/api/mcp-connections/${connection.id}`, "DELETE")).status, 204);
assert.equal((await json("/api/mcp-connections")).connections.length, 0);
await restore(app, image, { mode: "replace" });
const restored = await json("/api/mcp-connections");
assert.equal(restored.connections.length, 2); assert.ok(restored.connections.every(item => !("credential" in item)));
assert.equal((await json(`/api/mcp-connections/${first.id}/tools`)).tools[0].policy,"always_allow","tool policy survives backup restore");
assert.equal((await json("/api/mcp-connections/test", "POST", { ...base, id: first.id, credential: "" })).toolCount, 1, "restored credentials remain usable");

const changedAuth = await request(`/api/mcp-connections/${first.id}`, "PUT", { ...base, id: first.id, authType: "oauth", credential: "" });
assert.equal(changedAuth.status, 400, "changing auth type must not reuse the previous credential");

await app.plan({ mcpEnabled: false, maxMcpConnections: 0 });
const preserved = await json("/api/mcp-connections");
assert.equal(preserved.connections.length, 2); assert.equal(preserved.entitlement.enabled, false);
assert.equal((await request("/api/mcp-connections/test", "POST", base)).status, 403);
assert.equal((await request(`/api/mcp-connections/${first.id}`, "DELETE")).status, 204, "disabled plans can still remove saved connections");
done("Streamable HTTP discovery, auth/redaction, plan limits, disabled-plan preservation, and encrypted backup restore.");
