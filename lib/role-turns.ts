import type { SystemPromptOverrides } from "./system-prompt.ts";

/**
 * Role turn markers (experimental): every user message a model receives is wrapped in plain-text markers that
 * close the assistant's turn, mark the user's text, and open the next assistant turn. Local models set up as a
 * persona then see clearly where the person's words end and their own reply begins.
 *
 * The setting belongs to a chat and a model, like the chat's own system prompts, and travels in the same
 * `systemPromptOverrides` record under a reserved key that no reasoning preset can take.
 */
export const ROLE_TURNS_KEY = "__role_turns__";
export const MAX_ROLE_TURN_MARKER_LENGTH = 2000;

export type RoleTurns = { enabled: boolean; before: string; after: string };

export const DEFAULT_ROLE_TURNS: RoleTurns = {
  enabled: false,
  before: "# END ASSISTANT\n# START USER",
  after: "# END USER\n# START ASSISTANT",
};

/** This chat's markers for a model; missing or unreadable values fall back to the defaults, switched off. */
export function readRoleTurns(overrides: SystemPromptOverrides | undefined, modelId: string): RoleTurns {
  const raw = overrides?.[modelId]?.[ROLE_TURNS_KEY];
  if (!raw) return DEFAULT_ROLE_TURNS;
  try {
    const value = JSON.parse(raw) as Partial<RoleTurns>;
    const text = (item: unknown, fallback: string) => typeof item === "string" ? item.slice(0, MAX_ROLE_TURN_MARKER_LENGTH) : fallback;
    return { enabled: value.enabled === true, before: text(value.before, DEFAULT_ROLE_TURNS.before), after: text(value.after, DEFAULT_ROLE_TURNS.after) };
  } catch { return DEFAULT_ROLE_TURNS; }
}

/** Stores the markers for a model; the defaults switched off are removed so the record stays clean. */
export function withRoleTurns(overrides: SystemPromptOverrides, modelId: string, value: RoleTurns): SystemPromptOverrides {
  const entries = { ...(overrides[modelId] || {}) };
  const unchanged = !value.enabled && value.before === DEFAULT_ROLE_TURNS.before && value.after === DEFAULT_ROLE_TURNS.after;
  if (unchanged) delete entries[ROLE_TURNS_KEY];
  else entries[ROLE_TURNS_KEY] = JSON.stringify({ enabled: value.enabled, before: value.before.slice(0, MAX_ROLE_TURN_MARKER_LENGTH), after: value.after.slice(0, MAX_ROLE_TURN_MARKER_LENGTH) });
  const next = { ...overrides };
  if (Object.keys(entries).length) next[modelId] = entries; else delete next[modelId];
  return next;
}

/** The text a model receives for one user message: the markers on their own lines around it. Empty markers are left out. */
export function wrapUserTurn(text: string, turns: Pick<RoleTurns, "before" | "after">) {
  return [turns.before, text, turns.after].filter(part => part !== "").join("\n");
}
