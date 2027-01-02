// The whole path of Settings > Computer with a real computer process (vm-agent/neuralnetui_vm.py) on this machine:
// one-time code, outgoing connection, tools, files, reconnecting, the web desktop's raw connection, and another app
// signing in with OAuth and using the computer over MCP. Needs python3.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import WebSocket from "ws";
import { delay, done, freePort, listen, PASSWORD, start, startApp, stopped, tempFolder, until } from "./lib/app.mjs";

const run = promisify(execFile), work = tempFolder("computer"), vmPort = await freePort();
const server = await startApp(), { root, port, cookie, json, request } = server;
let logs = "", computerProcess;
const startComputer = () => { const child = start("python3", [vm, "--config", config], { env, stdio: ["ignore", "pipe", "pipe"] }); for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-16000); }); return child; };
const computer = async () => (await json("/api/computers")).computers[0];

// A stand-in for the desktop's VNC server: greets, then echoes.
let desktopVisits = 0;
const desktop = net.createServer(socket => { desktopVisits++; socket.write("RFB 003.008\n"); socket.on("data", chunk => socket.write(chunk)); socket.on("error", () => undefined); });
await listen(desktop);
const env = { ...process.env, NNUI_VM_KEY: "integration-test-key-0123456789", NNUI_VM_PORT: String(vmPort), NNUI_VM_HOME: path.join(work, "vm"), NNUI_VM_ACCOUNTS: "0", NNUI_VM_LINK_FILE: path.join(work, "link.json"), NNUI_VM_VNC_PORT: String(desktop.address().port) };
const vm = "vm-agent/neuralnetui_vm.py", config = path.join(work, "vm.json");

await writeFile(config, "{}");

// -- the installer's part: a code, a process, a link
const { code } = await json("/api/computers/setups", "POST", {});
await run("python3", [vm, "--config", config, "--join", root, "--code", code, "--stage", "installing"], { env });
assert.equal((await json("/api/computers")).setups[0].stage, "installing");
computerProcess = startComputer();
const joined = await run("python3", [vm, "--config", config, "--join", root, "--code", code, "--kind", "full", "--name", "QA computer"], { env });
assert.match(joined.stdout, /Connected/);
await assert.rejects(run("python3", [vm, "--config", config, "--join", root, "--code", code], { env }), /not valid/, "a code works once");
const connected = await until("the computer connects", async () => { const item = await computer(); return item?.online && item.info ? item : undefined; });
assert.deepEqual([connected.name, connected.kind, connected.info.desktop], ["QA computer", "full", true]);
assert.equal((await stat(env.NNUI_VM_LINK_FILE)), "600", "only its owner can read the computer's secret");

// -- NeuralNetUI's own use of it
const tools = (await json(`/api/mcp-connections/${connected.connectionId}/tools`)).tools;
assert.ok(tools.some(tool => tool.name === "shell_run"));
assert.equal((await json("/api/vm/info")).info.server_version, "1.6.0");
const { usage, outdated } = await json("/api/vm/usage");
assert.equal(outdated, false);
assert.ok(usage.cpu.percent >= 0 && usage.cpu.percent <= 100 && usage.memory.used > 0 && usage.memory.total > usage.memory.used && usage.disk.total > usage.disk.used, JSON.stringify(usage));
assert.deepEqual((await json("/api/schedules/pulse")).computer, { online: true });

// -- the desktop: only for the owner, only from our own page
// Looking whether there is a desktop must not connect to it: TigerVNC locks an address out after a few such visits.
if (process.platform === "linux") assert.equal(desktopVisits, 0);
const viewer = (headers) => new WebSocket(`ws://127.0.0.1:${port}/api/computers/${connected.id}/desktop`, { headers });
const refused = async headers => { const socket = viewer(headers); const [error] = await once(socket, "error"); return error.message; };
assert.match(await refused({ origin: root }), /403/, "no sign-in");
assert.match(await refused({ origin: "https://evil.example", cookie }), /403/, "another site");
const screen = viewer({ origin: root, cookie }), seen = [];
screen.on("message", chunk => seen.push(chunk));
await until("the desktop greets", () => Buffer.concat(seen).toString().startsWith("RFB"));
seen.length = 0; const bulk = randomBytes(3 * 1024 * 1024);
for (let offset = 0; offset < bulk.length; offset += 100_000) screen.send(bulk.subarray(offset, offset + 100_000));
await until("3 MB echo", () => seen.reduce((sum, chunk) => sum + chunk.length, 0) >= bulk.length);
assert.ok(Buffer.concat(seen).equals(bulk), "the desktop's bytes arrive unchanged");
screen.close();

// -- another app: discovery, registration, approval, tokens
const address = `${root}/userapi/vm/${connected.id}/mcp`;
const first = await fetch(address, { method: "POST", body: "{}" });
assert.equal(first.status, 401);
const resource = await (await fetch(/resource_metadata="([^"]+)"/.exec(first.headers.get("www-authenticate"))[1])).json();
assert.equal(resource.resource, address);
const metadata = await (await fetch(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
const client = await (await fetch(metadata.registration_endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_name: "QA app", redirect_uris: ["https://app.example/cb"], token_endpoint_auth_method: "none" }) })).json();
const verifier = randomBytes(32).toString("base64url"), query = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: "https://app.example/cb", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "xyz", resource: address }).toString();
assert.match((await json(`/api/oauth/authorize?${query}`)).error, /허용되어 있지 않습니다/, "off until the owner switches it on");
await json(`/api/computers/${connected.id}`, "PATCH", { shared: true });
assert.equal((await json(`/api/oauth/authorize?${query}`)).computer.name, "QA computer");
assert.equal((await request("/api/oauth/authorize", "POST", { query, allow: true, password: "wrong" })).status, 401);
const back = new URL((await json("/api/oauth/authorize", "POST", { query, allow: true, password: PASSWORD })).redirect);
assert.equal(back.searchParams.get("state"), "xyz");
const token = await (await fetch(metadata.token_endpoint, { method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code: back.searchParams.get("code"), redirect_uri: "https://app.example/cb", client_id: client.client_id, code_verifier: verifier }) })).json();
assert.ok(token.access_token, JSON.stringify(token));

// -- and its use of the computer, with the official MCP client
const app = new Client({ name: "qa", version: "1" });
await app.connect(new StreamableHTTPClientTransport(new URL(address), { authProvider: { token: async () => token.access_token } }));
assert.ok((await app.listTools()).tools.some(tool => tool.name === "shell_run"));
const shell = async command => { const result = await app.callTool({ name: "shell_run", arguments: { command } }); return JSON.parse(result.content[0].text); };
assert.equal((await shell("echo 안녕 $((6*7))")).stdout, "안녕 42\n");
assert.equal((await shell("head -c 90000 /dev/zero | tr '\\0' x")).stdout.length, 90000);
await json(`/api/mcp-connections/${connected.connectionId}/tools`, "PUT", { tools: [{ name: "shell_run", policy: "blocked" }] });
assert.ok(!(await app.listTools()).tools.some(tool => tool.name === "shell_run"), "a blocked tool is not listed");
assert.match((await app.callTool({ name: "shell_run", arguments: { command: "id" } })).content[0].text, /blocked/);
const overview = await computer();
assert.equal(overview.apps[0].name, "QA app"); assert.equal(overview.calls[0].tool, "shell_run");
const log = (await json("/api/vm/usage")).calls;
assert.deepEqual(log.slice(0, 2).map(call => [call.source, call.tool, call.ok]), [["QA app", "shell_run", true], ["QA app", "shell_run", true]]);

// -- restarts on either side heal by themselves
await server.stop(); await delay(500); await server.start();
await until("it reconnects after NeuralNetUI restarted", async () => (await computer())?.online);
await stopped(computerProcess);
await until("NeuralNetUI notices it is gone", async () => (await computer())?.online === false);
computerProcess = startComputer();
await until("it reconnects after its own restart", async () => (await computer())?.online);

// -- revoking and disconnecting
await json(`/api/computers/${connected.id}/apps/${(await computer()).apps[0].id}`, "DELETE");
assert.equal((await fetch(address, { method: "POST", body: "{}", headers: { authorization: `Bearer ${token.access_token}` } })).status, 401);
await json(`/api/computers/${connected.id}`, "DELETE");
await until("the computer learns it was removed", () => /disconnected in NeuralNetUI; connect it again/.test(logs));
assert.equal((await json("/api/computers")).computers.length, 0);
assert.equal((await json("/api/schedules/pulse")).computer, null);
done("code, link, tools, desktop, OAuth, MCP, blocking, reconnecting, revoking.");
async function stat(file) { const { statSync } = await import("node:fs"); await readFile(file); return (statSync(file).mode & 0o777).toString(8); }
