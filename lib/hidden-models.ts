import { readUserPreferences } from "./auth";

/**
 * Models one account hid for itself (Settings > Models > "모델 가리기"). They leave that account's pickers and its
 * agent, and requests for them are refused; other accounts are not affected.
 */
export function readHiddenModelIds(preferences: Record<string, unknown> | undefined): string[] {
  const value = preferences?.hiddenModelIds;
  return Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 500))].slice(0, 1000) : [];
}

export function modelHiddenFor(userId: string, modelId: string) {
  return readHiddenModelIds(readUserPreferences(userId)).includes(modelId);
}

export const HIDDEN_MODEL_ERROR = "This model is hidden for your account. Turn off \"Hide model\" in Settings > Models to use it.";
