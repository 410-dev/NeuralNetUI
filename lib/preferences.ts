import { z } from "zod";
import { DEFAULT_APPEARANCE, normalizeAppearance } from "./appearance.ts";
import { readHiddenModelIds } from "./hidden-models.ts";
import { readPersonalSampling } from "./sampling-params.ts";
import { normalizeSidebarPinned } from "./sidebar-nav.ts";
import { MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH, readModelSystemPrompts } from "./system-prompt.ts";
import type { AppConfig, AppearancePreferences } from "./types.ts";

const DAY_PARTS = ["earlyDawn", "morning", "midday", "afternoon", "evening", "night", "lateNight"] as const;
const greetingsSchema = z.partialRecord(z.enum(DAY_PARTS), z.array(z.string().max(200)).max(5)).optional();
const appearanceSchema = z.object({
  lmStudioProgress: z.enum(["text", "percent", "donut", "both"]).default("both"),
  accentPalette: z.enum(["blue", "violet", "teal", "amber", "rose", "graphite", "custom"]).default("blue"),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(DEFAULT_APPEARANCE.accentColor),
  streamReveal: z.enum(["instant", "fade"]).default("instant"),
  streamFadeDurationMs: z.number().int().min(80).max(800).default(DEFAULT_APPEARANCE.streamFadeDurationMs),
  showReasoningNotes: z.boolean().default(true),
  thinkingIncludesPromptTime: z.boolean().default(true),
  thinkingShowsPromptTime: z.boolean().default(true),
  chatBackgroundGlow: z.boolean().default(true),
  autoLoadMedia: z.boolean().default(false),
  lmfShowAllWindows: z.boolean().default(false),
  wrapToolLines: z.boolean().default(false),
  // Ids this version does not know are dropped rather than refused, so a newer client's choice cannot block saving.
  // Optional: settings stored before this field existed do not have it.
  sidebarPinned: z.unknown().optional().transform(normalizeSidebarPinned),
  greetings: z.object({ ko: greetingsSchema, en: greetingsSchema }).default({}),
  reasoningNotes: z.record(z.string(), z.string().max(200)).default({}),
}).default(DEFAULT_APPEARANCE);

const samplingValues = z.record(z.string(), z.number());
const samplingLayerSchema = z.preprocess(
  (value) => value === undefined ? undefined : readPersonalSampling(value),
  z.record(z.string(), z.object({ base: samplingValues.optional(), presets: z.record(z.string(), samplingValues).optional() })).optional(),
).optional();

type Rule = {
  /** How the value is checked, in the workspace settings as in an account's. */
  schema: z.ZodType;
  /** "shared": has a workspace value, which accounts follow until they choose their own. "workspace": has only that one. */
  scope: "personal" | "shared" | "workspace";
  /** Reads what an account stored more leniently than the schema; gets all its preferences for values that moved. */
  read?: (value: unknown, all: Record<string, unknown>) => unknown;
  /** Shown when neither the account nor the workspace has a value. */
  fallback?: unknown;
};

/**
 * Every preference of the settings form, described once. The schema of the configuration, what an account sees, what the
 * global settings show, what a save stores and what PATCH /api/preferences accepts all follow from this table.
 */
export const PREFERENCES = {
  sendReasoningToModel: { schema: z.boolean(), scope: "shared" },
  exportReasoning: { schema: z.boolean(), scope: "shared" },
  messageEditMode: { schema: z.enum(["truncate", "in_place", "ask"]).optional(), scope: "personal", fallback: "ask" },
  compactedEditMode: { schema: z.enum(["edit_summary", "ignore", "ask"]).optional(), scope: "personal", fallback: "ask" },
  language: { schema: z.enum(["en", "ko"]).default("en"), scope: "shared" },
  onDemand: { schema: z.boolean().default(false), scope: "workspace" },
  showModelIdentifiers: { schema: z.boolean().default(true), scope: "shared" },
  renderStrikethrough: { schema: z.boolean().default(true), scope: "shared" },
  defaultModelId: { schema: z.string().min(1).optional(), scope: "personal" },
  defaultReasoningPresetId: { schema: z.string().min(1).optional(), scope: "personal" },
  aliasBaseModelIds: { schema: z.record(z.string().min(1), z.string().min(1)).default({}), scope: "shared", fallback: {} },
  modelSamplingParams: { schema: samplingLayerSchema, scope: "personal", read: (value) => readPersonalSampling(value) },
  modelSystemPrompts: { schema: z.record(z.string().min(1), z.string().max(MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH)).optional(), scope: "personal", read: (_value, all) => readModelSystemPrompts(all) },
  hiddenModelIds: { schema: z.array(z.string().min(1).max(500)).max(1000).optional(), scope: "personal", read: (_value, all) => readHiddenModelIds(all) },
  appearance: { schema: appearanceSchema, scope: "shared", read: (value) => value && typeof value === "object" ? normalizeAppearance(value as Partial<AppearancePreferences>) : undefined },
} satisfies Record<string, Rule>;

export type PreferenceKey = keyof typeof PREFERENCES;
type Preferences = AppConfig["preferences"];
const rules = Object.entries(PREFERENCES) as Array<[PreferenceKey, Rule]>;
const shape = Object.fromEntries(rules.map(([key, rule]) => [key, rule.schema])) as { [K in PreferenceKey]: (typeof PREFERENCES)[K]["schema"] };

/** Preferences as they arrive with a whole configuration. */
export const preferencesSchema = z.object(shape);

/** The preferences an account has: its own values, else the workspace's. */
export function accountPreferences(stored: Record<string, unknown>, workspace: Preferences): Preferences {
  const result: Record<string, unknown> = {};
  for (const [key, rule] of rules) {
    const own = rule.scope === "workspace" ? undefined : rule.read ? rule.read(stored[key], stored) : stored[key] === undefined ? undefined : rule.schema.safeParse(stored[key]).data;
    result[key] = own ?? (rule.scope === "personal" ? undefined : workspace[key]) ?? rule.fallback;
  }
  return { ...result, appearance: normalizeAppearance(result.appearance as AppearancePreferences) } as Preferences;
}

/** What the global settings show: the workspace's values in place of the administrator's own. */
export const workspacePreferences = (own: Preferences, workspace: Preferences): Preferences =>
  ({ ...own, hiddenModelIds: [], modelSystemPrompts: {}, modelSamplingParams: undefined, ...sharedValues(workspace), appearance: normalizeAppearance(workspace.appearance) });
/** The part of a save that belongs to the workspace. */
export const sharedValues = (values: Partial<Preferences>): Partial<Preferences> => Object.fromEntries(rules.filter(([key, rule]) => rule.scope !== "personal" && values[key] !== undefined).map(([key]) => [key, values[key]]));
/** The part of a save that belongs to the account. A key without a value is there too: it was cleared. */
export const personalValues = (values: Partial<Preferences>): Record<string, unknown> => Object.fromEntries(rules.filter(([, rule]) => rule.scope !== "workspace").map(([key]) => [key, values[key]]));

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
/**
 * What an account keeps of a save: only preferences it changed. One it never touched stays unset, so it goes on
 * following the workspace value when an administrator changes that.
 */
export function changedPreferences(stored: Record<string, unknown>, shown: Record<string, unknown>, incoming: Record<string, unknown>) {
  return Object.fromEntries(Object.keys(incoming).map(key => [key, key in stored || !same(shown[key], incoming[key]) ? incoming[key] : undefined]));
}

/** Checks a few preferences on their own. `null` clears one; fields of the appearance that are not named keep their value. */
export function parsePreferencePatch(input: unknown, shown: Preferences): Record<string, unknown> {
  const wrong = (message: string) => Object.assign(new Error(message), { status: 400 });
  if (!input || typeof input !== "object" || Array.isArray(input)) throw wrong("Send the preferences to change as an object.");
  return Object.fromEntries(Object.entries(input).map(([key, value]) => {
    const rule: Rule | undefined = Object.hasOwn(PREFERENCES, key) ? PREFERENCES[key as PreferenceKey] : undefined;
    if (!rule || rule.scope === "workspace") throw wrong(`Unknown preference: ${key.slice(0, 80)}`);
    if (value === null) return [key, undefined];
    return [key, rule.schema.parse(key === "appearance" && typeof value === "object" ? { ...shown.appearance, ...value } : value)];
  }));
}
