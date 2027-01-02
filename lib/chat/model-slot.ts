import { connectionRoot, hasModelResidency, hasNativeModelControl } from "../connection-drivers";
import { connectionEndpoints } from "../connection-routing";
import { createResidencyAdapter } from "../residency-adapter";
import { modelResidency } from "../residency-runtime";
import type { ReplyRequest } from "./reply-request";
import { setWaitPhase, setWaitProgress } from "./transcript";
import type { ChatJob } from "./types";

/**
 * A reply's place at its model. It is given back whenever the reply does something else (a compaction with its own model
 * call, a tool that waits for the person), since others wait for the model meanwhile, and taken again before a request.
 */
export type ModelSlot = { take(): Promise<void>; give(): void };

export function modelSlot(job: ChatJob, { config, connection, model }: ReplyRequest, headers: Record<string, string>): ModelSlot {
  const server = connectionRoot(connection.baseUrl);
  const sameServer = config.connections.filter(item => connectionEndpoints(item).some(url => connectionRoot(url) === server));
  const limits = sameServer.map(item => item.maxResidentModels || 0).filter(limit => limit > 0);
  const limit = limits.length ? Math.min(...limits) : 0;
  const policy = sameServer.some(item => item.modelWaitPolicy === "serial") ? "serial" : "capacity";
  // Servers with their own load API (LM Studio, Basalt, Strata) load the requested model before the chat request.
  const managedServer = hasNativeModelControl(connection.driver);
  // Load progress comes from LM Studio's native API only.
  const onProgress = connection.driver === "lmstudio" ? (progress: number) => setWaitProgress(job, "loading-model", progress) : undefined;
  // Hosted providers have nothing to load or unload; only the local servers get a residency adapter.
  const adapter = hasModelResidency(connection.driver) && (config.preferences.onDemand || limit > 0 || managedServer)
    ? createResidencyAdapter(connection, headers, model.contextWindowTokens, phase => setWaitPhase(job, phase), fetch, managedServer ? onProgress : undefined) : undefined;
  let release: (() => void) | undefined;
  return {
    async take() {
      if (!release) release = await modelResidency.acquire({ server, model: model.sourceModel, limit, policy, adapter, signal: job.controller.signal, onPhase: phase => setWaitPhase(job, phase) });
    },
    give() { release?.(); release = undefined; },
  };
}
