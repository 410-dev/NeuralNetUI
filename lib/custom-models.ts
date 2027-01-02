import { db } from "./database.ts";
import type { ModelConfig } from "./types.ts";

/**
 * Custom models (aliases), one row each: saving one's own never rewrites the workspace settings or another account's
 * model, and two models cannot share an id. lib/config.ts puts them back among the served models when it reads.
 *
 * The workspace settings keep a copy of the custom models as they were at the last workspace save, because the version
 * before reads them there. CUSTOM_MODELS_MARK in the settings says that the copy does not count. That version drops the
 * mark when it saves, so after going back and forth the settings it wrote are taken over again.
 */
export const CUSTOM_MODELS_MARK = "customModelsInTable";
export type CustomModelRow = { id: string; owner_id: string | null; position: number; value: string };

export const customModelRows = () => db.prepare("SELECT id, owner_id, position, value FROM custom_models ORDER BY position, id").all() as CustomModelRow[];

function write(model: ModelConfig, position: number) {
  // Only what changed is written, and only over a row of the same owner.
  db.prepare(`INSERT INTO custom_models(id, owner_id, position, value, updated_at) VALUES (@id, @owner, @position, @value, @stamp)
    ON CONFLICT(id) DO UPDATE SET position = excluded.position, value = excluded.value, updated_at = excluded.updated_at
    WHERE owner_id IS excluded.owner_id AND (position <> excluded.position OR value <> excluded.value)`)
    .run({ id: model.id, owner: model.ownerId || null, position, value: JSON.stringify(model), stamp: new Date().toISOString() });
}

/** Stores the custom models of the whole workspace, in the order of the whole model list. Other rows go unless `keep` says so. */
export function storeCustomModels(models: ModelConfig[], keep: (row: CustomModelRow) => boolean) {
  db.transaction(() => {
    const ids = new Set(models.filter(model => model.isAlias).map(model => model.id)), remove = db.prepare("DELETE FROM custom_models WHERE id = ?");
    for (const row of customModelRows()) if (ids.has(row.id) ? row.owner_id !== (models.find(model => model.isAlias && model.id === row.id)?.ownerId || null) : !keep(row)) remove.run(row.id);
    models.forEach((model, index) => { if (model.isAlias) write(model, index); });
  })();
}

/** Stores one account's custom models. They share the places they had in the workspace order; new ones go to the end. */
export function storeOwnModels(userId: string, models: ModelConfig[], removed: string[], modelCount: number) {
  db.transaction(() => {
    const remove = db.prepare("DELETE FROM custom_models WHERE id = ? AND owner_id = ?");
    for (const id of removed) remove.run(id, userId);
    const rows = customModelRows(), ids = new Set(models.map(model => model.id));
    const places = rows.filter(row => row.owner_id === userId && ids.has(row.id)).map(row => row.position);
    let end = Math.max(modelCount, ...rows.map(row => row.position + 1));
    for (const model of models) write(model, places.shift() ?? end++);
  })();
}

type StoredPreset = { ownerId?: string; global?: boolean };
type StoredModel = { isAlias?: boolean; ownerId?: string; reasoningPresets?: StoredPreset[] };
/** Removes a departing account's custom models and private reasoning templates. */
export function removeOwnedConfigEntries(userId: string) {
  const stamp = new Date().toISOString();
  const cleaned = (model: StoredModel) => Array.isArray(model.reasoningPresets) ? { ...model, reasoningPresets: model.reasoningPresets.filter(preset => preset.global || preset.ownerId !== userId) } : model;
  db.prepare("DELETE FROM custom_models WHERE owner_id = ?").run(userId);
  for (const row of customModelRows()) {
    if (!row.value.includes(userId)) continue;
    try { db.prepare("UPDATE custom_models SET value = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(cleaned(JSON.parse(row.value))), stamp, row.id); } catch { /* an unreadable model stays as it is */ }
  }
  const stored = db.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string } | undefined;
  if (!stored?.value.includes(userId)) return;
  try {
    const config = JSON.parse(stored.value) as { models?: StoredModel[]; connections?: Array<{ models?: StoredModel[] }> };
    if (Array.isArray(config.models)) config.models = config.models.filter(model => !(model.isAlias && model.ownerId === userId)).map(cleaned);
    for (const connection of config.connections || []) if (Array.isArray(connection.models)) connection.models = connection.models.map(cleaned);
    db.prepare("UPDATE app_config SET value = ?, updated_at = ? WHERE id = 1").run(JSON.stringify(config), stamp);
  } catch { /* unreadable settings are recovered by lib/config.ts */ }
}

/**
 * Context lengths the model servers reported while answering, by model id. Apart from the settings, because every
 * finished reply may bring one and must not rewrite them. `null`: the server reports none. A workspace save takes them over.
 */
export const measuredContextWindows = () => new Map((db.prepare("SELECT model_id, tokens FROM model_context_windows").all() as Array<{ model_id: string; tokens: number | null }>).map(row => [row.model_id, row.tokens]));
export function storeContextWindow(modelId: string, tokens: number | undefined) {
  db.prepare("INSERT INTO model_context_windows(model_id, tokens, updated_at) VALUES (?, ?, ?) ON CONFLICT(model_id) DO UPDATE SET tokens = excluded.tokens, updated_at = excluded.updated_at").run(modelId, tokens ?? null, new Date().toISOString());
}
export const forgetContextWindows = () => { db.prepare("DELETE FROM model_context_windows").run(); };
