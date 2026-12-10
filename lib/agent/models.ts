import type { ModelConfig } from "../types.ts";

type AgentModelFields = Pick<ModelConfig, "id" | "isAlias" | "sourceModel" | "agentEnabled">;

/**
 * Whether the agent may run on this model: an administrator switches each served model on ("Usable by the agent",
 * off by default). An alias follows the model it is built on.
 */
export function agentModelAllowed(model: AgentModelFields, models: readonly AgentModelFields[]) {
  if (!model.isAlias) return model.agentEnabled === true;
  const base = models.find(item => !item.isAlias && (item.id === model.sourceModel || item.sourceModel === model.sourceModel));
  return base?.agentEnabled === true;
}
