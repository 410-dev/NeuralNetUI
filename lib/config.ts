import { normalizeSidebarPinned } from "./sidebar-nav.ts";
import { DEFAULT_APPEARANCE, DEFAULT_LOGIN_APPEARANCE, normalizeAppearance, normalizeLoginAppearance } from "./appearance";
import { readHiddenModelIds } from "./hidden-models";
import { DEFAULT_HARNESS_SETTINGS } from "./harness";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { AppConfig, CompactedEditMode, ConnectionConfig, MessageEditMode, ConnectionDriver, ModelConfig, PublicConfig, ReasoningPreset, ToolSettings } from "./types";
import type { AuthUser } from "./auth";
import { readUserPreferences, updateUserPreferences } from "./auth";
import { normalizeRepetitionSettings } from "./repetition";
import { planDisabledToolIds, planModelWeights } from "./plans";
import { managedToolsInstalled } from "./managed-tools";
import { hasTwoDecimalPlaces, MAX_MODEL_WEIGHT, modelAllowedByPlan } from "./plan-usage";
import { listMcpConnections, mcpEntitlement } from "./mcp";
import { accountLevels } from "./toolbox";
import { normalizeToolState, persistableToolState } from "./tools/state.ts";
import { dataDir, db } from "./database";
import { inferApiContextWindowTokens } from "./model-context";
import { mergeModelPresets } from "./model-edits";
import { salvageConfig } from "./config-recovery";
import { canPersonalizeSystemPrompt, MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH, readModelSystemPrompts } from "./system-prompt";
import { inferReasoning, normalizeReasoning, offeredPresets, presetVisibleTo } from "./reasoning-capabilities";
import { connectionRoot, envApiKey, resolveConnectionModels, scopedModelId } from "./connection-drivers";
import { DEFAULT_POLICIES, policiesFor } from "./policies";
import { normalizeSamplingParams, readPersonalSampling } from "./sampling-params";

// Out-of-range or unreadable values are dropped rather than rejected, so an empty field always saves.
const samplingSchema = z.preprocess((value) => normalizeSamplingParams(value), z.object({ topK: z.number().optional(), repeatPenalty: z.number().optional(), presencePenalty: z.number().optional(), topP: z.number().optional(), minP: z.number().optional() }).optional()).optional();
const presetSchema = z.object({ id: z.string().min(1), name: z.string().min(1), kind: z.enum(["builtin", "custom"]), description: z.string().max(200).optional(), effort: z.string().optional(), systemPrompt: z.string().optional(), systemPromptMode: z.enum(["replace", "prepend", "append"]).default("append"), ownerId: z.string().optional(), global: z.boolean().optional(), samplingParams: samplingSchema });
const modelSchema = z.object({ id: z.string().min(1), name: z.string().min(1), sourceModel: z.string().min(1), description: z.string().optional(), systemPrompt: z.string().optional(), isAlias: z.boolean(), visible: z.boolean().default(true), reasoningSupported: z.boolean(), reasoningEfforts: z.array(z.string()).optional(), reasoningPresets: z.array(presetSchema), contextWindowTokens: z.number().int().positive().optional(), apiContextWindowTokens: z.number().int().positive().optional(), visionImageMode: z.enum(["original", "max-resolution"]).default("original"), visionMaxEdgePixels: z.number().int().min(128).max(8192).default(1024), imageGeneration: z.boolean().default(false), imageInput: z.boolean().default(true), ownerId: z.string().optional(), isPublic: z.boolean().optional(), connectionId: z.string().min(1).optional(), rememberReasoning: z.boolean().optional(), agentEnabled: z.boolean().optional(), systemPromptEditable: z.boolean().optional(), reasoningForceApi: z.boolean().optional(), thinkingTags: z.array(z.object({ start: z.string(), end: z.string() })).max(12).optional(), thinkingTagsCross: z.boolean().optional(), samplingParams: samplingSchema, samplingDefaults: samplingSchema, usageWeight: z.number().min(.01).max(MAX_MODEL_WEIGHT).refine(hasTwoDecimalPlaces).optional(), routerModel: z.boolean().optional(), routeDisplayNames: z.record(z.string().max(300), z.string().max(80)).optional() });
/** The NNUI Server driver was removed; its connections continue as OpenAI-compatible ones on the server's /v1 API. */
function migrateRemovedDriver(value: unknown) {
  if (!value || typeof value !== "object" || (value as { driver?: unknown }).driver !== "nnui") return value;
  const connection = value as Record<string, unknown>;
  const v1 = (url: unknown) => { try { return `${connectionRoot(String(url))}/v1`; } catch { return url; } };
  return { ...connection, driver: "openai", baseUrl: v1(connection.baseUrl), ...(Array.isArray(connection.backupUrls) ? { backupUrls: connection.backupUrls.map(v1) } : {}), ...(connection.name === "NNUI Server" ? { name: "OpenAI API" } : {}) };
}
const connectionSchema = z.preprocess(migrateRemovedDriver, z.object({ id: z.string().min(1), name: z.string().min(1), driver: z.enum(["openai", "lmstudio", "google", "anthropic", "lmf", "basalt", "strata"]), baseUrl: z.string().url(), backupUrls: z.preprocess((value) => Array.isArray(value) ? value.map((item) => typeof item === "string" ? item.trim() : item).filter((item) => item !== "") : value, z.array(z.string().url()).max(16)).optional(), apiKey: z.string(), clearApiKey: z.boolean().optional(), disabled: z.boolean().optional(), maxResidentModels: z.number().int().min(0).max(128).default(0), modelWaitPolicy: z.enum(["capacity", "serial"]).default("capacity"), maxConcurrentRequests: z.number().int().min(0).max(64).optional(), lmfCacheDiscount: z.boolean().optional(), lmfCacheDiscountPercent: z.number().int().min(0).max(100).optional(), lmfSessionTtlHours: z.number().int().min(1).max(8760).optional(), models: z.array(modelSchema).default([]) }));

export const DEFAULT_TOOL_SETTINGS: ToolSettings = { maxToolRounds: 8, maxMultipleChoiceQuestions: 3, maxAttachmentsPerMessage: 12, textDownloadLimitMb: 1, textCharacterLimit: 24_000, imageDownloadLimitMb: 10, imageUploadLimitMb: 20, pdfSizeLimitMb: 25, pdfPageLimit: 100, pdfTextCharacterLimit: 100_000, pdfVisionPageLimit: 6, pdfProcessingTimeoutSeconds: 30, temporaryFileTtlMinutes: 60, orphanUploadTtlHours: 24 };
const toolSettingsSchema = z.object({ maxToolRounds: z.number().int().min(1).max(10_000), maxMultipleChoiceQuestions: z.number().int().min(1).max(10).default(DEFAULT_TOOL_SETTINGS.maxMultipleChoiceQuestions), maxAttachmentsPerMessage: z.number().int().min(1).max(50), textDownloadLimitMb: z.number().min(0.0625).max(10), textCharacterLimit: z.number().int().min(1_000).max(1_000_000), imageDownloadLimitMb: z.number().min(1).max(50), imageUploadLimitMb: z.number().min(1).max(50), pdfSizeLimitMb: z.number().min(1).max(100), pdfPageLimit: z.number().int().min(1).max(500), pdfTextCharacterLimit: z.number().int().min(1_000).max(1_000_000), pdfVisionPageLimit: z.number().int().min(0).max(20), pdfProcessingTimeoutSeconds: z.number().int().min(5).max(120), temporaryFileTtlMinutes: z.number().int().min(5).max(1_440), orphanUploadTtlHours: z.number().min(1).max(168) }).default(DEFAULT_TOOL_SETTINGS);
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
  greetings: z.object({
    ko: z.partialRecord(z.enum(["earlyDawn", "morning", "midday", "afternoon", "evening", "night", "lateNight"]), z.array(z.string().max(200)).max(5)).optional(),
    en: z.partialRecord(z.enum(["earlyDawn", "morning", "midday", "afternoon", "evening", "night", "lateNight"]), z.array(z.string().max(200)).max(5)).optional(),
  }).default({}),
  reasoningNotes: z.record(z.string(), z.string().max(200)).default({}),
}).default(DEFAULT_APPEARANCE);
const preferencesSchema = z.object({ sendReasoningToModel: z.boolean(), exportReasoning: z.boolean(), messageEditMode: z.enum(["truncate", "in_place", "ask"]).optional(), compactedEditMode: z.enum(["edit_summary", "ignore", "ask"]).optional(), language: z.enum(["en", "ko"]).default("en"), onDemand: z.boolean().default(false), showModelIdentifiers: z.boolean().default(true), renderStrikethrough: z.boolean().default(true), defaultModelId: z.string().min(1).optional(), defaultReasoningPresetId: z.string().min(1).optional(), aliasBaseModelIds: z.record(z.string().min(1), z.string().min(1)).default({}), modelSamplingParams: z.preprocess((value) => value === undefined ? undefined : readPersonalSampling(value), z.record(z.string(), z.object({ base: z.record(z.string(), z.number()).optional(), presets: z.record(z.string(), z.record(z.string(), z.number())).optional() })).optional()).optional(), modelSystemPrompts: z.record(z.string().min(1), z.string().max(MAX_SYSTEM_PROMPT_OVERRIDE_LENGTH)).optional(), hiddenModelIds: z.array(z.string().min(1).max(500)).max(1000).optional(), appearance: appearanceSchema }).default({ sendReasoningToModel: false, exportReasoning: true, language: "en", onDemand: false, showModelIdentifiers: true, renderStrikethrough: true, aliasBaseModelIds: {}, appearance: DEFAULT_APPEARANCE });
const harnessSettingsValuesSchema = z.object({
  contextMode: z.enum(["rolling", "compacting"]), dropDetailsFirst: z.boolean().default(false), maxOutputTokens: z.number().int().min(0).max(1_000_000).default(0),
  resumePrompt: z.string().trim().min(1).max(32000).default(DEFAULT_HARNESS_SETTINGS.resumePrompt),
  maxCompactionResumes: z.number().int().min(0).max(100).default(DEFAULT_HARNESS_SETTINGS.maxCompactionResumes),
  compactThreshold: z.number().int().min(10).max(95),
  compactKeepTurns: z.number().int().min(0).max(20).default(DEFAULT_HARNESS_SETTINGS.compactKeepTurns),
  compactModelId: z.string().max(500), compactEffort: z.string().max(40), compactPrompt: z.string().trim().min(1).max(32000),
  compactPromptPosition: z.enum(["before", "after"]).default(DEFAULT_HARNESS_SETTINGS.compactPromptPosition),
  titleEnabled: z.boolean(), titleTiming: z.enum(["before", "after"]), titleModelId: z.string().max(500),
  titleEffort: z.string().max(40), titlePrompt: z.string().trim().min(1).max(32000),
  artifactAutoSaveToStorage: z.boolean().default(DEFAULT_HARNESS_SETTINGS.artifactAutoSaveToStorage),
  repetitionDetection: z.unknown().optional().transform(normalizeRepetitionSettings),
  browserRender: z.boolean().default(DEFAULT_HARNESS_SETTINGS.browserRender),
  browserStealth: z.boolean().default(DEFAULT_HARNESS_SETTINGS.browserStealth),
  browserIdleMinutes: z.number().int().min(1).max(240).default(DEFAULT_HARNESS_SETTINGS.browserIdleMinutes),
  browserMaxSessions: z.number().int().min(1).max(64).default(DEFAULT_HARNESS_SETTINGS.browserMaxSessions),
  youtubeMaxChars: z.number().int().min(2000).max(500000).default(DEFAULT_HARNESS_SETTINGS.youtubeMaxChars),
  youtubePreferredLanguages: z.array(z.string().trim().min(1).max(20)).max(20).default(DEFAULT_HARNESS_SETTINGS.youtubePreferredLanguages),
  youtubeMaxDownloadMb: z.number().int().min(1).max(1024 * 1024).default(DEFAULT_HARNESS_SETTINGS.youtubeMaxDownloadMb),
  roleTurnsEnabled: z.boolean().default(DEFAULT_HARNESS_SETTINGS.roleTurnsEnabled),
});
const harnessSettingsSchema = z.preprocess((value) => {
  if (value === undefined || value === null) return DEFAULT_HARNESS_SETTINGS;
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const raw = value as Record<string, unknown>;
  // A short-lived build stored Drop Details as its own mode, whose fallback was rolling.
  const record = raw.contextMode === "dropping" ? { ...raw, contextMode: "rolling", dropDetailsFirst: true } : raw;
  return record;
}, harnessSettingsValuesSchema);
const loginAppearanceSchema = z.object({
  accentPalette: z.enum(["blue", "violet", "teal", "amber", "rose", "graphite", "custom"]).default(DEFAULT_LOGIN_APPEARANCE.accentPalette),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).default(DEFAULT_LOGIN_APPEARANCE.accentColor),
}).default(DEFAULT_LOGIN_APPEARANCE);
const userStorageSettingsSchema = z.object({ defaultQuotaBytes: z.number().int().min(1024 * 1024).max(10 * 1024 ** 4).default(512 * 1024 * 1024), defaultTrashQuotaBytes: z.number().int().min(1024 * 1024).max(20 * 1024 ** 4).default(1024 * 1024 * 1024), trashRetentionDays: z.number().int().min(1).max(60).default(60) }).default({ defaultQuotaBytes: 512 * 1024 * 1024, defaultTrashQuotaBytes: 1024 * 1024 * 1024, trashRetentionDays: 60 });
const policiesSchema = z.object({ chatsCountTowardStorage: z.boolean().default(true), allowChatExport: z.boolean().nullable().default(null), allowStorageExport: z.boolean().nullable().default(null), allowStorageDownload: z.boolean().nullable().default(null), showTrash: z.boolean().default(false), signup: z.enum(["blocked", "request", "open"]).default("blocked") }).default(DEFAULT_POLICIES);
export const configSchema = z.object({ connections: z.array(connectionSchema).min(1).max(32), profile: z.object({ name: z.string().min(1) }), preferences: preferencesSchema, loginAppearance: loginAppearanceSchema, showModelWeights: z.boolean().default(false), organizationMode: z.boolean().default(false), policies: policiesSchema, showModelConnectionNames: z.boolean().default(false), samplingUserEditable: z.boolean().default(false), userStorageSettings: userStorageSettingsSchema, toolSettings: toolSettingsSchema, harnessSettings: harnessSettingsSchema, models: z.array(modelSchema) });

const defaults: AppConfig = { connections: [{ id: "openai-default", name: "OpenAI API", driver: "openai", baseUrl: "http://localhost:8888/v1", apiKey: "", models: [] }], profile: { name: "User" }, preferences: { sendReasoningToModel: false, exportReasoning: true, language: "en", onDemand: false, showModelIdentifiers: true, renderStrikethrough: true, appearance: DEFAULT_APPEARANCE }, loginAppearance: DEFAULT_LOGIN_APPEARANCE, showModelWeights: false, organizationMode: false, policies: DEFAULT_POLICIES, showModelConnectionNames: false, userStorageSettings: { defaultQuotaBytes: 512 * 1024 * 1024, defaultTrashQuotaBytes: 1024 * 1024 * 1024, trashRetentionDays: 60 }, toolSettings: DEFAULT_TOOL_SETTINGS, models: [] };
const configPath = path.join(dataDir, "config.json");

function normalizeConfig(config: AppConfig): AppConfig {
  const edited = new Map(config.models.filter((model) => !model.isAlias && model.connectionId).map((model) => [`${model.connectionId}\0${model.id}`, model]));
  const connections = config.connections.map((connection) => ({ ...connection, models: connection.models.filter((model) => !model.isAlias).map((model) => normalizeReasoning({ ...model, ...(edited.get(`${connection.id}\0${model.id}`) ?? edited.get(`${connection.id}\0${scopedModelId(model.id, connection.id)}`)), connectionId: connection.id })) }));
  return { ...config, connections, models: resolveConnectionModels(connections, config.models.filter((model) => model.isAlias), config.models.map((model) => model.id)) };
}

function migrateConfig(input: unknown): AppConfig {
  const current = configSchema.safeParse(input); if (current.success) return normalizeConfig(current.data);
  const legacy = z.object({ server: z.object({ baseUrl: z.string().url(), apiKey: z.string() }), profile: z.object({ name: z.string().min(1) }), preferences: preferencesSchema, toolSettings: toolSettingsSchema, harnessSettings: harnessSettingsSchema, models: z.array(modelSchema) }).safeParse(input);
  if (!legacy.success) throw current.error;
  const connection: ConnectionConfig = { id: "openai-default", name: "OpenAI API", driver: "openai", ...legacy.data.server, models: legacy.data.models.filter((model) => !model.isAlias).map((model) => ({ ...model, connectionId: "openai-default" })) };
  const aliases = legacy.data.models.filter((model) => model.isAlias).map((model) => ({ ...model, connectionId: "openai-default" }));
  return normalizeConfig({ connections: [connection], profile: legacy.data.profile, preferences: legacy.data.preferences, loginAppearance: DEFAULT_LOGIN_APPEARANCE, showModelWeights: false, organizationMode: false, policies: DEFAULT_POLICIES, showModelConnectionNames: false, userStorageSettings: { defaultQuotaBytes: 512 * 1024 * 1024, defaultTrashQuotaBytes: 1024 * 1024 * 1024, trashRetentionDays: 60 }, toolSettings: legacy.data.toolSettings, harnessSettings: legacy.data.harnessSettings, models: aliases });
}

function claimLegacyCustomizations(config: AppConfig) {
  const owner = db.prepare("SELECT id FROM users WHERE role = 'superadmin' ORDER BY created_at LIMIT 1").get() as { id: string } | undefined;
  if (!owner) return { config, changed: false }; let changed = false;
  for (const model of config.models) { if (model.isAlias && !model.ownerId) { model.ownerId = owner.id; model.isPublic = false; changed = true; } for (const preset of model.reasoningPresets) if (preset.kind === "custom" && !preset.ownerId) { preset.ownerId = owner.id; changed = true; } }
  return { config, changed };
}

async function readLegacyConfig(filePath: string) { try { return migrateConfig(JSON.parse(await fs.readFile(filePath, "utf8"))); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Unable to read legacy config at ${filePath}`, error); } return undefined; }

export async function readConfig(): Promise<AppConfig> {
  const stored = db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string } | undefined;
  if (!stored) return writeConfig(claimLegacyCustomizations((await readLegacyConfig(configPath)) || structuredClone(defaults)).config);
  let raw: unknown;
  try { raw = JSON.parse(stored.value); } catch { raw = undefined; }
  try {
    const claimed = claimLegacyCustomizations(migrateConfig(raw));
    if (claimed.changed || !(raw as { connections?: unknown }).connections) await writeConfig(claimed.config);
    return claimed.config;
  } catch (error) { return rescuedConfig(stored.value, raw, error); }
}

/** The last stored text that was refused, so its copy and its log line are made once and not at every request. */
let refused: { text: string; config: AppConfig } | undefined;
/**
 * Stored settings this version refuses. They are never written over from here: a fault in the checks once replaced a
 * server's connections and models with the defaults. The readable part is used, the database keeps what it has, and a
 * copy is set aside because the next save from the settings screen stores the readable part only.
 */
async function rescuedConfig(text: string, raw: unknown, error: unknown): Promise<AppConfig> {
  if (refused?.text === text) return structuredClone(refused.config);
  const copy = path.join(dataDir, `config-refused-${createHash("sha256").update(text).digest("hex").slice(0, 12)}.json`);
  await fs.writeFile(copy, text, { mode: 0o600, flag: "wx" }).catch(failure => { if ((failure as NodeJS.ErrnoException).code !== "EEXIST") throw failure; });
  const rescued = salvageConfig(raw, defaults, value => { const result = configSchema.safeParse(value); return result.success ? { success: true, data: result.data } : { success: false, issues: result.error.issues.map(issue => ({ path: [...issue.path] })) }; });
  if (!rescued) { console.error(`The stored settings cannot be read and were left as they are (copy: ${copy}).`, error); throw new Error("The stored settings cannot be read. They were not changed; see the server log."); }
  console.error(`Stored settings had values this version refuses; using defaults for ${rescued.replaced.join(", ")}. The stored settings were not changed (copy: ${copy}).`);
  const config = claimLegacyCustomizations(normalizeConfig(rescued.config as AppConfig)).config;
  refused = { text, config };
  return structuredClone(config);
}

export async function writeConfig(input: unknown): Promise<AppConfig> {
  const parsed = normalizeConfig(configSchema.parse(input));
  db.transaction(() => {
    const activeOver = db.prepare(`SELECT u.username FROM users u WHERE u.storage_quota_uses_default=1 AND (SELECT COALESCE(SUM(size),0) FROM uploads WHERE user_id=u.id AND deleted_at IS NULL)>? LIMIT 1`).get(parsed.userStorageSettings.defaultQuotaBytes) as {username:string}|undefined;
    if(activeOver)throw Object.assign(new Error(`The active storage default is below ${activeOver.username}'s current usage.`),{status:409});
    const trashOver = db.prepare(`SELECT u.username FROM users u WHERE u.trash_quota_uses_default=1 AND (SELECT COALESCE(SUM(size),0) FROM uploads WHERE user_id=u.id AND deleted_at IS NOT NULL)>? LIMIT 1`).get(parsed.userStorageSettings.defaultTrashQuotaBytes) as {username:string}|undefined;
    if(trashOver)throw Object.assign(new Error(`The trash storage default is below ${trashOver.username}'s current usage.`),{status:409});
    db.prepare(`INSERT INTO app_config(id, value, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify(parsed),new Date().toISOString());
    db.prepare("UPDATE users SET storage_quota_bytes=?,updated_at=? WHERE storage_quota_uses_default=1").run(parsed.userStorageSettings.defaultQuotaBytes,new Date().toISOString());
    db.prepare("UPDATE users SET trash_quota_bytes=?,updated_at=? WHERE trash_quota_uses_default=1").run(parsed.userStorageSettings.defaultTrashQuotaBytes,new Date().toISOString());
  })();
  return parsed;
}
function isAdmin(user: AuthUser) { return user.role === "admin" || user.role === "superadmin"; }
export function canUseModel(model: ModelConfig, user: AuthUser) { return !model.isAlias || !model.ownerId || model.ownerId === user.id || model.isPublic === true; }
function visiblePreset(preset: ReasoningPreset, user: AuthUser) { return presetVisibleTo(preset, user.id); }

export function publicConfig(config: AppConfig, user: AuthUser): PublicConfig {
  const rawAliasBases = user.preferences.aliasBaseModelIds && typeof user.preferences.aliasBaseModelIds === "object" && !Array.isArray(user.preferences.aliasBaseModelIds) ? user.preferences.aliasBaseModelIds as Record<string, unknown> : config.preferences.aliasBaseModelIds || {};
  const aliasBaseModelIds = Object.fromEntries(Object.entries(rawAliasBases).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  const preferences: AppConfig["preferences"] = { ...config.preferences, sendReasoningToModel: typeof user.preferences.sendReasoningToModel === "boolean" ? user.preferences.sendReasoningToModel : config.preferences.sendReasoningToModel, exportReasoning: typeof user.preferences.exportReasoning === "boolean" ? user.preferences.exportReasoning : config.preferences.exportReasoning, messageEditMode: ["truncate", "in_place", "ask"].includes(String(user.preferences.messageEditMode)) ? user.preferences.messageEditMode as MessageEditMode : "ask", compactedEditMode: ["edit_summary", "ignore", "ask"].includes(String(user.preferences.compactedEditMode)) ? user.preferences.compactedEditMode as CompactedEditMode : "ask", language: user.preferences.language === "ko" || user.preferences.language === "en" ? user.preferences.language : config.preferences.language, showModelIdentifiers: typeof user.preferences.showModelIdentifiers === "boolean" ? user.preferences.showModelIdentifiers : config.preferences.showModelIdentifiers, renderStrikethrough: typeof user.preferences.renderStrikethrough === "boolean" ? user.preferences.renderStrikethrough : config.preferences.renderStrikethrough, defaultModelId: typeof user.preferences.defaultModelId === "string" ? user.preferences.defaultModelId : undefined, defaultReasoningPresetId: typeof user.preferences.defaultReasoningPresetId === "string" ? user.preferences.defaultReasoningPresetId : undefined, aliasBaseModelIds, appearance: normalizeAppearance((user.preferences.appearance as Partial<typeof DEFAULT_APPEARANCE>) || config.preferences.appearance), enabledTools: persistableToolState(normalizeToolState(user.preferences.enabledTools)), modelSystemPrompts: readModelSystemPrompts(user.preferences), modelSamplingParams: readPersonalSampling(user.preferences.modelSamplingParams), hiddenModelIds: readHiddenModelIds(user.preferences) };
  // A served model that does not allow prompt editing keeps its system prompt from standard accounts entirely.
  const hiddenPrompt = (model: ModelConfig) => canPersonalizeSystemPrompt(model, user.role) ? {} : { systemPrompt: undefined };
  const planRow=user.planId?db.prepare("SELECT served_model_ids AS ids FROM plans WHERE id=?").get(user.planId) as {ids:string}|undefined:undefined;
  let planModels:string[]=[];try{const parsed=planRow?JSON.parse(planRow.ids):[];planModels=Array.isArray(parsed)?parsed.filter((value):value is string=>typeof value==="string"):[];}catch{/* malformed plans expose no chat models until an administrator saves them */}
  const planAllows=(model:ModelConfig)=>modelAllowedByPlan(planModels,model.id,model.sourceModel);
  const exposeAllModels=isAdmin(user);
  const harnessSettings = config.harnessSettings;
  // Weight badges are a workspace switch; while it is off no account receives plan weights.
  const badges = config.showModelWeights === true;
  const weights = badges ? planModelWeights(user.id) : {};
  const chargeId = (model: ModelConfig) => model.isAlias ? config.models.find(item => !item.isAlias && (item.id === model.sourceModel || item.sourceModel === model.sourceModel))?.id || model.sourceModel : model.id;
  const modelWeights = badges ? Object.fromEntries(config.models.map(model => [model.id, weights[chargeId(model)] || 1]).filter(([, weight]) => weight !== 1)) : undefined;
  return { ...config, ...(modelWeights ? { modelWeights } : {}), planModelIds:planModels, planDisabledToolIds:planDisabledToolIds(user.id), managedTools:managedToolsInstalled(user.id), toolLevels:accountLevels(user.id), harnessSettings, loginAppearance: normalizeLoginAppearance(config.loginAppearance), profile: { name: user.displayName }, preferences, models: config.models.filter((model) => canUseModel(model, user)&&(exposeAllModels||planAllows(model))).map((model) => ({ ...model, ...hiddenPrompt(model), reasoningPresets: offeredPresets(model, model.reasoningPresets.filter((preset) => visiblePreset(preset, user))) })), connections: config.connections.map((connection) => ({ ...connection, models: connection.models.filter(model=>exposeAllModels||planAllows(model)).map((model) => ({ ...model, ...hiddenPrompt(model), reasoningPresets: model.reasoningPresets.filter((preset) => visiblePreset(preset, user)) })), apiKey: "", hasApiKey: Boolean(!connection.clearApiKey && (connection.apiKey || envApiKey(connection.driver))) })), userPolicies:policiesFor(config,user.role),mcpConnections:listMcpConnections(user.id),mcpEntitlement:mcpEntitlement(user.id), account: { id: user.id, username: user.username, displayName: user.displayName, role: user.role, canAudit:user.canAudit, ...(user.planId ? { planId:user.planId } : {}) } };
}

/** Hidden models are an account's own choice and never become a workspace default. */
function withoutHidden<T extends { hiddenModelIds?: unknown }>(preferences: T): Omit<T, "hiddenModelIds"> { const { hiddenModelIds: _hidden, ...rest } = preferences; return rest; }

/** Preferences that have a workspace value: what an account gets until it chooses its own. */
const SHARED_PREFERENCES = ["sendReasoningToModel", "exportReasoning", "language", "onDemand", "showModelIdentifiers", "renderStrikethrough", "aliasBaseModelIds", "appearance"] as const;

/** The configuration as "global settings" shows it: workspace values instead of the administrator's own. */
export function globalConfig(config: AppConfig, user: AuthUser): PublicConfig {
  const own = publicConfig(config, user);
  const shared = Object.fromEntries(SHARED_PREFERENCES.filter(key => config.preferences[key] !== undefined).map(key => [key, config.preferences[key]]));
  return { ...own, preferences: { ...own.preferences, hiddenModelIds: [], modelSystemPrompts: {}, modelSamplingParams: undefined, ...shared, appearance: normalizeAppearance(config.preferences.appearance) } };
}

/**
 * What an account keeps of a save: only preferences it changed. One it never touched stays unset, so it goes on
 * following the workspace value when an administrator changes that.
 */
function changedPreferences(stored: Record<string, unknown>, shown: Record<string, unknown>, incoming: Record<string, unknown>) {
  const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
  return Object.fromEntries(Object.keys(incoming).map(key => [key, key in stored || !same(shown[key], incoming[key]) ? incoming[key] : undefined]));
}

/**
 * "personal": the account's own preferences and custom models, for administrators as for everyone. "global": the
 * workspace, leaving the administrator's own preferences alone. Without a scope both are written, as older API
 * clients expect.
 */
export type ConfigScope = "personal" | "global" | undefined;

export async function writeConfigForUser(input: unknown, user: AuthUser, scope?: ConfigScope): Promise<AppConfig> {
  const incoming = normalizeConfig(configSchema.parse(input)); const current = await readConfig(); const administrator = isAdmin(user), admin = administrator && scope !== "personal";
  // An account's own prompt is kept only for models it may personalize: those that allow it, or any for an administrator.
  const personalizable = new Set(current.models.filter(model => canUseModel(model, user) && canPersonalizeSystemPrompt(model, user.role)).map(model => model.id));
  const modelSystemPrompts = Object.fromEntries(Object.entries(incoming.preferences.modelSystemPrompts || {}).filter(([id, prompt]) => personalizable.has(id) && prompt.trim() !== ""));
  // Personal inference values change only while the administrator allows it; otherwise the stored ones stay.
  const modelSamplingParams = administrator || current.samplingUserEditable === true ? readPersonalSampling(incoming.preferences.modelSamplingParams) : readPersonalSampling(user.preferences.modelSamplingParams);
  if (scope !== "global") {
    const personal: Record<string, unknown> = { modelSystemPrompts, modelSamplingParams, hiddenModelIds: readHiddenModelIds(incoming.preferences as Record<string, unknown>), sendReasoningToModel: incoming.preferences.sendReasoningToModel, exportReasoning: incoming.preferences.exportReasoning, messageEditMode: incoming.preferences.messageEditMode, compactedEditMode: incoming.preferences.compactedEditMode, language: incoming.preferences.language, showModelIdentifiers: incoming.preferences.showModelIdentifiers, renderStrikethrough: incoming.preferences.renderStrikethrough, defaultModelId: incoming.preferences.defaultModelId, defaultReasoningPresetId: incoming.preferences.defaultReasoningPresetId, aliasBaseModelIds: incoming.preferences.aliasBaseModelIds || {}, appearance: incoming.preferences.appearance };
    const stored = readUserPreferences(user.id);
    updateUserPreferences(user.id, incoming.profile.name, scope === "personal" ? changedPreferences(stored, publicConfig(current, { ...user, preferences: stored }).preferences as unknown as Record<string, unknown>, personal) : personal);
  }
  const mergePrivatePresets = (existing: ModelConfig, candidate?: ModelConfig) => mergeModelPresets(existing, candidate, user.id, admin);
  if (!admin) {
    // Served models, including their reasoning templates, are an administrator's to shape. A
    // standard account only owns its aliases, so everything else is carried over untouched.
    // Remembering reasoning is an administrator's per-model choice, so an owner's save keeps whatever was set.
    // An administrator's personal save must not lose what they set on their own custom model in the global settings.
    const administratorFields = (id: string) => { const previous = administrator ? current.models.find((item) => item.isAlias && item.id === id) : undefined; return { systemPromptEditable: previous?.systemPromptEditable, agentEnabled: previous?.agentEnabled, thinkingTags: previous?.thinkingTags, thinkingTagsCross: previous?.thinkingTagsCross }; };
    const aliases = current.models.filter((model) => model.isAlias && model.ownerId !== user.id).concat(incoming.models.filter((model) => model.isAlias && (!model.ownerId || model.ownerId === user.id)).map((model) => ({ ...model, ownerId: user.id, rememberReasoning: current.models.find((item) => item.isAlias && item.id === model.id)?.rememberReasoning, ...administratorFields(model.id), samplingParams: current.models.find((item) => item.isAlias && item.id === model.id)?.samplingParams, reasoningPresets: model.reasoningPresets.map((preset) => preset.kind === "custom" ? { ...preset, ownerId: user.id, global: undefined, samplingParams: current.models.find((item) => item.isAlias && item.id === model.id)?.reasoningPresets.find((item) => item.id === preset.id)?.samplingParams } : preset) })));
    return writeConfig({ ...current, models: aliases });
  }
  const existing = new Map(current.connections.map((connection) => [connection.id, connection]));
  const connections = incoming.connections.map((connection) => { const previous = existing.get(connection.id); return { ...connection, apiKey: connection.clearApiKey ? "" : connection.apiKey || previous?.apiKey || "", models: connection.models.map((model) => mergePrivatePresets(previous?.models.find((item) => item.id === model.id) || model, model)) }; });
  const incomingAliases = incoming.models.filter((model) => model.isAlias).map((model) => { const previous = current.models.find((item) => item.isAlias && item.id === model.id); return mergePrivatePresets(previous || model, { ...model, ownerId: previous?.ownerId || user.id }); });
  const protectedAliases = current.models.filter((model) => model.isAlias && model.ownerId && model.ownerId !== user.id && !incomingAliases.some((candidate) => candidate.id === model.id));
  const aliasesById = new Map(incomingAliases.map((model) => [model.id, model]));
  const orderedIncoming = incoming.models.map((model) => model.isAlias ? aliasesById.get(model.id) : connections.find(c => c.id === model.connectionId)?.models.find(m => m.id === model.id)).filter((model): model is ModelConfig => Boolean(model));
  return writeConfig({ ...incoming, connections, models: [...orderedIncoming, ...protectedAliases], profile: current.profile, preferences: scope === "global" ? { ...current.preferences, ...Object.fromEntries(SHARED_PREFERENCES.filter(key => incoming.preferences[key] !== undefined).map(key => [key, incoming.preferences[key]])) } : { ...withoutHidden(current.preferences), ...withoutHidden(incoming.preferences) } });
}

export function inferModel(input: string | Record<string, unknown>, driver: ConnectionDriver = "openai", connectionId?: string): ModelConfig {
  const record = typeof input === "string" ? {} : input; const rawId = typeof input === "string" ? input : String(record.key || record.id || "");
  // Gemini lists models as "models/<id>"; requests take the bare id.
  const modelId = driver === "google" ? rawId.replace(/^models\//, "") : rawId; const id = modelId.toLowerCase();
  const knownQwen = /qwen3\.8/i.test(modelId);
  const capability = inferReasoning(record, modelId, driver);
  const knownGemma = /gemma4.*31b/i.test(modelId);
  const friendlyName = typeof record.display_name === "string" ? record.display_name : knownQwen ? "Qwen3.8 27B" : knownGemma ? "Gemma 4 31B" : driver === "google" || driver === "anthropic" ? modelId.split("-").filter(Boolean).join(" ").replace(/\b\w/g, (c) => c.toUpperCase()) : modelId.split(/[\/_-]/).filter(Boolean).slice(-2).join(" ").replace(/\b\w/g, (c) => c.toUpperCase());
  const sourceModel = driver === "openai" && knownQwen && /esatapedico/i.test(modelId) ? `${modelId}:Qwen3.8-27B-NVFP4-MTP-HIGH` : driver === "openai" && knownGemma && record.quant ? `${modelId}:${String(record.quant)}` : modelId;
  const provider = driver === "lmstudio" ? "LM Studio" : driver === "google" ? "Google Gemini API" : driver === "anthropic" ? "Anthropic API" : driver === "lmf" ? "LMFuseFramework" : driver === "basalt" ? "Basalt" : driver === "strata" ? "Strata" : "OpenAI API";
  const imageGeneration = driver === "openai" && /(?:^|[/:])gpt-image-2(?:$|-)/i.test(modelId);
  // Defaults the detection step read from the server start as the model's values; nothing is filled in when they could not be read.
  const samplingDefaults = normalizeSamplingParams(record._samplingDefaults);
  return normalizeReasoning({ id: modelId, name: friendlyName, sourceModel, description: `${imageGeneration ? "Image" : "Language"} model from ${provider}`, isAlias: false, visible: true, ...capability, apiContextWindowTokens: inferApiContextWindowTokens(record), visionImageMode: "original", visionMaxEdgePixels: 1024, imageGeneration, imageInput: true, connectionId, reasoningPresets: [], ...(driver === "lmf" && modelId === "auto" ? { routerModel: true } : {}), ...(samplingDefaults ? { samplingDefaults, samplingParams: { ...samplingDefaults } } : {}) });
}
