import { toolRequirementsMet } from "./catalog.ts";
import { resolveProviderState, type ToolState } from "./state.ts";
import type { ToolCallContext, ToolContext, ToolExecution, ToolProvider, ToolProviderSource, ToolRequestContext, ToolSpec } from "./types.ts";

const FUNCTION_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

type Binding = { provider: ToolProvider; ctx: ToolContext; spec: ToolSpec };

export interface ResolvedTools {
  /** OpenAI-compatible `tools` entries, in provider order, as they stand now (a call can redefine some: ToolExecution.define). */
  readonly definitions: Array<Record<string, unknown>>;
  /** Function names that were offered but dropped, with the reason, for the server log. */
  rejected: Array<{ provider: string; name: string; reason: string }>;
  /** Providers that could not list their tools; the reply goes on without them, and `instructions` tells the model. */
  unavailable: Array<{ provider: string; name: string; reason: string }>;
  /** System prompt additions of the enabled providers (skill instructions), in provider order. */
  instructions: string[];
  has(name: string): boolean;
  releasesModel(name: string): boolean;
  /** `signal` replaces the request's, so one call can be cancelled on its own. */
  execute(name: string, args: Record<string, unknown>, call: Omit<ToolCallContext, keyof ToolContext> & { signal?: AbortSignal }): Promise<ToolExecution>;
}

/** The single conversion from a provider's MCP-shaped spec to what the model receives. */
export function toModelTool(spec: ToolSpec): Record<string, unknown> {
  return { type: "function", function: { name: spec.name, description: spec.description, parameters: spec.inputSchema || { type: "object", properties: {} } } };
}

/** Reads an OpenAI `tools` entry back into a spec, for executors that already build that format. */
export function specFromModelTool(definition: Record<string, unknown>): ToolSpec {
  const fn = (definition.function || {}) as { name?: string; description?: string; parameters?: Record<string, unknown> };
  return { name: String(fn.name || ""), description: String(fn.description || ""), inputSchema: fn.parameters || { type: "object", properties: {} } };
}

function environmentOf(ctx: ToolRequestContext) {
  return { role: ctx.role, disabledTools: ctx.disabledTools, managedTools: ctx.managedTools };
}

function declared(provider: ToolProvider, spec: ToolSpec) {
  const { functions, functionPrefix } = provider.manifest;
  if (functionPrefix) return spec.name.startsWith(functionPrefix);
  return functions.some(fn => fn.name === spec.name);
}

/**
 * Collects every enabled, available provider for one request and fixes the function name → provider map for the
 * whole reply. A name the model invents, or one belonging to a switched-off provider, is not in the map and
 * therefore cannot run. Function name collisions keep the first provider and drop the later one.
 */
export async function resolveTools(input: ToolRequestContext, state: ToolState, sources: ToolProviderSource[]): Promise<ResolvedTools> {
  const { storageFolder: _previous, ...rest } = input, storageFolder = state.providers.storage?.folder;
  const request: ToolRequestContext = { ...rest, ...(storageFolder ? { storageFolder } : {}) };
  const providers = (await Promise.all(sources.map(source => source.providers(request, state)))).flat();
  const environment = environmentOf(request);
  const unavailable: ResolvedTools["unavailable"] = [];
  const offer = async (provider: ToolProvider) => {
    const settings = resolveProviderState(state, provider.manifest);
    if (!settings.enabled || !toolRequirementsMet(provider.manifest, environment)) return undefined;
    const ctx: ToolContext = { ...request, options: settings.options, ...(settings.functions ? { functions: settings.functions } : {}) };
    if (provider.available && !await provider.available(ctx)) return undefined;
    const specs = await provider.tools(ctx);
    const allowed = settings.functions ? new Set(settings.functions) : undefined;
    const instructions = (await provider.instructions?.(ctx))?.trim() || undefined;
    return { provider, ctx, instructions, specs: allowed ? specs.filter(spec => allowed.has(spec.sourceName ?? spec.name) || (spec.group !== undefined && allowed.has(spec.group))) : specs };
  };
  // One server that is down or a computer that is switched off must not take the whole reply with it.
  const offered = await Promise.all(providers.map(provider => offer(provider).catch(error => {
    request.signal.throwIfAborted();
    const { id, label } = provider.manifest, reason = error instanceof Error ? error.message : String(error);
    console.warn(`The tools of ${id} are left out of a reply: ${reason}`);
    unavailable.push({ provider: id, name: label[request.locale], reason });
    return undefined;
  })));
  const bindings = new Map<string, Binding>();
  const rejected: ResolvedTools["rejected"] = [];
  for (const entry of offered) {
    if (!entry) continue;
    for (const spec of entry.specs) {
      const reject = (reason: string) => rejected.push({ provider: entry.provider.manifest.id, name: spec.name, reason });
      if (!FUNCTION_NAME.test(spec.name)) { reject("invalid name"); continue; }
      if (!declared(entry.provider, spec)) { reject("not declared by the provider manifest"); continue; }
      if (bindings.has(spec.name)) { reject(`already provided by ${bindings.get(spec.name)!.provider.manifest.id}`); continue; }
      bindings.set(spec.name, { provider: entry.provider, ctx: entry.ctx, spec });
    }
  }
  // A provider may replace its own tools' definitions while the reply runs (never add tools or take another's names).
  const redefine = (provider: ToolProvider, specs: ToolSpec[] | undefined) => {
    for (const spec of specs || []) {
      const current = bindings.get(spec.name);
      if (current && current.provider === provider) bindings.set(spec.name, { ...current, spec });
    }
  };
  return {
    get definitions() { return [...bindings.values()].map(binding => toModelTool(binding.spec)); },
    rejected, unavailable,
    instructions: [...offered.flatMap(entry => entry?.instructions ? [entry.instructions] : []),
      ...(unavailable.length ? [`These tools are switched on but do not answer right now, so you do not have them: ${unavailable.map(item => item.name).join(", ")}. If the request needs them, say so; otherwise do not mention it.`] : [])],
    has: name => bindings.has(name),
    releasesModel: name => bindings.get(name)?.provider.releasesModelWhileRunning === true,
    async execute(name, args, call) {
      const binding = bindings.get(name);
      if (!binding) throw new Error(`Tool ${name} is not enabled.`);
      // Without any of the arguments the tool needs, a call is a model's slip (seen live as bursts of empty calls): it
      // does not run, and the model is told what is missing. Partly filled calls are left to the tool's own checks.
      const required = Array.isArray(binding.spec.inputSchema?.required) ? binding.spec.inputSchema.required as string[] : [];
      if (required.length && !Object.keys(args).length) return { result: { executed: false, error: `The call had no arguments and was not run. Required: ${required.join(", ")}.` } };
      const ctx: ToolCallContext = { ...binding.ctx, ...call, signal: call.signal ?? binding.ctx.signal };
      const run = async () => { const execution = await binding.provider.execute(name, args, ctx); redefine(binding.provider, execution.define); return execution; };
      const gated = binding.ctx.gate ? await binding.ctx.gate({ providerId: binding.provider.manifest.id, name, sourceName: binding.spec.sourceName ?? name, readOnlyHint: binding.spec.readOnly, args, ctx }) : "provider";
      if (typeof gated === "object") return { result: gated.result };
      if (gated === "run") return run();
      const authorization = await binding.provider.authorize?.(name, args, ctx);
      if (authorization && !authorization.approved) { redefine(binding.provider, authorization.define); return { result: authorization.result }; }
      return run();
    },
  };
}
