import { connectionRoot } from "./connection-drivers.ts";
import type { ConnectionDriver } from "./types.ts";
import type { ResidentModel } from "./model-residency.ts";

/**
 * Basalt and Strata: local inference engines with an OpenAI-compatible API and their own model control.
 * Both list every model under GET /v1/models with `status.value` (loaded, loading, unloaded, failed) and take
 * POST /v1/load and POST /v1/unload with `{"model": NAME}`; a 409 means a request is running or queued.
 * Basalt routes several models and keeps one loaded; Strata serves one model (and its aliases).
 */
export type EngineDriver = "basalt" | "strata";

export function isEngineDriver(driver: ConnectionDriver): driver is EngineDriver {
  return driver === "basalt" || driver === "strata";
}

export function engineEndpoint(baseUrl: string, path: "models" | "status" | "load" | "unload") {
  return `${connectionRoot(baseUrl)}/v1/${path}`;
}

function record(value: unknown): Record<string, unknown> | undefined { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
function text(value: unknown) { return typeof value === "string" && value.trim() ? value : undefined; }

/** The status a /v1/models row reports; a row without one is listed only while loaded (older Strata builds). */
export function engineModelState(row: Record<string, unknown>) {
  return text(record(row.status)?.value) || "loaded";
}

/** The models the engine holds in VRAM (or is loading), aliases folded into the model they name. */
export function engineResidents(payload: unknown): ResidentModel[] {
  const rows = record(payload)?.data;
  if (!Array.isArray(rows)) throw new Error("The inference engine returned an invalid model list.");
  const residents = new Map<string, ResidentModel>();
  for (const value of rows) {
    const row = record(value);
    const id = text(row?.id);
    if (!row || !id) throw new Error("The inference engine returned an invalid model record.");
    const output = record(row.architecture)?.output_modalities;
    if (Array.isArray(output) && !output.includes("text")) continue;  // Strata's image model is not managed here
    const state = engineModelState(row);
    if (state !== "loaded" && state !== "loading") continue;
    const canonical = text(row.alias_of) || id;
    const resident = residents.get(canonical) || { id: canonical, identifiers: [canonical], instanceIds: [canonical], busy: false };
    for (const name of [id, ...(Array.isArray(row.aliases) ? row.aliases.map(text) : [])]) if (name && !resident.identifiers.includes(name)) resident.identifiers.push(name);
    if (state === "loading") resident.busy = true;
    residents.set(canonical, resident);
  }
  return [...residents.values()];
}

/** The body of a load: Basalt picks the model by name; Strata serves one model and refuses an alias's name. */
export function engineLoadBody(driver: EngineDriver, model: string) {
  return driver === "strata" ? {} : { model };
}

/**
 * Strata lists nothing while its model is unloaded (unless it was started with an idle unload); its status still
 * names the model, so discovery can offer it.
 */
export function strataStatusModel(payload: unknown): Record<string, unknown> | undefined {
  const status = record(payload);
  const id = text(status?.model);
  return id ? { id, object: "model", owned_by: "strata", status: { value: status?.loaded === true ? "loaded" : "unloaded" } } : undefined;
}
