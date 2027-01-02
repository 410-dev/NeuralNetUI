// The chat page in a browser: first setup with its code, sending and streaming, chats switched while they load, two tabs
// with the same chat, the queue, /compact, temporary chats, external images, signing out. Needs a production build
// (npm run build) and Chromium (CHROMIUM, default /usr/bin/chromium). Run it with
//   node --import ./scripts/with-setup-code.mjs scripts/test-chat-page-integration.mjs
// Takes about a minute. SHOTS=<folder> keeps screenshots.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import Database from 'better-sqlite3';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (check, label, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await delay(60)) { const value = await check(); if (value) return value; } throw new Error(`Timed out: ${label}`); };

// ---- a model server whose slow answers wait: "SLOW x" writes until release('x')
const calls = [], held = new Map(), outside = [];
const release = name => { const open = held.get(name); held.delete(name); open?.(); };
const delta = (res, content) => res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
const finish = res => { res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`); res.end('data: [DONE]\n\n'); };
const mock = http.createServer(async (req, res) => {
  if (req.url.startsWith('/picture')) { outside.push(req.url); res.setHeader('Content-Type', 'image/svg+xml'); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>'); }
  let raw = ''; for await (const chunk of req) raw += chunk; const body = raw ? JSON.parse(raw) : {};
  if (req.url === '/v1/models') { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'base' }] })); }
  calls.push(body);
  const text = message => typeof message?.content === 'string' ? message.content : JSON.stringify(message?.content ?? '');
  const compaction = text(body.messages[0]).includes('Summarize the conversation'), question = text(body.messages.findLast(message => message.role === 'user'));
  const name = compaction ? 'summary' : /SLOW (\w+)/.exec(question)?.[1];
  if (!body.stream) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ choices: [{ message: { content: 'Title' }, finish_reason: 'stop' }] })); }
  res.setHeader('Content-Type', 'text/event-stream');
  if (name) {
    let open = true; held.set(name, () => { open = false; }); res.on('close', () => { open = false; });
    for (let count = 1; open; count += 1) { delta(res, count === 1 ? `${name}: ` : `word${count} `); await delay(60); }
    delta(res, `${name} is done.`);
  } else delta(res, question.includes('PICTURE') ? `Here it is: ![A picture](http://localhost:${mock.address().port}/picture?said=secret)` : `Answer to ${question}`);
  finish(res);
});
mock.listen(0, '127.0.0.1'); await once(mock, 'listening');

const data = await mkdtemp(path.join(os.tmpdir(), 'neural-page-')), secrets = process.env.NEURAL_CHAT_SECRETS_DIR || await mkdtemp(path.join(os.tmpdir(), 'neural-page-secrets-'));
const port = Number(process.env.CHAT_PAGE_TEST_PORT || 3141), root = `http://127.0.0.1:${port}`, file = path.join(data, 'test.sqlite3');
// Without a preset code the server makes one and writes it into the data folder, as on a new installation.
const { NEURAL_CHAT_SETUP_CODE: _preset, ...environment } = process.env;
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env: { ...environment, NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_SECRETS_DIR: secrets, NEURAL_CHAT_DB_PATH: file }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
let cookie = '', browser;
const api = (route, method = 'GET', body) => fetch(root + route, { method, headers: { 'Content-Type': 'application/json', cookie }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20_000) });
async function json(route, method, body) { const response = await api(route, method, body), value = response.status === 204 ? {} : await response.json(); assert.ok(response.ok, `${route}: ${JSON.stringify(value)}`); return value; }
const stamp = new Date().toISOString();
const message = (role, id, content) => ({ id, role, content, createdAt: stamp });
async function seed(id, ...turns) {
  const messages = turns.flatMap((turn, index) => [message('user', `${id}-q${index}`, `${turn}?`), message('assistant', `${id}-a${index}`, `${turn}!`)]);
  await json('/api/conversations', 'POST', { id, title: id, modelId: 'base', activeBranchId: `${id}-b`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `${id}-b`, name: 'Main', messages, createdAt: stamp, updatedAt: stamp }] });
}
const stored = async id => { const chat = await json(`/api/conversations/${id}`); return chat.branches.find(branch => branch.id === chat.activeBranchId).messages.map(item => item.content); };

try {
  const executablePath = process.env.CHROMIUM || ['/usr/bin/chromium', '/opt/pw-browsers/chromium'].find(existsSync);
  assert.ok(executablePath, 'Chromium was not found');
  await until(async () => (await fetch(root + '/api/auth/status').catch(() => undefined))?.ok, 'the server');
  browser = await createRequire(path.resolve('package.json'))('playwright-core').chromium.launch({ executablePath, args: ['--no-sandbox'] });
  const errors = [];
  const open = async (options = {}, signedIn = true) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, locale: 'en-US', ...options });
    if (signedIn) { const [name, value] = cookie.split(/=(.*)/s); await context.addCookies([{ name, value, url: root }]); }
    const page = await context.newPage(); page.setDefaultTimeout(30_000); page.on('pageerror', error => errors.push(String(error))); await page.goto(root); return page;
  };
  const shot = async (page, name) => { if (!process.env.SHOTS) return; await mkdir(process.env.SHOTS, { recursive: true }); await delay(300); await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); };
  const step = name => console.log(`- ${name}`);

  // ---- the first account, in the browser's language and with the code from the data folder
  const korean = await open({ locale: 'ko-KR' }, false);
  await korean.getByRole('heading', { name: '최고 관리자 계정 만들기' }).waitFor(); await korean.getByLabel('설정 코드').waitFor(); await shot(korean, 'setup-ko');
  const first = await open({}, false);
  await first.getByRole('heading', { name: 'Create the super administrator account' }).waitFor(); assert.equal(await first.evaluate(() => document.documentElement.lang), 'en');
  const password = 'Chat-Page-20270101';
  await first.getByLabel('Setup code').fill('WRONG-CODE'); await first.getByLabel('Username').fill('pageqa'); await first.getByLabel('Password').fill(password);
  await first.getByRole('button', { name: 'Create account' }).click(); await first.getByRole('alert').getByText('The setup code is wrong.').waitFor(); await shot(first, 'setup-en');
  await first.getByLabel('Setup code').fill((await readFile(path.join(data, 'setup-code.txt'), 'utf8')).trim().toLowerCase()); await first.getByRole('button', { name: 'Create account' }).click();
  await first.locator('.composer textarea').waitFor();
  const session = (await first.context().cookies()).find(item => item.httpOnly); cookie = `${session.name}=${session.value}`;
  await korean.reload(); await korean.getByRole('heading', { name: '로그인' }).waitFor(); await shot(korean, 'login-ko'); await korean.context().close();
  const english = await open({}, false); await english.getByRole('heading', { name: 'Sign in' }).waitFor();
  await english.getByLabel('Username').fill('pageqa'); await english.getByLabel('Password').fill('not-the-password'); await english.getByRole('button', { name: 'Sign in' }).click(); await english.getByRole('alert').getByText('The username or the password is wrong.').waitFor(); await english.context().close(); await first.context().close();
  step('first setup with its code, sign-in in both languages');

  const config = await json('/api/config');
  const model = { id: 'base', sourceModel: 'base', name: 'Base model', isAlias: false, visible: true, agentEnabled: true, connectionId: 'test', reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 32000 };
  config.connections = [{ id: 'test', name: 'Mock', driver: 'openai', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: '', models: [model] }];
  config.models = [model]; config.preferences.defaultModelId = 'base'; config.harnessSettings = { ...config.harnessSettings, titleEnabled: false, compactPrompt: 'Summarize the conversation.' };
  await json('/api/config', 'PUT', config);
  { const db = new Database(file); db.prepare('UPDATE plans SET agent_enabled = 1, mcp_enabled = 1, max_mcp_connections = 5, served_model_ids = ?').run(JSON.stringify(['base'])); db.close(); }
  for (const id of ['alpha', 'beta', 'gamma']) await seed(id, `${id} one`, `${id} two`, `${id} three`, `${id} four`);

  const page = await open(); await page.locator('.history-row').first().waitFor();
  const field = target => target.locator('.composer textarea'), thread = target => target.locator('.thread');
  const write = async (target, text) => { await field(target).fill(text); await target.keyboard.press('Enter'); };
  const chat = (target, title) => target.locator('.history-row', { hasText: title }).locator('.history-item');
  const visible = (target, text) => thread(target).getByText(text).first().waitFor();
  const requests = (text, role = 'user') => calls.filter(call => call.messages.at(-1).role === role && JSON.stringify(call.messages.at(-1)).includes(text));
  const idle = target => until(async () => !await target.locator('.send-button.stopping').count(), 'the reply to end');

  // ---- sending and streaming; a second message waits for the first reply; text written meanwhile is kept
  await write(page, 'SLOW first'); await visible(page, 'word3'); await page.waitForURL(/\/chat\//); const firstId = page.url().split('/').pop();
  const early = (await thread(page).innerText()).length; await delay(400); assert.ok((await thread(page).innerText()).length > early, 'the reply grows on screen');
  await write(page, 'queued one'); await page.locator('.queued-prompts').getByText('queued one').waitFor(); await field(page).fill('still typing'); await shot(page, 'queue');
  release('first'); await visible(page, 'Answer to queued one'); await idle(page);
  assert.equal(await field(page).inputValue(), 'still typing'); assert.equal(await page.locator('.queued-prompts').count(), 0);
  { const texts = await stored(firstId); assert.equal(texts.length, 4); assert.match(texts[1], /first is done\.$/); assert.equal(texts[3], 'Answer to queued one'); }
  await field(page).fill(''); step('sending, streaming, the queue');

  // ---- a queued message in a page that was loaded during the reply
  await write(page, 'SLOW reload'); await visible(page, 'word3'); await page.reload(); await visible(page, 'reload:');
  await write(page, 'after the reload'); await page.locator('.queued-prompts').getByText('after the reload').waitFor(); release('reload'); await visible(page, 'Answer to after the reload'); await idle(page);
  step('the queue after a reload');

  // ---- the resume button keeps following a reply that grows
  await page.setViewportSize({ width: 1280, height: 420 }); await write(page, 'SLOW scroll'); await visible(page, 'word20'); await thread(page).hover(); await page.mouse.wheel(0, -600);
  const resume = page.locator('.thread-scroll-resume'); await resume.waitFor(); await delay(900); await resume.click(); await delay(1500);
  assert.equal(await resume.count(), 0, 'the thread follows again'); assert.ok(await thread(page).evaluate(element => element.scrollHeight - element.scrollTop - element.clientHeight) < 60);
  release('scroll'); await idle(page); await page.setViewportSize({ width: 1280, height: 860 }); step('following the reply');

  // ---- chats clicked quickly while they load slowly, one of them replying: the last click wins, its text and its address
  await chat(page, 'alpha').click(); await visible(page, 'alpha four!'); await write(page, 'SLOW alpha'); await visible(page, 'word3');
  const slow = { alpha: 700, beta: 350, gamma: 50 };
  await page.route(/\/api\/conversations\/(alpha|beta|gamma)$/, async route => { if (route.request().method() === 'GET') await delay(slow[route.request().url().split('/').pop()]); await route.continue().catch(() => undefined); });
  await chat(page, 'beta').click(); await visible(page, 'beta four!'); await chat(page, 'alpha').click(); await delay(60); await chat(page, 'beta').click(); await delay(60); await chat(page, 'gamma').click();
  await visible(page, 'gamma four!'); await delay(1100); assert.match(page.url(), /\/chat\/gamma$/); assert.equal(await thread(page).getByText(/alpha|beta/).count(), 0); assert.equal(await page.locator('.send-button.stopping').count(), 0);
  await chat(page, 'alpha').click(); await visible(page, 'alpha: '); await until(() => page.locator('.send-button.stopping').count(), 'the running reply is followed'); release('alpha'); await visible(page, 'alpha is done.'); await idle(page);
  // New chat right after sending: the reply is written, but does not pull the page back.
  await chat(page, 'gamma').click(); await visible(page, 'gamma four!'); await write(page, 'quick question'); await page.getByRole('button', { name: 'New Chat' }).first().click(); await until(async () => (await stored('gamma')).includes('Answer to quick question'), 'the reply of the chat that was left');
  await delay(300); assert.equal(new URL(page.url()).pathname, '/'); assert.equal(await thread(page).count(), 0);
  await page.unroute(/\/api\/conversations\/(alpha|beta|gamma)$/); step('switching chats');

  // ---- text queued in a chat that is left goes back into the composer, and into no other chat
  await chat(page, 'alpha').click(); await visible(page, 'alpha four!'); await write(page, 'SLOW leaving'); await visible(page, 'leaving:'); await write(page, 'for alpha only'); await page.locator('.queued-prompts').waitFor(); await chat(page, 'beta').click(); await visible(page, 'beta four!');
  assert.equal(await field(page).inputValue(), 'for alpha only'); release('leaving'); await until(async () => (await stored('alpha')).some(text => text.endsWith('leaving is done.')), 'the reply'); assert.equal(requests('for alpha only').length, 0); await field(page).fill('');

  // ---- two tabs: the one with the old copy adds its message to the newer chat, and messages wait for the other's reply
  const other = await open(); await other.goto(`${root}/chat/beta`); await visible(other, 'beta four!');
  await write(page, 'from the first tab'); await visible(page, 'Answer to from the first tab'); await idle(page);
  await write(other, 'from the old copy'); await visible(other, 'Answer to from the old copy'); await visible(other, 'from the first tab'); await idle(other);
  assert.deepEqual((await stored('beta')).slice(-4), ['from the first tab', 'Answer to from the first tab', 'from the old copy', 'Answer to from the old copy']);
  await write(other, 'SLOW elsewhere'); await visible(other, 'elsewhere:'); await write(page, 'while the other replies'); await page.locator('.queued-prompts').getByText('while the other replies').waitFor(); await visible(page, 'elsewhere:'); await shot(page, 'other-tab');
  release('elsewhere'); await visible(page, 'Answer to while the other replies'); await idle(page);
  assert.deepEqual((await stored('beta')).slice(-3).map(text => text.replace(/^elsewhere: .*$/, 'elsewhere')), ['elsewhere', 'while the other replies', 'Answer to while the other replies']);
  // An open chat shows by itself what was written elsewhere.
  await visible(other, 'Answer to while the other replies'); step('two tabs');

  // ---- a request edited in place keeps what follows; revisions, and no switching while a reply runs
  const row = (target, text) => target.locator('.user-message', { hasText: text });
  await row(page, 'from the first tab').hover(); await row(page, 'from the first tab').getByRole('button', { name: 'Edit and branch' }).click(); await page.getByRole('dialog').getByRole('textbox').fill('from the first tab, edited'); await page.getByRole('dialog').getByRole('button', { name: /Fork/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Apply edit only' }).click(); await until(async () => (await stored('beta')).includes('from the first tab, edited'), 'the edit is stored'); assert.ok((await stored('beta')).includes('from the old copy'));
  await row(page, 'while the other replies').hover(); await row(page, 'while the other replies').getByRole('button', { name: 'Edit and branch' }).click(); await page.getByRole('dialog').getByRole('textbox').fill('SLOW revision'); await page.getByRole('dialog').getByRole('button', { name: /Fork/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove what follows and regenerate' }).click(); await visible(page, 'revision:');
  const arrow = row(page, 'SLOW revision').getByRole('button', { name: 'Previous revision' }); await arrow.waitFor(); assert.ok(await arrow.isDisabled()); release('revision'); await idle(page);
  await arrow.click(); await visible(page, 'Answer to while the other replies'); await until(async () => (await stored('beta')).at(-1) === 'Answer to while the other replies', 'the branch is stored'); step('edits and branches');

  // ---- /compact: a message sent meanwhile waits and both stay
  await chat(page, 'gamma').click(); await visible(page, 'gamma four!'); await field(page).fill('/compact summarize'); await page.keyboard.press('Enter'); await page.locator('.manual-compaction').waitFor(); await until(() => held.has('summary'), 'the summary');
  await write(page, 'sent during the compaction'); await page.locator('.queued-prompts').getByText('sent during the compaction').waitFor(); assert.equal(requests('sent during the compaction').length, 0); await shot(page, 'compaction');
  release('summary'); await visible(page, 'Answer to sent during the compaction'); await idle(page);
  { const messages = (await json('/api/conversations/gamma')).branches[0].messages; assert.deepEqual(messages.slice(-2).map(item => item.content), ['sent during the compaction', 'Answer to sent during the compaction']); assert.ok(messages.at(-3).steps.some(item => item.kind === 'compaction')); }
  step('a message during /compact');

  // ---- a temporary chat lives until the page leaves it, whatever happens to other chats
  await page.getByRole('button', { name: 'New Chat' }).first().click(); await page.getByRole('button', { name: 'Temporary chat' }).click(); await write(page, 'between us'); await visible(page, 'Answer to between us'); await idle(page);
  const temporaryId = page.url().split('/').pop(); await json('/api/conversations'); assert.equal((await api(`/api/conversations/${temporaryId}`)).status, 200);
  await page.locator('.history-row', { hasText: 'alpha' }).hover(); await page.locator('.history-row', { hasText: 'alpha' }).locator('.history-more').click(); await page.getByRole('menuitem', { name: 'Delete' }).click(); await page.getByRole('alertdialog').getByRole('button', { name: 'Delete', exact: true }).click(); await chat(page, 'alpha').waitFor({ state: 'detached' });
  await visible(page, 'Answer to between us'); await page.goBack(); await until(async () => (await api(`/api/conversations/${temporaryId}`)).status === 404, 'the temporary chat is gone'); step('temporary chats');

  // ---- an image of another host waits for a click, and comes by itself once the person wants that
  await page.getByRole('button', { name: 'New Chat' }).first().click(); await write(page, 'PICTURE please'); const waiting = thread(page).locator('.remote-media'); await waiting.waitFor(); await idle(page); await shot(page, 'remote-media');
  assert.deepEqual(outside, []); await waiting.click(); await until(() => outside.length === 1, 'the image is asked for'); await thread(page).getByRole('button', { name: 'A picture' }).waitFor();
  await page.reload(); await waiting.waitFor(); assert.equal(outside.length, 1);
  await page.locator('.profile-card').getByRole('button', { name: 'Settings' }).first().click(); const settings = page.getByRole('dialog', { name: 'Settings' }); await settings.getByRole('navigation').getByRole('button', { name: 'Appearance' }).click();
  const automatic = settings.getByRole('switch', { name: 'Load external images and media automatically' }); await automatic.click(); await shot(page, 'settings');
  // Closing asks about what is not saved.
  await page.keyboard.press('Escape'); await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click(); await page.getByRole('alertdialog').waitFor({ state: 'detached' }); assert.equal(await automatic.getAttribute('aria-checked'), 'true');
  await settings.getByRole('button', { name: 'Save changes' }).click(); await settings.getByText('Saved').first().waitFor(); await page.keyboard.press('Escape'); await settings.waitFor({ state: 'detached' });
  assert.equal(await waiting.count(), 0); await until(() => outside.length >= 2, 'the image loads by itself'); step('external images, the unsaved settings');

  // ---- a message held while the model servers are checked belongs to its chat; writing on takes it back
  let checks = 0; const hold = async route => { checks += 1; await delay(1500); await route.continue().catch(() => undefined); };
  await chat(page, 'gamma').click(); await visible(page, 'gamma four!'); await page.route(/\/api\/models\/status$/, hold);
  await page.locator('.model-trigger').click(); await until(() => checks === 1, 'the check'); await write(page, 'held for gamma'); await page.locator('.send-button.held').waitFor(); await chat(page, 'beta').click(); await visible(page, 'from the old copy'); await delay(2000);
  assert.equal(requests('held for gamma').length, 0); assert.equal(await field(page).inputValue(), 'held for gamma'); await field(page).fill('');
  await page.locator('.model-trigger').click(); await until(() => checks === 2, 'the next check'); await write(page, 'held and sent'); await page.locator('.send-button.held').waitFor(); await visible(page, 'Answer to held and sent'); await idle(page); await page.unroute(/\/api\/models\/status$/); step('held messages');

  // ---- the + menu: a click keeps what hovering opened; an MCP server that does not answer is asked once
  let asked = 0; page.on('request', request => { if (/\/api\/mcp-connections\/[^/]+\/tools$/.test(request.url())) asked += 1; });
  await json('/api/mcp-connections', 'POST', { name: 'Nobody home', url: 'http://127.0.0.1:9/mcp', authType: 'none' }); await page.reload(); await visible(page, 'from the old copy');
  await page.locator('.add-menu-wrap > .icon-button').click(); const tools = page.locator('.add-menu-branch', { hasText: 'Tools' }); await tools.hover(); await page.locator('.add-menu-flyout').waitFor(); await tools.click(); await delay(400); assert.equal(await tools.getAttribute('aria-expanded'), 'true');
  const entry = page.locator('.tool-provider-entry', { hasText: 'Nobody home' }); await entry.getByRole('button', { name: /Expand/ }).click(); await entry.getByRole('button', { name: 'Retry' }).waitFor(); await delay(1500); assert.equal(asked, 1); await entry.getByRole('button', { name: 'Retry' }).click(); await until(() => asked === 2, 'asked again'); await shot(page, 'mcp-retry');
  await page.keyboard.press('Escape'); await field(page).click(); step('the + menu');

  // ---- the agent takes a message while it replies, and the message stays on screen
  await page.locator('.agent-nav').click(); await page.waitForURL(/agent=1/); await field(page).waitFor(); await until(() => page.locator('.agent-view-switch').count(), 'the agent'); await write(page, 'SLOW agent'); await visible(page, 'agent:');
  await write(page, 'also check Tuesday'); await visible(page, 'also check Tuesday'); for (let i = 0; i < 12; i++) { await delay(100); assert.equal(await thread(page).getByText('also check Tuesday', { exact: true }).count(), 1); } await shot(page, 'agent');
  release('agent'); await until(async () => (await thread(page).getByText(/^Answer to .*also check Tuesday/s).count()) > 0, 'the agent answers it'); assert.equal(await thread(page).getByText('also check Tuesday', { exact: true }).count(), 1); await idle(page);
  await page.goBack(); await visible(page, 'from the old copy'); step('the agent');

  // ---- an answer that was cut off says so and goes on with a click; a tool that did not answer is named
  await page.getByRole('button', { name: 'New Chat' }).first().click(); await write(page, 'a long story'); await visible(page, 'Answer to a long story'); await idle(page); const cutId = page.url().split('/').pop();
  await page.route(new RegExp(`/api/conversations/${cutId}$`), async route => { if (route.request().method() !== 'GET') return route.continue(); const response = await route.fetch(), body = await response.json(); const answer = body.branches[0].messages[1]; answer.finishReason = 'length'; await route.fulfill({ response, json: body }); });
  await page.reload(); await thread(page).getByText('The answer reached the length limit and was cut off.').waitFor(); await shot(page, 'cut-off'); await page.unroute(new RegExp(`/api/conversations/${cutId}$`));
  await page.route(new RegExp(`/api/chat/${cutId}$`), async route => { const response = await route.fetch(); await route.fulfill({ response, body: (await response.text()).replaceAll('"conversationId":', '"unavailableTools":[{"name":"Calendar","reason":"The server did not answer."}],"conversationId":') }); });
  await thread(page).getByRole('button', { name: 'Continue' }).click(); await visible(page, 'Answer to Continue exactly where you stopped.'); await idle(page); await thread(page).locator('details.reply-note').getByText('Calendar').first().waitFor(); await shot(page, 'missing-tool');
  assert.equal(await thread(page).getByRole('button', { name: 'Continue' }).count(), 0); await page.unroute(new RegExp(`/api/chat/${cutId}$`)); step('cut off answers, missing tools');

  // ---- two servers with the same model: a custom model stays on the one it was made for
  { const settings = await json('/api/config'), second = { ...settings.connections[0], id: 'twin-two', name: 'Second', baseUrl: `http://localhost:${mock.address().port}/v1` }; await json('/api/config', 'PUT', { ...settings, connections: [...settings.connections, second] }); }
  await page.reload(); await page.locator('.profile-card').getByRole('button', { name: 'Settings' }).first().click(); await settings.getByRole('navigation').getByRole('button', { name: 'Models' }).click(); await settings.getByRole('button', { name: 'Add alias' }).or(settings.getByRole('button', { name: 'New alias' })).first().click();
  await settings.locator('.model-editor-pane').getByRole('button', { name: /base model/i }).first().click(); await shot(page, 'base-models'); await page.getByRole('option', { name: /Second/ }).click(); await settings.getByRole('button', { name: 'Save changes' }).click(); await settings.getByText('Saved').first().waitFor();
  { const made = (await json('/api/config')).models.find(item => item.isAlias); assert.equal(made.sourceModel, 'base@@twin-two'); assert.equal(made.connectionId, 'twin-two'); } await page.keyboard.press('Escape'); await settings.waitFor({ state: 'detached' });
  await page.goto(`${root}/chat/beta`); await visible(page, 'from the old copy'); step('a custom model on the second server');

  // ---- a server error on the chat list does not take the reply away
  await page.route(/\/api\/conversations$/, route => route.request().method() === 'GET' ? route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad gateway</h1>' }) : route.continue());
  await write(page, 'through the outage'); await visible(page, 'Answer to through the outage'); await idle(page); await delay(300); await visible(page, 'Answer to through the outage'); assert.ok(await chat(page, 'gamma').count(), 'the list stays'); await page.unroute(/\/api\/conversations$/);

  // ---- an ended session leads to the sign-in screen and back; signing out leaves nothing
  await field(page).fill('unsent thought'); await page.context().clearCookies(); await page.keyboard.press('Enter'); await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.getByLabel('Username').fill('pageqa'); await page.getByLabel('Password').fill(password); await page.getByRole('button', { name: 'Sign in' }).click(); await field(page).waitFor(); assert.equal(await field(page).inputValue(), 'unsent thought'); await delay(800);
  await page.evaluate(() => { window.samePage = true; }); await page.locator('.profile-card-main').click(); await page.getByRole('menuitem', { name: 'Sign out' }).click(); await page.getByRole('heading', { name: 'Sign in' }).waitFor(); assert.equal(new URL(page.url()).pathname, '/'); assert.equal(await page.evaluate(() => window.samePage), undefined, 'the page was loaded again');
  step('an ended session, signing out');
  assert.deepEqual(errors, []);
  console.log('Chat page integration passed.');
} catch (error) {
  if (process.env.SHOTS) for (const [index, page] of (browser?.contexts() ?? []).flatMap(context => context.pages()).entries()) await page.screenshot({ path: path.join(process.env.SHOTS, `failure-${index}.png`) }).catch(() => undefined);
  console.error(logs.slice(-3000)); throw error;
} finally {
  await browser?.close(); child.kill(); mock.closeAllConnections(); mock.close(); await delay(300); await rm(data, { recursive: true, force: true }).catch(() => undefined);
  if (secrets !== process.env.NEURAL_CHAT_SECRETS_DIR) await rm(secrets, { recursive: true, force: true }).catch(() => undefined);
}
