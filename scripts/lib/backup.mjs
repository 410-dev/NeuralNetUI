// Backup images for the integration scripts: made, restored, and opened to change what is inside.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { path7za } from "7zip-bin";
import { decryptBackup, encryptBackup } from "../../lib/backup-crypto.ts";
import { PASSWORD, tempFolder } from "./app.mjs";

const credentials = (username, password = PASSWORD) => ({ "X-Backup-Credentials": encodeURIComponent(JSON.stringify({ username, password })) });

/** An image as bytes. `owner` is the username whose password encrypts it; `user` the id for the scope "user". */
export async function backup(app, { scope = "personal", owner = app.username, user, cookie } = {}) {
  const response = await app.request(`/api/backup?${new URLSearchParams({ scope, ...(user ? { userId: user } : {}) })}`, "GET", undefined, { cookie, headers: credentials(owner) });
  const bytes = new Uint8Array(await response.arrayBuffer()), text = Buffer.from(bytes);
  assert.equal(response.status, 200, text.toString("utf8").slice(0, 500));
  assert.equal(text.subarray(0, 8).toString(), "NNUIENC1");
  return bytes;
}
/** Restores an image; anything but the status `expected` fails. Returns the answer. */
export async function restore(app, bytes, { scope = "personal", mode = "merge", owner = app.username, password, user, cookie, upload, expected = 200 } = {}) {
  const headers = { "Content-Type": "application/octet-stream", "X-Backup-Scope": scope, "X-Restore-Mode": mode, ...credentials(owner, password), ...(user ? { "X-Target-User-Id": user } : {}), ...(upload ? { "X-Restore-Upload": upload } : {}) };
  const response = await app.request("/api/backup", "POST", bytes, { cookie, headers }), text = await response.text();
  assert.equal(response.status, expected, `restore ${scope}/${mode}: ${text}`);
  return JSON.parse(text);
}

const folder = tempFolder("images"); let count = 0;
function pack(...args) { const run = spawnSync(path7za, args.slice(1), { cwd: args[0] }); assert.equal(run.status, 0, String(run.error || run.stdout)); }
/** The image with changed contents: `change` gets its data and its manifest. */
export async function editImage(bytes, owner, change) {
  // A fresh `npm ci` leaves the package's program without the right to run.
  try { accessSync(path7za, constants.X_OK); } catch { chmodSync(path7za, 0o755); }
  const work = path.join(folder, String(++count)), file = name => path.join(work, name), secret = { username: owner, password: PASSWORD }, inside = name => path.join(work, "x", name);
  mkdirSync(file("x"), { recursive: true }); writeFileSync(file("in.nnbak"), bytes);
  await decryptBackup(file("in.nnbak"), file("in.7z"), secret);
  pack(work, "x", "-y", `-o${file("x")}`, file("in.7z"));
  const [data, manifest] = ["data.json", "manifest.json"].map(name => JSON.parse(readFileSync(inside(name), "utf8")));
  change(data, manifest);
  writeFileSync(inside("data.json"), JSON.stringify(data)); writeFileSync(inside("manifest.json"), JSON.stringify(manifest));
  pack(file("x"), "a", "-t7z", "-mx=1", file("out.7z"), ".");
  await encryptBackup(file("out.7z"), file("out.nnbak"), secret);
  return new Uint8Array(readFileSync(file("out.nnbak")));
}
