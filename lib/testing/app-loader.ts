import { mkdtempSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Lets a test run the server's own modules and route handlers against a database of its own. Import this first, then the
 * rest with `await import(...)`: most modules name each other without an extension and "@/...", as the build allows.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
process.env.NEURAL_CHAT_DATA_DIR = mkdtempSync(path.join(os.tmpdir(), "nnui-test-data-"));
process.env.NEURAL_CHAT_SECRETS_DIR = mkdtempSync(path.join(os.tmpdir(), "nnui-test-secrets-"));

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    const local = specifier.startsWith("@/") ? pathToFileURL(path.join(root, specifier.slice(2))).href : specifier;
    if (!/^(\.{1,2}\/|file:)/.test(local) || context.parentURL?.includes("/node_modules/")) return next(local, context);
    const base = new URL(local, context.parentURL).href;
    const found = ["", ".ts", ".tsx", "/index.ts"].map(end => base + end).find(url => statSync(new URL(url), { throwIfNoEntry: false })?.isFile());
    const resolved = next(found || local, context);
    // The build imports JSON without saying so.
    return resolved.url.endsWith(".json") ? { ...resolved, importAttributes: { type: "json" } } : resolved;
  },
});

/** A request as the server hands it on, with the address lib/server-gate.ts decides on. */
export function request(url: string, { method = "GET", body, cookie, address = "127.0.0.1" }: { method?: string; body?: unknown; cookie?: string; address?: string } = {}) {
  return new Request(`http://localhost${url}`, { method, headers: { "x-nnui-client-address": address, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
export const cookieOf = (response: Response) => (response.headers.get("set-cookie") || "").split(";")[0];
