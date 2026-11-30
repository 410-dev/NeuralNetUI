import type { ToolState } from "../tools/state";

/**
 * The tool switches a schedule's subagent runs use: with a tool list, exactly those providers are on and every other
 * known provider is off (keeping each provider's own options); without one, the agent settings as they are.
 * `known` lists provider ids that must be switched explicitly because unset ones follow their manifest default.
 */
export function scheduleToolState(base: ToolState | undefined, tools: string[] | undefined, known: string[]): ToolState | undefined {
  if (!tools) return base;
  const on = new Set(tools);
  const providers: ToolState["providers"] = {};
  for (const id of new Set([...known, ...Object.keys(base?.providers || {}), ...tools])) providers[id] = { ...(base?.providers?.[id] || {}), enabled: on.has(id) };
  return { version: 2, providers };
}
