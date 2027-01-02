import type { ConnectionConfig, ConnectionDriver, ModelConfig } from "./types";
import { applyPreferredOrder } from "./ordered-list.ts";
import { inheritReasoning } from "./reasoning-capabilities.ts";

/** Every kind of model server. Anything that accepts one from outside checks it against this list. */
export const CONNECTION_DRIVERS = ["openai", "lmstudio", "google", "anthropic", "lmf", "basalt", "strata"] as const satisfies readonly ConnectionDriver[];
export const isConnectionDriver = (value: unknown): value is ConnectionDriver => (CONNECTION_DRIVERS as readonly unknown[]).includes(value);

export function connectionRoot(baseUrl: string) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/(?:v1|api\/v[01])\/?$/, "") || "/";
  url.search = ""; url.hash = "";
  return url.toString().replace(/\/$/, "");
}

/** Hosted provider APIs: no model loading, residency or progress, and a key is always required. */
export function isCloudDriver(driver: ConnectionDriver) {
  return driver === "google" || driver === "anthropic";
}

/** Servers whose models NeuralNetUI may load, unload and keep resident. Hosted providers and LMFuseFramework route on their own. */
export function hasModelResidency(driver: ConnectionDriver) {
  return driver === "openai" || driver === "lmstudio" || driver === "basalt" || driver === "strata";
}

/** Servers with their own load and unload API, so every request may ask them to load its model first. */
export function hasNativeModelControl(driver: ConnectionDriver) {
  return driver === "lmstudio" || driver === "basalt" || driver === "strata";
}

/** Default API addresses for each driver, used when a connection is created or its driver changes. */
export const DRIVER_DEFAULT_URLS: Record<ConnectionDriver, string> = {
  openai: "http://localhost:8888/v1",
  lmstudio: "http://localhost:1234",
  google: "https://generativelanguage.googleapis.com/v1beta/openai",
  anthropic: "https://api.anthropic.com/v1",
  lmf: "http://localhost:8700/v1",
  basalt: "http://localhost:8080/v1",
  strata: "http://localhost:8095/v1",
};

/** The environment variable a connection without its own key falls back to (server side only). */
export function envApiKey(driver: ConnectionDriver): string {
  if (typeof process === "undefined") return "";
  if (driver === "openai") return process.env.OPENAI_API_KEY || "";
  if (driver === "google") return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  if (driver === "anthropic") return process.env.ANTHROPIC_API_KEY || "";
  if (driver === "lmf") return process.env.LMF_API_KEY || "";
  if (driver === "basalt") return process.env.BASALT_API_KEY || "";
  if (driver === "strata") return process.env.STRATA_API_KEY || "";
  return "";
}

export function modelsEndpoint(driver: ConnectionDriver, baseUrl: string) {
  const base = baseUrl.replace(/\/$/, "");
  if (driver === "anthropic") return `${base}/models?limit=1000`;
  if (driver === "lmstudio") return `${connectionRoot(baseUrl)}/api/v1/models`;
  return `${base}/models`;
}

export function chatEndpoint(driver: ConnectionDriver, baseUrl: string) {
  const base = baseUrl.replace(/\/$/, "");
  return driver === "lmstudio" ? `${connectionRoot(baseUrl)}/v1/chat/completions` : `${base}/chat/completions`;
}

export function imageGenerationEndpoint(baseUrl: string) {
  return `${baseUrl.replace(/\/$/, "")}/images/generations`;
}

export function imageEditEndpoint(baseUrl: string) {
  return `${baseUrl.replace(/\/$/, "")}/images/edits`;
}

export function lmStudioEndpoint(baseUrl: string, action: "load" | "unload") {
  return `${connectionRoot(baseUrl)}/api/v1/models/${action}`;
}

export function connectionHeaders(connection: Pick<ConnectionConfig, "apiKey" | "clearApiKey"> & { driver?: ConnectionDriver }, fallbackKey = ""): Record<string, string> {
  const apiKey = connection.clearApiKey ? "" : connection.apiKey || fallbackKey;
  if (connection.driver === "anthropic") return { "Content-Type": "application/json", "anthropic-version": "2023-06-01", ...(apiKey ? { "x-api-key": apiKey } : {}) };
  return { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };
}

export function chatHeaders(connection: Pick<ConnectionConfig, "driver" | "apiKey" | "clearApiKey">, fallbackKey = "", _sessionId?: string): Record<string, string> {
  return connectionHeaders(connection, fallbackKey);
}

/**
 * The id a model gets when an earlier connection already lists a model with the same id (the same LM Studio model on
 * two machines, for one). Requests still name the model by its sourceModel; the id only tells the two apart.
 */
export function scopedModelId(id: string, connectionId: string) {
  return `${id}@@${connectionId.replace(/^connection-/, "").slice(0, 8)}`;
}

export function resolveConnectionModels(connections: ConnectionConfig[], aliases: ModelConfig[] = [], preferredOrder: string[] = []) {
  // A connection lists a model once; the same model on another connection is kept under its own id.
  const seen = new Set<string>(); const used = new Set<string>(); const models: ModelConfig[] = [];
  for (const connection of connections) {
    for (const model of connection.models) {
      const identifier = model.sourceModel || model.id;
      const key = `${connection.id}\0${identifier}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const id = used.has(model.id) ? scopedModelId(model.id, connection.id) : model.id;
      used.add(id);
      models.push({ ...model, id, sourceModel: identifier, connectionId: connection.id });
    }
  }
  for (const alias of aliases.filter((model) => model.isAlias)) {
    const connection = connectionForModel(connections, alias);
    const base = connection?.models.find((model) => !model.isAlias && isNamed(model, alias.sourceModel, connection.id));
    models.push({ ...inheritReasoning(alias, base), connectionId: connection?.id });
  }
  return applyPreferredOrder(models, preferredOrder);
}

/**
 * Whether a connection's model is the one an alias names: by the id it has in the list of all models, which tells the
 * same model on two servers apart (see scopedModelId), or by the name requests use.
 */
const isNamed = (model: ModelConfig, name: string, connectionId: string) => model.id === name || model.sourceModel === name || scopedModelId(model.id, connectionId) === name;

export function connectionForModel(connections: ConnectionConfig[], model: ModelConfig) {
  if (model.connectionId) {
    const direct = connections.find((connection) => connection.id === model.connectionId);
    if (direct && (!model.isAlias || direct.models.some(candidate => isNamed(candidate, model.sourceModel, direct.id)))) return direct;
  }
  return connections.find((connection) => connection.models.some((candidate) => isNamed(candidate, model.sourceModel, connection.id) || candidate.id === model.id));
}

/** Merge unsaved model edits before rebuilding the connection-derived picker list. */
export function reconcileConnectionEdits<T extends ConnectionConfig>(connections: T[], models: ModelConfig[]): T[] {
  const edits = new Map(models.filter(m => !m.isAlias && m.connectionId).map(m => [`${m.connectionId}\0${m.id}`, m]));
  return connections.map(c => ({ ...c, models: c.models.map(m => ({ ...m, ...edits.get(`${c.id}\0${m.id}`), connectionId: c.id })) }));
}
