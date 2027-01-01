import { db } from "./database.ts";
import { normalizeLevels, type ToolLevel, type ToolLevels } from "./tools/levels.ts";

/**
 * The account's toolbox: one place that knows every tool the account has or had. Chats, the agent and scheduled tasks
 * only refer to a tool by its id, so that id must outlive the connection behind it. A removed connection therefore
 * leaves its place here (never its credential), and a new one can take that place over: it then carries the old id, and
 * every switch, rule, task list and tool name written into instructions keeps working.
 */
export class ToolboxError extends Error { status: number; constructor(message: string, status = 400) { super(message); this.status = status; } }

export type ToolboxUse = { agent: boolean; tasks: Array<{ id: string; title: string }> };
export type RemovedTool = { id: string; kind?: "user" | "vm"; name: string; address?: string; removedAt?: string; use: ToolboxUse };
export type Replacement = { toolId: string; keepPermissions: boolean };

const PREFIX = "mcp:";
const now = () => new Date().toISOString();
const connectionOf = (toolId: string) => toolId.startsWith(PREFIX) ? toolId.slice(PREFIX.length) : undefined;
const parse = <T>(value: string | null | undefined, fallback: T): T => { try { return value ? JSON.parse(value) as T : fallback; } catch { return fallback; } };

type Switches = { providers?: Record<string, { enabled?: boolean } & Record<string, unknown>> };
type AgentJson = { toolState?: Switches; toolRules?: Record<string, { tools?: Record<string, unknown> } & Record<string, unknown>> } & Record<string, unknown>;
type TaskRow = { id: string; title: string; enabled: number; tools: string | null; tool_levels: string | null; tool_state: string | null };

const agentJson = (userId: string) => {
  const row = db.prepare("SELECT settings FROM agent_profiles WHERE user_id = ?").get(userId) as { settings: string } | undefined;
  return row ? parse<AgentJson>(row.settings, {}) : undefined;
};
const taskRows = (userId: string) => db.prepare("SELECT id, title, enabled, tools, tool_levels, tool_state FROM agent_schedules WHERE user_id = ?").all(userId) as TaskRow[];

// ---- the account's default levels

/** Default level of each tool the person set one for. */
export function accountLevels(userId: string): ToolLevels {
  return normalizeLevels(Object.fromEntries((db.prepare("SELECT tool_id, level FROM toolbox_entries WHERE user_id = ? AND level IS NOT NULL").all(userId) as Array<{ tool_id: string; level: string }>).map(row => [row.tool_id, row.level])));
}

export function setAccountLevel(userId: string, toolId: string, level: ToolLevel | null) {
  if (!toolId || toolId.length > 200) throw new ToolboxError("도구를 찾을 수 없습니다.", 404);
  const connectionId = connectionOf(toolId);
  if (connectionId && !db.prepare("SELECT 1 FROM mcp_connections WHERE id = ? AND user_id = ?").get(connectionId, userId)) throw new ToolboxError("도구를 찾을 수 없습니다.", 404);
  db.prepare("INSERT INTO toolbox_entries(user_id, tool_id, level) VALUES (?, ?, ?) ON CONFLICT(user_id, tool_id) DO UPDATE SET level = excluded.level").run(userId, toolId, level);
}

// ---- where a tool is used

export function toolUse(userId: string, toolId: string): ToolboxUse {
  const agent = agentJson(userId), connectionId = connectionOf(toolId);
  // Left unset, the agent follows the account's default; without one a computer is on and other connections are off.
  const inherited = () => { const level = accountLevels(userId)[toolId]; return level ? level !== "off" : Boolean(connectionId && db.prepare("SELECT 1 FROM mcp_connections WHERE id = ? AND user_id = ? AND kind = 'vm'").get(connectionId, userId)); };
  return {
    agent: agent !== undefined && (agent.toolState?.providers?.[toolId]?.enabled ?? inherited()),
    tasks: taskRows(userId).filter(row => row.enabled === 1 && (parse<string[]>(row.tools, []).includes(toolId) || parse<Switches>(row.tool_state, {}).providers?.[toolId]?.enabled === true)).map(({ id, title }) => ({ id, title })),
  };
}

/** Removed tools the account still refers to or remembers, including ones removed before the toolbox existed. */
export function removedTools(userId: string): RemovedTool[] {
  const live = new Set((db.prepare("SELECT id FROM mcp_connections WHERE user_id = ?").all(userId) as Array<{ id: string }>).map(row => PREFIX + row.id));
  const known = new Map((db.prepare("SELECT tool_id, kind, name, address, removed_at FROM toolbox_entries WHERE user_id = ? AND removed_at IS NOT NULL").all(userId) as Array<{ tool_id: string; kind: "user" | "vm" | null; name: string | null; address: string | null; removed_at: string }>).map(row => [row.tool_id, row]));
  const agent = agentJson(userId), tasks = taskRows(userId);
  const referenced = [
    ...Object.entries(agent?.toolState?.providers ?? {}).filter(([, value]) => value?.enabled === true).map(([id]) => id),
    ...Object.keys(agent?.toolRules ?? {}), ...tasks.flatMap(row => parse<string[]>(row.tools, [])),
  ].filter(id => typeof id === "string" && id.startsWith(PREFIX));
  return [...new Set([...known.keys(), ...referenced])].filter(id => !live.has(id)).map(id => {
    const entry = known.get(id);
    return { id, ...(entry?.kind ? { kind: entry.kind } : {}), name: entry?.name || id.slice(0, PREFIX.length + 8), ...(entry?.address ? { address: entry.address } : {}), ...(entry ? { removedAt: entry.removed_at } : {}), use: toolUse(userId, id) };
  });
}

/** Tools a hand-picked task list names that no longer exist. */
export function missingTools(userId: string, tools: readonly string[] | undefined): string[] {
  return (tools ?? []).filter(id => { const connectionId = connectionOf(id); return connectionId !== undefined && !db.prepare("SELECT 1 FROM mcp_connections WHERE id = ? AND user_id = ?").get(connectionId, userId); })
    .map(id => (db.prepare("SELECT name FROM toolbox_entries WHERE user_id = ? AND tool_id = ?").get(userId, id) as { name: string | null } | undefined)?.name || `#${id.slice(PREFIX.length, PREFIX.length + 8)}`);
}

// ---- removing and replacing

/** Keeps a connection's place before it is deleted: what it was and its per-function permissions, never its credential. */
export function rememberRemoved(userId: string, connectionId: string) {
  const row = db.prepare("SELECT name, kind, url FROM mcp_connections WHERE id = ? AND user_id = ?").get(connectionId, userId) as { name: string; kind: string; url: string } | undefined;
  if (!row) return;
  const computer = db.prepare("SELECT name FROM computers WHERE connection_id = ? AND user_id = ?").get(connectionId, userId) as { name: string } | undefined;
  const policies = db.prepare("SELECT tool_name, policy FROM mcp_tool_policies WHERE connection_id = ?").all(connectionId);
  let address = ""; try { const url = new URL(row.url); address = url.protocol.startsWith("http") ? url.origin : ""; } catch { /* no address to show */ }
  db.prepare(`INSERT INTO toolbox_entries(user_id, tool_id, kind, name, address, policies, removed_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id, tool_id) DO UPDATE SET kind = excluded.kind, name = excluded.name, address = excluded.address, policies = excluded.policies, removed_at = excluded.removed_at`)
    .run(userId, PREFIX + connectionId, row.kind === "vm" ? "vm" : "user", computer?.name || row.name, address || null, JSON.stringify(policies), now());
}

/** What a replacement may take over: a removed tool of this account, of the same kind where that is known. */
export function checkReplacement(userId: string, value: unknown, kind: "user" | "vm"): Replacement | undefined {
  if (value === undefined || value === null) return undefined;
  const source = value as Partial<Replacement>;
  const tool = typeof source.toolId === "string" ? removedTools(userId).find(item => item.id === source.toolId) : undefined;
  if (!tool || (tool.kind && tool.kind !== kind)) throw new ToolboxError("대체할 도구를 찾을 수 없습니다. 목록을 새로 고친 뒤 다시 골라 주세요.", 404);
  return { toolId: tool.id, keepPermissions: source.keepPermissions === true };
}

const moved = <T>(record: Record<string, T> | undefined, from: string, to: string, pick: (old: T | undefined, next: T | undefined) => T | undefined) => {
  if (!record || (!(from in record) && !(to in record))) return record;
  const { [from]: next, [to]: old, ...rest } = record;
  const value = pick(old, next);
  return value === undefined ? rest : { ...rest, [to]: value };
};

/**
 * The connection takes the place of a removed tool: it gets that tool's id, so everything that refers to it works again.
 * Where a tool is switched on and which tasks list it always carries over, since that is what replacing means. What it
 * may do without asking carries over only with `keepPermissions`; otherwise the new connection keeps its own rules,
 * and without any it asks.
 */
export function replaceTool(userId: string, connectionId: string, replacement: Replacement) {
  const target = connectionOf(replacement.toolId);
  if (!target) throw new ToolboxError("대체할 도구를 찾을 수 없습니다.", 404);
  const from = PREFIX + connectionId, to = replacement.toolId, keep = replacement.keepPermissions;
  db.transaction(() => {
    const row = db.prepare("SELECT kind FROM mcp_connections WHERE id = ? AND user_id = ?").get(connectionId, userId) as { kind: string } | undefined;
    if (!row) throw new ToolboxError("연결을 찾을 수 없습니다.", 404);
    checkReplacement(userId, replacement, row.kind === "vm" ? "vm" : "user");
    if (db.prepare("SELECT 1 FROM mcp_connections WHERE id = ?").get(target)) throw new ToolboxError("대체할 도구가 아직 연결되어 있습니다.", 409);
    const entry = db.prepare("SELECT level, policies FROM toolbox_entries WHERE user_id = ? AND tool_id = ?").get(userId, to) as { level: string | null; policies: string | null } | undefined;
    const own = db.prepare("SELECT level FROM toolbox_entries WHERE user_id = ? AND tool_id = ?").get(userId, from) as { level: string | null } | undefined;
    // The id is the parent of rows with foreign keys, which are checked when the transaction ends.
    db.pragma("defer_foreign_keys = ON");
    db.prepare("UPDATE mcp_connections SET id = ?, updated_at = ? WHERE id = ?").run(target, now(), connectionId);
    for (const table of ["mcp_tool_policies", "computer_calls", "computers"]) db.prepare(`UPDATE ${table} SET connection_id = ? WHERE connection_id = ?`).run(target, connectionId);
    if (keep && entry?.policies) {
      const insert = db.prepare("INSERT INTO mcp_tool_policies(connection_id, tool_name, policy, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(connection_id, tool_name) DO UPDATE SET policy = excluded.policy, updated_at = excluded.updated_at");
      for (const item of parse<Array<{ tool_name: string; policy: string }>>(entry.policies, [])) insert.run(target, item.tool_name, item.policy, now());
    }
    db.prepare("DELETE FROM toolbox_entries WHERE user_id = ? AND tool_id IN (?, ?)").run(userId, from, to);
    const level = keep ? entry?.level ?? own?.level : own?.level;
    if (level) db.prepare("INSERT INTO toolbox_entries(user_id, tool_id, level) VALUES (?, ?, ?)").run(userId, to, level);

    const agent = agentJson(userId);
    if (agent) {
      if (agent.toolState) agent.toolState = { ...agent.toolState, providers: moved(agent.toolState.providers, from, to, (old, next) => old ?? next) };
      agent.toolRules = moved(agent.toolRules, from, to, (old, next) => keep ? old ?? next : next);
      db.prepare("UPDATE agent_profiles SET settings = ? WHERE user_id = ?").run(JSON.stringify(agent), userId);
    }
    for (const task of taskRows(userId)) {
      const tools = task.tools ? [...new Set(parse<string[]>(task.tools, []).map(id => id === from ? to : id))] : undefined;
      const levels = moved(parse<Record<string, string>>(task.tool_levels, {}), from, to, (old, next) => keep ? old ?? next : next) ?? {};
      const state = task.tool_state ? parse<Switches>(task.tool_state, {}) : undefined;
      if (state) state.providers = moved(state.providers, from, to, (old, next) => old ?? next);
      db.prepare("UPDATE agent_schedules SET tools = ?, tool_levels = ?, tool_state = ? WHERE id = ?").run(tools ? JSON.stringify(tools) : task.tools, Object.keys(levels).length ? JSON.stringify(levels) : null, state ? JSON.stringify(state) : task.tool_state, task.id);
    }
    const user = db.prepare("SELECT preferences FROM users WHERE id = ?").get(userId) as { preferences: string } | undefined;
    const preferences = parse<{ enabledTools?: Switches } & Record<string, unknown>>(user?.preferences, {});
    if (preferences.enabledTools?.providers) {
      preferences.enabledTools.providers = moved(preferences.enabledTools.providers, from, to, (old, next) => old ?? next);
      db.prepare("UPDATE users SET preferences = ? WHERE id = ?").run(JSON.stringify(preferences), userId);
    }
  })();
  return target;
}

/** Forgets a removed tool and every reference to it. Tasks that need it are left alone until they are changed. */
export function forgetTool(userId: string, toolId: string) {
  const tool = removedTools(userId).find(item => item.id === toolId);
  if (!tool) throw new ToolboxError("도구를 찾을 수 없습니다.", 404);
  if (tool.use.tasks.length) throw new ToolboxError(`예약 작업에서 아직 쓰고 있습니다: ${tool.use.tasks.map(item => item.title).join(", ")}`, 409);
  db.transaction(() => {
    db.prepare("DELETE FROM toolbox_entries WHERE user_id = ? AND tool_id = ?").run(userId, toolId);
    const agent = agentJson(userId);
    if (agent) {
      if (agent.toolState?.providers) delete agent.toolState.providers[toolId];
      if (agent.toolRules) delete agent.toolRules[toolId];
      db.prepare("UPDATE agent_profiles SET settings = ? WHERE user_id = ?").run(JSON.stringify(agent), userId);
    }
    for (const task of taskRows(userId)) if (task.tools?.includes(toolId)) db.prepare("UPDATE agent_schedules SET tools = ? WHERE id = ?").run(JSON.stringify(parse<string[]>(task.tools, []).filter(id => id !== toolId)), task.id);
  })();
}
