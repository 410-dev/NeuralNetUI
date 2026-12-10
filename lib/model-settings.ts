import { z } from "zod";
import type { ModelConfig } from "./types";

const samplingSchema = z.object({ topK: z.number().optional(), repeatPenalty: z.number().optional(), presencePenalty: z.number().optional(), topP: z.number().optional(), minP: z.number().optional() }).strict();

const presetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["builtin", "custom"]),
  description: z.string().max(200).optional(),
  effort: z.string().optional(),
  systemPrompt: z.string().optional(),
  systemPromptMode: z.enum(["replace", "prepend", "append"]).optional(),
  global: z.boolean().optional(),
  samplingParams: samplingSchema.optional(),
}).strict();

const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sourceModel: z.string().min(1),
  description: z.string().optional(),
  systemPrompt: z.string().optional(),
  isAlias: z.boolean(),
  visible: z.boolean(),
  reasoningSupported: z.boolean(),
  reasoningEfforts: z.array(z.string()).optional(),
  reasoningPresets: z.array(presetSchema),
  contextWindowTokens: z.number().int().positive().optional(),
  apiContextWindowTokens: z.number().int().positive().optional(),
  visionImageMode: z.enum(["original", "max-resolution"]).optional(),
  visionMaxEdgePixels: z.number().int().min(128).max(8192).optional(),
  imageGeneration: z.boolean().optional(),
  imageInput: z.boolean().optional(),
  isPublic: z.boolean().optional(),
  rememberReasoning: z.boolean().optional(),
  systemPromptEditable: z.boolean().optional(),
  agentEnabled: z.boolean().optional(),
  reasoningForceApi: z.boolean().optional(),
  thinkingTagsCross: z.boolean().optional(),
  thinkingTags: z.array(z.object({ start: z.string().max(64), end: z.string().max(64) }).strict()).max(12).optional(),
  samplingParams: samplingSchema.optional(),
  samplingDefaults: samplingSchema.optional(),
}).strict();

const exportSchema = z.object({
  format: z.literal("neuralnetui-model-settings"),
  version: z.literal(1),
  exportedAt: z.string().datetime(),
  defaults: z.object({
    modelId: z.string().min(1).optional(),
    reasoningPresetId: z.string().min(1).optional(),
  }).strict(),
  models: z.array(modelSchema).max(10_000),
}).strict();

export type ModelSettingsExport = z.infer<typeof exportSchema>;

function portableModel(model: ModelConfig): ModelSettingsExport["models"][number] {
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
