import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import "../testing/app-modules.ts";

const folder = await mkdtemp(path.join(os.tmpdir(), "neural-push-"));
process.env.NEURAL_CHAT_DATA_DIR = path.join(folder, "data"); process.env.NEURAL_CHAT_SECRETS_DIR = path.join(folder, "secrets");
delete process.env.NEURAL_CHAT_FIREBASE_CREDENTIALS;
const { db } = await import("../database.ts");
const push = await import("./push.ts");
const routes = await import("./fcm.ts");
// The production build holds a second copy of the module, used by the clocks.
const clocks = await import("./fcm.ts?clocks" as "./fcm.ts");
const stamp = new Date().toISOString();
for (const id of ["a", "b"]) db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, created_at, updated_at) VALUES (?, ?, 'x', ?, 'user', ?, ?)").run(id, id, id, stamp, stamp);

test("a replaced or removed Firebase key counts at once in every copy of the module", () => {
  const key = (email: string) => JSON.stringify({ type: "service_account", project_id: "p", client_email: email, private_key: "-----BEGIN PRIVATE KEY-----" });
  const uploaded = path.join(folder, "data", "secrets", "firebase-admin.json"), host = path.join(folder, "secrets", "firebase-admin.json");
  const emails = () => [routes, clocks].map(copy => copy.firebaseStatus().clientEmail);
  const put = (file: string, email: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, key(email)); renameSync(`${file}.tmp`, file); };
  assert.deepEqual(emails(), [undefined, undefined]);
  put(uploaded, "first@p"); assert.deepEqual(emails(), ["first@p", "first@p"]);
  put(uploaded, "next@p"); assert.deepEqual(emails(), ["next@p", "next@p"]);
  put(host, "host@p"); assert.deepEqual(emails(), ["next@p", "next@p"], "an uploaded key goes first");
  rmSync(uploaded); assert.deepEqual(emails(), ["host@p", "host@p"]);
  rmSync(host); assert.deepEqual(emails(), [undefined, undefined]);
});

test("the devices of an account are listed without their secrets and removed one by one or all at once", () => {
  const keys = { p256dh: "k", auth: "a" }, mine = "https://push.example.com/send/mine";
  push.savePushSubscription("a", { endpoint: mine, keys }, "Browser on a laptop");
  push.savePushSubscription("a", { endpoint: "https://push.example.com/send/lost", keys }, "Lost phone");
  push.saveNativePushToken("a", { token: "native-token", platform: "android" }, "App");
  push.savePushSubscription("b", { endpoint: "https://push.example.com/send/other", keys });
  const devices = push.listPushDevices("a", mine);
  assert.deepEqual([devices.length, devices[0].current, devices[0].userAgent, devices.filter(device => device.current).length], [3, true, "Browser on a laptop", 1]);
  assert.ok(!/send\/|native-token/.test(JSON.stringify(devices)));
  const lost = devices.find(device => device.userAgent === "Lost phone")!;
  assert.equal(push.removePushDevices("b", { id: lost.id }), 0, "only the account's own");
  assert.equal(push.removePushDevices("a", { id: lost.id }), 1);
  assert.equal(push.removePushDevices("a", "all"), 2);
  assert.deepEqual([push.pushDeviceCount("a"), push.pushDeviceCount("b")], [0, 1]);
});

test("an ordinary account cannot change the contact address everybody's notifications are signed with", () => {
  const subject = () => (db.prepare("SELECT value FROM app_secrets WHERE name = 'vapid_subject'").get() as { value: string } | undefined)?.value;
  for (const origin of ["https://localhost", "https://127.0.0.1", "http://chat.example.com", "https://box.local", "https://nas"]) { push.rememberPushSubject(origin, false); assert.equal(subject(), undefined, origin); }
  push.rememberPushSubject("https://chat.example.com", false); assert.equal(subject(), "https://chat.example.com");
  push.rememberPushSubject("https://attacker.example.com", false); assert.equal(subject(), "https://chat.example.com");
  push.rememberPushSubject("https://new.example.com", true); assert.equal(subject(), "https://new.example.com");
  db.prepare("UPDATE app_secrets SET value = 'https://localhost' WHERE name = 'vapid_subject'").run();
  push.rememberPushSubject("https://chat.example.com", false); assert.equal(subject(), "https://chat.example.com", "a value that cannot work is replaced");
});
