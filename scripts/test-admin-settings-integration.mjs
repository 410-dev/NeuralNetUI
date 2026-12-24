// Global and personal settings, policies, sign-up, the sign-in limit, and moving the data to another disk, against a
// production build. The other disk is /dev/shm (a different file system on Linux), or a folder where there is none.
//
//   npm run build && node scripts/test-admin-settings-integration.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, lstatSync, renameSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const probe = http.createServer(); probe.listen(0, "127.0.0.1"); await once(probe, "listening"); const { port } = probe.address(); await new Promise(resolve => probe.close(resolve));
const root = `http://127.0.0.1:${port}`, work = await mkdtemp(path.join(os.tmpdir(), "neural-admin-")), data = path.join(work, "data"), disk = await mkdtemp(path.join(existsSync("/dev/shm") ? "/dev/shm" : os.tmpdir(), "neural-disk-"));
let server, logs = "";
const spawnServer = () => { const env = { ...process.env, NEURAL_CHAT_HOST: "127.0.0.1", PORT: String(port), NEURAL_CHAT_DATA_DIR: data }; delete env.NEURAL_CHAT_DB_PATH; server = spawn(process.execPath, ["scripts/start-server.mjs", "start"], { env, stdio: ["ignore", "pipe", "pipe"] }); for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-12000); }); };
async function start() { spawnServer(); for (let index = 0; index < 150; index++) { try { if ((await fetch(`${root}/api/auth/status`)).ok) return; } catch { /* starting */ } await delay(100); } throw new Error("The server did not start."); }
const stop = async () => { if (!server || server.exitCode !== null) return; server.kill(); await Promise.race([once(server, "exit"), delay(5000)]); };
const call = (cookie, route, method = "GET", body, headers = {}) => fetch(root + route, { method, redirect: "manual", headers: { ...(cookie ? { cookie } : {}), ...(body === undefined || body instanceof FormData ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }) });
async function json(cookie, route, method, body) { const response = await call(cookie, route, method, body), value = await response.json().catch(() => ({})); assert.ok(response.ok, `${method || "GET"} ${route}: ${response.status} ${JSON.stringify(value)}`); return value; }
const status = async (...args) => (await call(...args)).status;
const cookieOf = response => response.headers.get("set-cookie").split(";")[0];
const login = async (username, password, headers) => call("", "/api/auth/login", "POST", { username, password }, headers);

try {
  await start();
  const admin = cookieOf(await call("", "/api/auth/setup", "POST", { username: "boss", displayName: "Boss", password: "Boss-Password-2026" }));
  for (const username of ["quiet", "chooser"]) await json(admin, "/api/users", "POST", { username, displayName: username, password: "User-Password-2026", role: "user" });
  const quiet = cookieOf(await login("quiet", "User-Password-2026")), chooser = cookieOf(await login("chooser", "User-Password-2026"));

  // -- personal and global are apart
  const own = await json(admin, "/api/config");
  own.preferences.language = "ko"; own.organizationMode = true;
  await json(admin, "/api/config?scope=personal", "PUT", own);
  assert.equal((await json(admin, "/api/config")).preferences.language, "ko");
  assert.equal((await json(admin, "/api/config")).organizationMode, false, "a personal save changes no workspace value");
  assert.equal((await json(quiet, "/api/config")).preferences.language, "en", "nor anybody's default");
  const chosen = await json(chooser, "/api/config"); chosen.preferences.renderStrikethrough = false;
  await json(chooser, "/api/config?scope=personal", "PUT", chosen);
  assert.equal(await status(chooser, "/api/config?scope=global"), 403);
  assert.equal(await status(chooser, "/api/config?scope=global", "PUT", chosen), 403);
  const global = await json(admin, "/api/config?scope=global");
  assert.equal(global.preferences.language, "en", "the global view shows the workspace's value, not the administrator's");
  global.preferences.language = "ko"; global.preferences.showModelIdentifiers = false; global.preferences.renderStrikethrough = true;
  await json(admin, "/api/config?scope=global", "PUT", global);
  assert.equal((await json(quiet, "/api/config")).preferences.language, "ko", "an untouched setting follows the default");
  const after = (await json(chooser, "/api/config")).preferences;
  assert.deepEqual([after.language, after.showModelIdentifiers, after.renderStrikethrough], ["ko", false, false], "even after saving something else; the chosen one stays");
  assert.equal((await json(admin, "/api/config")).preferences.showModelIdentifiers, false);

  // -- policies
  const upload = async (cookie, name, text) => { const form = new FormData(); form.append("retained", "true"); form.append("files", new File([text], name, { type: "text/plain" })); return (await json(cookie, "/api/uploads", "POST", form)).attachments[0]; };
  const policy = async patch => { const config = await json(admin, "/api/config?scope=global"); await json(admin, "/api/config?scope=global", "PUT", { ...config, ...patch, policies: { ...config.policies, ...patch.policies } }); };
  const file = await upload(quiet, "note.txt", "hello disk");
  assert.equal(await status(quiet, `${file.url}?download=1`), 200);
  await policy({ organizationMode: true });
  assert.deepEqual((({ allowChatExport, allowStorageExport, allowStorageDownload }) => [allowChatExport, allowStorageExport, allowStorageDownload])((await json(quiet, "/api/config")).userPolicies), [false, false, false]);
  assert.equal(await status(quiet, `${file.url}?download=1`), 403);
  assert.equal(await status(quiet, file.url), 200, "looking at it in the app still works");
  assert.equal(await status(quiet, "/api/conversations?download=archive"), 403);
  assert.equal(await status(quiet, "/api/backup?scope=personal", "GET", undefined, { "X-Backup-Credentials": encodeURIComponent(JSON.stringify({ username: "quiet", password: "User-Password-2026" })) }), 403);
  assert.notEqual(await status(admin, "/api/conversations?download=archive"), 403, "administrators are not limited");
  await policy({ organizationMode: false });
  assert.equal(await status(quiet, "/api/trash"), 403);
  await policy({ policies: { showTrash: true } });
  const second = await upload(quiet, "gone.txt", "bye");
  await json(quiet, "/api/storage", "DELETE", { ids: [second.id] });
  assert.equal((await json(quiet, "/api/trash?kind=files")).items[0].name, "gone.txt");
  assert.equal(await status(chooser, "/api/trash", "POST", { kind: "files", id: second.id }), 409, "someone else's");
  await json(quiet, "/api/trash", "POST", { kind: "files", id: second.id });
  assert.equal((await json(quiet, "/api/storage")).total, 2);

  // -- sign-up
  const join = (username, address) => call("", "/api/auth/signup", "POST", { username, displayName: username, password: "Join-Password-2026" }, { "cf-connecting-ip": address });
  assert.equal((await join("early", "10.0.0.1")).status, 403, "closed by default");
  await policy({ policies: { signup: "request" } });
  assert.equal((await json("", "/api/auth/status")).signup, "request");
  assert.equal((await join("waiting", "10.0.0.1")).status, 202);
  assert.equal((await join("waiting", "10.0.0.1")).status, 409);
  assert.match((await (await login("waiting", "Join-Password-2026")).json()).error, /확인하는 중/);
  assert.equal(await status(quiet, "/api/users/signups"), 403);
  const [request] = (await json(admin, "/api/users/signups")).requests;
  await json(admin, "/api/users/signups", "POST", { id: request.id, accept: true });
  assert.equal((await login("waiting", "Join-Password-2026")).status, 200);
  await policy({ policies: { signup: "open" } });
  const open = await join("instant", "10.0.0.2"); assert.equal(open.status, 201);
  assert.equal((await json(cookieOf(open), "/api/config")).account.role, "user");

  // -- five wrong passwords
  const from = { "cf-connecting-ip": "10.9.9.9" };
  for (let index = 0; index < 5; index++) assert.equal((await login("quiet", "nope", from)).status, 401);
  assert.equal((await login("quiet", "User-Password-2026", from)).status, 429, "locked, even with the right one");
  assert.equal((await login("quiet", "User-Password-2026")).status, 200, "not from elsewhere");

  // -- disks
  assert.equal(await status(quiet, "/api/system/storage"), 403);
  let overview = await json(admin, "/api/system/storage");
  assert.ok(overview.disks[0].total > 0 && overview.disks[0].segments.files >= 13 && overview.disks[0].holds.length === 3, JSON.stringify(overview.disks));
  assert.equal(overview.reservation.accounts, 5);
  const act = body => json(admin, "/api/system/storage", "POST", body);
  assert.equal(await status(admin, "/api/system/storage", "POST", { action: "add", path: "/nowhere/at/all" }), 400);
  await act({ action: "add", path: disk });
  await act({ action: "move", part: "database", path: disk });
  await act({ action: "move", part: "uploads", path: disk });
  for (let index = 0; index < 50 && !(overview = await json(admin, "/api/system/storage")).locations.pending.uploads; index++) await delay(100);
  assert.deepEqual(overview.locations.pending, { database: disk, uploads: disk });
  const late = await upload(quiet, "late.txt", "after the copy began");
  const exited = once(server, "exit");
  await act({ action: "restart" });
  assert.notEqual((await exited)[0], 0, "not a clean exit, so that a service manager starts it again");
  await start();
  overview = await json(admin, "/api/system/storage");
  assert.equal(overview.locations.database, path.join(disk, "neural-chat.sqlite3"));
  assert.ok(lstatSync(path.join(data, "uploads")).isSymbolicLink());
  for (const [item, text] of [[file, "hello disk"], [late, "after the copy began"]]) assert.equal(await (await call(quiet, item.url)).text(), text);
  if (disk.startsWith("/dev/shm")) assert.deepEqual(overview.disks.find(item => item.path.startsWith(disk)).holds, ["database", "uploads"]);
  assert.equal(await status(admin, "/api/system/storage", "POST", { action: "remove", path: disk }), 409, "a disk in use stays");
  assert.equal(overview.locations.leftovers.length, 2);
  for (const item of overview.locations.leftovers) await act({ action: "delete-leftover", path: item.path });
  assert.equal(await status(admin, "/api/system/storage", "POST", { action: "delete-leftover", path: path.join(disk, "neural-chat.sqlite3") }), 404, "only noted copies can be deleted");

  // -- without the disk there is no start on an empty database
  await stop(); renameSync(disk, `${disk}.off`); logs = "";
  spawnServer(); await delay(4000);
  const answer = await fetch(`${root}/api/auth/status`).then(response => response.status, () => 0);
  assert.notEqual(answer, 200); assert.match(logs, /is not there/); assert.ok(!existsSync(path.join(disk, "neural-chat.sqlite3")));
  await stop(); renameSync(`${disk}.off`, disk);
  await start();
  assert.equal((await json(quiet, "/api/storage")).total, 3, "with the disk back, everything is there");
  console.log("Admin settings integration passed: scopes, policies, trash, sign-up, sign-in limit, disks, moving, missing disk.");
} catch (error) { console.error(logs.slice(-3000)); throw error; }
finally { await stop(); await rm(work, { recursive: true, force: true }); await rm(disk, { recursive: true, force: true }); }
