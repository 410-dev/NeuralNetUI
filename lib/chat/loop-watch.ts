import type { RepetitionFinding, RepetitionSettings } from "../repetition.ts";
import { DEFAULT_REPETITION_SETTINGS, detectTextRepetition, detectToolCallRepetition, toolArgumentText } from "../repetition.ts";
import { broadcast } from "./live";
import type { ChatJob, ToolCall } from "./types";

/** How often one agent reply may be caught repeating itself before it ends. */
const MAX_LOOP_CUTS = 3;

/** The agent always watches for loops: when every rule is off in harness settings it uses the defaults. */
export function agentRepetitionRules(rules: RepetitionSettings, agent: boolean): RepetitionSettings {
  return agent && !Object.values(rules).some(rule => rule.enabled) ? DEFAULT_REPETITION_SETTINGS : rules;
}

/** Whether a tool of this reply has run. From then on the reply is never written again from the start: its effects are real. */
const toolsRan = (job: ChatJob) => (job.message.toolEvents || []).some(event => event.completedAt);
/** The model's own arguments: what the server added for a card starts with an underscore. */
export const ownArguments = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => !key.startsWith("_"))) : value;
export const finishedCalls = (job: ChatJob) => (job.message.toolEvents || []).filter(event => event.completedAt).map(event => ({ name: event.name, arguments: ownArguments(event.arguments), result: event.result }));

/**
 * Looks for a loop in the reasoning, the answer, the tool calls made so far and the arguments of calls still
 * streaming. Runs at most every 120 new characters or second; a new or grown finding is broadcast. An agent's reply has
 * no one to press "retry": it stops here, and true means that the answer being streamed has to be cut.
 */
export function inspectRepetition(job: ChatJob, streamingCalls: Iterable<ToolCall> = [], force = false): boolean {
  const rules = job.repetitionRules;
  if (job.agentLoop || job.discarded || !Object.values(rules).some(rule => rule.enabled)) return false;
  const calls = [...streamingCalls];
  const size = job.message.content.length + (job.message.reasoning?.length || 0) + calls.reduce((sum, call) => sum + call.function.arguments.length, 0) + (job.message.toolEvents?.length || 0) * 1000;
  const now = Date.now();
  if (!force && size - job.repetitionCheck.size < 120 && now - job.repetitionCheck.at < 1000) return false;
  job.repetitionCheck = { size, at: now };
  const argumentText = calls.map(call => toolArgumentText(call.function.arguments)).join("\n\n");
  // What an agent says again in each round of tools is not a loop; its repeated calls are judged by their results.
  const from = job.agent ? job.turnStart : undefined;
  const found = detectTextRepetition((job.message.reasoning || "").slice(from?.reasoning ?? 0), "reasoning", rules)
    || detectTextRepetition(job.message.content.slice(from?.content ?? 0), "content", rules)
    || (job.agent ? undefined : detectToolCallRepetition(finishedCalls(job), rules))
    || (argumentText ? detectTextRepetition(argumentText, "tool", rules) : undefined);
  if (!found || found.id === job.repetition?.id && found.count === job.repetition.count) return false;
  if (!job.agent) { job.repetition = found; broadcast(job, true); return false; }
  // The cut text is not saved anywhere, so the loop is logged for diagnosis.
  console.warn(`Agent reply stopped for repeating itself (${job.input.conversationId}): ${found.segment}/${found.kind} x${found.count}: ${JSON.stringify(found.sample)}`
    + ` · tools so far: ${(job.message.toolEvents || []).map(event => event.name).join(", ") || "none"}`);
  if (toolsRan(job)) { job.turnLoop = found; return true; }
  // Nothing has happened yet: the whole reply is discarded and the agent runtime writes it again.
  job.agentLoop = found; job.controller.abort();
  return false;
}

/** Counts how often this reply was caught repeating itself; `caught` ends the reply once that is too often. */
export function loopLimit(job: ChatJob, language: string | undefined) {
  let cuts = 0;
  return {
    caught(loop: RepetitionFinding) {
      cuts += 1;
      if (cuts <= MAX_LOOP_CUTS) return;
      job.turnLoop = loop;
      throw new Error(language === "ko"
        ? `같은 내용을 계속 반복해서 멈췄습니다 (${loop.segment}/${loop.kind} ×${loop.count}: "${loop.sample}"). 그때까지 실행한 도구와 결과는 그대로 남아 있습니다.`
        : `Stopped for repeating the same thing (${loop.segment}/${loop.kind} x${loop.count}: "${loop.sample}"). The tools that ran and their results are kept.`);
    },
  };
}
export type LoopLimit = ReturnType<typeof loopLimit>;
