import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-schedule-runs-"));
const { db } = await import("../database.ts");
const store = await import("../agent/store.ts");
const runs = await import("./store.ts");
const lmf = await import("../lmf.ts");
const stamp = new Date().toISOString();
db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, created_at, updated_at) VALUES ('u', 'u', 'U', 'x', 'user', ?, ?)").run(stamp, stamp);
const task = () => store.addAgentSchedule("u", { title: "T", instructions: "x", everyMinutes: 60, inMinutes: 0 }, 1);

test("a queued run is claimed once, and not after it was cancelled", () => {
  const run = store.createAgentRun("u", { kind: "schedule", title: "T", instructions: "x" });
  assert.deepEqual([store.claimAgentRun(run.id), store.claimAgentRun(run.id)], [true, false]);
  assert.equal(store.getAgentRun("u", run.id)?.status, "running");
  const cancelled = store.createAgentRun("u", { kind: "task", title: "T", instructions: "x" });
  store.updateAgentRun(cancelled.id, { status: "cancelled" });
  assert.equal(store.claimAgentRun(cancelled.id), false);
  store.updateAgentRun(run.id, { status: "completed" });
});

test("a due slot is taken once, and not from a task turned off meanwhile", () => {
  const item = task(), due = item.nextRunAt!;
  assert.deepEqual([store.advanceAgentSchedule(item.id, Date.now(), due), store.advanceAgentSchedule(item.id, Date.now(), due)], [true, false]);
  assert.equal(store.getAgentSchedule("u", item.id)?.runCount, 1);
  const off = task(); store.updateAgentSchedule("u", off.id, { enabled: false }, 1);
  assert.equal(store.advanceAgentSchedule(off.id, Date.now(), off.nextRunAt), false);
  assert.equal(store.advanceAgentSchedule("missing"), false);
});

test("a chat run ends once: a late result does not replace the first", () => {
  const run = runs.createScheduleRun("u", { scheduleId: task().id });
  assert.equal(runs.finishScheduleRun(run.id, { status: "completed" }), true);
  assert.equal(runs.finishScheduleRun(run.id, { status: "failed", error: "late" }), false);
  assert.equal(runs.getScheduleRun(run.id)?.status, "completed");
});

test("after a restart a task no longer says running, unless its run is still queued", () => {
  const cut = task(), waiting = task();
  for (const item of [cut, waiting]) store.recordScheduleOutcome(item.id, { status: "running" });
  store.createAgentRun("u", { kind: "schedule", title: "T", instructions: "x", scheduleId: waiting.id });
  store.failInterruptedSchedules("restarted");
  assert.equal(store.getAgentSchedule("u", cut.id)?.lastStatus, "failed");
  assert.equal(store.getAgentSchedule("u", waiting.id)?.lastStatus, "running");
});

test("a session record put back for the sweep never replaces a newer session", () => {
  lmf.saveLmfSession("c", "k", "m", "old");
  const [row] = lmf.lmfSessionRowsFor("c");
  lmf.dropLmfSessionRow(row); lmf.restoreLmfSessionRow(row);
  assert.equal(lmf.storedLmfSession("c", "k", "m"), "old");
  lmf.dropLmfSessionRow(row); lmf.saveLmfSession("c", "k", "m", "new"); lmf.restoreLmfSessionRow(row);
  assert.equal(lmf.storedLmfSession("c", "k", "m"), "new");
});
