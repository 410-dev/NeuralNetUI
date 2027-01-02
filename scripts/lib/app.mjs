// What the integration scripts share: the production build on a data folder of its own, a model server to talk to, and
// Chromium. A script is plain top-level code that ends with done(). Whatever it started (servers, processes, folders)
// is gone when its process ends, however it ends, so no script cleans up for the next one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";

export const PASSWORD = "Integration-Tests-2027";
export const SETUP_CODE = "INTEGRATION-TESTS";
const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export const stamp = (ago = 0) => new Date(Date.now() - ago).toISOString();

/** Waits until check() answers with something true, and returns that. */
export async function until(what, check, { timeout = 30_000, every = 50 } = {}) {
  for (const end = Date.now() + timeout; ;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Waited ${timeout / 1000} s in vain: ${what}`);
    await delay(every);
  }
}

// ---- the end of a script
const processes = new Set(), folders = [], apps = [];
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => process.exit(1));
process.on("exit", code => {
  for (const child of processes) child.kill("SIGKILL");
  if (code) for (const app of apps) writeSync(2, `\n-- server log (${app.root})\n${app.logs().slice(-6000)}\n`);
  for (const folder of folders) try { rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } catch { /* the system's temporary folder */ }
});
/** The last line of every script: open servers and connections would keep the process alive. */
export function done(what) { console.log(`PASS ${what}`); process.exit(0); }
/** A part that cannot run here. The runner repeats the line. */
export const skipped = why => console.log(`SKIP ${why}`);

export function tempFolder(name, base = os.tmpdir()) {
  const folder = mkdtempSync(path.join(base, `nnui-${name}-`));
  folders.push(folder);
  return folder;
}
export function start(command, args, options) {
  const child = spawn(command, args, options);
  processes.add(child);
  child.once("exit", () => processes.delete(child));
  return child;
}
export async function stopped(child, signal = "SIGTERM") {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, "exit");
  child.kill(signal);
  const late = setTimeout(() => child.kill("SIGKILL"), 5000);
  await gone; clearTimeout(late);
}

export async function listen(server) { server.listen(0, "127.0.0.1"); await once(server, "listening"); return server.address().port; }
export async function freePort() {
  const probe = http.createServer(), port = await listen(probe);
  await new Promise(resolve => probe.close(resolve));
  return port;
}

// ---- the app
export const cookieOf = response => (response.headers.get("set-cookie") || "").split(";")[0];

/**
 * The server of the last `npm run build` on an empty data folder. Unless `account` is false, its first account (a
 * superadmin) exists afterwards and every request is made as that account; another one is named with { cookie }.
 */
export async function startApp({ env = {}, data = path.join(tempFolder("data"), "data"), account = "owner", language = "en" } = {}) {
  assert.ok(existsSync(path.join(repository, ".next", "standalone", "server.js")), "There is no build. Run npm run build first.");
  mkdirSync(data, { recursive: true });
  const port = await freePort(), root = `http://127.0.0.1:${port}`, dbPath = path.join(data, "neural-chat.sqlite3");
  const secrets = path.join(path.dirname(data), "secrets");
  let child, log = "";
  const app = {
    root, port, data, dbPath, cookie: "", username: account || "", logs: () => log,

    async start(extra = {}) {
      // This machine's own settings must not reach the server under test.
      const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NEURAL_CHAT_|PORT$|HOSTNAME$)/.test(name)));
      child = start(process.execPath, ["scripts/start-server.mjs", "start"], {
        cwd: repository, stdio: ["ignore", "pipe", "pipe"],
        env: { ...clean, NEURAL_CHAT_HOST: "127.0.0.1", PORT: String(port), NEURAL_CHAT_DATA_DIR: data, NEURAL_CHAT_SECRETS_DIR: secrets, NEURAL_CHAT_SETUP_CODE: SETUP_CODE, NEXT_TELEMETRY_DISABLED: "1", ...env, ...extra },
      });
      for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { log = (log + chunk).slice(-200_000); });
      const current = child;
      await until("the server starts", async () => {
        assert.ok(current.exitCode === null && current.signalCode === null, "The server ended while starting.");
        try { return (await fetch(`${root}/api/auth/status`)).ok; } catch { return false; }
      }, { timeout: 90_000, every: 100 });
    },
    stop: signal => stopped(child, signal),
    process: () => child,

    /** A body that is an object goes as JSON; bytes and forms go as they are. */
    request(route, method = "GET", body, { cookie = app.cookie, headers = {}, timeout = 60_000, redirect } = {}) {
      const raw = body === undefined || body instanceof FormData || body instanceof Uint8Array || typeof body === "string";
      return fetch(root + route, {
        method, redirect, body: raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
        headers: { ...(raw ? {} : { "Content-Type": "application/json" }), ...(cookie ? { cookie } : {}), ...headers },
      });
    },
    async json(route, method, body, options) {
      const response = await app.request(route, method, body, options), text = await response.text();
      assert.ok(response.ok, `${method || "GET"} ${route}: ${response.status} ${text.slice(0, 1000)}`);
      return text ? JSON.parse(text) : {};
    },
    status: async (...request) => { const response = await app.request(...request); await response.arrayBuffer(); return response.status; },

    async login(username, password = PASSWORD) {
      const response = await app.request("/api/auth/login", "POST", { username, password }, { cookie: "" });
      assert.equal(response.status, 200, await response.text());
      return cookieOf(response);
    },
    /** Another account, signed in: { id, username, cookie, options }; options goes last into request() and json(). */
    async addUser(username, more = {}) {
      await app.json("/api/users", "POST", { username, displayName: username, password: PASSWORD, role: "user", ...more });
      const { id } = (await app.json(`/api/users?q=${encodeURIComponent(username)}`)).users.find(user => user.username === username);
      const cookie = await app.login(username);
      return { id, username, cookie, options: { cookie } };
    },

    /** Reads the settings, lets `edit` change them and saves them; returns what the server made of them. */
    async config(edit, options) {
      const value = await app.json("/api/config", "GET", undefined, options);
      if (!edit) return value;
      edit(value);
      return app.json("/api/config", "PUT", value, options);
    },
    /** Changes the default plan, which every account has until it gets another one. */
    async plan(change) {
      const { plans } = await app.json("/api/plans"), plan = plans.find(item => item.id === "default-free") || plans[0];
      return (await app.json(`/api/plans/${plan.id}`, "PUT", { ...plan, ...change })).plan;
    },
    /** Makes these the workspace's connections and lets everybody use their models. */
    async connect(connections, edit = () => undefined) {
      const config = await app.config(value => {
        value.connections = connections;
        value.models = connections.flatMap(connection => connection.models);
        value.harnessSettings.titleEnabled = false;
        edit(value);
      });
      await app.plan({ servedModelIds: config.models.filter(model => !model.isAlias).map(model => model.id) });
      return config;
    },

    /** The server's own database, for what no route shows or for putting the clock forward. */
    sql(run) {
      const db = new Database(dbPath);
      db.pragma("busy_timeout = 5000");
      try { return run(db); } finally { db.close(); }
    },

    /** Saves a chat with one branch. `messages` may be just the person's text. */
    async conversation(id, modelId, messages, { options, ...more } = {}) {
      const at = stamp(), list = (typeof messages === "string" ? [{ role: "user", content: messages }] : messages)
        .map((message, index) => ({ id: `${id}-${index}`, createdAt: at, ...message }));
      const chat = { id, title: id, modelId, activeBranchId: `${id}-main`, createdAt: at, updatedAt: at, branches: [{ id: `${id}-main`, name: "Main", createdAt: at, updatedAt: at, messages: list }], ...more };
      await app.json("/api/conversations", "POST", chat, options);
      return chat;
    },
    /** Asks the model for the next message of a saved chat. Returns the running reply; `.end` resolves when it is over. */
    async reply(chat, { options, ...more } = {}) {
      const { messages } = chat.branches.find(branch => branch.id === chat.activeBranchId);
      const first = await app.json("/api/chat", "POST", { conversationId: chat.id, branchId: chat.activeBranchId, assistantMessageId: `${chat.id}-reply-${Date.now()}`, modelId: chat.modelId, messages, ...more }, options);
      return app.follow(chat.id, options, [first]);
    },
    /** Watches a running reply: every state the browser would see, and the last one as `end`. */
    async follow(id, options, states = []) {
      const response = await app.request(`/api/chat/${id}`, "GET", undefined, { timeout: 180_000, ...options });
      assert.equal(response.status, 200);
      const read = async () => {
        let text = ""; const decoder = new TextDecoder();
        for await (const chunk of response.body) {
          const frames = (text + decoder.decode(chunk, { stream: true })).split("\n\n"); text = frames.pop();
          for (const frame of frames) if (frame.startsWith("data: {")) states.push(JSON.parse(frame.slice(6)));
        }
        return states.at(-1);
      };
      const end = read(); end.catch(() => undefined);
      return { id, states, end, reached: test => until("the reply reaches the state", () => states.some(test), { every: 20 }).catch(error => { throw new Error(`${error.message}; last: ${JSON.stringify(states.at(-1)).slice(0, 1500)}`); }) };
    },
    /** Saves a chat, has it answered, and returns the final state; anything but `expected` fails. */
    async ask(id, modelId, messages, { expected = "completed", ...more } = {}) {
      const running = await app.reply(await app.conversation(id, modelId, messages, { options: more.options }), more), end = await running.end;
      assert.equal(end.status, expected, JSON.stringify(end));
      return { ...end, states: running.states };
    },

    /** Uploads one file in parts, as the browser does. */
    async upload(name, bytes, { options, ...more } = {}) {
      const session = await app.json("/api/storage/uploads", "POST", { name, size: bytes.length, ...more }, options);
      const part = session.chunkSize || bytes.length || 1;
      for (let index = 0; index * part < bytes.length; index++) await app.json(`/api/storage/uploads/${session.id}/chunks/${index}`, "PUT", bytes.subarray(index * part, (index + 1) * part), { ...options, headers: { "Content-Type": "application/octet-stream" } });
      return (await app.json(`/api/storage/uploads/${session.id}/complete`, "POST", undefined, options)).attachment;
    },
  };
  apps.push(app);
  await app.start();
  if (account) {
    const setup = await app.request("/api/auth/setup", "POST", { username: account, displayName: account, password: PASSWORD, setupCode: SETUP_CODE });
    assert.equal(setup.status, 201, await setup.text());
    app.cookie = cookieOf(setup);
    if (language !== "en") await app.config(value => { value.preferences.language = language; });
  }
  return app;
}

// ---- model servers
export const model = (id, connectionId, more = {}) => ({ id, sourceModel: id, name: id, connectionId, isAlias: false, visible: true, reasoningSupported: false, reasoningPresets: [], ...more });
export const connection = (id, baseUrl, models, more = {}) => ({ id, name: id, driver: "openai", baseUrl, apiKey: "", models: models.map(item => typeof item === "string" ? model(item, id) : { ...item, connectionId: id }), ...more });

/** Changes a served model in the settings, which hold it twice: in its connection and in the list of all models. */
export function changeModel(config, id, change) {
  for (const list of [config.models, ...config.connections.map(item => item.models)]) for (const item of list) if (item.id === id && !item.isAlias) Object.assign(item, change);
}

/** A chat's tool switches with just these on; the skills that are on by default add thousands of tokens to a request. */
export const tools = (...ids) => ({ version: 2, providers: { "a2ui-express": { enabled: false }, ...Object.fromEntries(ids.map(id => [id, { enabled: true }])) } });

/** The parts of a streamed OpenAI answer. */
export const delta = (value, finish) => ({ choices: [{ delta: value, ...(finish ? { finish_reason: finish } : {}) }] });
export const toolCall = (name, args, id = "call-1") => ({ tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }] });
export const usage = (input, output) => ({ choices: [], usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output } });

/**
 * A loopback server that speaks the OpenAI chat API. `answer(body, tools)` handles each completion: it returns the text
 * or the chunks to stream, or answers by itself with tools.send(chunk), tools.end() and tools.response. `route(request,
 * body, response)` sees everything else first and returns true when it has answered. `calls` holds the completions'
 * bodies, `requests` every request.
 */
export async function modelServer({ models = ["model"], answer = () => "Answer", route = () => false } = {}) {
  const calls = [], requests = [];
  const server = http.createServer(async (request, response) => {
    let text = ""; for await (const chunk of request) text += chunk;
    const body = text && /json/.test(request.headers["content-type"] || "") ? JSON.parse(text) : {};
    requests.push({ method: request.method, url: request.url, headers: request.headers, body });
    response.setHeader("Content-Type", "application/json");
    if (await route(request, body, response)) return;
    if (request.method === "GET" && request.url.endsWith("/v1/models")) return response.end(JSON.stringify({ object: "list", data: models.map(id => ({ id })) }));
    if (!request.url.endsWith("/v1/chat/completions")) { response.statusCode = 404; return response.end("{}"); }
    calls.push(body);
    const send = chunk => { if (!response.headersSent) response.setHeader("Content-Type", "text/event-stream"); response.write(`data: ${JSON.stringify(chunk)}\n\n`); };
    const end = () => response.end("data: [DONE]\n\n");
    const result = await answer(body, { send, end, request, response });
    if (result === undefined) return;
    if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: typeof result === "string" ? result : "" }, finish_reason: "stop" }] }));
    for (const chunk of typeof result === "string" ? [delta({ content: result }), delta({}, "stop"), usage(10, 5)] : result) send(chunk);
    end();
  });
  const port = await listen(server), root = `http://127.0.0.1:${port}`;
  return { root, url: `${root}/v1`, calls, requests, server };
}

// ---- the browser
let browser;
/** Chromium, or undefined where there is none (CHROMIUM=<path> names one). A script then leaves out its browser part. */
export async function findBrowser() {
  if (browser) return browser;
  const { chromium } = await import("playwright-core").catch(() => ({}));
  const executablePath = chromium && [process.env.CHROMIUM, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", chromium.executablePath()].find(file => file && existsSync(file));
  if (!executablePath) { skipped("the browser part: no Chromium here"); return undefined; }
  return browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
}
/** An empty page signed in as `cookie`, or undefined without Chromium. Errors it throws or logs are in page.errors. */
export async function openPage(app, { cookie = app.cookie, ...context } = {}) {
  if (!await findBrowser()) return undefined;
  const opened = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...context });
  await opened.addCookies([{ name: cookie.slice(0, cookie.indexOf("=")), value: cookie.slice(cookie.indexOf("=") + 1), url: app.root }]);
  const page = await opened.newPage();
  page.errors = [];
  page.on("pageerror", error => page.errors.push(error.stack || error.message));
  page.on("console", message => { if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) page.errors.push(message.text()); });
  return page;
}
