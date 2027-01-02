import { createWriteStream, promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { dataDir } from "./database.ts";

/** Where downloads are put together before they go into somebody's storage. Each has a folder of its own, removed when it ends. */
const workRoot = path.join(dataDir, "tmp");

export async function newWorkFolder(prefix: string) {
  const folder = path.join(workRoot, `${prefix}-${randomUUID()}`);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  return folder;
}

/** At the start of the server: a download that was running when the last one ended left its folder, and no one goes on with it. */
export async function clearWorkFolders() {
  for (const name of await fs.readdir(workRoot).catch(() => [] as string[])) {
    await fs.rm(path.join(workRoot, name), { recursive: true, force: true }).catch(error => console.warn(`Unable to remove the leftover ${name} in the work folder`, error));
  }
}

/**
 * Writes a download to a file and returns its size. It stops at the limit, when the signal aborts and when the disk does
 * not take any more; the file is not complete then.
 */
export async function saveStream(source: Readable | ReadableStream<Uint8Array>, file: string, options: { limit: number; tooLarge: () => Error; signal?: AbortSignal; onProgress?: (bytes: number) => void }): Promise<number> {
  let received = 0, reported = 0;
  await pipeline(source instanceof Readable ? source : Readable.fromWeb(source as WebReadableStream<Uint8Array>), async function* (chunks: AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {
      received += chunk.length;
      if (received > options.limit) throw options.tooLarge();
      const now = Date.now(); if (now - reported >= 1000) { reported = now; options.onProgress?.(received); }
      yield chunk;
    }
  }, createWriteStream(file, { mode: 0o600 }), { signal: options.signal });
  return received;
}
