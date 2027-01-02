import { z } from "zod";
import { modelSchema, presetSchema } from "./model-schema.ts";
import type { ModelConfig } from "./types";

// The stored shape (lib/model-schema.ts) without what only means something on this server. Unknown fields are refused.
const portableModelSchema = modelSchema.omit({ ownerId: true, connectionId: true }).extend({
  reasoningPresets: z.array(presetSchema.omit({ ownerId: true }).strict()),
}).strict();

const exportSchema = z.object({
  format: z.literal("neuralnetui-model-settings"),
  version: z.literal(1),
  exportedAt: z.string().datetime(),
  defaults: z.object({
    modelId: z.string().min(1).optional(),
    reasoningPresetId: z.string().min(1).optional(),
  }).strict(),
  models: z.array(portableModelSchema).max(10_000),
}).strict();

export type ModelSettingsExport = z.infer<typeof exportSchema>;

function portableModel(model: ModelConfig) {
  const { ownerId: _ownerId, connectionId: _connectionId, reasoningPresets, ...rest } = model;
  return {
    ...rest,
    reasoningPresets: reasoningPresets.map(({ ownerId: _presetOwnerId, ...preset }) => preset),
  };
}

export function serializeModelSettings(
  models: ModelConfig[],
  defaults: ModelSettingsExport["defaults"],
  exportedAt = new Date(),
) {
  return JSON.stringify({
    format: "neuralnetui-model-settings",
    version: 1,
    exportedAt: exportedAt.toISOString(),
    defaults,
    models: models.map(portableModel),
  }, null, 2);
}

export function parseModelSettings(text: string): ModelSettingsExport {
  return exportSchema.parse(JSON.parse(text));
}
