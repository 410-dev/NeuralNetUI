import { z } from "zod";
import { hasTwoDecimalPlaces, MAX_MODEL_WEIGHT } from "./plan-usage.ts";
import { normalizeSamplingParams, SAMPLING_KEYS, type SamplingKey } from "./sampling-params.ts";

/**
 * The shape of a model and its reasoning templates, described once: the stored configuration (lib/config.ts) and the
 * settings file people download (lib/model-settings.ts) are both checked with it. A field added here reaches both.
 */
const samplingShape = Object.fromEntries(SAMPLING_KEYS.map(key => [key, z.number().optional()])) as Record<SamplingKey, z.ZodOptional<z.ZodNumber>>;
// Out-of-range or unreadable values are dropped rather than rejected, so an empty field always saves.
export const samplingSchema = z.preprocess((value) => normalizeSamplingParams(value), z.object(samplingShape).optional()).optional();

export const presetSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.enum(["builtin", "custom"]),
  description: z.string().max(200).optional(),
  effort: z.string().optional(),
  systemPrompt: z.string().optional(),
  systemPromptMode: z.enum(["replace", "prepend", "append"]).default("append"),
  ownerId: z.string().optional(),
  global: z.boolean().optional(),
  samplingParams: samplingSchema,
});

export const modelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  sourceModel: z.string().min(1),
  description: z.string().optional(),
  systemPrompt: z.string().optional(),
  isAlias: z.boolean(),
  visible: z.boolean().default(true),
  reasoningSupported: z.boolean(),
  reasoningEfforts: z.array(z.string()).optional(),
  reasoningPresets: z.array(presetSchema),
  contextWindowTokens: z.number().int().positive().optional(),
  apiContextWindowTokens: z.number().int().positive().optional(),
  visionImageMode: z.enum(["original", "max-resolution"]).default("original"),
  visionMaxEdgePixels: z.number().int().min(128).max(8192).default(1024),
  imageGeneration: z.boolean().default(false),
  imageInput: z.boolean().default(true),
  ownerId: z.string().optional(),
  isPublic: z.boolean().optional(),
  connectionId: z.string().min(1).optional(),
  rememberReasoning: z.boolean().optional(),
  agentEnabled: z.boolean().optional(),
  systemPromptEditable: z.boolean().optional(),
  reasoningForceApi: z.boolean().optional(),
  thinkingTags: z.array(z.object({ start: z.string(), end: z.string() })).max(12).optional(),
  thinkingTagsCross: z.boolean().optional(),
  samplingParams: samplingSchema,
  samplingDefaults: samplingSchema,
  usageWeight: z.number().min(.01).max(MAX_MODEL_WEIGHT).refine(hasTwoDecimalPlaces).optional(),
  routerModel: z.boolean().optional(),
  routeDisplayNames: z.record(z.string().max(300), z.string().max(80)).optional(),
});
