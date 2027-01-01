import type { ModelConfig, ReasoningPreset } from "./types.ts";

/** Per-account system prompt replacements: model id, then reasoning preset id (or DEFAULT_PRESET_KEY). */
export type SystemPromptOverrides = Record<string, Record<string, string>>;

// Distinct from any preset id, including the built-in level some servers name "default".
export const DEFAULT_PRESET_KEY = "__none__";
export const MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH = 100_000;

/** The system prompt a model sends with a reasoning preset applied: the model's prompt and a template's own. */
export function composeSystemPrompt(model: Pick<ModelConfig, "systemPrompt">, preset?: Pick<ReasoningPreset, "kind" | "systemPrompt" | "systemPromptMode">) {
  const modelPrompt = model.systemPrompt?.trim() || "";
  const presetPrompt = preset?.kind === "custom" ? preset.systemPrompt?.trim() || "" : "";
  if (!presetPrompt) return modelPrompt;
  if (preset?.systemPromptMode === "replace") return presetPrompt;
  return (preset?.systemPromptMode === "prepend" ? [presetPrompt, modelPrompt] : [modelPrompt, presetPrompt]).filter(Boolean).join("\n\n");
}

/** Anyone may rewrite an alias's prompt for themselves; a served model only once an administrator allows it. */
export function systemPromptEditable(model: Pick<ModelConfig, "isAlias" | "systemPromptEditable">) {
  return model.isAlias || model.systemPromptEditable === true;
}

/** Reads a saved preference value defensively: only string prompts under string keys survive. */
export function readSystemPromptOverrides(value: unknown): SystemPromptOverrides {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: SystemPromptOverrides = {};
  for (const [modelId, presets] of Object.entries(value as Record<string, unknown>)) {
    if (!presets || typeof presets !== "object" || Array.isArray(presets)) continue;
    const kept = Object.fromEntries(Object.entries(presets as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    if (Object.keys(kept).length) result[modelId] = kept;
  }
  return result;
}

/** The account's replacement for this model and preset, if it saved one. */
export function systemPromptOverride(overrides: SystemPromptOverrides, modelId: string, presetId?: string) {
  return overrides[modelId]?.[presetId || DEFAULT_PRESET_KEY];
}

/** Sets or, with `null`, removes one replacement, dropping a model entry that becomes empty. */
export function withSystemPromptOverride(overrides: SystemPromptOverrides, modelId: string, presetId: string | undefined, prompt: string | null): SystemPromptOverrides {
  const key = presetId || DEFAULT_PRESET_KEY;
  const presets = { ...(overrides[modelId] || {}) };
  delete presets[key];
  if (prompt !== null) presets[key] = prompt;
  const next = { ...overrides };
  // The newest prompt goes last, so the one written most recently can be told apart (keptPrompt).
  delete next[modelId];
  if (Object.keys(presets).length) next[modelId] = presets;
  return next;
}

/** Whether an account may layer its own prompts over a model's: where the model allows it, and always for administrators. */
export function canPersonalizeSystemPrompt(model: Pick<ModelConfig, "isAlias" | "systemPromptEditable">, role?: string) {
  return systemPromptEditable(model) || role === "admin" || role === "superadmin";
}

/**
 * The account's own prompt per model (Settings > Models). Accounts that saved prompts before these existed had
 * per-preset replacements; the one saved without a preset is the closest equivalent and is read once from there.
 */
export function readModelSystemPrompts(preferences: { modelSystemPrompts?: unknown; systemPromptOverrides?: unknown } | undefined): Record<string, string> {
  const raw = preferences?.modelSystemPrompts;
  if (raw && typeof raw === "object" && !Array.isArray(raw))
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "" && entry[1].length <= MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH));
  const legacy = readSystemPromptOverrides(preferences?.systemPromptOverrides);
  return Object.fromEntries(Object.entries(legacy).flatMap(([modelId, presets]) => presets[DEFAULT_PRESET_KEY]?.trim() ? [[modelId, presets[DEFAULT_PRESET_KEY]]] : []));
}

/**
 * The prompt a chat sends, most specific first: this chat's own prompt for the model and preset, then the
 * account's prompt for the model in place of the server default, with the preset's template applied.
 * `selectedId` is the model the person picked (an alias, not its base).
 */
export function resolveSystemPrompt(input: { model: Pick<ModelConfig, "systemPrompt">; selectedId: string; preset?: Pick<ReasoningPreset, "id" | "kind" | "systemPrompt" | "systemPromptMode">; allowed: boolean; personal?: string; session?: SystemPromptOverrides }) {
  if (input.allowed) {
    const session = input.session ? systemPromptOverride(input.session, input.selectedId, input.preset?.id) : undefined;
    if (session !== undefined) return session.trim();
  }
  const base = input.allowed && input.personal?.trim() ? input.personal : input.model.systemPrompt;
  return composeSystemPrompt({ systemPrompt: base }, input.preset);
}

/**
 * A prompt the chat was given by a model (or by the account's own prompt for it), kept with the chat: the chat goes on
 * with these words when the model's prompt is edited later, and still has them when the model is gone.
 */
export interface PromptRecord {
  modelId: string;
  modelName: string;
  presetId?: string;
  presetName?: string;
  prompt: string;
  /** Who wrote it: the model's settings, or the account's own prompt for the model. */
  source: "model" | "personal";
  recordedAt: string;
  usedAt: string;
  /** The account may not read this model's prompt; its text never leaves the server. */
  hidden?: boolean;
  /** Told to the browser only: the settings now hold another prompt; the model can still be used. */
  outdated?: boolean;
  available?: boolean;
}
export const MAX_PROMPT_RECORDS = 30;

export function readPromptRecords(value: unknown): PromptRecord[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): PromptRecord[] => {
    if (!item || typeof item !== "object" || typeof item.modelId !== "string" || typeof item.prompt !== "string") return [];
    const text = (key: string) => typeof item[key] === "string" && item[key] ? item[key] as string : undefined;
    const recordedAt = text("recordedAt") || new Date(0).toISOString();
    return [{ modelId: item.modelId, modelName: text("modelName") || item.modelId, ...(text("presetId") ? { presetId: text("presetId"), presetName: text("presetName") } : {}), prompt: item.prompt,
      source: item.source === "personal" ? "personal" : "model", recordedAt, usedAt: text("usedAt") || recordedAt, ...(item.hidden === true ? { hidden: true } : {}),
      ...(typeof item.outdated === "boolean" ? { outdated: item.outdated } : {}), ...(typeof item.available === "boolean" ? { available: item.available } : {}) }];
  }).slice(-MAX_PROMPT_RECORDS);
}

export const promptRecordFor = (records: readonly PromptRecord[], modelId: string, presetId?: string) => records.find(item => item.modelId === modelId && (item.presetId || "") === (presetId || ""));

/**
 * The prompt a saved chat sends. What the person wrote always wins: this chat's own prompt first, and an account prompt
 * replaces a recorded prompt of the model. Otherwise the recorded prompt stays in use until it is refreshed.
 * `current` is what the settings say now; `outdated` tells that the chat uses an older text.
 */
export function resolveChatPrompt(input: Parameters<typeof resolveSystemPrompt>[0] & { records?: readonly PromptRecord[] }) {
  const own = input.allowed && input.session ? systemPromptOverride(input.session, input.selectedId, input.preset?.id) : undefined;
  const current = resolveSystemPrompt({ ...input, session: undefined });
  const source: PromptRecord["source"] = input.allowed && input.personal?.trim() ? "personal" : "model";
  const found = promptRecordFor(input.records || [], input.selectedId, input.preset?.id);
  const record = found && !(found.source === "model" && source === "personal") && !(found.source === "personal" && !input.allowed) ? found : undefined;
  return { prompt: own !== undefined ? own.trim() : record ? record.prompt : current, own: own !== undefined, record, current, source, outdated: Boolean(record && record.prompt !== current) };
}

/** A prompt the person wrote in this chat for another model or preset, newest first; offered when it is not in use now. */
export interface KeptPrompt { modelId: string; presetId?: string; prompt: string }
export function keptPrompt(overrides: SystemPromptOverrides, modelId: string, presetId: string | undefined, reserved: readonly string[] = []): KeptPrompt | undefined {
  if (systemPromptOverride(overrides, modelId, presetId) !== undefined) return undefined;
  for (const [owner, presets] of Object.entries(overrides).reverse())
    for (const [key, prompt] of Object.entries(presets).reverse())
      if (!reserved.includes(key) && prompt.trim()) return { modelId: owner, ...(key === DEFAULT_PRESET_KEY ? {} : { presetId: key }), prompt };
  return undefined;
}

/** Deletes a kept prompt, wherever in the chat the same text is stored. */
export function withoutKeptPrompt(overrides: SystemPromptOverrides, prompt: string, reserved: readonly string[] = []): SystemPromptOverrides {
  return Object.fromEntries(Object.entries(overrides).flatMap(([modelId, presets]) => {
    const kept = Object.fromEntries(Object.entries(presets).filter(([key, value]) => reserved.includes(key) || value !== prompt));
    return Object.keys(kept).length ? [[modelId, kept]] : [];
  }));
}
