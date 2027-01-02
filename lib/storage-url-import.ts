import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { sniffRasterMimeType } from "./document-processing.ts";
import { OutboundError, outboundFetch } from "./net/outbound.ts";
import { saveHostFile } from "./uploads.ts";
import type { FolderTarget } from "./drive-tree.ts";

const MAX_REDIRECTS = 4;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const RASTER_EXTENSIONS: Record<string, string> = { "image/png":".png", "image/jpeg":".jpg", "image/webp":".webp", "image/gif":".gif" };

export type UrlImportOptions = { name?: string; limitBytes: number; allowPrivateNetwork: boolean; signal?: AbortSignal; folder?: FolderTarget };

/** Self-hosted tool servers often return URLs on the same internal network, so administrators may save those. */
function refusalMessage(error: unknown): unknown {
  if (!(error instanceof OutboundError)) return error;
  return error.reason === "private" ? new Error("Private or local network URLs can be saved only by administrator accounts.") : error.reason === "blocked" ? new Error("Link-local or reserved addresses cannot be downloaded.") : error;
}

function limitError(limit: number) { return new Error(`The file exceeds the configured ${Math.round(limit / 1024 / 1024 * 100) / 100} MB download limit.`); }

function responseFilename(response: Response, url: URL) {
  const disposition = response.headers.get("content-disposition") || "";
  const encoded = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /filename\s*=\s*["']?([^;"']+)/i.exec(disposition)?.[1];
  let name = "";
  try { name = decodeURIComponent(encoded || plain || path.posix.basename(url.pathname)); } catch { name = path.posix.basename(url.pathname); }
  return path.basename(name.replace(/\\/g, "/")).trim();
}

/** Stream an HTTP(S) file into the owner's retained private storage and return chat-ready Markdown. */
export async function importUrlToStorage(rawUrl: string, userId: string, options: UrlImportOptions) {
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)]) : AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const send = outboundFetch({ allowPrivate: options.allowPrivateNetwork, maxBytes: Infinity });
  let url = new URL(rawUrl);
  let response: Response | undefined;
  for (let redirects = 0; ; redirects += 1) {
    response = await send(url, { redirect: "manual", signal, headers: { accept: "*/*" } }).catch(error => { throw refusalMessage(error); });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get("location");
    await response.body?.cancel().catch(() => undefined);
    if (!location) throw new Error("The URL redirected without a location.");
    if (redirects >= MAX_REDIRECTS) throw new Error("The URL redirected too many times.");
    url = new URL(location, url);
  }
  if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(`The URL responded with ${response.status}.`); }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > options.limitBytes) { await response.body?.cancel().catch(() => undefined); throw limitError(options.limitBytes); }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "neural-chat-url-import-"));
  try {
    const target = path.join(workDir, "download");
    const file = await fs.open(target, "wx", 0o600);
    let size = 0; const header: Buffer[] = [];
    try {
      if (response.body) {
        const reader = response.body.getReader();
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength;
          if (size > options.limitBytes) { await reader.cancel().catch(() => undefined); throw limitError(options.limitBytes); }
          if (header.reduce((sum, chunk) => sum + chunk.length, 0) < 32) header.push(Buffer.from(value.subarray(0, 32)));
          await file.write(value);
        }
      }
    } finally { await file.close(); }
    if (!size) throw new Error("The URL returned an empty file.");
    const raster = sniffRasterMimeType(Buffer.concat(header).subarray(0, 32));
    let name = String(options.name || "").trim() || responseFilename(response, url) || "download";
    if (raster && !path.extname(name)) name += RASTER_EXTENSIONS[raster] || "";
    const stored = await saveHostFile(target, userId, name, options.folder);
    return { ...stored, sourceUrl: url.toString() };
  } finally { await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined); }
}
