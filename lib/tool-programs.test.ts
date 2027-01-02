import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import "./testing/app-loader.ts";

process.env.FAKE_API_KEY = "secret-key";
const { dataDir, db } = await import("./database.ts");
const { runExecutable, startTool, toolEnvironment } = await import("./managed-binaries.ts");
const { clearWorkFolders, newWorkFolder, saveStream } = await import("./work-files.ts");
const obscura = await import("./obscura.ts");
const youtube = await import("./youtube.ts");

const alive = (pid: number) => { try { process.kill(pid, 0); return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8")); } catch { return false; } };
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const program = (file: string, source: string) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, `#!${process.execPath}\n${source}`, { mode: 0o755 }); };

test("stopping a program stops the workers it started, at once", async () => {
  const controller = new AbortController(), started = Date.now();
  const tool = startTool("/bin/sh", ["-c", "sleep 30 & echo $!; wait"], { signal: controller.signal });
  const worker = Number(await new Promise<string>(resolve => tool.child.stdout.once("data", data => resolve(String(data)))));
  assert.ok(alive(worker));
  controller.abort(new Error("The person stopped it."));
  await assert.rejects(tool.done, /The person stopped it/);
  await pause(100);
  assert.ok(!alive(worker)); assert.ok(Date.now() - started < 5_000);
  await assert.rejects(runExecutable("/bin/sh", ["-c", "sleep 30"], { timeoutMs: 100 }), /did not finish within/);
  await assert.rejects(runExecutable("/no/such/program", []), { code: "ENOENT" });
  assert.deepEqual(await runExecutable("/bin/sh", ["-c", "cat; exit 3"], { input: "한글" }), { code: 3, stdout: "한글", stderr: "" });
});

test("programs see what they need of the environment, and no keys", async () => {
  const { stdout } = await runExecutable("/usr/bin/env", []);
  assert.ok(stdout.includes("PATH=") && !stdout.includes("secret-key"));
  const passed = toolEnvironment({ RUST_LOG: "error" }, { HOME: "/h", https_proxy: "p", SSL_CERT_FILE: "c", LC_ALL: "ko", NEURAL_CHAT_PYTHON: "py", OPENAI_API_KEY: "k", NEURAL_CHAT_DB_PATH: "d" } as never);
  assert.deepEqual(Object.keys(passed).sort(), ["HOME", "LC_ALL", "NEURAL_CHAT_PYTHON", "RUST_LOG", "SSL_CERT_FILE", "https_proxy"]);
});

test("a download ends at its limit and when the disk is full; leftovers go at the next start", async () => {
  const folder = await newWorkFolder("test"), file = path.join(folder, "a");
  const source = () => Readable.from([Buffer.alloc(40_000), Buffer.alloc(60_000)]);
  assert.equal(await saveStream(source(), file, { limit: 100_000, tooLarge: () => new Error("too large") }), 100_000);
  assert.equal(readFileSync(file).length, 100_000);
  await assert.rejects(saveStream(source(), file, { limit: 99_999, tooLarge: () => new Error("too large") }), /too large/);
  if (existsSync("/dev/full")) await assert.rejects(saveStream(source(), "/dev/full", { limit: 1e9, tooLarge: () => new Error("too large") }), { code: "ENOSPC" });
  await clearWorkFolders();
  assert.ok(!existsSync(folder));
});

test("two requests for one chat share one browser, and the tool list is kept for each kind of browser", async () => {
  const log = path.join(dataDir, "browsers.log"); writeFileSync(log, "");
  program(obscura.obscuraBinaryPath("obscura"), `
    require("node:fs").appendFileSync(${JSON.stringify(log)}, process.pid + "\\n");
    require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
      const { id, method } = JSON.parse(line); if (id === undefined) return;
      const result = method === "initialize" ? { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } } : method === "tools/list" ? { tools: [{ name: "browser_navigate", inputSchema: { type: "object" } }] } : { content: [] };
      console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
    }).on("close", () => process.exit());`);
  const started = () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map(Number);
  const [one, two] = await Promise.all([obscura.obscuraTools("u", "c"), obscura.obscuraTools("u", "c")]);
  assert.deepEqual([one[0].name, two[0].name, started().length], ["browser_navigate", "browser_navigate", 1]);
  obscura.configureObscura({ stealth: false }); await obscura.obscuraTools("u", "d");
  obscura.configureObscura({ stealth: true }); await obscura.obscuraTools("u", "e");
  assert.equal(started().length, 2, "the first list was not forgotten");
  await obscura.closeAllObscuraSessions(); await pause(300);
  assert.deepEqual(started().filter(alive), []);
});

test("a video download reports its progress and finds its file", async () => {
  const stamp = new Date().toISOString();
  db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, created_at, updated_at) VALUES ('u', 'u', 'u', 'x', 'user', ?, ?)").run(stamp, stamp);
  program(youtube.ytDlpPath, `
    const args = process.argv.slice(2);
    if (args.includes("--dump-single-json")) { console.log(JSON.stringify({ title: "Cats" })); process.exit(); }
    if (!args.includes("--progress") || !args.includes("--no-quiet")) process.exit(2);
    const out = args[args.indexOf("-o") + 1].replace(/[^/]*$/, "A cat [dQw4w9WgXcQ].mp4");
    console.log("[download] Destination: " + out);
    process.stdout.write("[download]  42.0% of ~ 10.00MiB at 1MiB/s\\n[down"); console.log("load] 100% of 10.00MiB");
    require("node:fs").writeFileSync(out, "video"); process.stdout.write(out);`);
  const messages: string[] = [];
  const saved = await youtube.downloadYoutubeVideo({ userId: "u", url: "https://youtu.be/dQw4w9WgXcQ", settings: { maxChars: 1000, preferredLanguages: ["en"], maxDownloadMb: 10 }, signal: new AbortController().signal, onProgress: message => messages.push(message) });
  assert.equal(saved.saved.size, 5); assert.match(saved.text, /A cat \[dQw4w9WgXcQ\]\.mp4/);
  assert.ok(messages.some(message => message === "Downloading 42.0% of 10.0 MB"), messages.join());
});
