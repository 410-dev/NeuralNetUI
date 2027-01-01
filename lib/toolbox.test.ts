import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-toolbox-test-"));
const { db } = await import("./database.ts");
const computers = await import("./computers.ts");
const box = await import("./toolbox.ts");
const { decideAgentCall } = await import("./agent/policy.ts");
const levels = await import("./tools/levels.ts");
const { scheduleToolState } = await import("./agent/overrides.ts");
const stamp = new Date().toISOString();

function account(id: string) {
  db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, preferences, created_at, updated_at) VALUES (?, ?, 'x', ?, 'user', '{}', ?, ?)").run(id, id, id, stamp, stamp);
}
const connect = (user: string, replaces?: unknown) => { computers.joinComputer({ code: computers.createSetup(user, false, replaces).code, name: "box", kind: "full" }); return computers.listComputers(user)[0]; };
const settings = (user: string) => JSON.parse((db.prepare("SELECT settings FROM agent_profiles WHERE user_id = ?").get(user) as { settings: string }).settings);
const task = (user: string) => db.prepare("SELECT tools, tool_levels, instructions FROM agent_schedules WHERE user_id = ?").get(user) as { tools: string; tool_levels: string | null; instructions: string };
/** An agent allowed to use `tool` without asking, and a task that lists it. */
function refer(user: string, tool: string) {
  db.prepare("INSERT INTO agent_profiles(user_id, conversation_id, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(user, `c-${user}`, JSON.stringify({ toolState: { version: 2, providers: { [tool]: { enabled: true } } }, toolRules: { [tool]: { write: "allow" } } }), stamp, stamp);
  db.prepare("INSERT INTO agent_schedules(id, user_id, kind, title, instructions, enabled, tools, tool_levels, created_at, updated_at) VALUES (?, ?, 'recurring', 'watch', 'use it', 1, ?, ?, ?, ?)").run(`s-${user}`, user, JSON.stringify(["youtube", tool]), JSON.stringify({ [tool]: "allow" }), stamp, stamp);
}
const allowed = (user: string, tool: string) => decideAgentCall(levels.effectiveRules(settings(user).toolRules, box.accountLevels(user)), tool, "browser_navigate", false);

test("a replaced computer keeps its id, its rules and its tasks", () => {
  account("a");
  const first = connect("a"), tool = `mcp:${first.connectionId}`;
  refer("a", tool);
  db.prepare("INSERT INTO mcp_tool_policies(connection_id, tool_name, policy, updated_at) VALUES (?, 'shell_run', 'always_allow', ?)").run(first.connectionId, stamp);
  computers.removeComputer("a", first.id);
  const [removed] = box.removedTools("a");
  assert.deepEqual([removed.id, removed.kind, removed.name, removed.use.agent, removed.use.tasks.map(item => item.title)], [tool, "vm", "box", true, ["watch"]]);
  assert.deepEqual(box.missingTools("a", ["youtube", tool]), ["box"]);
  const second = connect("a", { toolId: tool, keepPermissions: true });
  assert.notEqual(second.id, first.id);
  assert.equal(second.connectionId, first.connectionId);
  assert.equal(allowed("a", tool), "allow");
  assert.deepEqual(box.missingTools("a", JSON.parse(task("a").tools)), []);
  assert.equal((db.prepare("SELECT policy FROM mcp_tool_policies WHERE connection_id = ?").get(second.connectionId) as { policy: string }).policy, "always_allow");
  assert.equal(box.removedTools("a").length, 0);
  assert.equal((db.pragma("foreign_key_check") as unknown[]).length, 0);
});

test("without the permissions, places carry over but every change asks", () => {
  account("b");
  const first = connect("b"), tool = `mcp:${first.connectionId}`;
  refer("b", tool);
  box.setAccountLevel("b", tool, "allow");
  db.prepare("INSERT INTO mcp_tool_policies(connection_id, tool_name, policy, updated_at) VALUES (?, 'shell_run', 'always_allow', ?)").run(first.connectionId, stamp);
  computers.removeComputer("b", first.id);
  const second = connect("b", { toolId: tool, keepPermissions: false });
  assert.equal(second.connectionId, first.connectionId);
  assert.equal(settings("b").toolState.providers[tool].enabled, true);
  assert.ok(JSON.parse(task("b").tools).includes(tool));
  assert.equal(allowed("b", tool), "ask");
  assert.equal(task("b").tool_levels, null);
  assert.equal(db.prepare("SELECT 1 FROM mcp_tool_policies WHERE connection_id = ?").get(second.connectionId), undefined);
});

test("a new computer that replaces nothing gets no permission from the old one", () => {
  account("c");
  const first = connect("c"), tool = `mcp:${first.connectionId}`;
  refer("c", tool);
  computers.removeComputer("c", first.id);
  const second = connect("c"), next = `mcp:${second.connectionId}`;
  assert.notEqual(next, tool);
  assert.equal(allowed("c", next), "ask");
  // Afterwards, as for connections removed before the toolbox existed: no remembered entry, only references to the id.
  db.prepare("DELETE FROM toolbox_entries WHERE user_id = 'c'").run();
  assert.deepEqual(box.removedTools("c").map(item => item.id), [tool]);
  box.replaceTool("c", second.connectionId!, { toolId: tool, keepPermissions: true });
  assert.equal(computers.listComputers("c")[0].connectionId, first.connectionId);
  assert.equal(allowed("c", tool), "allow");
  assert.equal((db.pragma("foreign_key_check") as unknown[]).length, 0);
});

test("another account's tools, connected tools and other kinds cannot be replaced", () => {
  account("d");
  const mine = connect("d");
  const other = `mcp:${computers.listComputers("a")[0].connectionId}`;
  assert.throws(() => box.replaceTool("d", mine.connectionId!, { toolId: other, keepPermissions: true }), /찾을 수 없습니다/);
  assert.throws(() => box.replaceTool("d", computers.listComputers("a")[0].connectionId!, { toolId: other, keepPermissions: true }), /찾을 수 없습니다/);
  assert.throws(() => box.setAccountLevel("d", other, "allow"), /찾을 수 없습니다/);
  computers.removeComputer("d", mine.id);
  assert.throws(() => box.checkReplacement("d", { toolId: `mcp:${mine.connectionId}` }, "user"), /찾을 수 없습니다/);
  assert.throws(() => computers.createSetup("d", false, { toolId: other, keepPermissions: true }), /찾을 수 없습니다/);
});

test("a removed tool is forgotten only when no task needs it", () => {
  const first = computers.listComputers("a")[0], tool = `mcp:${first.connectionId}`;
  computers.removeComputer("a", first.id);
  assert.throws(() => box.forgetTool("a", tool), /watch/);
  db.prepare("UPDATE agent_schedules SET enabled = 0 WHERE user_id = 'a'").run();
  box.forgetTool("a", tool);
  assert.equal(box.removedTools("a").length, 0);
  assert.equal(settings("a").toolRules[tool], undefined);
});

test("levels: account default, agent rule, then the task's own", () => {
  const rules = levels.effectiveRules({ mail: { write: "allow" }, box: { tools: { rm: "ask" } } }, { mail: "ask", box: "allow" }, { mail: "ask" });
  assert.equal(decideAgentCall(rules, "mail", "send", false), "ask");
  assert.equal(decideAgentCall(rules, "box", "write", false), "allow");
  assert.equal(decideAgentCall(rules, "box", "rm", false), "ask");
  assert.equal(decideAgentCall(levels.effectiveRules({}, {}), "new", "write", false), "ask");
  assert.equal(levels.savedLevel(undefined, undefined, "off"), undefined);
  assert.equal(levels.savedLevel(true, { write: "allow" }, "off"), "allow");
  assert.equal(levels.savedLevel(true, { read: "ask", write: "allow" }, "off"), "ask");
  assert.equal(levels.savedLevel(false, { write: "allow" }, "allow"), "off");
  const state = levels.withAccountSwitches({ version: 2, providers: { a: { enabled: true } } }, { a: "off", b: "off", c: "allow" });
  assert.deepEqual([state.providers.a.enabled, state.providers.b.enabled, state.providers.c.enabled], [true, false, true]);
});

test("a hand-picked list never gains a tool connected later", () => {
  const state = scheduleToolState({ version: 2, providers: {} }, ["youtube"], ["youtube", "mcp:new"])!;
  assert.equal(levels.withAccountSwitches(state, { "mcp:new": "allow" }).providers["mcp:new"].enabled, false);
});
