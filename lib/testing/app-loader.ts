import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import "./app-modules.ts";

/**
 * Lets a test run the server's own modules and route handlers against a database of its own. Import this first, then the
 * rest with `await import(...)`. A test that prepares its own data folder imports app-modules.ts instead.
 */
process.env.NEURAL_CHAT_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "nnui-test-data-"));
process.env.NEURAL_CHAT_SECRETS_DIR = mkdtempSync(path.join(os.tmpdir(), "nnui-test-secrets-"));

/** A request as the server hands it on, with the address lib/server-gate.ts decides on. */
export function request(url: string, { method = "GET", body, cookie, address = "127.0.0.1" }: { method?: string; body?: unknown; cookie?: string; address?: string } = {}) {
  return new Request(`http://localhost${url}`, { method, headers: { "x-nnui-client-address": address, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
export const cookieOf = (response: Response) => (response.headers.get("set-cookie") || "").split(";")[0];
