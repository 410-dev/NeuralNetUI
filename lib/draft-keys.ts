import { DRIVER_DEFAULT_URLS, envApiKey } from "./connection-drivers.ts";
import type { ConnectionConfig, ConnectionDriver } from "./types.ts";

const originOf = (url: string) => { try { return new URL(url.trim()).origin; } catch { return ""; } };

/**
 * Which key goes along when an administrator's unsaved connection is checked. A key typed into the draft goes to the
 * addresses typed next to it. A stored one, which the page never sees, goes only to the servers it was saved for (and
 * one from the environment also to the driver's own service): while an address is being typed it may already name
 * somebody else's server.
 */
export function draftKeys(draft: { driver: ConnectionDriver; apiKey?: string; clearApiKey?: boolean }, saved?: Pick<ConnectionConfig, "driver" | "baseUrl" | "backupUrls" | "apiKey" | "clearApiKey">) {
  const origins = new Set((saved ? [saved.baseUrl, ...(saved.backupUrls || [])] : []).map(originOf).filter(Boolean));
  const environment = (): string => envApiKey(draft.driver);
  /** The key for this address; `withheld` when there is one that is not sent there. */
  return (url: string): { key: string; withheld: boolean } => {
    if (draft.clearApiKey) return { key: "", withheld: false };
    if (draft.apiKey) return { key: draft.apiKey, withheld: false };
    const origin = originOf(url), known = origins.has(origin);
    const stored = saved?.clearApiKey ? "" : saved?.apiKey || "";
    if (known && stored) return { key: stored, withheld: false };
    if (origin && (known && saved?.driver === draft.driver || origin === originOf(DRIVER_DEFAULT_URLS[draft.driver]))) return { key: environment(), withheld: false };
    return { key: "", withheld: Boolean(stored || environment()) };
  };
}
