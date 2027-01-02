import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { aliasBaseModel } from "./alias-base-model";
import { DEFAULT_APPEARANCE, DEFAULT_LOGIN_APPEARANCE, normalizeLoginAppearance } from "./appearance";
import { accountById, AuthError, logAdminAudit, mergeUserPreferences, readUserPreferences, type AuthUser } from "./auth";
import { salvageConfig } from "./config-recovery";
import { CONNECTION_DRIVERS, connectionRoot, envApiKey, resolveConnectionModels, scopedModelId } from "./connection-drivers";
import { assertModelLimits, keepPlaces, ownedCustomModel, privateModelId, withUniqueAliases } from "./custom-model-rules";
import { CUSTOM_MODELS_MARK, customModelRows, forgetContextWindows, measuredContextWindows, storeCustomModels, storeOwnModels, type CustomModelRow } from "./custom-models";
import { dataDir, db } from "./database";
import { DEFAULT_HARNESS_SETTINGS } from "./harness";
import { managedToolsInstalled } from "./managed-tools";
import { listMcpConnections, mcpEntitlement } from "./mcp";
import { inferApiContextWindowTokens } from "./model-context";
import { mergeModelPresets } from "./model-edits";
import { modelSchema } from "./model-schema";
import { modelAllowedByPlan } from "./plan-usage";
import { planDisabledToolIds, planModelWeights, planServedModelIds } from "./plans";
import { DEFAULT_POLICIES, policiesFor } from "./policies";
import { accountPreferences, changedPreferences, parsePreferencePatch, personalValues, preferencesSchema, sharedValues, workspacePreferences } from "./preferences";
import { inferReasoning, normalizeReasoning, offeredPresets, presetVisibleTo } from "./reasoning-capabilities";
import { normalizeRepetitionSettings } from "./repetition";
import { normalizeSamplingParams, readPersonalSampling } from "./sampling-params";
import { canPersonalizeSystemPrompt } from "./system-prompt";
import { accountLevels } from "./toolbox";
import { normalizeToolState, persistableToolState } from "./tools/state.ts";
import type { AppConfig, ConnectionConfig, ConnectionDriver, ModelConfig, PublicConfig, ToolSettings } from "./types";

/** The NNUI Server driver was removed; its connections continue as OpenAI-compatible ones on the server's /v1 API. */
function migrateRemovedDriver(value: unknown) {
  if (!value || typeof value !== "object" || (value as { driver?: unknown }).driver !== "nnui") return value;
  const connection = value as Record<string, unknown>;
  const v1 = (url: unknown) => { try { return `${connectionRoot(String(url))}/v1`; } catch { return url; } };
  return { ...connection, driver: "openai", baseUrl: v1(connection.baseUrl), ...(Array.isArray(connection.backupUrls) ? { backupUrls: connection.backupUrls.map(v1) } : {}), ...(connection.name === "NNUI Server" ? { name: "OpenAI API" } : {}) };
}
const backupUrlsSchema = z.preprocess(
  (value) => Array.isArray(value) ? value.map((item) => typeof item === "string" ? item.trim() : item).filter((item) => item !== "") : value,
  z.array(z.string().url()).max(16),
).optional();
const connectionSchema = z.preprocess(migrateRemovedDriver, z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  driver: z.enum(CONNECTION_DRIVERS),
  baseUrl: z.string().url(),
  backupUrls: backupUrlsSchema,
  apiKey: z.string(),
  clearApiKey: z.boolean().optional(),
  disabled: z.boolean().optional(),
  maxResidentModels: z.number().int().min(0).max(128).default(0),
  modelWaitPolicy: z.enum(["capacity", "serial"]).default("capacity"),
  maxConcurrentRequests: z.number().int().min(0).max(64).optional(),
  lmfCacheDiscount: z.boolean().optional(),
  lmfCacheDiscountPercent: z.number().int().min(0).max(100).optional(),
  lmfSessionTtlHours: z.number().int().min(1).max(8760).optional(),
  models: z.array(modelSchema).default([]),
}));

export const DEFAULT_TOOL_SETTINGS: ToolSettings = { maxToolRounds: 8, maxMultipleChoiceQuestions: 3, maxAttachmentsPerMessage: 12, textDownloadLimitMb: 1, textCharacterLimit: 24_000, imageDownloadLimitMb: 10, imageUploadLimitMb: 20, pdfSizeLimitMb: 25, pdfPageLimit: 100, pdfTextCharacterLimit: 100_000, pdfVisionPageLimit: 6, pdfProcessingTimeoutSeconds: 30, temporaryFileTtlMinutes: 60, orphanUploadTtlHours: 24 };
const toolSettingsSchema = z.object({ maxToolRounds: z.number().int().min(1).max(10_000), maxMultipleChoiceQuestions: z.number().int().min(1).max(10).default(DEFAULT_TOOL_SETTINGS.maxMultipleChoiceQuestions), maxAttachmentsPerMessage: z.number().int().min(1).max(50), textDownloadLimitMb: z.number().min(0.0625).max(10), textCharacterLimit: z.number().int().min(1_000).max(1_000_000), imageDownloadLimitMb: z.number().min(1).max(50), imageUploadLimitMb: z.number().min(1).max(50), pdfSizeLimitMb: z.number().min(1).max(100), pdfPageLimit: z.number().int().min(1).max(500), pdfTextCharacterLimit: z.number().int().min(1_000).max(1_000_000), pdfVisionPageLimit: z.number().int().min(0).max(20), pdfProcessingTimeoutSeconds: z.number().int().min(5).max(120), temporaryFileTtlMinutes: z.number().int().min(5).max(1_440), orphanUploadTtlHours: z.number().min(1).max(168) }).default(DEFAULT_TOOL_SETTINGS);
const workspacePreferencesSchema = preferencesSchema.default({ sendReasoningToModel: false, exportReasoning: true, language: "en", onDemand: false, showModelIdentifiers: true, renderStrikethrough: true, aliasBaseModelIds: {}, appearance: DEFAULT_APPEARANCE });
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
export const configSchema = z.object({ connections: z.array(connectionSchema).min(1).max(32), profile: z.object({ name: z.string().min(1) }), preferences: workspacePreferencesSchema, loginAppearance: loginAppearanceSchema, showModelWeights: z.boolean().default(false), organizationMode: z.boolean().default(false), policies: policiesSchema, showModelConnectionNames: z.boolean().default(false), samplingUserEditable: z.boolean().default(false), userStorageSettings: userStorageSettingsSchema, toolSettings: toolSettingsSchema, harnessSettings: harnessSettingsSchema, models: z.array(modelSchema) });

const defaults: AppConfig = { connections: [{ id: "openai-default", name: "OpenAI API", driver: "openai", baseUrl: "http://localhost:8888/v1", apiKey: "", models: [] }], profile: { name: "User" }, preferences: { sendReasoningToModel: false, exportReasoning: true, language: "en", onDemand: false, showModelIdentifiers: true, renderStrikethrough: true, appearance: DEFAULT_APPEARANCE }, loginAppearance: DEFAULT_LOGIN_APPEARANCE, showModelWeights: false, organizationMode: false, policies: DEFAULT_POLICIES, showModelConnectionNames: false, userStorageSettings: { defaultQuotaBytes: 512 * 1024 * 1024, defaultTrashQuotaBytes: 1024 * 1024 * 1024, trashRetentionDays: 60 }, toolSettings: DEFAULT_TOOL_SETTINGS, models: [] };
const configPath = path.join(dataDir, "config.json");

function normalizeConfig(config: AppConfig): AppConfig {
  const edited = new Map(config.models.filter((model) => !model.isAlias && model.connectionId).map((model) => [`${model.connectionId}\0${model.id}`, model]));
  const connections = config.connections.map((connection) => ({ ...connection, models: connection.models.filter((model) => !model.isAlias).map((model) => normalizeReasoning({ ...model, ...(edited.get(`${connection.id}\0${model.id}`) ?? edited.get(`${connection.id}\0${scopedModelId(model.id, connection.id)}`)), connectionId: connection.id })) }));
  return { ...config, connections, models: resolveConnectionModels(connections, config.models.filter((model) => model.isAlias), config.models.map((model) => model.id)) };
}

function migrateConfig(input: unknown): AppConfig {
  const current = configSchema.safeParse(input); if (current.success) return normalizeConfig(current.data);
  const legacy = z.object({ server: z.object({ baseUrl: z.string().url(), apiKey: z.string() }), profile: z.object({ name: z.string().min(1) }), preferences: workspacePreferencesSchema, toolSettings: toolSettingsSchema, harnessSettings: harnessSettingsSchema, models: z.array(modelSchema) }).safeParse(input);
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
const hasUnclaimed = (config: AppConfig) => config.models.some(model => model.isAlias && !model.ownerId || model.reasoningPresets.some(preset => preset.kind === "custom" && !preset.ownerId));

async function readLegacyConfig(filePath: string) { try { return migrateConfig(JSON.parse(await fs.readFile(filePath, "utf8"))); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error(`Unable to read legacy config at ${filePath}`, error); } return undefined; }

/** One stored custom model, or nothing when this version cannot read it. Its row then stays as it is. */
function readCustomModel(row: CustomModelRow): ModelConfig | undefined {
  try { return modelSchema.parse({ ...JSON.parse(row.value), id: row.id, ownerId: row.owner_id ?? undefined, isAlias: true }); } catch { return undefined; }
}
const isAliasEntry = (value: unknown): value is { id?: unknown } => Boolean(value && typeof value === "object" && (value as { isAlias?: unknown }).isAlias === true);

/** The stored model list with the custom models from their own table, each in its place. See lib/custom-models.ts for `inTable`. */
function withCustomModels(models: unknown[], rows: CustomModelRow[], inTable: boolean) {
  const placed = withUniqueAliases(models).map((model, place) => ({ model, place })).filter(({ model }) => !inTable || !isAliasEntry(model));
  const known = new Set(placed.map(({ model }) => isAliasEntry(model) ? model.id : undefined));
  for (const row of rows) {
    if (known.has(row.id)) continue;
    const model = readCustomModel(row);
    if (model) placed.push({ model, place: row.position }); else console.error(`The custom model ${row.id} cannot be read by this version and was left out.`);
  }
  return placed.sort((left, right) => left.place - right.place).map(({ model }) => model);
}
/** From now on the custom models in the table count, not their copy in the settings. Nothing else in the settings changes. */
function moveCustomModels(models: ModelConfig[]) {
  db.transaction(() => {
    storeCustomModels(models, () => true);
    db.prepare(`UPDATE app_config SET value = json_set(value, '$.${CUSTOM_MODELS_MARK}', json('true')) WHERE id = 1`).run();
  })();
}

/** The last settings read, with the stored text they came from: every request needs them, and checking them takes a while. */
let parsed: { text: string; rows: CustomModelRow[]; config: AppConfig } | undefined;
const sameRows = (left: CustomModelRow[], right: CustomModelRow[]) => left.length === right.length && left.every((row, index) => { const other = right[index]; return row.id === other.id && row.position === other.position && row.owner_id === other.owner_id && row.value === other.value; });
/** A copy down to each model, so that a caller may change what it gets, with the context lengths measured since the last save. */
function handOut(config: AppConfig): AppConfig {
  const measured = measuredContextWindows();
  const copy = (model: ModelConfig) => measured.has(model.id) && !model.isAlias ? { ...model, apiContextWindowTokens: measured.get(model.id) ?? undefined } : { ...model };
  return { ...config, connections: config.connections.map(connection => ({ ...connection, models: connection.models.map(model => ({ ...model })) })), models: config.models.map(copy) };
}

export async function readConfig(): Promise<AppConfig> {
  const stored = db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string } | undefined;
  if (!stored) return writeConfig(claimLegacyCustomizations((await readLegacyConfig(configPath)) || structuredClone(defaults)).config);
  const rows = customModelRows();
  if (parsed?.text === stored.value && sameRows(parsed.rows, rows)) return handOut(parsed.config);
  let raw: unknown;
  try { raw = JSON.parse(stored.value); } catch { raw = undefined; }
  const settings = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, inTable = settings[CUSTOM_MODELS_MARK] === true;
  if (Array.isArray(settings.models)) raw = { ...settings, models: withCustomModels(settings.models, rows, inTable) };
  let config: AppConfig;
  try {
    const claimed = claimLegacyCustomizations(migrateConfig(raw));
    config = claimed.config;
    if (claimed.changed || !settings.connections) return await writeConfig(config);
    if (!inTable) moveCustomModels(config.models);
  } catch (error) { config = await rescuedConfig(stored.value, raw, error); }
  // Entries without an owner get one as soon as there is a superadmin, which the stored text does not show.
  if (!hasUnclaimed(config)) parsed = { text: stored.value, rows, config };
  return handOut(config);
}

/** The last stored text that was refused, so its log line is written once and not at every request. */
let refusedText: string | undefined;
/**
 * Stored settings this version refuses. They are never written over from here: a fault in the checks once replaced a
 * server's connections and models with the defaults. The readable part is used, the database keeps what it has, and a
 * copy is set aside because the next save from the global settings stores the readable part only.
 */
async function rescuedConfig(text: string, raw: unknown, error: unknown): Promise<AppConfig> {
  const copy = path.join(dataDir, `config-refused-${createHash("sha256").update(text).digest("hex").slice(0, 12)}.json`);
  if (refusedText !== text) await fs.writeFile(copy, text, { mode: 0o600, flag: "wx" }).catch(failure => { if ((failure as NodeJS.ErrnoException).code !== "EEXIST") throw failure; });
  const rescued = salvageConfig(raw, defaults, value => { const result = configSchema.safeParse(value); return result.success ? { success: true, data: result.data } : { success: false, issues: result.error.issues.map(issue => ({ path: [...issue.path] })) }; });
  if (!rescued) { console.error(`The stored settings cannot be read and were left as they are (copy: ${copy}).`, error); throw new Error("The stored settings cannot be read. They were not changed; see the server log."); }
  if (refusedText !== text) console.error(`Stored settings had values this version refuses; using defaults for ${rescued.replaced.join(", ")}. The stored settings were not changed (copy: ${copy}).`);
  refusedText = text;
  return claimLegacyCustomizations(normalizeConfig(rescued.config as AppConfig)).config;
}

/** Stores the whole workspace, custom models included: one that is missing in `input` is deleted. */
export async function writeConfig(input: unknown): Promise<AppConfig> {
  const checked = configSchema.parse(input), next = normalizeConfig({ ...checked, models: withUniqueAliases(checked.models) });
  const { defaultQuotaBytes, defaultTrashQuotaBytes } = next.userStorageSettings;
  db.transaction(() => {
    const activeOver = db.prepare(`SELECT u.username FROM users u WHERE u.storage_quota_uses_default=1 AND (SELECT COALESCE(SUM(size),0) FROM uploads WHERE user_id=u.id AND deleted_at IS NULL)>? LIMIT 1`).get(defaultQuotaBytes) as {username:string}|undefined;
    if(activeOver)throw Object.assign(new Error(`The active storage default is below ${activeOver.username}'s current usage.`),{status:409});
    const trashOver = db.prepare(`SELECT u.username FROM users u WHERE u.trash_quota_uses_default=1 AND (SELECT COALESCE(SUM(size),0) FROM uploads WHERE user_id=u.id AND deleted_at IS NOT NULL)>? LIMIT 1`).get(defaultTrashQuotaBytes) as {username:string}|undefined;
    if(trashOver)throw Object.assign(new Error(`The trash storage default is below ${trashOver.username}'s current usage.`),{status:409});
    const stamp = new Date().toISOString();
    db.prepare(`INSERT INTO app_config(id, value, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(JSON.stringify({ ...next, [CUSTOM_MODELS_MARK]: true }), stamp);
    storeCustomModels(next.models, row => !readCustomModel(row));
    forgetContextWindows();
    db.prepare("UPDATE users SET storage_quota_bytes=?,updated_at=? WHERE storage_quota_uses_default=1").run(defaultQuotaBytes, stamp);
    db.prepare("UPDATE users SET trash_quota_bytes=?,updated_at=? WHERE trash_quota_uses_default=1").run(defaultTrashQuotaBytes, stamp);
  })();
  return next;
}

function isAdmin(user: AuthUser) { return user.role === "admin" || user.role === "superadmin"; }
export function canUseModel(model: ModelConfig, user: AuthUser) { return !model.isAlias || !model.ownerId || model.ownerId === user.id || model.isPublic === true; }
const isOwn = (model: ModelConfig, userId: string) => model.isAlias && model.ownerId === userId;

/**
 * The models an account gets to see: for a standard account those of its plan. A custom model counts as its base does,
 * because plans list served models only. One's own custom models are always there, if only to edit or delete them.
 */
export function modelsFor(config: AppConfig, user: AuthUser): ModelConfig[] {
  const plan = planServedModelIds(user.id);
  const allowed = (model: ModelConfig) => { const base = aliasBaseModel(model, config.models) || model; return modelAllowedByPlan(plan, base.id, base.sourceModel); };
  return config.models
    .filter(model => canUseModel(model, user) && (isAdmin(user) || isOwn(model, user.id) || allowed(model)))
    .map(model => visibleModel(model, user));
}
/** A model without other people's templates and, where its prompt may not be edited, without the prompt for standard accounts. */
const visibleModel = (model: ModelConfig, user: AuthUser): ModelConfig => ({
  ...model,
  ...(canPersonalizeSystemPrompt(model, user.role) ? {} : { systemPrompt: undefined }),
  reasoningPresets: model.reasoningPresets.filter(preset => presetVisibleTo(preset, user.id)),
});

/** Standard accounts need a connection's id, kind and state for the picker; names and addresses are the administrators'. */
function connectionsFor(config: AppConfig, user: AuthUser, models: ModelConfig[]): PublicConfig["connections"] {
  const shown = new Set(models.map(model => `${model.connectionId}\0${model.sourceModel}`));
  return config.connections.map((connection, index) => {
    const visible = connection.models.filter(model => shown.has(`${connection.id}\0${model.sourceModel || model.id}`)).map(model => visibleModel(model, user));
    if (isAdmin(user)) return { ...connection, models: visible, apiKey: "", hasApiKey: Boolean(!connection.clearApiKey && (connection.apiKey || envApiKey(connection.driver))) };
    const name = config.showModelConnectionNames ? connection.name : `Server ${index + 1}`;
    return { id: connection.id, name, driver: connection.driver, disabled: connection.disabled, baseUrl: "", apiKey: "", hasApiKey: false, models: visible };
  });
}

export function publicConfig(config: AppConfig, user: AuthUser): PublicConfig {
  const models = modelsFor(config, user), plan = planServedModelIds(user.id);
  // The picker finds a custom model's base by either name, so an allowed model is listed with both.
  const planModelIds = [...new Set([...plan, ...config.models.filter(model => !model.isAlias && modelAllowedByPlan(plan, model.id, model.sourceModel)).flatMap(model => [model.id, model.sourceModel])])];
  // Weight badges are a workspace switch; while it is off no account receives plan weights.
  const weights = config.showModelWeights === true ? planModelWeights(user.id) : undefined;
  const chargeId = (model: ModelConfig) => model.isAlias ? aliasBaseModel(model, config.models)?.id || model.sourceModel : model.id;
  const modelWeights = weights && Object.fromEntries(config.models.map(model => [model.id, weights[chargeId(model)] || 1]).filter(([, weight]) => weight !== 1));
  return {
    ...config,
    ...(modelWeights ? { modelWeights } : {}),
    planModelIds,
    planDisabledToolIds: planDisabledToolIds(user.id),
    managedTools: managedToolsInstalled(user.id),
    toolLevels: accountLevels(user.id),
    loginAppearance: normalizeLoginAppearance(config.loginAppearance),
    profile: { name: user.displayName },
    preferences: { ...accountPreferences(user.preferences, config.preferences), enabledTools: persistableToolState(normalizeToolState(user.preferences.enabledTools)) },
    models: models.map(model => ({ ...model, reasoningPresets: offeredPresets(model) })),
    connections: connectionsFor(config, user, models),
    userPolicies: policiesFor(config, user.role),
    mcpConnections: listMcpConnections(user.id),
    mcpEntitlement: mcpEntitlement(user.id),
    account: { id: user.id, username: user.username, displayName: user.displayName, role: user.role, canAudit: user.canAudit, ...(user.planId ? { planId: user.planId } : {}) },
    ...(isAdmin(user) ? { configRevision: configRevision(config, user) } : {}),
  };
}

/** The configuration as "global settings" shows it: workspace values instead of the administrator's own. */
export function globalConfig(config: AppConfig, user: AuthUser): PublicConfig {
  const own = publicConfig(config, user);
  return { ...own, preferences: workspacePreferences(own.preferences, config.preferences) };
}

/** Changes whenever something a global save would write over has changed: the settings, and the custom models this account sees. */
export function configRevision(config: AppConfig, user: AuthUser) {
  const stored = db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string } | undefined;
  const aliases = config.models.filter(model => model.isAlias && canUseModel(model, user));
  return createHash("sha256").update(stored?.value || "").update(JSON.stringify(aliases)).digest("hex").slice(0, 24);
}

/**
 * "personal": the account's own preferences and custom models, for administrators as for everyone. "global": the
 * workspace, leaving the administrator's own preferences alone. Without a scope an administrator writes both, as older
 * API clients expect; a standard account never has more than the personal one.
 */
export type ConfigScope = "personal" | "global" | undefined;

export async function writeConfigForUser(input: unknown, user: AuthUser, scope?: ConfigScope): Promise<AppConfig> {
  const current = await readConfig();
  if (!isAdmin(user) || scope === "personal") savePersonal(input, user, current);
  else await saveWorkspace(input, user, current, scope);
  return readConfig();
}

/** What an account may keep for itself: own prompts only for models it may personalize, inference values only while they are allowed. */
function permittedPreferences(values: Record<string, unknown>, stored: Record<string, unknown>, user: AuthUser, config: AppConfig, models: ModelConfig[]) {
  const result = { ...values };
  if (result.modelSystemPrompts) {
    const personalizable = new Set(models.filter(model => canUseModel(model, user) && canPersonalizeSystemPrompt(model, user.role)).map(model => model.id));
    result.modelSystemPrompts = Object.fromEntries(Object.entries(result.modelSystemPrompts as Record<string, string>).filter(([id, prompt]) => personalizable.has(id) && prompt.trim() !== ""));
  }
  if ("modelSamplingParams" in result && !isAdmin(user) && config.samplingUserEditable !== true) result.modelSamplingParams = readPersonalSampling(stored.modelSamplingParams);
  return result;
}
function savePreferences(incoming: Partial<AppConfig["preferences"]>, name: string | undefined, user: AuthUser, config: AppConfig, models: ModelConfig[], onlyChanged: boolean) {
  const displayName = name?.trim() || undefined;
  if (displayName && displayName !== user.displayName && displayName.length > 80) throw new AuthError("표시 이름을 확인해 주세요.", 400);
  const stored = readUserPreferences(user.id), values = permittedPreferences(personalValues(incoming), stored, user, config, models);
  const shown = accountPreferences(stored, config.preferences) as unknown as Record<string, unknown>;
  mergeUserPreferences(user.id, onlyChanged ? changedPreferences(stored, shown, values) : values, displayName);
}

/** Writes only the preferences named in `input`, for choices made outside the settings ("use as default", the export options). */
export async function patchPreferences(input: unknown, user: AuthUser) {
  const config = await readConfig(), stored = readUserPreferences(user.id);
  const patch = parsePreferencePatch(input, accountPreferences(stored, config.preferences));
  mergeUserPreferences(user.id, permittedPreferences(patch, stored, user, config, config.models));
}

const personalSaveSchema = z.object({
  profile: z.object({ name: z.string() }).optional(),
  preferences: preferencesSchema.optional(),
  models: z.array(z.unknown()).default([]),
  // A custom model that is missing from `models` may be one the page does not know yet. Only these are deleted.
  removedModelIds: z.array(z.string()).max(10_000).default([]),
});
function savePersonal(input: unknown, user: AuthUser, current: AppConfig) {
  const incoming = personalSaveSchema.parse(input), removed = new Set(incoming.removedModelIds);
  const own = current.models.filter(model => isOwn(model, user.id)), others = current.models.filter(model => !isOwn(model, user.id));
  const ownIds = new Set(own.map(model => model.id)), taken = new Set(others.map(model => model.id)), renamed = new Map<string, string>();
  const sent = incoming.models.filter(isAliasEntry).map(model => modelSchema.parse(model)).filter(model => (!model.ownerId || model.ownerId === user.id) && !removed.has(model.id));
  const edited = new Map<string, ModelConfig>();
  for (const model of sent) {
    // Under an id that is somebody else's, or a served model's, this model would take the place of theirs.
    if (taken.has(model.id) && !ownIds.has(model.id)) renamed.set(model.id, privateModelId(user.id, model.id));
    const id = renamed.get(model.id) ?? model.id;
    edited.set(id, ownedCustomModel({ ...model, id }, own.find(item => item.id === id), user.id));
  }
  const next = keepPlaces([...edited.values()], own, model => !removed.has(model.id));
  assertModelLimits(next, own);
  db.transaction(() => {
    storeOwn(current, user.id, next);
    if (incoming.preferences) savePreferences(renameModels(incoming.preferences as AppConfig["preferences"], renamed), incoming.profile?.name, user, current, [...others, ...next], true);
  })();
}
/** Preferences that name a model follow it to its new id. */
function renameModels(preferences: AppConfig["preferences"], renamed: Map<string, string>): AppConfig["preferences"] {
  if (!renamed.size) return preferences;
  const id = (value: string) => renamed.get(value) ?? value;
  const keys = <T,>(record: Record<string, T> | undefined) => record && Object.fromEntries(Object.entries(record).map(([key, value]) => [id(key), value]));
  const { defaultModelId, hiddenModelIds, modelSystemPrompts, modelSamplingParams, aliasBaseModelIds } = preferences;
  return { ...preferences, defaultModelId: defaultModelId && id(defaultModelId), hiddenModelIds: hiddenModelIds?.map(id), modelSystemPrompts: keys(modelSystemPrompts), modelSamplingParams: keys(modelSamplingParams), aliasBaseModelIds: keys(aliasBaseModelIds) };
}
/** Replaces one account's custom models; those that are not in `models` are deleted. */
function storeOwn(current: AppConfig, userId: string, models: ModelConfig[]) {
  const kept = new Set(models.map(model => model.id)), removed = current.models.filter(model => isOwn(model, userId) && !kept.has(model.id)).map(model => model.id);
  const mark = db.prepare(`SELECT json_extract(value, '$.${CUSTOM_MODELS_MARK}') AS mark FROM app_config WHERE id = 1`).get() as { mark: number | null } | undefined;
  if (!mark?.mark) moveCustomModels(current.models);
  storeOwnModels(userId, models, removed, current.models.length);
}

const workspaceSaveSchema = z.object({ configRevision: z.string().optional(), removedModelIds: z.array(z.string()).max(10_000).default([]) });
async function saveWorkspace(input: unknown, user: AuthUser, current: AppConfig, scope: ConfigScope) {
  const incoming = normalizeConfig(configSchema.parse(input)), { configRevision: loaded, removedModelIds } = workspaceSaveSchema.parse(input);
  const upToDate = loaded !== undefined && loaded === configRevision(current, user);
  if (scope === "global" && loaded !== undefined && !upToDate) throw new AuthError("그 사이에 전역 설정이 바뀌었습니다. 최신 설정을 불러온 뒤 다시 저장해 주세요.", 409, "stale");
  // Organization mode opens everyone's records to auditors without a reason or a notice, so an auditor must not switch it.
  if (incoming.organizationMode !== current.organizationMode && user.role !== "superadmin") throw new AuthError("조직 모드는 최고 관리자만 바꿀 수 있습니다.", 403);

  const existing = new Map(current.connections.map((connection) => [connection.id, connection]));
  const merge = (stored: ModelConfig, model: ModelConfig) => mergeModelPresets(stored, model, user.id, true);
  const connections = incoming.connections.map((connection) => {
    const previous = existing.get(connection.id);
    return { ...connection, apiKey: connection.clearApiKey ? "" : connection.apiKey || previous?.apiKey || "", models: connection.models.map((model) => merge(previous?.models.find((item) => item.id === model.id) || model, model)) };
  });
  const taken = new Set(current.models.map(model => model.id)), removed = new Set(removedModelIds);
  const alias = (model: ModelConfig): ModelConfig | undefined => {
    const stored = current.models.find(item => item.isAlias && item.id === model.id);
    if (stored && canUseModel(stored, user)) return merge(stored, { ...model, ownerId: stored.ownerId || user.id });
    // Its owner deleted it after this copy was loaded.
    if (!stored && model.ownerId && model.ownerId !== user.id) return undefined;
    return merge(model, { ...model, id: taken.has(model.id) ? privateModelId(user.id, model.id) : model.id, ownerId: user.id });
  };
  const ordered = incoming.models.map(model => model.isAlias ? alias(model) : connections.find(c => c.id === model.connectionId)?.models.find(m => m.id === model.id)).filter((model): model is ModelConfig => Boolean(model));
  // Another account's model never goes this way. One's own is gone when it was missing from an up-to-date copy.
  const models = keepPlaces(ordered, current.models, model => model.isAlias && !(isOwn(model, user.id) && (upToDate || removed.has(model.id))));
  assertModelLimits(models.filter(model => isOwn(model, user.id)), current.models.filter(model => isOwn(model, user.id)));
  if (scope === undefined) savePreferences(incoming.preferences, incoming.profile.name, user, current, models, false);
  await writeConfig({ ...incoming, connections, models, profile: current.profile, preferences: { ...current.preferences, ...sharedValues(incoming.preferences) } });
  logPolicyChange(user, current, incoming);
}

function logPolicyChange(actor: AuthUser, before: AppConfig, after: Pick<AppConfig, "organizationMode" | "policies">) {
  const rules = (config: typeof after): Record<string, unknown> => ({ organizationMode: config.organizationMode === true, ...DEFAULT_POLICIES, ...config.policies });
  const from = rules(before), to = rules(after), changed = Object.keys(to).filter(key => to[key] !== from[key]);
  if (changed.length) logAdminAudit(actor.id, actor.id, "workspace.policies.update", JSON.stringify(Object.fromEntries(changed.map(key => [key, { from: from[key], to: to[key] }]))));
}

/** Stores a restored workspace image. Like a save, it does not switch organization mode unless the superadmin restores it. */
export async function writeRestoredConfig(input: unknown, actor: AuthUser) {
  const current = await readConfig(), image = configSchema.parse(input);
  const next = actor.role === "superadmin" ? image : { ...image, organizationMode: current.organizationMode };
  const saved = await writeConfig(next);
  logPolicyChange(actor, current, saved);
  return saved;
}
/** Stores the models a personal image brought back. Only an administrator's may touch more than the account's own. */
export async function writeRestoredModels(models: ModelConfig[], owner: { id: string; admin: boolean }) {
  const current = await readConfig(), own = models.filter(model => isOwn(model, owner.id));
  assertModelLimits(own, current.models.filter(model => isOwn(model, owner.id)));
  if (owner.admin) await writeConfig({ ...current, models }); else storeOwn(current, owner.id, own);
  return readConfig();
}
/** The models a personal image carries: what the account itself may see. */
export async function modelsForAccount(userId: string) {
  const user = accountById(userId);
  return user ? modelsFor(await readConfig(), user) : [];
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
