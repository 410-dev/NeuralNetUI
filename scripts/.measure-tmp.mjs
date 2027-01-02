import http from 'node:http'; import { spawn } from 'node:child_process'; import { mkdtemp, rm } from 'node:fs/promises'; import { createRequire } from 'node:module'; import os from 'node:os'; import path from 'node:path'; import { once } from 'node:events'; import Database from 'better-sqlite3';
const delay = ms => new Promise(r => setTimeout(r, ms));
const sse = res => res.setHeader('Content-Type', 'text/event-stream');
const mock = http.createServer(async (req, res) => { let raw = ''; for await (const c of req) raw += c; if (req.url === '/v1/models') { res.setHeader('Content-Type','application/json'); return res.end(JSON.stringify({ data: [{ id: 'base' }] })); }
  sse(res); for (let i = 0; i < 100; i++) { res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `word${i} ` } }] })}\n\n`); await delay(50); } res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); });
mock.listen(0, '127.0.0.1'); await once(mock, 'listening');
const data = await mkdtemp(path.join(os.tmpdir(), 'nnui-e-m-')), secrets = await mkdtemp(path.join(os.tmpdir(), 'nnui-e-s-')), port = 3391, root = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', String(port)], { env: { ...process.env, NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_SECRETS_DIR: secrets, NEURAL_CHAT_DB_PATH: path.join(data, 't.sqlite3') }, stdio: 'ignore' });
let cookie = ''; const api = (r, m = 'GET', b) => fetch(root + r, { method: m, headers: { 'Content-Type': 'application/json', cookie }, ...(b ? { body: JSON.stringify(b) } : {}) });
try {
  for (let i = 0; i < 150; i++) { try { if ((await fetch(root + '/api/auth/status')).ok) break; } catch {} await delay(100); }
  const setup = await api('/api/auth/setup', 'POST', { username: 'meas', displayName: 'M', password: 'Measure-20270101' }); cookie = setup.headers.get('set-cookie').split(';')[0];
  const config = await (await api('/api/config')).json(); const model = { id: 'base', sourceModel: 'base', name: 'Base', isAlias: false, visible: true, connectionId: 't', reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 32000 };
  config.connections = [{ id: 't', name: 'Mock', driver: 'openai', baseUrl: `http://127.0.0.1:${mock.address().port}/v1`, apiKey: '', models: [model] }]; config.models = [model]; config.preferences.defaultModelId = 'base'; config.harnessSettings = { ...config.harnessSettings, titleEnabled: false };
  await api('/api/config', 'PUT', config); { const db = new Database(path.join(data, 't.sqlite3')); db.prepare('UPDATE plans SET served_model_ids = ?').run('["base"]'); db.close(); }
  const answer = i => `## Part ${i}\n\nSome **bold** text with $x^2 + y^2 = z^2$ and \`code\`.\n\n| a | b | c |\n|---|---|---|\n${Array.from({ length: 8 }, (_, k) => `| ${k} | value ${k} | $\\frac{${k}}{2}$ |`).join('\n')}\n\n\`\`\`js\n${'const value = compute(1, 2);\n'.repeat(12)}\`\`\`\n\n${'A plain sentence follows with several words. '.repeat(12)}`;
  const stamp = new Date().toISOString(), messages = []; for (let i = 0; i < 30; i++) messages.push({ id: `u${i}`, role: 'user', content: `q${i}`, createdAt: stamp }, { id: `a${i}`, role: 'assistant', content: answer(i), createdAt: stamp });
  await api('/api/conversations', 'POST', { id: 'long', title: 'long', modelId: 'base', activeBranchId: 'b', createdAt: stamp, updatedAt: stamp, branches: [{ id: 'b', name: 'Main', messages, createdAt: stamp, updatedAt: stamp }] });
  const browser = await createRequire(path.resolve('package.json'))('playwright-core').chromium.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } }); const [name, value] = cookie.split(/=(.*)/s); await context.addCookies([{ name, value, url: root }]);
  const page = await context.newPage(); await page.goto(`${root}/chat/long`); await page.locator('.assistant-message').first().waitFor(); await delay(1500);
  const type = async () => page.evaluate(async () => { const field = document.querySelector('.composer textarea'), set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set, times = []; field.focus();
    for (let i = 0; i < 20; i++) { const start = performance.now(); set.call(field, field.value + 'x'); field.dispatchEvent(new Event('input', { bubbles: true })); await new Promise(r => { const c = new MessageChannel(); requestAnimationFrame(() => { c.port1.onmessage = r; c.port2.postMessage(0); }); }); times.push(performance.now() - start); } times.sort((a, b) => a - b); return { median: Math.round(times[10]), max: Math.round(times.at(-1)) }; });
  console.log('typing, 30 answers:', JSON.stringify(await type()));
  await page.locator('.composer textarea').fill('go'); await page.keyboard.press('Enter'); await delay(1000);
  const busy = await page.evaluate(async () => { let total = 0, n = 0, worst = 0; const o = new PerformanceObserver(l => l.getEntries().forEach(e => { total += e.duration; n++; worst = Math.max(worst, e.duration); })); o.observe({ entryTypes: ['longtask'] }); await new Promise(r => setTimeout(r, 3000)); return { longTasks: n, totalMs: Math.round(total), worst: Math.round(worst) }; });
  console.log('3 s of streaming:', JSON.stringify(busy)); await browser.close();
} finally { child.kill(); mock.closeAllConnections(); mock.close(); await delay(300); await rm(data, { recursive: true, force: true }); await rm(secrets, { recursive: true, force: true }); }
