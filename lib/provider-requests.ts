import { anthropicChatFetch } from "./anthropic-bridge.ts";
import type { ConnectionDriver } from "./types.ts";

/** The fetch a chat request to this driver goes through: Anthropic is translated to the Messages API. */
export function chatFetcher(driver: ConnectionDriver): typeof fetch {
  return driver === "anthropic" ? anthropicChatFetch : fetch;
}

const GOOGLE_EFFORTS = new Set(["none", "minimal", "low", "medium", "high"]);

/**
 * Adjusts a Chat Completions body for a provider's compatibility layer. Gemini's OpenAI endpoint rejects
 * fields it does not know, so prior reasoning text is left out of messages and effort is kept to its levels.
 */
export function providerRequestBody<T extends Record<string, unknown>>(driver: ConnectionDriver, body: T): T {
  if (driver !== "google") return body;
  const messages = Array.isArray(body.messages) ? body.messages.map(message => {
    if (!message || typeof message !== "object") return message;
    const { reasoning_content: _content, reasoning: _reasoning, ...rest } = message as Record<string, unknown>;
    return rest;
  }) : body.messages;
  const effort = typeof body.reasoning_effort === "string" ? body.reasoning_effort.toLowerCase() : undefined;
  const { reasoning_effort: _effort, ...rest } = body;
  return { ...rest, messages, ...(effort ? { reasoning_effort: GOOGLE_EFFORTS.has(effort) ? effort : effort === "xhigh" || effort === "max" ? "high" : "medium" } : {}) } as unknown as T;
}

const EFFORT_RANK = ["none", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
const effortRank = (value: string) => value === "on" ? EFFORT_RANK.indexOf("medium") : value === "none" ? EFFORT_RANK.indexOf("off") : EFFORT_RANK.indexOf(value);

/**
 * A model's chat template can accept fewer reasoning values than the server advertises: LM Studio lists
 * off/low/medium/high/on for a model whose Jinja template takes only off, low, high and xhigh, and
 * rejects the rest before inference starts. Reads the supported values from that refusal and picks the
 * nearest one to the requested value ("on" counts as medium; ties go up). Returns undefined when the
 * error is not such a refusal, and null when the request should go without a value.
 */
export function templateEffortFallback(detail: string, effort: string): string | null | undefined {
  const match = /(?:unexpected reasoning effort|not supported by the chat template)[\s\S]*?supported (?:levels|efforts)(?: are|:)\s*([a-z_, ]+(?: and [a-z_]+)?)/i.exec(detail);
  if (!match) return undefined;
  const supported = match[1].split(/,|\band\b/).map(value => value.trim().toLowerCase()).filter(value => effortRank(value) >= 0 && value !== effort);
  const wanted = effortRank(effort.toLowerCase());
  if (!supported.length || wanted < 0) return null;
  return supported.reduce((best, value) => {
    const distance = Math.abs(effortRank(value) - wanted), bestDistance = Math.abs(effortRank(best) - wanted);
    return distance < bestDistance || (distance === bestDistance && effortRank(value) > effortRank(best)) ? value : best;
  });
}
