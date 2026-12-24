// Registers a running Full Computer (vm-agent/full-computer) as the account's virtual computer and checks what
// NeuralNetUI sees: the computer's info (Chrome through NoHeadless), its tools plus the browser tools it carries,
// and the cookie dialog's answer for a Chrome-managed jar.
//
//   FULL_COMPUTER_URL=http://127.0.0.1:7333 FULL_COMPUTER_KEY=<vm key> node scripts/test-full-computer-integration.mjs
//
// Needs a production build (npm run build). Skipped when the variables are not set.
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const computer = (process.env.FULL_COMPUTER_URL || "").replace(/\/+$/, ""), key = process.env.FULL_COMPUTER_KEY || "";
if (!computer || !key) { console.log("Full Computer integration skipped: set FULL_COMPUTER_URL and FULL_COMPUTER_KEY."); process.exit(0); }

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const data = await mkdtemp(path.join(os.tmpdir(), "neural-fc-"));
const reserve = http.createServer(); reserve.listen(0, "127.0.0.1"); await once(reserve, "listening");
const port = reserve.address().port; await new Promise(resolve => reserve.close(resolve));
const root = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["scripts/start-server.mjs", "start"], {
  cwd: process.cwd(), windowsHide: true,
  env: { ...process.env, HOSTNAME: "127.0.0.1", PORT: String(port), NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_DB_PATH: path.join(data, "qa.sqlite3") },
  stdio: ["ignore", "pipe", "pipe"],
});
let logs = "", cookie = "";
server.stdout.on("data", chunk => logs = (logs + chunk).slice(-12000));
server.stderr.on("data", chunk => logs = (logs + chunk).slice(-12000));
async function request(route, method = "GET", body) {
  return fetch(root + route, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(90_000) });
}
async function json(route, method = "GET", body) {
  const response = await request(route, method, body), value = await response.json().catch(() => ({}));
  assert.ok(response.ok, `${method} ${route}: ${response.status} ${JSON.stringify(value)}`);
  return value;
}

try {
  for (let index = 0; index < 150; index++) {
    try { if ((await fetch(`${root}/api/auth/status`)).ok) break; } catch {}
    if (index === 149) throw new Error(`Server did not start.\n${logs}`);
    await delay(100);
  }
  const setup = await request("/api/auth/setup", "POST", { username: "fcqa", displayName: "FC QA", password: "Fc-QA-Password-2026" });
  assert.equal(setup.status, 201); cookie = setup.headers.get("set-cookie").split(";")[0];

  const vm = { kind: "vm", name: "Virtual computer", description: "", url: `${computer}/vm/mcp`, authType: "api_key", credential: key, enabled: true, toolDefinitions: "on_demand" };
  const tested = await json("/api/mcp-connections/test", "POST", vm);
  for (const name of ["computer_info", "shell_run", "screen_capture", "mouse", "keyboard"]) assert.ok(tested.tools.includes(name), `the computer offers ${name}`);

  const connection = (await json("/api/mcp-connections", "POST", vm)).connection;
  const info = (await json("/api/vm/info")).info;
  assert.equal(info.browser.engine, "chrome", "the browser is Chrome");
  assert.equal(info.browser.online, true, "Chrome is linked to the gateway");
  assert.equal(info.workspace.shared, true, "everyone shares one workspace");
  assert.equal(info.gui.control, true, "screen, mouse and keyboard are available");
  assert.equal(info.desktop_tools?.engine, "agent-desktop", "apps can be used by element");

  // The permission list holds the computer's tools and the browser tools it carries (listed from Chrome).
  const permissions = (await json(`/api/mcp-connections/${connection.id}/tools`)).tools;
  const policies = Object.fromEntries(permissions.map(tool => [tool.name, tool.policy])), tools = permissions.map(tool => tool.name);
  assert.equal(policies.desktop_snapshot, "always_allow", "reading an app's elements needs no approval");
  assert.equal(policies.desktop_click, "always_ask", "acting on an app asks by default");
  for (const name of ["shell_run", "browser_navigate", "browser_snapshot", "browser_click", "browser_markdown", "browser_fill", "browser_screenshot", "desktop_snapshot", "desktop_click", "desktop_set_value", "desktop_focus_window"]) assert.ok(tools.includes(name), `tool list has ${name}: ${tools.join(", ")}`);
  assert.ok(!tools.includes("browser_browser_select"), "browser selection is hidden");

  const cookies = await request("/api/vm/cookies");
  assert.equal(cookies.status, 409, "Chrome keeps its own cookies");
  console.log(`Full Computer integration passed: ${tested.toolCount} computer tools, ${tools.filter(name => name.startsWith("browser_")).length} browser tools, Chrome online, shared workspace.`);
} finally {
  server.kill();
  await Promise.race([once(server, "exit"), delay(5_000)]).catch(() => undefined);
  await rm(data, { recursive: true, force: true });
}
