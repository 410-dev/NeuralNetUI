// Runs the integration scripts (scripts/test-<name>-integration.mjs) against the build that is there, one after the
// other, with one line for each. Nothing of a script outlives it: it has a time limit, its processes form a group that
// is ended as a whole, and its temporary files lie in a folder that is removed.
//
//   npm run test:integration                          all of them
//   npm run test:integration -- --only mcp,schedules  some of them, by name
//   npm run test:integration -- --jobs 2              two at a time
//   npm run test:integration -- --timeout 600         seconds for each script (default 300)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const folder = path.dirname(fileURLToPath(import.meta.url)), repository = path.dirname(folder);
const names = readdirSync(folder).map(file => file.match(/^test-(.+)-integration\.mjs$/)?.[1]).filter(Boolean).sort();
const refuse = why => { console.error(why); process.exit(2); };
const number = (text, name) => { const value = Number(text); return Number.isInteger(value) && value > 0 ? value : refuse(`--${name} takes a whole number above zero.`); };

let options;
try { options = parseArgs({ options: { only: { type: "string", multiple: true }, jobs: { type: "string", default: "1" }, timeout: { type: "string", default: "300" }, list: { type: "boolean" } } }).values; }
catch (error) { refuse(error.message); }
const only = options.only?.flatMap(value => value.split(",")).map(value => value.trim()).filter(Boolean);
const unknown = only?.filter(name => !names.includes(name));
if (unknown?.length) refuse(`There is no ${unknown.join(", ")}. There are: ${names.join(", ")}`);
if (options.list) { console.log(names.join("\n")); process.exit(0); }
if (!existsSync(path.join(repository, ".next", "standalone", "server.js"))) refuse("There is no build. Run npm run build first.");
const jobs = number(options.jobs, "jobs"), limit = number(options.timeout, "timeout") * 1000;

const running = new Map();
const end = (child, signal) => { try { process.kill(-child.pid, signal); } catch { /* gone already */ } };
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  for (const [child, temporary] of running) { end(child, "SIGKILL"); rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  process.exit(1);
});

function run(name) {
  const temporary = mkdtempSync(path.join(os.tmpdir(), `nnui-${name}-`)), began = Date.now();
  // Node 22 reads the TypeScript modules some scripts import only with this flag; later ones know it too.
  const child = spawn(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", path.join(folder, `test-${name}-integration.mjs`)], {
    cwd: repository, detached: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TMPDIR: temporary },
  });
  running.set(child, temporary);
  let output = "", late = false;
  for (const stream of [child.stdout, child.stderr]) stream.on("data", chunk => { output = (output + chunk).slice(-60_000); });
  // First a request, so that the script still shows its server's log; then the end.
  const timer = setTimeout(() => { late = true; end(child, "SIGTERM"); setTimeout(() => end(child, "SIGKILL"), 5000).unref(); }, limit);
  return new Promise(resolve => {
    // "exit" and not "close": a process left behind would hold the pipes open, and is ended only here.
    child.once("exit", code => {
      clearTimeout(timer); end(child, "SIGKILL"); running.delete(child);
      setTimeout(() => {
        rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
        const passed = code === 0 && !late, seconds = ((Date.now() - began) / 1000).toFixed(1).padStart(6);
        const skips = output.split("\n").filter(line => line.startsWith("SKIP ")).map(line => `  (skipped ${line.slice(5)})`).join("");
        console.log(`${passed ? "ok    " : "FAILED"} ${seconds} s  ${name}${skips}${late ? `  (stopped after ${limit / 1000} s)` : ""}`);
        if (!passed) console.log(`${output.trimEnd().replace(/^/gm, "       | ")}\n`);
        resolve({ name, passed });
      }, 50);
    });
  });
}

const waiting = [...(only || names)], results = [], began = Date.now();
await Promise.all(Array.from({ length: jobs }, async () => { while (waiting.length) results.push(await run(waiting.shift())); }));
const failed = results.filter(result => !result.passed).map(result => result.name);
console.log(`${results.length - failed.length} of ${results.length} passed in ${Math.round((Date.now() - began) / 1000)} s${failed.length ? `. Failed: ${failed.join(", ")}` : "."}`);
process.exit(failed.length ? 1 : 0);
