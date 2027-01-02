import type { ProviderFailure, StoredMessage } from "./types.ts";

/**
 * The one place that says which column holds which field of a message. Saving, reading and comparing a message all go
 * through this table, so a new field needs a migration, a line here and a line in the schema in conversations.ts; the
 * compiler asks for both. (Backups read their columns from the database itself, see backup-tables.ts.)
 */
type Field<Key extends keyof StoredMessage> = {
  column: string;
  /** Kept as JSON text. An empty list is kept as nothing. */
  json?: true;
  /** Turns what was stored into what the app expects; undefined drops a value that is not understood. */
  read?: (value: unknown) => StoredMessage[Key] | undefined;
};
type MessageFields = { [Key in Exclude<keyof StoredMessage, "attachments">]-?: Field<Key> };

const record = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function readProviderFailures(value: unknown): ProviderFailure[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.flatMap((item): ProviderFailure[] => item && typeof item.provider === "string" && typeof item.error === "string"
    ? [{ provider: item.provider, label: typeof item.label === "string" ? item.label : item.provider, ...(typeof item.model === "string" ? { model: item.model } : {}), error: item.error, auth: item.auth === true, ...(item.rateLimited === true ? { rateLimited: true } : {}) }] : []);
  return items.length ? items : undefined;
}

function readScheduledTask(value: unknown): StoredMessage["scheduledTask"] {
  const parsed = record(value);
  if (!parsed || typeof parsed.id !== "string" || typeof parsed.title !== "string") return undefined;
  return { id: parsed.id, title: parsed.title, ...(typeof parsed.runId === "string" ? { runId: parsed.runId } : {}), ...(parsed.mode === "wake" || parsed.mode === "prompt" ? { mode: parsed.mode } : {}) };
}

function readCalibration(value: unknown): StoredMessage["contextCalibration"] {
  const parsed = record(value);
  if (!parsed) return undefined;
  const real = Number(parsed.real), estimated = Number(parsed.estimated), counted = Number(parsed.counted);
  return [real, estimated, counted].every(item => Number.isFinite(item) && item >= 0) ? { real, estimated, counted } : undefined;
}

export const MESSAGE_FIELDS = {
  id: { column: "id" },
  revisionGroupId: { column: "revision_group_id" },
  role: { column: "role" },
  content: { column: "content" },
  reasoning: { column: "reasoning" },
  reasoningDurationSeconds: { column: "reasoning_duration_seconds" },
  inputTokens: { column: "input_tokens" },
  outputTokens: { column: "output_tokens" },
  reasoningTokens: { column: "reasoning_tokens" },
  totalTokens: { column: "total_tokens" },
  completionDurationSeconds: { column: "completion_duration_seconds" },
  contextTokens: { column: "context_tokens" },
  toolDefinitionTokens: { column: "tool_definition_tokens" },
  timeToFirstTokenSeconds: { column: "time_to_first_token_seconds" },
  promptProcessingSeconds: { column: "prompt_processing_seconds" },
  totalDurationSeconds: { column: "total_duration_seconds" },
  modelName: { column: "model_name" },
  routedModel: { column: "routed_model" },
  providerFailures: { column: "provider_failures", json: true, read: readProviderFailures },
  finishReason: { column: "finish_reason", read: value => value === "length" || value === "content_filter" ? value : undefined },
  agentKind: { column: "agent_kind", read: value => value === "notice" || value === "context" ? value : undefined },
  contextPrefix: { column: "context_prefix" },
  agentRunId: { column: "agent_run_id" },
  scheduledTask: { column: "scheduled_task", json: true, read: readScheduledTask },
  contextCalibration: { column: "context_calibration", json: true, read: readCalibration },
  toolEvents: { column: "tool_events", json: true },
  steps: { column: "steps", json: true },
  createdAt: { column: "created_at" },
} satisfies MessageFields;

export type MessageRow = Record<string, string | number | null>;
const fields = Object.entries(MESSAGE_FIELDS) as Array<[Exclude<keyof StoredMessage, "attachments">, Field<never>]>;
/** In the order of the table above; conversation_id is not a field of the message and not among them. */
export const MESSAGE_COLUMNS = fields.map(([, field]) => field.column);

export function messageToRow(message: StoredMessage): MessageRow {
  return Object.fromEntries(fields.map(([key, field]) => {
    const value = message[key];
    if (value === undefined || value === null) return [field.column, null];
    if (!field.json) return [field.column, value as string | number];
    return [field.column, Array.isArray(value) && !value.length ? null : JSON.stringify(value)];
  }));
}

export function rowToMessage(row: MessageRow): StoredMessage {
  const message: Record<string, unknown> = {};
  for (const [key, field] of fields) {
    let value: unknown = row[field.column] ?? undefined;
    if (value === undefined) continue;
    if (field.json) try { value = JSON.parse(String(value)); } catch { continue; }
    if (field.read) value = field.read(value);
    if (value !== undefined) message[key] = value;
  }
  return message as unknown as StoredMessage;
}
