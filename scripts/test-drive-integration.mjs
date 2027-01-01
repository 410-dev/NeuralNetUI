// The drive end to end: folders and a real drag in Chromium, a chat limited to one folder (the server keeps it whatever
// the browser sends), other tools' files, a backup. Needs a production build (npm run build) and Chromium
// (CHROMIUM, default /usr/bin/chromium; without it only the API part runs). SHOTS=<folder> keeps screenshots.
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

// The drive sits under More until the person pins it.
const openDrive = async target => { await target.locator('.sidebar').getByRole('button', { name: '더보기' }).click(); await target.getByRole('menuitem', { name: '드라이브' }).click(); };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const calls = []; let nextTool;
const sse = (res, chunks) => { res.setHeader('Content-Type', 'text/event-stream'); res.end(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n'); };
const mock = http.createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk; const body = raw ? JSON.parse(raw) : {};
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'base' }] }));
  if (!body.stream) return res.end(JSON.stringify({ choices: [{ message: { content: 'Title' }, finish_reason: 'stop' }] }));
  calls.push(body);
  if (body.messages.at(-1).role !== 'tool' && nextTool) { const call = nextTool; nextTool = undefined; return sse(res, [{ choices: [{ delta: { tool_calls: [{ index: 0, id: `call-${calls.length}`, type: 'function', function: { name: call[0], arguments: JSON.stringify(call[1]) } }] }, finish_reason: 'tool_calls' }] }]); }
  return sse(res, [{ choices: [{ delta: { content: 'Done' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }]);
});
mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
const data = await mkdtemp(path.join(os.tmpdir(), 'neural-drive-')), port = Number(process.env.DRIVE_TEST_PORT || 3121), root = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env: { ...process.env, NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_DB_PATH: path.join(data, 'test.sqlite3') }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = ''; child.stdout.on('data', chunk => logs += chunk); child.stderr.on('data', chunk => logs += chunk);
let cookie = '', browser;
const api = (route, method = 'GET', body, headers = { 'Content-Type': 'application/json' }) => fetch(root + route, { method, headers: { ...headers, cookie }, ...(body ? { body: body instanceof Uint8Array ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(20000) });
async function json(route, method, body) { const response = await api(route, method, body), value = response.status === 204 ? {} : await response.json(); assert.ok(response.ok, `${route}: ${JSON.stringify(value)}`); return value; }
const stamp = new Date().toISOString();
const list = (folder = '') => json(`/api/drive?folder=${folder}`);
const names = listing => [...listing.folders, ...listing.files].map(item => item.name);
async function upload(name, text, folderId) {
  const bytes = Buffer.from(text), session = await json('/api/storage/uploads', 'POST', { name, size: bytes.length, folderId });
  assert.ok((await api(`/api/storage/uploads/${session.id}/chunks/0`, 'PUT', bytes, { 'Content-Type': 'application/octet-stream' })).ok);
  return (await json(`/api/storage/uploads/${session.id}/complete`, 'POST')).attachment;
}
const newChat = async id => { const branch = { id: `b-${id}`, name: 'Main', messages: [{ id: `u-${id}`, role: 'user', content: 'go', createdAt: stamp }], createdAt: stamp, updatedAt: stamp }; await json('/api/conversations', 'POST', { id, title: id, modelId: 'base', activeBranchId: branch.id, createdAt: stamp, updatedAt: stamp, branches: [branch] }); return branch; };
let turn = 0;
/** One reply in which the model calls `name`; returns the recorded tool event. */
async function ask(id, name, args, storage = { enabled: true, options: { read: true, write: true } }) {
  const before = calls.length; nextTool = [name, args];
  const assistantMessageId = `a-${++turn}`;
  await json('/api/chat', 'POST', { conversationId: id, branchId: `b-${id}`, assistantMessageId, modelId: 'base', messages: [{ id: `u-${id}`, role: 'user', content: 'go' }], tools: { version: 2, providers: { storage, artifact: { enabled: true } } } });
  await (await api(`/api/chat/${id}`)).text();
  const conversation = await json(`/api/conversations/${id}`), message = conversation.branches[0].messages.find(item => item.id === assistantMessageId);
  return { event: message?.toolEvents?.[0], definition: calls[before].tools.find(tool => tool.function.name === 'storage_access')?.function };
}
const failed = event => JSON.stringify(event.result ?? event);

try {
  for (let i = 0; i < 150; i++) { try { if ((await fetch(root + '/api/auth/status')).ok) break; } catch {} await delay(100); }
  const password = 'DriveLocal-20270101', setup = await api('/api/auth/setup', 'POST', { username: 'driveqa', displayName: 'Drive QA', password }); assert.equal(setup.status, 201); cookie = setup.headers.get('set-cookie').split(';')[0];
  const config = await json('/api/config');
  const model = { id: 'base', sourceModel: 'base', name: 'Base model', isAlias: false, visible: true, connectionId: 'test', reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 32000 };
  config.connections = [{ id: 'test', name: 'Mock', driver: 'openai', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: '', models: [model] }];
  config.models = [model]; config.preferences.language = 'ko'; config.preferences.defaultModelId = 'base'; config.harnessSettings = { ...config.harnessSettings, titleEnabled: false };
  await json('/api/config', 'PUT', config);
  { const db = new Database(path.join(data, 'test.sqlite3')); db.prepare('UPDATE plans SET served_model_ids = ?').run(JSON.stringify(['base'])); db.close(); }

  // ---- API
  const project = (await json('/api/drive/folders', 'POST', { name: '프로젝트', parentId: null })).folder, docs = (await json('/api/drive/folders', 'POST', { name: '문서', parentId: project.id })).folder, secret = (await json('/api/drive/folders', 'POST', { name: '개인', parentId: null })).folder;
  await upload('계획.md', '# Plan', docs.id); const diary = await upload('diary.txt', 'private words', secret.id), loose = await upload('loose.txt', 'loose', null);
  assert.deepEqual(names(await list()), ['개인', '프로젝트', 'loose.txt']);
  { const clash = await api('/api/drive/folders', 'POST', { name: '개인', parentId: null }); assert.equal(clash.status, 409); assert.equal((await clash.json()).code, 'name_taken'); }
  assert.equal((await fetch(`${root}/api/drive`)).status, 401);

  // ---- a chat with a folder
  const given = { enabled: true, folder: { id: project.id, access: 'write' } };
  await newChat('scoped');
  const first = await ask('scoped', 'storage_access', { action: 'search', query: 't' }, given);
  assert.deepEqual(first.event.result.files.map(file => file.path), []); assert.ok(first.definition.parameters.properties.action.enum.includes('edit'));
  assert.deepEqual((await json('/api/drive/scope?conversation=scoped')).folder, given.folder);
  // The browser forgets the folder (another device, an old tab): the chat keeps it.
  for (const args of [{ action: 'read', file_id: diary.id }, { action: 'read', query: 'diary.txt' }, { action: 'read', path: '../개인/diary.txt' }]) { const { event } = await ask('scoped', 'storage_access', args); assert.ok(!failed(event).includes('private words') && event.status === 'error' || /error/i.test(failed(event)), failed(event)); }
  assert.ok(!JSON.stringify(calls).includes('private words'));
  assert.equal((await ask('scoped', 'storage_access', { action: 'write', path: '문서/new.txt', content: 'hello' })).event.result.file.path, '문서/new.txt');
  await ask('scoped', 'create_artifact', { title: 'Page', kind: 'markdown', content: '# page' });
  assert.ok(names(await list(project.id)).includes('Page.md'), 'an artifact is saved in the folder'); assert.ok(names(await list(docs.id)).includes('new.txt'));
  // Another chat is not limited, and has the tool it always had.
  await newChat('plain'); const plain = await ask('plain', 'storage_access', { action: 'search', query: 'diary' });
  assert.equal(plain.event.result.total, 1); assert.deepEqual(plain.definition.parameters.properties.action.enum, ['search', 'read', 'write', 'save_url']);
  // Read only.
  await json('/api/drive/scope', 'PUT', { conversationId: 'scoped', folder: { id: project.id, access: 'read' } });
  const reading = await ask('scoped', 'storage_access', { action: 'delete', path: '문서/new.txt' }); assert.match(failed(reading.event), /only read/); assert.deepEqual(reading.definition.parameters.properties.action.enum, ['list', 'search', 'read']);

  // ---- the explorer in a browser
  const executablePath = process.env.CHROMIUM || ['/usr/bin/chromium', '/opt/pw-browsers/chromium'].find(existsSync);
  let playwright; try { playwright = createRequire(path.resolve('package.json'))('playwright-core'); } catch { try { playwright = createRequire('/')('playwright'); } catch { /* API part only */ } }
  if (!executablePath || !playwright) console.log('Chromium was not found: the browser part was skipped.');
  else {
    browser = await playwright.chromium.launch({ executablePath, args: ['--no-sandbox'] });
    const errors = [];
    const open = async (viewport, extra = {}) => { const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'ko-KR', ...extra }); const [name, value] = cookie.split(/=(.*)/s); await context.addCookies([{ name, value, url: root }]); const page = await context.newPage(); page.setDefaultTimeout(10000); page.on('pageerror', error => errors.push(String(error))); await page.goto(root); return page; };
    const shot = async (page, name) => { if (process.env.SHOTS) { await delay(350); await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); } };
    const page = await open({ width: 1280, height: 860 });
    const drive = page.getByRole('dialog', { name: '드라이브' }), row = name => drive.locator('.drive-row', { has: page.locator(`strong[title="${name}"]`) });
    await openDrive(page); await row('프로젝트').waitFor(); await shot(page, 'drive-root');
    // A real drag of a file onto a folder, then of two selected items at once.
    await row('loose.txt').dragTo(row('프로젝트')); await row('loose.txt').waitFor({ state: 'detached' });
    assert.ok(names(await list(project.id)).includes('loose.txt'));
    await row('프로젝트').locator('.drive-open').click(); await row('문서').waitFor();
    await row('loose.txt').getByRole('checkbox').click(); await row('Page.md').getByRole('checkbox').click(); await shot(page, 'drive-selected');
    await row('Page.md').dragTo(row('문서')); await row('loose.txt').waitFor({ state: 'detached' });
    assert.deepEqual(names(await list(docs.id)).sort(), ['Page.md', 'loose.txt', 'new.txt', '계획.md'].sort());
    // A folder onto a breadcrumb.
    await row('문서').dragTo(drive.locator('.drive-path nav button').first()); await row('문서').waitFor({ state: 'detached' }); assert.ok(names(await list()).includes('문서'));
    // Files from the desktop.
    await drive.locator('.drive-list').evaluate(element => { const transfer = new DataTransfer(); transfer.items.add(new File(['dropped'], 'dropped.txt', { type: 'text/plain' })); for (const type of ['dragover', 'drop']) element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer })); });
    await row('dropped.txt').waitFor(); assert.ok(names(await list(project.id)).includes('dropped.txt'));
    // New folder, rename, move dialog, search, preview, delete.
    await drive.getByRole('button', { name: '새 폴더' }).click(); const naming = page.getByRole('dialog', { name: '새 폴더' }); await naming.getByRole('textbox').fill('보관'); await naming.getByRole('button', { name: '만들기' }).click(); await row('보관').waitFor();
    await row('dropped.txt').locator('.drive-more').click(); await shot(page, 'drive-menu'); await page.getByRole('menuitem', { name: '이름 바꾸기' }).click(); const renaming = page.getByRole('dialog', { name: '이름 바꾸기' }); await renaming.getByRole('textbox').fill('메모.txt'); await renaming.getByRole('button', { name: '저장' }).click(); await row('메모.txt').waitFor();
    await row('메모.txt').locator('.drive-more').click(); await page.getByRole('menuitem', { name: '이동' }).click(); const moving = page.getByRole('dialog', { name: /이동/ }); await shot(page, 'drive-move'); await moving.getByRole('button', { name: '보관', exact: true }).click(); await moving.getByRole('button', { name: '여기로 이동' }).click(); await row('메모.txt').waitFor({ state: 'detached' });
    await drive.locator('.drive-path nav button').first().click(); await drive.getByRole('textbox', { name: '검색' }).fill('메모'); await row('메모.txt').waitFor(); await shot(page, 'drive-search');
    await row('메모.txt').locator('.drive-open').click(); await page.locator('.artifact-layer').waitFor(); await shot(page, 'drive-preview'); await page.keyboard.press('Escape'); await page.locator('.artifact-layer:not(.modal-exit-snapshot)').waitFor({ state: 'detached' }); assert.ok(await drive.isVisible());
    await row('메모.txt').locator('.drive-more').click(); await page.keyboard.press('Escape'); assert.equal(await page.locator('.drive-menu').count(), 0); assert.ok(await drive.isVisible(), 'Escape closes the menu first');
    await row('메모.txt').locator('.drive-more').click(); await page.getByRole('menuitem', { name: '삭제' }).click(); await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click(); await row('메모.txt').waitFor({ state: 'detached' });
    // A folder for a new chat: the chip, the first message, and nothing left over in the next chat.
    await drive.getByRole('textbox', { name: '검색' }).fill(''); await row('개인').locator('.drive-more').click(); await page.getByRole('menuitem', { name: '이 폴더로 채팅' }).click();
    const chip = page.locator('.chat-folder-chip'); await chip.getByText('개인').waitFor(); await shot(page, 'chat-chip');
    nextTool = ['storage_access', { action: 'list' }]; const before = calls.length; await page.locator('.composer textarea').fill('폴더를 봐줘'); await page.keyboard.press('Enter'); await page.getByText('Done').first().waitFor();
    assert.match(calls[before].tools.find(tool => tool.function.name === 'storage_access').function.description, /"개인"/); const chatId = page.url().split('/').pop(); assert.equal((await json(`/api/drive/scope?conversation=${chatId}`)).folder.id, secret.id);
    await page.getByRole('button', { name: '새 채팅' }).first().click(); await chip.waitFor({ state: 'detached' });
    await page.goto(`${root}/chat/${chatId}`); await chip.getByText('개인').waitFor();
    // From the composer's tool menu: change the access, then remove the folder.
    await page.locator('.add-menu-wrap > .icon-button').click(); await page.locator('.add-menu-branch').first().hover(); await delay(500); await page.getByRole('button', { name: '저장소 접근 세부 항목 펼치기' }).click(); await shot(page, 'composer-row'); await page.locator('.folder-scope-row > button').first().click();
    const choose = page.getByRole('dialog', { name: 'AI가 쓸 폴더' }); await choose.getByRole('radio', { name: '읽기만' }).click(); await shot(page, 'scope-dialog'); await choose.getByRole('button', { name: '이 폴더 사용' }).click();
    for (let i = 0; i < 40 && (await json(`/api/drive/scope?conversation=${chatId}`)).folder.access !== 'read'; i++) await delay(50);
    assert.equal((await json(`/api/drive/scope?conversation=${chatId}`)).folder.access, 'read');
    // The folder is deleted: the chat has no access and says so.
    await json('/api/drive/delete', 'POST', { folderIds: [secret.id] }); await page.reload(); await page.locator('.chat-folder-chip.missing').waitFor(); await shot(page, 'chat-missing');
    const gone = await ask('scoped', 'storage_access', { action: 'list' }); assert.equal(gone.event.status, 'completed');
    await chip.getByRole('button', { name: '폴더 제한 해제' }).click(); await chip.waitFor({ state: 'detached' });
    for (let i = 0; i < 40 && (await json(`/api/drive/scope?conversation=${chatId}`)).folder; i++) await delay(50);
    assert.equal((await json(`/api/drive/scope?conversation=${chatId}`)).folder, null);
    // Phone.
    const phone = await open({ width: 390, height: 844 }, { isMobile: true, hasTouch: true }); await phone.locator('.mobile-menu').tap(); await openDrive(phone); await phone.locator('.drive-row').first().waitFor(); await shot(phone, 'phone-drive');
    assert.equal(await phone.evaluate(() => document.querySelector('.drive-dialog').scrollWidth > document.querySelector('.drive-dialog').clientWidth), false, 'nothing is wider than the phone');
    await phone.locator('.drive-row.folder .drive-more').first().tap(); await phone.getByRole('menuitem', { name: '이동' }).tap(); await phone.locator('.folder-tree-row').first().waitFor(); await shot(phone, 'phone-move');
    assert.deepEqual(errors, []);
    console.log('Browser part passed.');
  }
  // ---- a deleted folder, and its trash
  await json('/api/drive/delete', 'POST', { folderIds: [project.id] });
  const none = await ask('scoped', 'storage_access', { action: 'list' }); assert.match(failed(none.event), /no longer exists/);

  // ---- a personal backup brings folders and the chat's folder back
  const made = (await json('/api/drive/folders', 'POST', { name: '백업', parentId: null })).folder, below = (await json('/api/drive/folders', 'POST', { name: '아래', parentId: made.id })).folder, kept = await upload('kept.txt', 'kept', below.id);
  await json('/api/drive/scope', 'PUT', { conversationId: 'plain', folder: { id: below.id, access: 'read' } });
  const credentials = { 'X-Backup-Credentials': encodeURIComponent(JSON.stringify({ username: 'driveqa', password })) };
  const image = await api('/api/backup?scope=personal', 'GET', undefined, credentials); assert.ok(image.ok, `backup ${image.status}`); const bytes = new Uint8Array(await image.arrayBuffer());
  await json('/api/drive/delete', 'POST', { folderIds: [made.id] }); await json('/api/drive/scope', 'PUT', { conversationId: 'plain', folder: null });
  const restored = await api('/api/backup', 'POST', bytes, { ...credentials, 'Content-Type': 'application/octet-stream', 'X-Backup-Scope': 'personal', 'X-Restore-Mode': 'replace' }); assert.ok(restored.ok, await restored.text());
  const back = (await list()).folders.find(folder => folder.name === '백업'), inner = (await list(back.id)).folders[0]; assert.equal(inner.name, '아래'); assert.deepEqual((await list(inner.id)).files.map(file => file.id), [kept.id]);
  assert.deepEqual((await json('/api/drive/scope?conversation=plain')).folder, { id: inner.id, access: 'read' });
  console.log('Drive integration passed.');
} catch (error) {
  if (process.env.SHOTS) for (const context of browser?.contexts() ?? []) for (const [index, page] of context.pages().entries()) await page.screenshot({ path: path.join(process.env.SHOTS, `failure-${index}.png`) }).catch(() => undefined);
  console.error(logs.slice(-3000)); throw error;
}
finally { await browser?.close(); child.kill(); mock.close(); mock.closeAllConnections(); await rm(data, { recursive: true, force: true }).catch(() => undefined); }
