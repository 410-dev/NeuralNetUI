// Registers a running Full Computer (vm-agent/full-computer) as the account's virtual computer and checks what
// NeuralNetUI sees: the computer's info (Chrome through NoHeadless), its tools plus the browser tools it carries,
// and the cookie dialog's answer for a Chrome-managed jar.
//
//   FULL_COMPUTER_URL=http://127.0.0.1:7333 FULL_COMPUTER_KEY=<vm key> node scripts/test-full-computer-integration.mjs
//
// Skipped when the variables are not set.
import assert from "node:assert/strict";
import { done, skipped, startApp } from "./lib/app.mjs";

const computer = (process.env.FULL_COMPUTER_URL || "").replace(/\/+$/, ""), key = process.env.FULL_COMPUTER_KEY || "";
if (!computer || !key) { skipped("all of it: set FULL_COMPUTER_URL and FULL_COMPUTER_KEY"); process.exit(0); }

const app = await startApp(), { json } = app, request = route => app.request(route, "GET", undefined, { timeout: 90_000 });
await app.plan({ mcpEnabled: true, maxMcpConnections: 2 });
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
done(`${tested.toolCount} computer tools, ${tools.filter(name => name.startsWith("browser_")).length} browser tools, Chrome online, shared workspace.`);
