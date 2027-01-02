// Personalization end to end: what every model is told, memories, earlier chats, the prompts a chat keeps, and the
// composer. Needs a production build (npm run build); the browser part needs Chromium. PART=api or PART=ui runs one
// part (they use their own port and data, so both can run at once). SHOTS=<folder> keeps screenshots.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import Database from 'better-sqlite3';

const part = process.env.PART || 'all', delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const calls = [], summaries = []; let tools = [], refuse = [];
// A server that refuses input + max_tokens over its window; `extra` is what its tokenizer counts beyond our estimate.
let strictWindow = 0, extra = 0;
// A local server whose requests share one context: what the last summary left in it is still there when the chat goes on.
let sharedContext = 0, held = 0; const size = body => body.messages.reduce((sum, item) => sum + String(item.content ?? '').length, 0);
const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk; const body = raw ? JSON.parse(raw) : {};
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'base' }, { id: 'other' }] }));
  if (!body.stream) { summaries.push(body); held = size(body); return res.end(JSON.stringify({ choices: [{ message: { content: 'SUMMARY' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })); }
  calls.push(body);
  const prompt = strictWindow && Math.ceil(size(body) * .3) + extra, over = strictWindow && prompt + body.max_tokens > strictWindow;
  const full = over ? `request exceeds the context window: prompt (${prompt} tokens) + max tokens (${body.max_tokens}) exceeds the context (${strictWindow}); requests are never truncated.` : sharedContext && held + size(body) > sharedContext ? 'Context size has been exceeded.' : refuse.shift(); held = 0;
  if (full) { res.statusCode = 400; return res.end(JSON.stringify({ error: { message: full } })); }
  res.setHeader('Content-Type', 'text/event-stream');
  const send = chunk => res.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`), call = body.messages.at(-1).role !== 'tool' ? tools.shift() : undefined;
  if (call) return send({ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${calls.length}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }, finish_reason: 'tool_calls' }] });
  return send({ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
});
mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
const data = await mkdtemp(path.join(os.tmpdir(), 'neural-personal-')), file = path.join(data, 'test.sqlite3'), port = Number(process.env.PERSONAL_TEST_PORT || (part === 'ui' ? 3132 : 3131)), root = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env: { ...process.env, NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_DB_PATH: file }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
let cookie = '', browser;
const api = (route, method = 'GET', body, as = cookie) => fetch(root + route, { method, headers: { 'Content-Type': 'application/json', cookie: as }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
async function json(route, method, body, as) { const response = await api(route, method, body, as), value = response.status === 204 ? {} : await response.json(); assert.ok(response.ok, `${route}: ${JSON.stringify(value)}`); return value; }
const stamp = new Date().toISOString();
const settings = patch => json('/api/personalization', 'PUT', { settings: patch });
const memories = async store => (await json('/api/personalization?memories=1')).memories[store];
const message = (id, role, content, extra = {}) => ({ id, role, content, createdAt: stamp, ...extra });
async function newChat(id, messages = [message(`u-${id}`, 'user', 'go')], extra = {}) { await json('/api/conversations', 'POST', { id, title: id, modelId: 'base', activeBranchId: `b-${id}`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `b-${id}`, name: 'Main', messages, createdAt: stamp, updatedAt: stamp }], ...extra }); }
let turn = 0;
/** One reply; returns what the model was sent first and the recorded tool events. */
async function ask(id, { model = 'base', as, ...extra } = {}) {
  const before = calls.length, assistantMessageId = `a-${++turn}`;
  await json('/api/chat', 'POST', { conversationId: id, branchId: `b-${id}`, assistantMessageId, modelId: model, messages: [{ id: `u-${id}`, role: 'user', content: 'go' }], tools: { version: 2, providers: { 'a2ui-express': { enabled: false } } }, ...extra }, as);
  await (await api(`/api/chat/${id}`, 'GET', undefined, as)).text();
  const reply = (await json(`/api/conversations/${id}`, 'GET', undefined, as)).branches[0].messages.find(item => item.id === assistantMessageId);
  const sent = calls[before]; assert.ok(sent, `no request: ${JSON.stringify(reply)} ${logs.slice(-600)}`);
  return { system: sent.messages.filter(item => item.role === 'system').map(item => item.content).join('\n'), names: (sent.tools || []).map(tool => tool.function.name), events: reply?.toolEvents || [] };
}
const kept = async id => (await json(`/api/conversations/${id}/personal`)).prompts;
async function changeModel(id, patch) { const config = await json('/api/config'); config.models = patch ? config.models.map(model => model.id === id ? { ...model, ...patch } : model) : config.models.filter(model => model.id !== id); config.connections = config.connections.map(connection => ({ ...connection, models: config.models.filter(model => !model.isAlias) })); await json('/api/config', 'PUT', config); }

async function apiPart() {
  // ---- nothing set: nothing is added, and older clients that send no switches work
  await settings({ memoryScope: 'off' }); await newChat('plain');
  let sent = await ask('plain'); assert.equal(sent.system, 'Base prompt v1'); assert.ok(!sent.names.includes('user_memory'));

  // ---- name and instructions, in the interface language, by scope and by chat
  await settings({ name: '호연', instructions: '짧게 답하기' });
  sent = await ask('plain'); assert.match(sent.system, /^Base prompt v1\n\n# 사용자 호칭[^]*호연[^]*# 사용자의 기본 지침[^]*짧게 답하기$/);
  const config = await json('/api/config'); await json('/api/config?scope=personal', 'PUT', { ...config, preferences: { ...config.preferences, language: 'en' } });
  assert.match((await ask('plain')).system, /call them "호연"[^]*standing instructions/, 'a settings save keeps personalization, and the wording follows the language');
  await json('/api/config?scope=personal', 'PUT', config);
  await settings({ instructionsScope: 'agent' }); sent = await ask('plain'); assert.match(sent.system, /호연/); assert.ok(!sent.system.includes('짧게'));
  assert.equal((await json('/api/personalization')).settings.instructions, '짧게 답하기', 'switching off keeps the text');
  await settings({ instructionsScope: 'both' });
  sent = await ask('plain', { personalization: { name: false } }); assert.ok(!sent.system.includes('호연')); assert.match(sent.system, /짧게/);
  assert.ok(!(await ask('plain')).system.includes('호연'), 'the chat keeps its switch'); await newChat('fresh'); assert.match((await ask('fresh')).system, /호연/);
  await json('/api/personalization', 'PUT', { switches: { name: false } }); await newChat('follows'); assert.ok(!(await ask('follows')).system.includes('호연'), 'a new chat starts with the last choice'); await json('/api/personalization', 'PUT', { switches: { name: true } });
  await settings({ name: '' }); assert.ok(!(await ask('fresh')).system.includes('호칭'), 'an empty name says nothing');

  // ---- memories: the model writes them, the prompt stays the same while its cache is warm, corrections count at once
  await settings({ memoryScope: 'both', instructions: '' }); await newChat('mem');
  tools = [['user_memory', { action: 'add', content: '고양이 두 마리를 키움' }]];
  const first = await ask('mem'); assert.ok(first.names.includes('user_memory')); assert.equal(first.events[0].status, 'completed', JSON.stringify(first.events)); assert.match(first.system, /아직 저장된 기억이 없습니다/);
  const [memory] = await memories('chat'); assert.equal(memory.text, '고양이 두 마리를 키움');
  assert.equal((await ask('mem')).system, first.system, 'adding a memory does not change the prompt of a warm chat');
  await newChat('mem2'); assert.match((await ask('mem2')).system, new RegExp(`\\[${memory.id}\\] 고양이`));
  tools = [['user_memory', { action: 'update', id: memory.id, content: '고양이 세 마리를 키움' }]]; await ask('mem'); assert.match((await ask('mem2')).system, /세 마리/);
  await json('/api/personalization/memories', 'DELETE', { store: 'chat', id: memory.id }); assert.ok(!(await ask('mem2')).system.includes('고양이'), 'a deleted memory is not sent again'); assert.ok(!(await ask('mem')).system.includes('고양이'));
  assert.equal((await api('/api/personalization/memories', 'PATCH', { store: 'chat', id: 'nope', text: 'x' })).status, 404); assert.equal((await api('/api/personalization/memories', 'POST', { store: 'chat', text: ' ' })).status, 400);
  await json('/api/personalization/memories', 'POST', { store: 'chat', text: '부산에 삼' });
  await newChat('temp', undefined, { temporary: true }); sent = await ask('temp'); assert.match(sent.system, /부산/); assert.ok(!sent.names.includes('user_memory') && !sent.system.includes('user_memory'), 'a temporary chat only reads');
  sent = await ask('mem2', { personalization: { memory: false } }); assert.ok(!sent.system.includes('부산') && !sent.names.includes('user_memory'));
  // Another account sees none of it.
  const made = await api('/api/users', 'POST', { username: 'second', displayName: 'Second', password: 'Personal-20270101', role: 'user' }); assert.ok(made.ok, await made.text());
  const login = await api('/api/auth/login', 'POST', { username: 'second', password: 'Personal-20270101' }, ''), second = login.headers.get('set-cookie').split(';')[0];
  assert.deepEqual((await json('/api/personalization?memories=1', 'GET', undefined, second)).memories.chat, []); assert.equal((await api('/api/conversations/mem/personal', 'GET', undefined, second)).status, 404); assert.equal((await fetch(`${root}/api/personalization`)).status, 401);

  // ---- the agent: the workboard's memories, in its chat; no chat memory
  await json('/api/agent?language=ko'); await json('/api/agent/items', 'POST', { kind: 'memory', title: '커피는 디카페인만' }); assert.equal((await memories('agent'))[0].text, '커피는 디카페인만');
  await settings({ name: '호연', nameScope: 'chat', instructions: '존댓말', instructionsScope: 'agent', referenceScope: 'agent' });
  const agentTurn = async () => { const at = calls.length; await json('/api/agent/messages', 'POST', { content: 'hi', modelId: 'base' }); for (let i = 0; i < 100 && calls.length === at; i++) await delay(50); const body = calls[at]; for (let i = 0; i < 100 && (await json('/api/agent')).mainBusy; i++) await delay(50); return { system: body.messages[0].content, names: body.tools.map(tool => tool.function.name) }; };
  let agent = await agentTurn(); assert.match(agent.system, /# Personal agent[^]*존댓말[^]*디카페인[^]*workboard_add/); assert.ok(!agent.system.includes('호연') && !agent.system.includes('부산')); assert.ok(agent.names.includes('read_past_chat') && !agent.names.includes('user_memory'));
  const [item] = (await json('/api/agent/items?kind=memory')).items; await json('/api/agent/items', 'PATCH', { id: item.id, title: '커피는 오전에만' }); agent = await agentTurn(); assert.match(agent.system, /오전에만/); assert.ok(!agent.system.includes('디카페인'));
  // Its own running notes do not change the prompt of its warm chat; a removal does.
  tools = [['workboard_update', { id: item.id, title: '커피는 저녁에만' }]]; await agentTurn(); assert.equal((await memories('agent'))[0].text, '커피는 저녁에만'); assert.equal((await agentTurn()).system, agent.system);
  tools = [['workboard_remove', { id: item.id }]]; await agentTurn(); assert.ok(!(await agentTurn()).system.includes('커피'));
  sent = await ask('fresh'); assert.match(sent.system, /호연/); assert.ok(!sent.system.includes('오전에만') && !sent.system.includes('존댓말') && !sent.names.includes('read_past_chat'));

  // ---- earlier chats: found by words, read as a summary of what was said only
  await settings({ referenceScope: 'chat' });
  await newChat('trip', [message('t1', 'user', '제주도 여행 계획을 세워줘'), message('t2', 'assistant', '3박 4일로 정했습니다.', { reasoning: 'SECRET-THOUGHT', toolEvents: [{ id: 'x', name: 'internet_search', status: 'completed', startedAt: stamp, arguments: { query: 'SECRET-QUERY' }, result: { found: 'SECRET-RESULT' } }] })]);
  await newChat('hidden-temp', [message('h1', 'user', '제주도 비밀')], { temporary: true }); await newChat('gone', [message('g1', 'user', '제주도 삭제')]); await api('/api/conversations/gone', 'DELETE');
  tools = [['search_past_chats', { query: '제주도 여행' }]]; await newChat('asks'); sent = await ask('asks'); assert.deepEqual(sent.events[0].result.chats.map(chat => chat.chat_id), ['trip']); assert.match(sent.events[0].result.chats[0].excerpt, /제주도/);
  const read = async args => { tools = [['read_past_chat', args]]; const at = summaries.length, { events } = await ask('asks'); return { event: events[0], request: summaries[at] }; };
  let result = await read({ chat_id: 'trip', focus: '날짜' }); assert.equal(result.event.result.summary, 'SUMMARY', JSON.stringify(result.event)); assert.equal(result.request.model, 'base'); assert.match(result.request.messages[0].content, /요약/);
  assert.match(result.request.messages[1].content, /focus: 날짜[^]*제주도[^]*3박 4일/); assert.ok(!/SECRET|internet_search/.test(JSON.stringify(result.request)));
  await settings({ summaryPrompt: 'MY SUMMARY RULES', summaryModelId: 'other' }); result = await read({ chat_id: 'trip' }); assert.equal(result.request.model, 'other'); assert.equal(result.request.messages[0].content, 'MY SUMMARY RULES');
  for (const id of ['hidden-temp', 'gone', 'asks', 'nope', (await json('/api/agent')).conversationId]) { result = await read({ chat_id: id }); assert.equal(result.event.status, 'error', id); assert.equal(result.request, undefined); }
  // A chat far longer than the context is read in parts.
  await settings({ summaryModelId: '' }); await newChat('long', Array.from({ length: 60 }, (_, index) => message(`l${index}`, index % 2 ? 'assistant' : 'user', `${index} ${'긴 이야기를 나눕니다. '.repeat(120)}`)));
  { const at = summaries.length; result = await read({ chat_id: 'long' }); assert.equal(result.event.result.summary, 'SUMMARY'); assert.ok(summaries.length - at > 1 && summaries.length - at <= 8); assert.match(summaries.at(-1).messages[1].content, /summary_so_far/); }
  // On a 100K model that shares its context with the summary, the chat can go on after reading a long chat.
  await changeModel('base', { contextWindowTokens: 102400 }); sharedContext = 102400; await newChat('roomy', [message('r1', 'user', '가'.repeat(45000)), message('r2', 'assistant', '네')]);
  const talk = async (id, messages) => { const at = calls.length, assistantMessageId = `a-${++turn}`; await json('/api/chat', 'POST', { conversationId: id, branchId: `b-${id}`, assistantMessageId, modelId: 'base', messages, tools: { version: 2, providers: {} } }); const text = await (await api(`/api/chat/${id}`)).text(); return { sent: calls.slice(at), text, error: text.split('\n').flatMap(line => { try { return [JSON.parse(line.replace(/^data: /, '')).error]; } catch { return []; } }).filter(Boolean).at(-1) }; };
  const history = [{ id: 'r1', role: 'user', content: '가'.repeat(45000) }, { id: 'r2', role: 'assistant', content: '네' }, { id: 'r3', role: 'user', content: '지난 채팅을 봐줘' }];
  { const at = summaries.length; tools = [['read_past_chat', { chat_id: 'long' }]]; const { sent, text, error } = await talk('roomy', history); assert.equal(error, undefined); assert.match(text, /Done/); assert.equal(sent.length, 2, 'no request was refused'); assert.ok(summaries.slice(at).every(body => size(body) < 30000), 'each summary leaves most of the context free'); } sharedContext = 0;
  // Refused without numbers: once more as it is, then with the oldest turns left out, then an error that says what happened.
  refuse = ['Context size has been exceeded.']; { const { sent, error } = await talk('roomy', history); assert.equal(error, undefined); assert.deepEqual(sent.map(size).map((value, _, all) => value === all[0]), [true, true]); }
  refuse = Array(2).fill('Context size has been exceeded.'); { const { sent, error } = await talk('roomy', history); assert.equal(error, undefined); assert.equal(sent.length, 3); assert.ok(size(sent[2]) < size(sent[0]) / 2); assert.match(JSON.stringify(sent[2].messages.at(-1)), /지난 채팅을 봐줘/); }
  refuse = Array(9).fill('Context size has been exceeded.'); { const { sent, error } = await talk('roomy', history); assert.ok(sent.length >= 2 && sent.length <= 4); assert.match(error, /서버 응답: .*Context size has been exceeded/); assert.ok(!error.includes('페이지를 나누어')); }
  refuse = ['context deadline exceeded']; { const { sent, error } = await talk('roomy', history); assert.equal(sent.length, 1); assert.match(error, /context deadline exceeded/); assert.ok(!error.includes('컨텍스트를 초과')); } refuse = [];
  // A strict server and an input longer than estimated: nothing is refused when it is a little longer; when it is much
  // longer, the refusal's own count sets the next request and the conversation is kept whole.
  strictWindow = 102400; await newChat('first', [message('f1', 'user', '지난 대화를 요약해줘')]); const opening = [{ id: 'f1', role: 'user', content: '지난 대화를 요약해줘' }];
  for (const call of [['search_past_chats', {}], ['read_past_chat', { chat_id: 'long' }]]) { tools = [call]; const { sent, text, error } = await talk('first', opening); assert.equal(error, undefined); assert.match(text, /Done/); assert.equal(sent.length, 2); assert.ok(sent.every(body => body.max_tokens + Math.ceil(size(body) * .3) < strictWindow)); }
  extra = 9000; { const { sent, error } = await talk('first', opening); assert.equal(error, undefined); assert.equal(sent.length, 2, 'refused once, then answered'); assert.ok(sent[1].max_tokens < sent[0].max_tokens && sent[1].max_tokens > 80000); assert.deepEqual(sent[1].messages, sent[0].messages); } strictWindow = extra = 0;
  await changeModel('base', { contextWindowTokens: 32000 });
  await settings({ summaryModelId: 'missing' }); result = await read({ chat_id: 'trip' }); assert.match(JSON.stringify(result.event), /no longer available/); await settings({ summaryModelId: '', referenceScope: 'off', summaryPrompt: '', nameScope: 'off', instructionsScope: 'off', memoryScope: 'off' });

  // ---- a chat keeps the prompt it was given
  await newChat('bound'); assert.equal((await ask('bound')).system, 'Base prompt v1'); let [record] = await kept('bound'); assert.deepEqual([record.modelId, record.prompt, record.outdated], ['base', 'Base prompt v1', false]);
  await changeModel('base', { systemPrompt: 'Base prompt v2' }); assert.equal((await ask('bound')).system, 'Base prompt v1', 'an edit in the settings leaves the chat alone'); assert.equal((await kept('bound'))[0].outdated, true);
  await newChat('later'); assert.equal((await ask('later')).system, 'Base prompt v2');
  await json('/api/conversations/bound/personal', 'POST', { action: 'refresh', modelId: 'base' }); assert.equal((await ask('bound')).system, 'Base prompt v2');
  assert.equal((await ask('bound', { model: 'other' })).system, 'Other prompt', 'another model brings its own'); assert.deepEqual((await kept('bound')).map(item => item.prompt), ['Base prompt v2', 'Other prompt']);
  // The person's own text wins, also in a run that does not carry it, and over a recorded model prompt.
  assert.equal((await ask('bound', { systemPromptOverrides: { other: { __none__: 'MINE' } }, model: 'other' })).system, 'MINE'); assert.equal((await ask('bound', { model: 'other' })).system, 'MINE');
  { const own = await json('/api/config'); own.preferences.modelSystemPrompts = { base: 'PERSONAL' }; await json('/api/config?scope=personal', 'PUT', own); } assert.equal((await ask('bound')).system, 'PERSONAL');
  { const own = await json('/api/config'); own.preferences.modelSystemPrompts = {}; await json('/api/config?scope=personal', 'PUT', own); }
  // The model is gone: the prompt is still there.
  await json('/api/conversations', 'POST', { ...(await json('/api/conversations/bound')), id: 'copied', title: 'copied', activeBranchId: 'b-copied', branches: [{ id: 'b-copied', name: 'Main', messages: [message('u-copied', 'user', 'go')], createdAt: stamp, updatedAt: stamp }] }); await json('/api/conversations/copied/personal', 'POST', { action: 'copy', from: 'bound' }); assert.equal((await kept('copied')).length, 2);
  // An account that may not read a model's prompt is not shown it, and still uses it.
  { const db = new Database(file); db.prepare("UPDATE plans SET served_model_ids = ?").run(JSON.stringify(['base', 'other'])); db.prepare("UPDATE users SET plan_id = (SELECT id FROM plans LIMIT 1) WHERE username = 'second'").run(); db.close(); }
  await json('/api/conversations', 'POST', { id: 'theirs', title: 'theirs', modelId: 'base', activeBranchId: 'b-theirs', createdAt: stamp, updatedAt: stamp, branches: [{ id: 'b-theirs', name: 'Main', messages: [message('u-theirs', 'user', 'go')], createdAt: stamp, updatedAt: stamp }] }, second);
  const theirs = await ask('theirs', { as: second }); assert.match(theirs.system, /^Base prompt v2/); { const view = await json('/api/conversations/theirs/personal', 'GET', undefined, second); assert.deepEqual([view.prompts[0].hidden, view.prompts[0].prompt], [true, '']); assert.ok(!JSON.stringify(view).includes('Base prompt')); }
  await changeModel('other', null); { const other = (await kept('bound')).find(item => item.modelId === 'other'); assert.deepEqual([other.prompt, other.available], ['Other prompt', false]); } await json('/api/conversations/bound/personal', 'POST', { action: 'remove', modelId: 'other' }); assert.equal((await kept('bound')).length, 1);
  // Deleted for good with the chat.
  await json('/api/conversations/hidden-temp/personal', 'PUT', { switches: { memory: false } });
  { const db = new Database(file, { readonly: true }); assert.ok(db.prepare("SELECT 1 FROM conversation_personal WHERE conversation_id = 'hidden-temp'").get()); db.close(); } 
  // The page deletes a temporary chat when it leaves it; listing the chats does not.
  await json('/api/conversations'); assert.equal((await api('/api/conversations/hidden-temp')).status, 200); await json('/api/conversations/hidden-temp', 'DELETE');
  { const db = new Database(file, { readonly: true }); assert.equal(db.prepare("SELECT 1 FROM conversation_personal WHERE conversation_id = 'hidden-temp'").get(), undefined); assert.equal(db.pragma('foreign_key_check').length, 0); db.close(); }
  // A personal image carries the settings, the memories and what each chat keeps.
  const raw = (method, body, headers) => fetch(`${root}/api/backup${method === 'GET' ? '?scope=personal' : ''}`, { method, body, headers: { cookie, 'X-Backup-Credentials': encodeURIComponent(JSON.stringify({ username: 'personalqa', password: 'Personal-20270101' })), ...headers }, signal: AbortSignal.timeout(40000) });
  const image = await raw('GET'); assert.ok(image.ok, `backup ${image.status}`); const bytes = new Uint8Array(await image.arrayBuffer()), before = { memories: await memories('chat'), prompts: await kept('bound'), settings: (await json('/api/personalization')).settings };
  await json('/api/personalization/memories', 'DELETE', { store: 'chat', all: true }); await json('/api/conversations/bound/personal', 'POST', { action: 'remove', modelId: 'base' }); await settings({ summaryPrompt: 'changed' });
  const restored = await raw('POST', bytes, { 'Content-Type': 'application/octet-stream', 'X-Backup-Scope': 'personal', 'X-Restore-Mode': 'replace' }); assert.ok(restored.ok, await restored.text());
  assert.deepEqual({ memories: await memories('chat'), prompts: await kept('bound'), settings: (await json('/api/personalization')).settings }, before); assert.ok(before.memories.length && before.prompts.length);
}

async function uiPart() {
  const executablePath = process.env.CHROMIUM || ['/usr/bin/chromium', '/opt/pw-browsers/chromium'].find(existsSync);
  let playwright; try { playwright = createRequire(path.resolve('package.json'))('playwright-core'); } catch { try { playwright = createRequire('/')('playwright'); } catch { /* none */ } }
  if (!executablePath || !playwright) { console.log('Chromium was not found: the browser part was skipped.'); return; }
  browser = await playwright.chromium.launch({ executablePath, args: ['--no-sandbox'] }); const errors = [];
  const open = async (viewport, extra = {}) => { const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'ko-KR', ...extra }); const [name, value] = cookie.split(/=(.*)/s); await context.addCookies([{ name, value, url: root }]); const page = await context.newPage(); page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(String(error))); await page.goto(root); return page; };
  const shot = async (page, name) => { if (process.env.SHOTS) { await delay(350); await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); } };
  const until = async (check, label) => { for (let i = 0; i < 80; i++) { if (await check()) return; await delay(50); } assert.fail(label); };
  await newChat('first', [message('u-first', 'user', 'go'), message('a-first', 'assistant', 'hello')]);
  for (const text of ['부산에 살고 재택근무를 한다', '코드 예시는 TypeScript를 선호함']) await json('/api/personalization/memories', 'POST', { store: 'chat', text });
  await json('/api/agent?language=ko'); await json('/api/personalization/memories', 'POST', { store: 'agent', text: '회의는 오후에만 잡기\n오전은 집중 시간' });

  // ---- the view: opened from the account menu, over the chat, with an address of its own
  const page = await open({ width: 1280, height: 860 }), view = page.locator('.personal-view'), field = page.locator('.composer textarea');
  await page.goto(`${root}/chat/first`); await field.fill('쓰던 글'); await page.locator('.profile-card-main').click(); await page.getByRole('menuitem', { name: '개인화' }).click(); await view.waitFor(); assert.match(page.url(), /\?personalization=1$/);
  assert.ok(await page.locator('.sidebar').isVisible()); assert.equal(await field.isVisible(), false); assert.equal(await page.getByRole('dialog').count(), 0);
  assert.ok(await page.evaluate(() => { const [a, b] = ['.personal-view', '.chat-surface'].map(name => document.querySelector(name)); return a.offsetHeight === b.offsetHeight || Math.abs(a.offsetHeight - b.offsetHeight) <= 2; }));
  await view.getByRole('textbox', { name: '사용자 이름' }).fill('호연'); await view.getByRole('textbox', { name: '모델 기본 지침' }).fill('결론부터 짧게 답해 주세요.'); await view.getByText('저장됨').waitFor();
  let saved = (await json('/api/personalization')).settings; assert.deepEqual([saved.name, saved.instructions, saved.nameScope], ['호연', '결론부터 짧게 답해 주세요.', 'both']); await shot(page, 'view-top');
  await view.getByRole('radiogroup', { name: /기존 채팅 참조/ }).getByRole('radio', { name: '채팅만' }).click(); await view.getByRole('textbox', { name: '요약 시스템 프롬프트' }).waitFor(); await until(async () => (await json('/api/personalization')).settings.referenceScope === 'chat', 'scope saved');
  await view.getByRole('button', { name: '요약 모델' }).click(); await page.getByRole('option', { name: 'Other model' }).click(); await until(async () => (await json('/api/personalization')).settings.summaryModelId === 'other', 'model saved'); await delay(300); await view.locator('.personal-body').evaluate(element => element.scrollTo(0, element.scrollHeight)); await shot(page, 'view-bottom');
  assert.deepEqual(await page.locator('.chat-surface').evaluate(element => [element.scrollLeft, element.scrollTop]), [0, 0], 'only the view itself scrolls');
  // Leaving right after typing still saves.
  await view.getByRole('textbox', { name: '사용자 이름' }).fill('송호연'); await page.goBack(); await view.waitFor({ state: 'detached' }); assert.equal(await field.inputValue(), '쓰던 글'); await until(async () => (await json('/api/personalization')).settings.name === '송호연', 'saved on leaving');
  await page.goForward(); await view.waitFor(); assert.equal(await view.getByRole('textbox', { name: '사용자 이름' }).inputValue(), '송호연'); await page.reload(); await view.waitFor();
  // Memories: add, correct, delete; the agent's are the workboard's.
  await view.getByRole('textbox', { name: '새 기억' }).fill('직접 추가한 기억'); await view.getByRole('button', { name: '추가' }).click(); const row = text => view.locator('.personal-memories li', { hasText: text }); await row('직접 추가한 기억').waitFor();
  await row('직접 추가한 기억').getByRole('button', { name: '기억 수정' }).click(); await view.getByRole('textbox', { name: '기억 수정' }).fill('고친 기억'); await view.locator('.personal-memories li form').getByRole('button', { name: '저장' }).click(); await row('고친 기억').waitFor(); await view.locator('.personal-memories').scrollIntoViewIfNeeded(); await shot(page, 'view-memories');
  await row('고친 기억').getByRole('button', { name: '기억 삭제' }).click(); await row('고친 기억').waitFor({ state: 'detached' }); await view.getByRole('tab', { name: /에이전트 메모리/ }).click(); await row('회의는 오후에만').waitFor(); assert.equal((await json('/api/agent/items?kind=memory')).items[0].title, '회의는 오후에만 잡기');
  await view.getByRole('button', { name: '모두 삭제' }).click(); await page.getByRole('alertdialog').getByRole('button', { name: '모두 삭제', exact: true }).click(); await view.getByText('아직 저장된 기억이 없습니다.').waitFor();
  await page.keyboard.press('Escape'); await view.getByRole('button', { name: '개인화 닫기' }).click(); await view.waitFor({ state: 'detached' });

  // ---- the + menu: a list above Tools, one badge for tools and skills
  await page.goto(`${root}/chat/first`); await field.waitFor(); const badge = page.locator('.composer .enabled-tools'); await badge.waitFor(); assert.equal(await badge.count(), 1);
  const plus = page.locator('.add-menu-wrap > .icon-button'); await plus.click(); const branches = page.locator('.add-menu-popover:not(.add-menu-flyout) .add-menu-branch'); await branches.first().waitFor(); assert.deepEqual(await branches.locator('strong').allTextContents(), ['개인화', '도구', '스킬']);
  const counts = (await branches.locator('em').allTextContents()).map(Number); assert.equal(Number(await badge.textContent()), counts.reduce((sum, value) => sum + value, 0));
  await branches.first().hover(); const list = page.getByRole('group', { name: '개인화' }); await list.waitFor(); await list.getByRole('switch', { name: '메모리' }).waitFor(); await shot(page, 'menu'); assert.equal(await list.getByRole('switch').count(), 4);
  await list.getByRole('switch', { name: '사용자 이름' }).click(); await until(async () => (await json('/api/conversations/first/personal')).switches.name === false, 'kept with the chat'); assert.equal((await json('/api/personalization')).switches.name, false); assert.equal(await badge.count(), 1); await plus.click();
  await field.fill('안녕'); let at = calls.length; await page.keyboard.press('Enter'); await until(() => calls.length > at, 'sent'); assert.ok(!calls[at].messages[0].content.includes('송호연')); assert.match(calls[at].messages[0].content, /결론부터/); assert.ok(calls[at].tools.some(tool => tool.function.name === 'search_past_chats'));
  await json('/api/personalization', 'PUT', { settings: { instructionsScope: 'off' } }); await page.reload(); await field.waitFor(); await plus.click(); await branches.first().hover(); await list.getByText('개인화에서 꺼져 있음').waitFor(); assert.ok(await list.getByRole('switch', { name: '모델 기본 지침' }).isDisabled()); await json('/api/personalization', 'PUT', { settings: { instructionsScope: 'both' } });

  // ---- the context view: the recorded prompt with Update, then the model instructions
  await changeModel('base', { systemPrompt: 'Base prompt v2' }); await page.goto(`${root}/chat/first`); await page.getByRole('button', { name: '모델에게 전달될 컨텍스트' }).click(); const cards = page.locator('.context-card'); await page.getByText('모델 지침').waitFor();
  assert.deepEqual((await cards.locator('.context-card-head > span').allTextContents()).slice(0, 2), ['시스템 프롬프트', '모델 지침']); await cards.nth(0).locator('.context-card-head').click(); await cards.nth(0).getByText('Base prompt v1').waitFor(); await cards.nth(1).locator('.context-card-head').click(); await cards.nth(1).getByText('결론부터').waitFor(); await cards.nth(1).getByText('부산에 살고').waitFor(); await shot(page, 'context');
  await cards.nth(0).getByRole('button', { name: '갱신' }).click(); await cards.nth(0).getByText('Base prompt v2').waitFor(); assert.equal(await cards.nth(0).getByRole('button', { name: '갱신' }).count(), 0);

  // ---- a prompt written for this chat is kept when the model changes, until it is deleted
  await json('/api/conversations/first', 'PATCH', { systemPromptOverrides: { base: { __none__: '해적처럼 말하기' } } }); await page.goto(`${root}/chat/first`); await field.waitFor(); await delay(400); const banner = page.locator('.kept-prompt'); assert.equal(await banner.count(), 0);
  const pick = async name => { await page.locator('.model-trigger').click(); await page.locator('.model-popover').getByText(name, { exact: true }).click(); }; await pick('Other model'); await banner.getByText(/Base model/).waitFor(); await shot(page, 'banner');
  await banner.getByRole('button', { name: '불러오기' }).click(); await banner.waitFor({ state: 'detached' }); await field.fill('다시'); at = calls.length; await page.keyboard.press('Enter'); await until(() => calls.length > at, 'sent'); assert.equal(calls[at].model, 'other'); assert.match(calls[at].messages[0].content, /^해적처럼 말하기/);
  await json('/api/conversations/first', 'PATCH', { systemPromptOverrides: { base: { __none__: '해적처럼 말하기' } } }); await page.reload(); await banner.waitFor(); await page.reload(); await banner.waitFor(); await banner.getByRole('button', { name: '삭제' }).click(); await banner.waitFor({ state: 'detached' }); await until(async () => !Object.keys((await json('/api/conversations/first')).systemPromptOverrides || {}).length, 'deleted');
  // The model of the last reply disappears: its prompt is offered, and can be taken over.
  await changeModel('other', null); await page.goto(`${root}/chat/first`); await banner.getByText(/Other model/).waitFor(); await shot(page, 'banner-gone'); await banner.getByRole('button', { name: '불러오기' }).click(); await banner.waitFor({ state: 'detached' }); await until(async () => JSON.stringify((await json('/api/conversations/first')).systemPromptOverrides).includes('Other prompt'), 'taken over');

  // ---- the composer opens with long text and folds back only when it is empty
  await page.getByRole('button', { name: '새 채팅' }).first().click(); const expanded = () => page.locator('.composer').evaluate(element => element.classList.contains('expanded')); await field.fill('짧은 글'); assert.equal(await expanded(), false); await field.fill('긴 글을 씁니다 '.repeat(30)); await until(expanded, 'opens'); await field.fill('짧'); await delay(150); assert.equal(await expanded(), true, 'stays open'); await field.fill(''); await until(async () => !await expanded(), 'folds when empty');

  // ---- phone
  const phone = await open({ width: 390, height: 844 }, { isMobile: true, hasTouch: true }); await phone.goto(`${root}/?personalization=1`); const small = phone.locator('.personal-view'); await small.waitFor(); await shot(phone, 'phone-view'); await small.locator('.personal-memories li').first().waitFor();
  assert.ok(await small.evaluate(element => { const body = element.querySelector('.personal-body'); return element.scrollWidth <= element.clientWidth && body.scrollWidth <= body.clientWidth; }), 'nothing is wider than the phone'); await small.locator('.personal-memories').evaluate(element => element.scrollIntoView()); await shot(phone, 'phone-memories');
  await small.getByRole('button', { name: '개인화 닫기' }).tap(); await small.waitFor({ state: 'detached' }); await phone.locator('.add-menu-wrap > .icon-button').tap(); await phone.locator('.add-menu-branch').first().tap(); await phone.getByRole('group', { name: '개인화' }).waitFor(); await shot(phone, 'phone-menu');
  assert.deepEqual(errors, []);
}

try {
  for (let i = 0; i < 150; i++) { try { if ((await fetch(root + '/api/auth/status')).ok) break; } catch {} await delay(100); }
  const setup = await api('/api/auth/setup', 'POST', { username: 'personalqa', displayName: 'Personal QA', password: 'Personal-20270101' }); assert.equal(setup.status, 201); cookie = setup.headers.get('set-cookie').split(';')[0];
  const config = await json('/api/config');
  const model = (id, name, systemPrompt) => ({ id, sourceModel: id, name, systemPrompt, isAlias: false, visible: true, agentEnabled: true, connectionId: 'test', reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 32000 });
  config.models = [model('base', 'Base model', 'Base prompt v1'), model('other', 'Other model', 'Other prompt')];
  config.connections = [{ id: 'test', name: 'Mock', driver: 'openai', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: '', models: config.models }];
  config.preferences.language = 'ko'; config.preferences.defaultModelId = 'base'; config.harnessSettings = { ...config.harnessSettings, titleEnabled: false };
  await json('/api/config', 'PUT', config);
  { const db = new Database(file); db.prepare('UPDATE plans SET agent_enabled = 1, served_model_ids = ?').run(JSON.stringify(['base', 'other'])); db.close(); }
  if (part !== 'ui') { await apiPart(); console.log('Personalization API checks passed.'); }
  if (part === 'ui') { await uiPart(); console.log('Personalization browser checks passed.'); }
} catch (error) { console.error(logs.slice(-3000)); throw error; }
finally { await browser?.close().catch(() => undefined); child.kill(); mock.closeAllConnections?.(); mock.close(); await delay(300); await rm(data, { recursive: true, force: true }).catch(() => undefined); }
