import type { AgentToolRule, AgentToolRules } from "../agent/policy.ts";
import type { ToolState } from "./state.ts";

/**
 * What a tool may do in one place (the account's default, the agent, a scheduled task), as a single value: switching a
 * tool on and letting it act without asking are one choice, so a tool cannot be on and still wait unnoticed.
 * off: not offered. ask: every call asks. ask_writes: reading runs, changes ask. allow: everything runs.
 */
export type ToolLevel = "off" | "ask" | "ask_writes" | "allow";
export const TOOL_LEVELS: readonly ToolLevel[] = ["off", "ask", "ask_writes", "allow"];
export type ToolLevels = Record<string, ToolLevel>;
export const isToolLevel = (value: unknown): value is ToolLevel => TOOL_LEVELS.includes(value as ToolLevel);

export function normalizeLevels(value: unknown): ToolLevels {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, ToolLevel] => entry[0].length <= 200 && isToolLevel(entry[1])).slice(0, 256));
}

/** The read and write rule a level stands for. */
export function levelRule(level: ToolLevel): AgentToolRule {
  return level === "allow" ? { read: "allow", write: "allow" } : level === "ask_writes" ? { read: "allow", write: "ask" } : { read: "ask", write: "ask" };
}

/** The level a saved switch and rule amount to; undefined when neither says anything (the account's default applies). */
export function savedLevel(enabled: boolean | undefined, rule: AgentToolRule | undefined, fallback: ToolLevel): ToolLevel | undefined {
  if (enabled === undefined && !rule?.read && !rule?.write) return undefined;
  if (enabled === false || (enabled === undefined && fallback === "off")) return "off";
  const base = levelRule(fallback === "off" ? "ask_writes" : fallback);
  const read = rule?.read ?? base.read, write = rule?.write ?? base.write;
  // Asking for reads but not for writes has no level of its own; the stricter one is shown.
  return read === "ask" ? "ask" : write === "allow" ? "allow" : "ask_writes";
}

/** Switches left unset follow the account's default level instead of the tool's built-in one. */
export function withAccountSwitches(state: ToolState, account: ToolLevels): ToolState {
  const missing = Object.entries(account).filter(([id]) => typeof state.providers[id]?.enabled !== "boolean");
  return missing.length ? { version: 2, providers: { ...state.providers, ...Object.fromEntries(missing.map(([id, level]) => [id, { ...state.providers[id], enabled: level !== "off" }])) } } : state;
}

/**
 * The rules of one automatic run, most specific first: the task's own level, the agent's rule, the account's default.
 * Exceptions for single functions stay in force except under a task's own level of "ask", which is stricter.
 */
export function effectiveRules(agent: AgentToolRules, account: ToolLevels, task: ToolLevels = {}): AgentToolRules {
  const rules: AgentToolRules = {};
  for (const id of new Set([...Object.keys(account), ...Object.keys(agent), ...Object.keys(task)])) {
    const inherited = account[id] && account[id] !== "off" ? levelRule(account[id]) : {};
    const own = task[id] && task[id] !== "off" ? levelRule(task[id]) : {};
    const tools = task[id] === "ask" ? undefined : agent[id]?.tools;
    rules[id] = { ...inherited, ...(agent[id]?.read ? { read: agent[id].read } : {}), ...(agent[id]?.write ? { write: agent[id].write } : {}), ...own, ...(tools ? { tools } : {}) };
  }
  return rules;
}
