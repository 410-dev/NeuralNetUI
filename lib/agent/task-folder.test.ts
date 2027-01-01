import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-task-folder-test-"));
const { db } = await import("../database.ts");
const store = await import("./store.ts");
const { normalizeToolState, setStorageFolder } = await import("../tools/state.ts");
const { scheduleToolState } = await import("./overrides.ts");
const { withAccountSwitches } = await import("../tools/levels.ts");
const stamp = new Date().toISOString();
db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, created_at, updated_at) VALUES ('u', 'u', 'x', 'u', 'user', ?, ?)").run(stamp, stamp);
const A = { id: "00000000-0000-4000-8000-00000000000a", access: "write" as const }, B = { ...A, id: "00000000-0000-4000-8000-00000000000b" };
const task = (extra: object) => store.addAgentSchedule("u", { title: "t", instructions: "i", target: "agent", everyMinutes: 120, ...extra }, 1);

test("a task keeps its folder until the person clears it", () => {
  const made = task({ storageFolder: A });
  assert.deepEqual(made.storageFolder, A);
  assert.deepEqual(store.updateAgentSchedule("u", made.id, { title: "other" }, 1).storageFolder, A);
  assert.equal(store.updateAgentSchedule("u", made.id, { storageFolder: null }, 1).storageFolder, undefined);
});

test("an unreadable folder stays a limit", () => {
  const made = task({ storageFolder: A });
  db.prepare("UPDATE agent_schedules SET storage_folder = 'broken' WHERE id = ?").run(made.id);
  assert.ok(store.getAgentSchedule("u", made.id)!.storageFolder);
  assert.equal(normalizeToolState({ version: 2, providers: { storage: { folder: A } } }).providers.storage.enabled, false);
});

test("a session limited to a folder cannot reach further through a task", () => {
  const free = task({}), same = task({ storageFolder: A }), other = task({ storageFolder: B });
  assert.throws(() => store.checkTaskFolder(A, free, "c"), /only one storage folder/);
  assert.throws(() => store.checkTaskFolder(A, other, "c"), /only one storage folder/);
  store.checkTaskFolder(A, same, "c");
  assert.throws(() => store.checkTaskFolder({ ...A, access: "read" }, same, "c"), /only one storage folder/, "read access does not reach a task that may write");
  store.checkTaskFolder(undefined, free, "c");
});

test("the agent's and the task's folder survive the task's tool list and the account's defaults", () => {
  const agent = setStorageFolder({ version: 2, providers: { storage: { enabled: true } } }, B);
  for (const tools of [undefined, ["storage"]]) {
    const state = withAccountSwitches(scheduleToolState(agent, tools, ["storage", "browser"])!, { storage: "allow", browser: "off" });
    assert.deepEqual(state.providers.storage.folder, B);
    assert.deepEqual(setStorageFolder(state, A).providers.storage.folder, A);
  }
});
