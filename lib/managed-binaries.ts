import { spawn } from "node:child_process";
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { dataDir } from "./database.ts";

/**
 * Executables an administrator places in the harness (Obscura, yt-dlp). They live under data/tools so they survive a
 * container rebuild, and every file is checked against this server's operating system and CPU before it is kept.
 */
export const toolsDir = path.join(dataDir, "tools");

export type ExecutableOs = "linux" | "darwin";
export type ExecutableArch = "x64" | "arm64" | "ia32" | "arm" | "unknown";
export type ExecutableTarget = { os: ExecutableOs; archs: ExecutableArch[] };

const ELF_MACHINES: Record<number, ExecutableArch> = { 0x3e: "x64", 0xb7: "arm64", 0x03: "ia32", 0x28: "arm" };
const MACHO_CPUS: Record<number, ExecutableArch> = { 0x01000007: "x64", 0x0100000c: "arm64", 0x07: "ia32", 0x0c: "arm" };

/** Reads the executable header (ELF, or Mach-O including universal binaries). Undefined when it is not one. */
export function executableTarget(header: Buffer): ExecutableTarget | undefined {
  if (header.length >= 20 && header.readUInt32BE(0) === 0x7f454c46) {
    const little = header[5] !== 2;
    const machine = little ? header.readUInt16LE(18) : header.readUInt16BE(18);
    return { os: "linux", archs: [ELF_MACHINES[machine] || "unknown"] };
  }
  if (header.length >= 8) {
    const magicLE = header.readUInt32LE(0);
    if (magicLE === 0xfeedfacf || magicLE === 0xfeedface) return { os: "darwin", archs: [MACHO_CPUS[header.readInt32LE(4)] || "unknown"] };
    if (header.readUInt32BE(0) === 0xcafebabe) {
      const count = header.readUInt32BE(4);
      // Java class files share this magic; a universal binary lists only a handful of architectures.
      if (count > 0 && count < 16 && header.length >= 8 + count * 20) {
        const archs = Array.from({ length: count }, (_, index) => MACHO_CPUS[header.readInt32BE(8 + index * 20)] || "unknown");
        return { os: "darwin", archs };
      }
    }
  }
  return undefined;
}

export function hostTarget(): { os: string; arch: string } { return { os: process.platform, arch: process.arch }; }

export function targetMatchesHost(target: ExecutableTarget | undefined, host = hostTarget()) {
  return Boolean(target && target.os === host.os && target.archs.includes(host.arch as ExecutableArch));
}

export function describeTarget(target: ExecutableTarget | undefined) {
  if (!target) return "not an executable";
  return `${target.os}/${target.archs.join("+")}`;
}

export async function readExecutableTarget(file: string) {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return executableTarget(header.subarray(0, bytesRead));
  } finally { await handle.close(); }
}

/**
 * Streams an uploaded executable to a temporary file next to its destination, checks its header against this server
 * and only then moves it into place, so a wrong file never replaces a working one.
 */
export async function installUploadedExecutable(body: WebReadableStream<Uint8Array> | ReadableStream<Uint8Array>, destination: string, maxBytes: number) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.upload`;
  let received = 0;
  try {
    const source = Readable.fromWeb(body as WebReadableStream<Uint8Array>);
    source.on("data", (chunk: Buffer) => { received += chunk.length; if (received > maxBytes) source.destroy(new Error(`The file is larger than ${Math.round(maxBytes / 1024 / 1024)} MB.`)); });
    await pipeline(source, createWriteStream(temporary, { mode: 0o700, flags: "wx" }));
    if (!received) throw new Error("The uploaded file is empty.");
    const target = await readExecutableTarget(temporary);
    const host = hostTarget();
    if (!target) throw new Error("The uploaded file is not an executable (ELF, Mach-O or PE).");
    if (!targetMatchesHost(target, host)) throw new Error(`The executable is built for ${describeTarget(target)}, but this server is ${host.os}/${host.arch}.`);
    await fs.chmod(temporary, 0o755);
    await fs.rename(temporary, destination);
    return { size: received, target };
  } catch (error) {
    await fs.unlink(temporary).catch(() => undefined);
    throw error;
  }
}

/** What a program may know of this server's environment. The rest holds the keys of model providers, among other things. */
const PASSED_ON = /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|TMP|TEMP|TZ|LANG|LANGUAGE|LC_\w+|XDG_\w+|FONTCONFIG_\w+|(HTTP|HTTPS|ALL|NO|FTP)_PROXY|SSL_CERT_(FILE|DIR)|CURL_CA_BUNDLE|REQUESTS_CA_BUNDLE|NODE_EXTRA_CA_CERTS|LD_LIBRARY_PATH|DYLD_\w+|PYTHON(PATH|HOME|UTF8|IOENCODING)|VIRTUAL_ENV|OBSCURA_\w+|NEURAL_CHAT_PYTHON)$/i;
export const toolEnvironment = (extra: Record<string, string> = {}, from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  ({ ...Object.fromEntries(Object.entries(from).filter(([name]) => PASSED_ON.test(name))), ...extra }) as NodeJS.ProcessEnv;

/**
 * Starts a program, never through a shell, in a process group of its own. Single-file builds (yt-dlp) start a worker and
 * that one starts others, so stopping means stopping the group: the worker would go on alone. `done` gives the exit code;
 * it rejects with the reason as soon as the program was stopped.
 */
export function startTool(file: string, args: string[], options: { cwd?: string; env?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {}) {
  const child = spawn(file, args, { cwd: options.cwd, env: toolEnvironment(options.env), stdio: ["pipe", "pipe", "pipe"], detached: true });
  let failure: Error | undefined;
  const stop = (reason: Error) => {
    if (failure) return;
    failure = reason;
    try { process.kill(-child.pid!, "SIGKILL"); } catch { child.kill("SIGKILL"); }
  };
  const abort = () => stop(options.signal?.reason instanceof Error ? options.signal.reason : new Error("Stopped."));
  const timer = options.timeoutMs ? setTimeout(() => stop(new Error(`${path.basename(file)} did not finish within ${Math.round(options.timeoutMs! / 1000)} seconds.`)), options.timeoutMs) : undefined;
  const done = new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    // "close" waits for everything that holds the output; after a stop there is nothing left to wait for.
    child.on("exit", () => { if (failure) { child.stdout.destroy(); child.stderr.destroy(); reject(failure); } });
    child.on("close", code => failure ? reject(failure) : resolve(code));
  }).finally(() => { clearTimeout(timer); options.signal?.removeEventListener("abort", abort); });
  done.catch(() => undefined);
  // A program that ends without reading its input is not an error of ours.
  child.stdin.on("error", () => undefined);
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  return { child, stop, done };
}

export type RunResult = { code: number | null; stdout: string; stderr: string };

/** Runs an executable with a time limit and bounded output. `input` is written to it, else its input is empty. */
export async function runExecutable(file: string, args: string[], options: { timeoutMs?: number; signal?: AbortSignal; maxOutput?: number; input?: string } = {}): Promise<RunResult> {
  const maxOutput = options.maxOutput ?? 1024 * 1024;
  const { child, done } = startTool(file, args, { timeoutMs: options.timeoutMs ?? 30_000, signal: options.signal });
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", (text: string) => { if (stdout.length < maxOutput) stdout += text; });
  child.stderr.setEncoding("utf8").on("data", (text: string) => { if (stderr.length < maxOutput) stderr += text; });
  child.stdin.end(options.input ?? "");
  const code = await done;
  return { code, stdout, stderr };
}

export async function fileExists(file: string) {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}
