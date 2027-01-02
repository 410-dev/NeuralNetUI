import { createHash } from "node:crypto";
import type { ModelConfig } from "./types.ts";

/** Who may put what into a custom model. Saving the settings and restoring a backup follow the same rules. */

/** The id a custom model gets when its own is already somebody else's. Always the same one, so a repeat is an update. */
export const privateModelId = (userId: string, id: string) => `alias-${createHash("sha256").update(`${userId}\0${id}`).digest("hex").slice(0, 24)}`;

/** A custom model as its owner may write it: what only an administrator sets stays as it is stored. */
export function ownedCustomModel(model: ModelConfig, stored: ModelConfig | undefined, ownerId: string): ModelConfig {
  const presets = new Map(stored?.reasoningPresets.map(preset => [preset.id, preset]));
  return {
    ...model, isAlias: true, ownerId,
    rememberReasoning: stored?.rememberReasoning,
    systemPromptEditable: stored?.systemPromptEditable,
    agentEnabled: stored?.agentEnabled,
    thinkingTags: stored?.thinkingTags,
    thinkingTagsCross: stored?.thinkingTagsCross,
    samplingParams: stored?.samplingParams,
    reasoningPresets: model.reasoningPresets.map(preset => preset.kind === "custom" ? { ...preset, ownerId, global: presets.get(preset.id)?.global, samplingParams: presets.get(preset.id)?.samplingParams } : preset),
  };
}

/** Custom models with an id that an earlier one already has get an id of their own: lookups by id always find the first. */
export function withUniqueAliases<T>(models: T[]): T[] {
  const seen = new Set<string>();
  return models.map(model => {
    const { isAlias, id, ownerId } = (model && typeof model === "object" ? model : {}) as Partial<ModelConfig>;
    if (!isAlias || typeof id !== "string") return model;
    let unique = id;
    for (let index = 1; seen.has(unique); index++) unique = privateModelId(`${ownerId || ""}\0${index}`, id);
    seen.add(unique);
    return unique === id ? model : { ...model, id: unique };
  });
}

/** Items of `current` that `incoming` left out, put back behind the item they followed. */
export function keepPlaces<T extends { id: string }>(incoming: T[], current: T[], kept: (item: T) => boolean): T[] {
  const result = [...incoming], present = new Set(incoming.map(item => item.id));
  current.forEach((item, index) => {
    if (present.has(item.id) || !kept(item)) return;
    const before = current.slice(0, index).findLast(other => present.has(other.id));
    result.splice(before ? result.findIndex(other => other.id === before.id) + 1 : 0, 0, item);
    present.add(item.id);
  });
  return result;
}

export const MODEL_LIMITS = { models: 100, presets: 100, name: 500, description: 4_000, prompt: 200_000, total: 2_000_000 };
const sizes = (model: ModelConfig) => ({
  presets: model.reasoningPresets.length,
  name: Math.max(model.name.length, model.id.length, model.sourceModel.length, ...model.reasoningPresets.map(preset => Math.max(preset.name.length, preset.id.length, preset.effort?.length || 0))),
  description: model.description?.length || 0,
  prompt: Math.max(model.systemPrompt?.length || 0, ...model.reasoningPresets.map(preset => preset.systemPrompt?.length || 0)),
});
/**
 * Every request of every account reads all custom models, so one account may only add so much. Checked when something is
 * written, never when it is read, and only what grows: models stored before these limits stay usable and editable.
 */
export function assertModelLimits(next: ModelConfig[], stored: ModelConfig[]) {
  const tooMuch = (message: string) => Object.assign(new Error(message), { status: 413 });
  if (next.length > MODEL_LIMITS.models && next.length > stored.length) throw tooMuch(`커스텀 모델은 계정마다 ${MODEL_LIMITS.models}개까지 만들 수 있습니다.`);
  for (const model of next) {
    const before = stored.find(item => item.id === model.id), now = sizes(model), then = before && sizes(before);
    for (const key of ["presets", "name", "description", "prompt"] as const) if (now[key] > MODEL_LIMITS[key] && now[key] > (then?.[key] || 0)) throw tooMuch(`커스텀 모델 "${model.name.slice(0, 60)}"이(가) 너무 큽니다. 프롬프트, 설명 또는 템플릿을 줄여 주세요.`);
  }
  const total = (models: ModelConfig[]) => JSON.stringify(models).length;
  if (total(next) > MODEL_LIMITS.total && total(next) > total(stored)) throw tooMuch("커스텀 모델의 내용이 모두 합쳐 너무 큽니다. 프롬프트를 줄여 주세요.");
}
