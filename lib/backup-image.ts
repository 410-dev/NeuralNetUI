import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { accessSync, chmodSync, closeSync, constants, copyFileSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, renameSync } from "node:fs";
import { lstat, mkdir, rm, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { path7za } from "7zip-bin";
import { AuthError } from "./auth";
import { backupTable, type BackupTable, type Row } from "./backup-tables";

/** The archive inside a backup image: packing it, and unpacking one that may come from anybody. */
const MB = 1024 ** 2;
/** Text longer than this cannot be one string in JavaScript, so no image with more was ever made. */
export const MAX_DATA_BYTES = 500 * MB;
const MAX_ROWS = 2_000_000, MAX_META_BYTES = 4 * MB, ARCHIVE_TIMEOUT_MS = 2 * 3600_000, READ_TIMEOUT_MS = 5 * 60_000;

// npm tarballs and Next's standalone tracing can both lose the executable bit of the bundled
// 7-Zip binary, which surfaces as spawn EACCES on Linux. Restore it once, or run a private copy
// when the install directory is read-only.
let resolved7z: string | undefined;
function bundled7z() {
  if (resolved7z && existsSync(/* turbopackIgnore: true */ resolved7z)) return resolved7z;
  const relative = process.platform === "darwin" ? path.join("mac", process.arch, "7za") : path.join("linux", process.arch, "7za");
  const candidate = path.join(/* turbopackIgnore: true */ process.cwd(), "node_modules", "7zip-bin", relative);
  return resolved7z = ensureExecutable(existsSync(/* turbopackIgnore: true */ candidate) ? candidate : path7za);
}
function ensureExecutable(binary: string) {
  const runnable = (file: string) => { try { accessSync(file, constants.X_OK); return true; } catch { return false; } };
  if (runnable(binary)) return binary;
  try { chmodSync(binary, 0o755); if (runnable(binary)) return binary; } catch { /* read-only: use a copy */ }
  const copy = path.join(os.tmpdir(), `neuralnetui-7za-${process.arch}-${process.getuid?.() ?? "user"}`);
  if (!runnable(copy) || lstatSync(copy).size !== lstatSync(binary).size) { const staged = `${copy}.${randomUUID()}`; copyFileSync(binary, staged); chmodSync(staged, 0o755); renameSync(staged, copy); }
  return copy;
}

type Run = { cwd?: string; signal?: AbortSignal; timeoutMs?: number; input?: string; maxOutput?: number };
/** Runs a helper and returns what it wrote. It ends with the request it works for, and never stays longer than its time. */
function run(command: string, args: string[], { cwd, signal, timeoutMs = ARCHIVE_TIMEOUT_MS, input, maxOutput = 64 * MB }: Run = {}) {
  return new Promise<{ code: number | null; output: string; error: string }>((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(/* turbopackIgnore: true */ command, args, { cwd, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    // Chats go before backups.
    if (child.pid) try { os.setPriority(child.pid, 10); } catch { /* it may have ended already */ }
    const output: Buffer[] = []; let size = 0, error = "", problem: unknown;
    const stop = (reason: unknown) => { problem ??= reason; child.kill("SIGKILL"); };
    const abort = () => stop(signal?.reason);
    const timer = setTimeout(() => stop(new AuthError("백업 이미지를 처리하는 데 너무 오래 걸려 중단했습니다.", 504)), timeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    child.stdout!.on("data", (chunk: Buffer) => { size += chunk.length; if (size > maxOutput) stop(new AuthError("백업 이미지 항목 목록이 너무 큽니다.", 413)); else output.push(chunk); });
    child.stderr!.on("data", chunk => { error = (error + chunk).slice(-8000); });
    child.once("error", reason => { problem ??= reason; });
    child.once("close", code => { clearTimeout(timer); signal?.removeEventListener("abort", abort); if (problem) reject(problem); else resolve({ code, output: Buffer.concat(output).toString("utf8"), error }); });
    if (input !== undefined) { child.stdin!.on("error", () => undefined); child.stdin!.end(input); }
  });
}
async function run7z(args: string[], options?: Run) {
  const { code, output, error } = await run(bundled7z(), args, options);
  if (code !== 0) throw new Error(`7z failed with code ${code}: ${error}`);
  return output;
}

/** The text compresses well; files are mostly compressed media, which only cost time, so they are stored as they are. */
export async function packArchive(content: string, archive: string, signal?: AbortSignal) {
  await run7z(["a", "-t7z", "-mx=3", "-m0=lzma2", "-mmt=on", archive, "manifest.json", "data.json"], { cwd: content, signal });
  if (existsSync(path.join(content, "files"))) await run7z(["a", "-t7z", "-mx=0", archive, "files"], { cwd: content, signal });
}

/** Unpacks an image after looking at its list: known names only, no links, and not more than `maxBytes`. */
export async function unpackArchive(archive: string, target: string, maxBytes: number, signal?: AbortSignal) {
  const listing = await run7z(["l", "-slt", archive], { signal });
  const details = listing.slice(Math.max(0, listing.indexOf("----------")));
  if (/^(?:Symbolic Link|Hard Link) =|^Attributes = .*l[rwx-]{9}/m.test(details)) throw new AuthError("백업 이미지에 링크를 사용할 수 없습니다.", 400);
  const paths = [...details.matchAll(/^Path = (.+)$/gm)].map(match => match[1].trim());
  if (!paths.length || paths.length > 2_000_000) throw new AuthError("백업 이미지의 항목 수가 올바르지 않습니다.", 413);
  if (paths.some(entry => !/^(manifest\.json|data\.json|files(?:[\\/][a-zA-Z0-9_.-]+)?)$/.test(entry) || entry.split(/[\\/]/).includes(".."))) throw new AuthError("백업 이미지에 안전하지 않은 경로가 있습니다.", 400);
  const unpacked = [...details.matchAll(/^Size = (\d+)$/gm)].reduce((sum, match) => sum + Number(match[1]), 0);
  const disk = await statfs(target), available = Number(disk.bavail) * Number(disk.bsize);
  if (!Number.isSafeInteger(unpacked) || unpacked > maxBytes || unpacked > available * .8) throw new AuthError("백업 이미지의 압축 해제 크기가 시스템 한도를 초과합니다.", 413);
  await run7z(["x", "-y", `-o${target}`, archive], { signal });
  const check = (folder: string) => { for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) check(path.join(folder, entry.name));
    else if (!entry.isFile()) throw new AuthError("백업 이미지에 심볼릭 링크를 사용할 수 없습니다.", 400);
  } };
  check(target);
}

export type ImageMeta = { profile?: { displayName?: unknown; preferences?: unknown }; modelSettings?: unknown; config?: Record<string, unknown> };
/** An image's data after it was checked: one row at a time from disk, never the whole text in this process. */
export type CheckedImage = { meta: ImageMeta; rows: (table: BackupTable) => Generator<Row>; all: (table: BackupTable) => Row[] };

/** The memory the reading process may use: several times the text, within what this computer can spare. */
function readerMemoryMb(dataBytes: number) {
  const spare = Math.min(os.totalmem(), process.constrainedMemory?.() || Infinity) * .6 / MB;
  return Math.floor(Math.min(128 + 6 * dataBytes / MB, 3072, Math.max(512, spare)));
}

/** Parses and checks data.json in a separate process (scripts/read-backup.mjs says why). */
export async function readImageData(folder: string, version: number, tables: readonly BackupTable[], options: { personal?: { owner?: string; skipConversations: string[] }; maxMetaBytes?: number; signal?: AbortSignal } = {}): Promise<CheckedImage> {
  const dataFile = path.join(folder, "data.json"), outDir = path.join(folder, "checked");
  const size = (await lstat(dataFile).catch(() => undefined))?.size;
  if (!size) throw new AuthError("백업 이미지의 데이터를 읽을 수 없습니다.", 400);
  const tooLarge = () => new AuthError("백업 이미지의 데이터가 너무 커서 복원할 수 없습니다.", 413);
  if (size > MAX_DATA_BYTES) throw tooLarge();
  await mkdir(outDir, { mode: 0o700 });
  const job = { dataFile, outDir, version, tables: Object.fromEntries(tables.map(table => [table, backupTable(table)])), maxRows: MAX_ROWS, maxMetaBytes: options.maxMetaBytes ?? MAX_META_BYTES, personal: options.personal };
  const script = path.join(process.cwd(), "scripts", "read-backup.mjs");
  const result = await run(process.execPath, [`--max-old-space-size=${readerMemoryMb(size)}`, script], { input: JSON.stringify(job), signal: options.signal, timeoutMs: READ_TIMEOUT_MS, maxOutput: MB });
  if (result.code === 2) throw new AuthError(String((JSON.parse(result.output) as { error?: unknown }).error), 400);
  if (result.code !== 0) {
    // Out of memory ends the process with a signal or 134.
    if (result.code === null || result.code === 134) throw tooLarge();
    throw new Error(`The backup reader failed with code ${result.code}: ${result.error}`);
  }
  await rm(dataFile, { force: true });
  const rows = (table: BackupTable) => readRows(path.join(outDir, `${table}.ndjson`));
  return { meta: JSON.parse(readFileSync(path.join(outDir, "meta.json"), "utf8")) as ImageMeta, rows, all: table => [...rows(table)] };
}

/** Lines of a file without holding more than one piece of it; synchronous, because the rows go into a transaction. */
function* readRows(file: string): Generator<Row> {
  const handle = openSync(file, "r"), piece = Buffer.alloc(MB);
  try {
    let open: Buffer[] = [];
    for (let length = readSync(handle, piece); length; length = readSync(handle, piece)) {
      let start = 0;
      for (let end = piece.indexOf(10, start); end >= 0 && end < length; end = piece.indexOf(10, start)) {
        yield JSON.parse(Buffer.concat([...open, piece.subarray(start, end)]).toString("utf8")) as Row;
        open = []; start = end + 1;
      }
      if (start < length) open.push(Buffer.from(piece.subarray(start, length)));
    }
  } finally { closeSync(handle); }
}
