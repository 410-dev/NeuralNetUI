// Scheduled work runs exactly once: a due agent task, a periodic check and a chat task each start one model session,
// a run's LMFuseFramework session is never closed under a running reply, "Run now" pressed twice cannot put two runs in
// one chat, and a restart fails only what was really interrupted. Needs a production build (npm run build).
import assert from 'node:assert/strict';
import http from 'node:http';
import { connection, delay, done, listen, model, startApp, until } from './lib/app.mjs';

// A small LMFuseFramework: sessions, and a DELETE that cancels the session's running request like lmfd does.
const sessions = new Map(); const requests = []; const closedWhileRunning = []; let nextSession = 0; let replyMs = 1200;
const chunk = value => `data: ${JSON.stringify(value)}\n\n`;
const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const piece of req) raw += piece;
  const url = new URL(req.url, 'http://mock');
  res.setHeader('Content-Type', 'application/json');
  if (url.pathname === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'base' }] }));
  const named = url.pathname.match(/^\/v1\/lmf\/sessions\/([^/]+)$/)?.[1];
  if (named) {
    const session = sessions.get(named);
    if (!session) { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: 'unknown session', code: 'session_not_found' } })); }
    if (req.method === 'DELETE') { sessions.delete(named); if (session.cancel) { closedWhileRunning.push(named); session.cancel(); } return res.end('{}'); }
    return res.end(JSON.stringify({ id: named }));
  }
  if (url.pathname !== '/v1/chat/completions') { res.statusCode = 404; return res.end('{}'); }
  const body = JSON.parse(raw);
  if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { content: 'Title' }, finish_reason: 'stop' }] }));
  const wanted = req.headers['x-lmf-session'];
  const id = wanted && wanted !== 'new' && sessions.has(wanted) ? wanted : `s${++nextSession}`;
  const session = sessions.get(id) ?? {}; sessions.set(id, session);
  const users = body.messages.filter(message => message.role === 'user').map(message => typeof message.content === 'string' ? message.content : JSON.stringify(message.content));
  requests.push({ id, text: users.at(-1) ?? '', at: Date.now() });
  res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('X-LMF-Session', id);
  res.write(chunk({ lmf: { session: id }, choices: [{ delta: { role: 'assistant', content: '' }, finish_reason: null }] }));
  // Replies of one task end at different times, as real ones do.
  const timer = setTimeout(() => { session.cancel = undefined; res.end(chunk({ choices: [{ delta: { content: 'Done.' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }) + 'data: [DONE]\n\n'); }, replyMs + (requests.length % 2) * 800);
  session.cancel = () => { clearTimeout(timer); res.end(chunk({ error: { message: 'request canceled', type: 'api_error', code: 'canceled' } }) + 'data: [DONE]\n\n'); };
});
const app = await startApp(), { json, request: api, sql } = app;
const waitFor = (check, label, ms = 25_000) => until(label, check, { timeout: ms, every: 250 });
const forceDue = id => sql(db => db.prepare('UPDATE agent_schedules SET next_run_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), id));
const sent = word => requests.filter(request => request.text.includes(word));
const soon = () => new Date(Date.now() + 3600_000).toISOString();
const newTask = async input => (await json('/api/schedules', 'POST', { kind: 'recurring', rule: { type: 'interval', minutes: 180 }, at: soon(), timeZone: 'UTC', ...input })).schedule;

await app.connect([connection('test', `http://127.0.0.1:${await listen(mock)}/v1`, [model('base', 'test', { name: 'Base model', agentEnabled: true, contextWindowTokens: 32000 })], { driver: 'lmf', maxConcurrentRequests: 0 })], value => { value.preferences.defaultModelId = 'base'; });
await app.plan({ agentEnabled: true, agentMinIntervalMinutes: 1 });

// ---- a due agent task runs once and completes, three times in a row
{
  const task = await newTask({ title: 'Agent job', instructions: 'AGENT-ONCE', target: 'agent' });
  for (let round = 1; round <= 3; round++) {
    forceDue(task.id);
    const runs = await waitFor(() => { const rows = sql(db => db.prepare('SELECT id, status, error FROM agent_runs WHERE schedule_id = ?').all(task.id)); return rows.length === round && rows.every(row => ['completed', 'failed'].includes(row.status)) && rows; }, `agent round ${round}`);
    await delay(2200); // a second copy would still be answering
    assert.equal(sent('AGENT-ONCE').length, round, `model requests after ${round} run(s)`);
    assert.deepEqual(runs.map(row => [row.status, row.error]), runs.map(() => ['completed', null]));
  }
  assert.equal(sql(db => db.prepare('SELECT COUNT(*) AS n FROM agent_conversations WHERE run_id IN (SELECT id FROM agent_runs WHERE schedule_id = ?)').get(task.id)).n, 3, 'one chat per run');
  assert.deepEqual(closedWhileRunning, []);
}

// ---- a queued periodic check runs once
{
  await json('/api/agent'); // sets the agent up
  const userId = sql(db => db.prepare('SELECT id FROM users').get()).id;
  const insert = sql(db => { const id = 'hb-1', at = new Date().toISOString(); db.prepare("INSERT INTO agent_runs(id, user_id, kind, title, instructions, report, status, created_at, updated_at) VALUES (?, ?, 'heartbeat', 'Periodic check', 'x', 'if_needed', 'queued', ?, ?)").run(id, userId, at, at); return id; });
  await waitFor(() => sql(db => db.prepare('SELECT status FROM agent_runs WHERE id = ?').get(insert)).status === 'completed', 'periodic check');
  assert.equal(sent('[Periodic check]').length, 1);
}

const stamp = new Date().toISOString();
const chat = id => ({ id, title: id, modelId: 'base', activeBranchId: `b-${id}`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `b-${id}`, name: 'Main', messages: [], createdAt: stamp, updatedAt: stamp }] });
// ---- a due chat task runs once
{
  await json('/api/conversations', 'POST', chat('chat-due'));
  const task = await newTask({ title: 'Chat job', instructions: 'CHAT-ONCE', target: 'chat', conversationId: 'chat-due' });
  forceDue(task.id);
  await waitFor(async () => (await json(`/api/schedules/${task.id}`)).runs[0]?.status === 'completed', 'chat task');
  assert.equal(sent('CHAT-ONCE').length, 1);
}

// ---- "Run now" pressed several times at once puts one run in the chat
{
  await json('/api/conversations', 'POST', chat('chat-now'));
  const task = await newTask({ title: 'Now job', instructions: 'CHAT-NOW', target: 'chat', conversationId: 'chat-now' });
  const answers = await Promise.all([1, 2, 3, 4].map(() => api(`/api/schedules/${task.id}`, 'POST')));
  assert.deepEqual(answers.map(answer => answer.status).sort(), [202, 409, 409, 409]);
  await waitFor(async () => (await json(`/api/schedules/${task.id}`)).runs.some(run => run.status === 'completed'), 'run now');
  await delay(6000);
  const detail = await json(`/api/schedules/${task.id}`);
  assert.deepEqual(detail.runs.map(run => run.status), ['completed'], 'no run is left "running"');
  const messages = (await json('/api/conversations/chat-now')).branches[0].messages;
  assert.deepEqual(messages.map(message => message.role), ['user', 'assistant']);
  assert.equal(sent('CHAT-NOW').length, 1);
}

// ---- a run stopped by deleting its chat does not stay "running"
{
  await json('/api/conversations', 'POST', chat('chat-gone'));
  const task = await newTask({ title: 'Gone job', instructions: 'CHAT-GONE', target: 'chat', conversationId: 'chat-gone' });
  await json(`/api/schedules/${task.id}`, 'POST'); await waitFor(() => sent('CHAT-GONE').length === 1, 'reply started');
  await json('/api/conversations/chat-gone', 'DELETE');
  await waitFor(async () => (await json(`/api/schedules/${task.id}`)).runs[0].status !== 'running', 'run settled', 15000);
}

// ---- a restart fails the interrupted runs and not the ones it starts itself
{
  replyMs = 6000;
  await json('/api/conversations', 'POST', chat('chat-boot')); await json('/api/conversations', 'POST', chat('chat-cut'));
  const cut = await newTask({ title: 'Cut job', instructions: 'CHAT-CUT', target: 'chat', conversationId: 'chat-cut' });
  const boot = await newTask({ title: 'Boot job', instructions: 'CHAT-BOOT', target: 'chat', conversationId: 'chat-boot' });
  await json(`/api/schedules/${cut.id}`, 'POST'); await waitFor(() => sent('CHAT-CUT').length === 1, 'cut run started');
  await app.stop('SIGKILL'); forceDue(boot.id); await app.start();
  await waitFor(() => sent('CHAT-BOOT').length === 1, 'boot run started'); await delay(1500);
  const during = await json(`/api/schedules/${boot.id}`);
  assert.equal(during.runs[0].status, 'running', `while it is answering: ${during.runs[0].error ?? ''}`);
  const interrupted = await json(`/api/schedules/${cut.id}`);
  assert.equal(interrupted.runs[0].status, 'failed'); assert.match(interrupted.runs[0].error, /restarted/); assert.equal(interrupted.schedule.lastStatus, 'failed', 'the task itself no longer says running');
  await waitFor(async () => (await json(`/api/schedules/${boot.id}`)).runs[0].status === 'completed', 'boot run');
  assert.equal(sent('CHAT-BOOT').length, 1);
}
done('agent tasks, periodic checks and chat tasks run once; sessions stay open under running replies; run-now, deleted chat and restart races');
