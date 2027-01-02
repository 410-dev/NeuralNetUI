// Scheduled tasks end to end: a chat model schedules a task with its tool, the scheduler wakes the chat, the run's
// control function notes / skips / finishes, stale browser saves are refused, and the API manages tasks.
// Needs a production build (npm run build). Takes about two minutes: the scheduler ticks every 20 seconds.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import Database from 'better-sqlite3';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const calls = [];
let runBehaviour = 'note';
const sse = (res, chunks) => { res.setHeader('Content-Type', 'text/event-stream'); res.end(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'); };
const toolCall = (res, id, name, args) => sse(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const text = (res, content) => sse(res, [{ choices: [{ delta: { content }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'base' }] }));
  if (req.url !== '/v1/chat/completions') { res.statusCode = 404; return res.end('{}'); }
  if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { content: 'Title' }, finish_reason: 'stop' }] }));
  calls.push(body);
  const last = body.messages.at(-1);
  const lastUser = [...body.messages].reverse().find(message => message.role === 'user');
  const userText = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content);
  if (last.role === 'tool') return text(res, userText.includes('PING-RUN') ? (runBehaviour === 'skip' ? 'Nothing new.' : 'Pong result') : 'Scheduled it.');
  if (userText.endsWith('SCHEDULE')) return toolCall(res, 'sched-call', 'schedule_task', { title: 'Ping', instructions: 'PING-RUN', every_minutes: 1, run_if: 'there is something new', stop_when: 'the third run' });
  if (userText.includes('PING-RUN')) {
    if (runBehaviour === 'plain') return text(res, 'Fresh chat result');
    return toolCall(res, 'control-' + calls.length, 'scheduled_task_control', runBehaviour === 'note' ? { action: 'note', note: 'seen 1' } : runBehaviour === 'skip' ? { action: 'skip' } : { action: 'finish', note: 'done' });
  }
  return text(res, 'Hello');
});
mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
const data = await mkdtemp(path.join(os.tmpdir(), 'neural-schedules-'));
const dbPath = path.join(data, 'test.sqlite3');
const port = Number(process.env.SCHEDULE_TEST_PORT || 32297); const root = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env: { ...process.env, NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_DB_PATH: dbPath }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
let cookie = '';
const api = (route, method = 'GET', body) => fetch(root + route, { method, headers: { 'Content-Type': 'application/json', cookie }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
async function json(route, method, body) { const response = await api(route, method, body); const value = response.status === 204 ? {} : await response.json(); assert.ok(response.ok, `${route}: ${JSON.stringify(value)}`); return value; }
const stamp = new Date().toISOString();
async function waitFor(check, label, ms = 60000) { const end = Date.now() + ms; while (Date.now() < end) { const value = await check(); if (value) return value; await delay(1000); } throw new Error(`Timed out: ${label}`); }
const sqlite = () => new Database(dbPath);
function forceDue(id) { const db = sqlite(); db.prepare('UPDATE agent_schedules SET next_run_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id); db.close(); }

try {
  for (let i = 0; i < 150; i++) { try { if ((await fetch(root + '/api/auth/status')).ok) break; } catch {} await delay(100); }
  const setup = await api('/api/auth/setup', 'POST', { username: 'sched', displayName: 'Schedule QA', password: 'ScheduleLocal-20261228' }); assert.equal(setup.status, 201); cookie = setup.headers.get('set-cookie').split(';')[0];
  let config = await json('/api/config');
  const model = { id: 'base', sourceModel: 'base', name: 'Base model', isAlias: false, visible: true, agentEnabled: true, connectionId: 'test', reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 32000 };
  config.connections = [{ id: 'test', name: 'Mock', driver: 'openai', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: '', models: [model] }];
  config.models = [model]; config.preferences.language = 'ko'; config.preferences.defaultModelId = 'base';
  config.harnessSettings = { ...config.harnessSettings, titleEnabled: false };
  config = await json('/api/config', 'PUT', config);

  // Without the plan's agent switch there are no scheduled tasks.
  assert.equal((await json('/api/schedules')).access.enabled, false);
  { const db = sqlite(); db.prepare('UPDATE plans SET agent_enabled = 1, agent_min_interval_minutes = 1, served_model_ids = ?').run(JSON.stringify(['base'])); db.close(); }
  assert.equal((await json('/api/schedules')).access.enabled, true);

  // The chat model schedules a task with its tool.
  const conversation = { id: 'chat-a', title: 'Chat A', modelId: 'base', activeBranchId: 'b-a', createdAt: stamp, updatedAt: stamp, branches: [{ id: 'b-a', name: 'Main', messages: [{ id: 'u1', role: 'user', content: 'please SCHEDULE', createdAt: stamp }], createdAt: stamp, updatedAt: stamp }] };
  await json('/api/conversations', 'POST', conversation);
  await json('/api/chat', 'POST', { conversationId: 'chat-a', branchId: 'b-a', assistantMessageId: 'a1', modelId: 'base', messages: conversation.branches[0].messages, tools: { version: 2, providers: {} }, clientContext: { timeZone: 'Asia/Seoul', language: 'ko' } });
  await (await api('/api/chat/chat-a')).text();
  const offered = calls[0].tools.map(tool => tool.function.name);
  assert.ok(offered.includes('schedule_task') && offered.includes('list_scheduled_tasks'), offered.join(','));
  assert.ok(!offered.includes('scheduled_task_control'), 'control is only offered in scheduled runs');
  let list = (await json('/api/schedules')).schedules;
  assert.equal(list.length, 1); const task = list[0];
  assert.equal(task.target, 'chat'); assert.equal(task.conversationId, 'chat-a'); assert.equal(task.modelId, 'base', 'a task the chat model schedules is pinned to that model'); assert.equal(task.rule.type, 'interval'); assert.equal(task.timeZone, 'Asia/Seoul'); assert.equal(task.runCondition, 'there is something new'); assert.ok(task.nextRuns.length >= 1);
  assert.equal((await json('/api/schedules/pulse?conversationId=chat-a')).chatTasks, 1);

  // Run 1: the run arrives as a marked message, the model leaves a note.
  const seq0 = (await json('/api/conversations/chat-a')).scheduledSeq; assert.equal(seq0, 0);
  runBehaviour = 'note'; forceDue(task.id);
  const run1 = await waitFor(async () => { const c = await json('/api/conversations/chat-a'); const reply = c.branches[0].messages.find(m => m.role === 'assistant' && m.scheduledTask && m.content === 'Pong result'); return reply && c; }, 'first scheduled run');
  const marked = run1.branches[0].messages.filter(m => m.scheduledTask);
  assert.equal(marked.length, 2); assert.equal(marked[0].role, 'user'); assert.equal(marked[0].content, 'PING-RUN'); assert.match(marked[0].contextPrefix, /Scheduled task "Ping" · run 1/); assert.match(marked[0].contextPrefix, /Run only if: there is something new/);
  const runCall = calls.find(call => JSON.stringify(call.messages).includes('PING-RUN') && call.tools?.some(tool => tool.function.name === 'scheduled_task_control'));
  assert.ok(runCall, 'the scheduled run offers scheduled_task_control'); assert.ok(!runCall.tools.some(tool => tool.function.name === 'schedule_task'), 'a scheduled run cannot create tasks');
  await waitFor(async () => (await json(`/api/schedules/${task.id}`)).runs[0]?.status === 'completed', 'run 1 recorded');
  let detail = await json(`/api/schedules/${task.id}`);
  assert.equal(detail.schedule.memo, 'seen 1'); assert.equal(detail.schedule.runCount, 1); assert.equal(detail.schedule.lastStatus, 'completed');
  assert.ok(run1.scheduledSeq > 0);

  // A browser that saves a copy from before the run is refused, whatever it thinks it has seen; on the newer copy it saves.
  const typed = { id: 'u-stale', role: 'user', content: 'typed later', createdAt: new Date().toISOString() };
  const withTyped = chat => ({ ...chat, branches: [{ ...chat.branches[0], messages: [...chat.branches[0].messages, typed] }] });
  for (const old of [withTyped(conversation), { ...withTyped(conversation), revision: 1 }]) { const refused = await api('/api/conversations/chat-a', 'PUT', old); assert.equal(refused.status, 409); assert.equal((await refused.json()).code, 'stale'); }
  const merged = await json('/api/conversations/chat-a', 'PUT', withTyped(await json('/api/conversations/chat-a')));
  assert.ok(merged.branches[0].messages.some(m => m.content === 'Pong result')); assert.equal(merged.branches[0].messages.at(-1).id, 'u-stale');
  // One that has seen them may delete them.
  const trimmed = await json('/api/conversations/chat-a', 'PUT', { ...merged, branches: [{ ...merged.branches[0], messages: merged.branches[0].messages.filter(m => !m.scheduledTask) }] });
  assert.ok(!trimmed.branches[0].messages.some(m => m.scheduledTask));

  // Run 2: the run condition does not hold, so the run leaves no trace.
  runBehaviour = 'skip'; forceDue(task.id);
  await waitFor(async () => (await json(`/api/schedules/${task.id}`)).runs[0]?.status === 'skipped', 'run 2 skipped');
  const afterSkip = await json('/api/conversations/chat-a');
  assert.ok(!afterSkip.branches[0].messages.some(m => m.scheduledTask), JSON.stringify(afterSkip.branches[0].messages.map(m => m.content)));
  assert.equal((await json(`/api/schedules/${task.id}`)).schedule.runCount, 2);

  // Run 3: the stop condition holds, the task ends itself.
  runBehaviour = 'finish'; forceDue(task.id);
  await waitFor(async () => { const value = await json(`/api/schedules/${task.id}`); return !value.schedule.enabled && value.schedule.endReason === 'condition'; }, 'run 3 finished the task');
  detail = await json(`/api/schedules/${task.id}`); assert.equal(detail.schedule.memo, 'done'); assert.equal(detail.schedule.nextRuns.length, 0);

  // The API: a calendar task in a new chat each time, run now, max runs, validation.
  const minimum = await api('/api/schedules', 'POST', { title: 'Too often', instructions: 'x', target: 'chat', conversationId: null, kind: 'recurring', rule: { type: 'cron', expr: 'not a cron' }, timeZone: 'Asia/Seoul' });
  assert.equal(minimum.status, 400);
  const created = (await json('/api/schedules', 'POST', { title: 'Morning', instructions: 'PING-RUN brief', target: 'chat', conversationId: null, kind: 'recurring', rule: { type: 'calendar', times: ['09:00'], days: [1, 2, 3, 4, 5] }, timeZone: 'Asia/Seoul', maxRuns: 2 })).schedule;
  assert.equal(created.nextRuns.length, 2, 'max runs limits the preview'); assert.match(new Date(created.nextRunAt).toISOString(), /T00:00:00/);
  runBehaviour = 'plain';
  const started = await json(`/api/schedules/${created.id}`, 'POST');
  assert.ok(started.conversationId);
  await waitFor(async () => { const c = await json('/api/conversations/' + started.conversationId); return c.title === 'Morning' && c.branches[0].messages.some(m => m.content === 'Fresh chat result') && c; }, 'run now in a new chat');
  assert.equal((await json(`/api/schedules/${created.id}`)).schedule.runCount, 0, 'run now does not count');
  const temporary = { id: 'chat-temp', title: 'Temp', modelId: 'base', temporary: true, activeBranchId: 'b-t', createdAt: stamp, updatedAt: stamp, branches: [{ id: 'b-t', name: 'Main', messages: [], createdAt: stamp, updatedAt: stamp }] };
  await json('/api/conversations', 'POST', temporary);
  assert.equal((await api('/api/schedules', 'POST', { title: 'T', instructions: 'x', target: 'chat', conversationId: 'chat-temp', kind: 'once', at: new Date(Date.now() + 3600_000).toISOString() })).status, 400);
  // Turning an ended task back on needs room under its limits; editing the timing recomputes the next run.
  const revived = (await json('/api/schedules', 'PATCH', { id: task.id, enabled: true })).schedule; assert.equal(revived.enabled, true); assert.equal(revived.endReason, undefined);
  const edited = (await json('/api/schedules', 'PATCH', { id: task.id, kind: 'recurring', rule: { type: 'calendar', times: ['07:30'] }, timeZone: 'UTC' })).schedule;
  assert.match(edited.nextRunAt, /T07:30:00/);
  // A deleted chat ends its tasks at their next run.
  await json('/api/conversations/chat-a', 'DELETE'); forceDue(task.id);
  await waitFor(async () => (await json(`/api/schedules/${task.id}`)).schedule.endReason === 'chat_deleted', 'deleted chat ends the task');
  // A pinned model that is gone fails the run instead of using another model.
  const pinned = (await json('/api/schedules', 'POST', { title: 'Pinned', instructions: 'PING-RUN pinned', target: 'chat', conversationId: null, kind: 'once', at: new Date(Date.now() + 3600_000).toISOString(), modelId: 'gone-model', timeZone: 'UTC' })).schedule;
  forceDue(pinned.id);
  await waitFor(async () => { const value = await json(`/api/schedules/${pinned.id}`); return value.schedule.lastStatus === 'failed' && /gone-model/.test(value.schedule.lastError || '') && value; }, 'pinned model refuses to fall back');
  // Agent tasks run on the schedule clock even though the agent's automatic runs are off (a new agent starts with them off).
  const agentTask = (await json('/api/schedules', 'POST', { title: 'Agent job', instructions: 'check things', target: 'agent', kind: 'once', at: new Date(Date.now() + 3600_000).toISOString(), timeZone: 'UTC' })).schedule;
  forceDue(agentTask.id);
  await waitFor(async () => (await json(`/api/schedules/${agentTask.id}`)).runs.length > 0, 'agent task queued a subagent run');
  assert.equal((await json('/api/agent')).settings.enabled, false);
  await json('/api/schedules', 'DELETE', { ids: [task.id, created.id, pinned.id, agentTask.id] });
  assert.equal((await json('/api/schedules')).schedules.length, 0);
  console.log('PASS: separate clock, model pinning (strict), agent tasks without automatic runs, chat tool scheduling, scheduled runs with note/skip/finish, stale saves refused, calendar/new-chat/run-now, validation, deleted chat');
} catch (error) { console.error(logs.slice(-6000)); throw error; } finally { child.kill(); mock.close(); }
