import type { ToolProvider, ToolProviderSource, ToolRequestContext, ToolSpec } from "../tools/types.ts";
import type { ToolProviderManifest } from "../tools/catalog.ts";
import { addAgentItem, addAgentSchedule, checkTaskFolder, getAgentRun, getAgentSchedule, limitsOfRun, listAgentItems, listAgentRuns, listAgentSchedules, readAgentProfile, removeAgentItem, removeAgentSchedule, updateAgentItem, updateAgentSchedule, type AgentItemKind, type AgentRunLimits, type AgentSchedule } from "./store.ts";
import { AGENT_PROVIDER_ID } from "./policy.ts";
import { addressesIn, unknownAddress } from "./addresses.ts";

/** What the agent tools need from the agent runtime, passed in so this module does not import it. */
export type AgentToolHandlers = {
  /** Closes the LMF session a recurring schedule's runs kept, once the schedule no longer keeps one (removed, off, slower). */
  releaseSchedule?: (userId: string, scheduleId: string) => void;
  minIntervalMinutes(userId: string): number;
  spawnSubagent(userId: string, input: { title: string; instructions: string }): Promise<{ id: string; status: string }>;
  notifyUser(userId: string, input: { message: string; runId?: string; urgent?: boolean }): Promise<void>;
  /** Marks the subagent's run failed with a reason; the run ends as failed and the main agent is told. */
  reportFailure(userId: string, input: { runId: string; reason: string }): void;
  /** Records the stage a subagent's run is at (and its one-line summary) for the task board. */
  setProgress(userId: string, input: { runId: string; step: string; summary?: string }): void;
  /** The run stops for the person's answer when this reply ends; their reply in the task's thread resumes it. */
  requestInput(userId: string, input: { runId: string; question: string; options?: string[] }): void;
};

/** Answers offered as buttons: 1 to 4 short labels. */
export function choiceOptions(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = [...new Set(value.filter((item): item is string => typeof item === "string").map(item => item.trim().slice(0, 60)).filter(Boolean))].slice(0, 4);
  return list.length ? list : undefined;
}

const manifest = (functions: string[]): ToolProviderManifest => ({
  id: AGENT_PROVIDER_ID, origin: "builtin", section: "agent", order: 0, icon: "list-checks", defaultEnabled: true,
  label: { en: "Agent workboard", ko: "에이전트 워크보드" },
  description: { en: "The personal agent's workboard, wakeups and subagents.", ko: "개인 에이전트의 워크보드, 예약 실행, 서브에이전트." },
  functions: functions.map(name => ({ name, label: { en: name, ko: name }, description: { en: name, ko: name } })),
});

const ITEM_KINDS = ["todo", "event", "memory"];
const TIME = { type: "string", description: "ISO 8601 date-time with offset, e.g. 2026-11-26T18:00:00+09:00" };

function specs(mode: "main" | "sub"): ToolSpec[] {
  const list: ToolSpec[] = [
    { name: "workboard_list", readOnly: true, description: "Read the workboard: to-dos, events (the person's schedule as the agent tracks it), memories (durable facts about the person and their preferences), scheduled wakeups and recurring work, and recent subagents. Read it before planning.", inputSchema: { type: "object", additionalProperties: false, properties: { kind: { type: "string", enum: ["todo", "event", "memory", "schedules", "subagents"], description: "Only this section; omit for all." } } } },
    { name: "workboard_add", description: "Add a to-do, an event or a memory. Save memories for facts that matter later (names, preferences, standing requests). Events need starts_at.", inputSchema: { type: "object", additionalProperties: false, required: ["kind", "title"], properties: { kind: { type: "string", enum: ITEM_KINDS }, title: { type: "string" }, body: { type: "string" }, status: { type: "string", description: "To-dos: open, doing or done." }, starts_at: TIME, ends_at: TIME } } },
    { name: "workboard_update", description: "Change a workboard item by id (from workboard_list). Omitted fields stay; null clears a time.", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" }, title: { type: "string" }, body: { type: "string" }, status: { type: "string" }, starts_at: { ...TIME, type: ["string", "null"] }, ends_at: { ...TIME, type: ["string", "null"] } } } },
    { name: "workboard_remove", description: "Delete a workboard item by id.", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } } },
    { name: "notify_wakeup", description: "Schedule work for later. At the time, a dedicated subagent wakes up with the instructions and works on its own (it can notify the person). One-time: give at or in_minutes (\"remind me in 5 hours\" → in_minutes 300). Recurring: give every_minutes (checking an inbox, a web page, a channel or a topic), optionally with at for the first run. Write instructions that make sense to a subagent with no other context, including what to compare against and when to notify.", inputSchema: { type: "object", additionalProperties: false, required: ["title", "instructions"], properties: { title: { type: "string" }, instructions: { type: "string" }, at: TIME, in_minutes: { type: "number", minimum: 0 }, every_minutes: { type: "number", minimum: 1 } } } },
    { name: "update_wakeup", description: "Change or pause a scheduled wakeup by id (from workboard_list kind schedules).", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" }, title: { type: "string" }, instructions: { type: "string" }, at: TIME, every_minutes: { type: "number", minimum: 1 }, enabled: { type: "boolean" } } } },
    { name: "cancel_wakeup", description: "Delete a scheduled wakeup or recurring work by id.", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } } },
  ];
  if (mode === "main") list.push({ name: "suggest_action", readOnly: true, description: "Show the person a small suggestion card with a title, an optional one-line reason and 1 to 4 short answer buttons, e.g. \"Add a reminder for Dec 20, 8 PM?\" with [\"Add reminder\", \"Not now\"]. Use it whenever you offer a follow-up the person can accept with one tap (reminders, schedules, next steps, choosing between options) instead of asking in prose. Their tap arrives as their next message (with an <agent-choice> line). Do not act on the suggestion until they choose. Write it in the person's language.", inputSchema: { type: "object", additionalProperties: false, required: ["title", "options"], properties: { title: { type: "string", description: "The question or suggestion, one short sentence." }, body: { type: "string", description: "Optional one or two lines of why or what happens." }, options: { type: "array", minItems: 1, maxItems: 4, items: { type: "string" }, description: "Button labels, the recommended one first." } } } });
  else list.push(
    { name: "set_progress", readOnly: true, description: "Tell the task board what stage you are at: call it when you start each new stage of the work (a short imperative phrase like \"Check the official notice\"), optionally with a one-line summary of where the task stands. The person sees the stages as the task's progress.", inputSchema: { type: "object", additionalProperties: false, required: ["step"], properties: { step: { type: "string", description: "The stage you are starting, under 60 characters." }, summary: { type: "string", description: "Optional one line on where the task stands now." } } } },
    { name: "request_input", readOnly: true, description: "Ask the person something only they can decide or provide (a choice between options, a missing detail, a confirmation before acting). The task pauses as \"needs input\" when your reply ends, and their answer arrives as the next message in this session. Give suggested answers as options when there are obvious ones. After calling it, end your reply with what you found so far in a few short lines; do not guess the answer.", inputSchema: { type: "object", additionalProperties: false, required: ["question"], properties: { question: { type: "string", description: "One clear question in the person's language." }, options: { type: "array", maxItems: 4, items: { type: "string" }, description: "Suggested answers as short button labels." } } } },
  );
  if (mode === "main") list.push({ name: "spawn_subagent", description: "Hand a task to a subagent that works in its own session with the same tools, so this chat stays short. Use it for anything needing several tool calls, reading long material or waiting. When it ends, its short result is posted to this chat by itself (you are not called for it), so do not promise to report back. Give complete, self-contained instructions.", inputSchema: { type: "object", additionalProperties: false, required: ["title", "instructions"], properties: { title: { type: "string", description: "A few words naming the task." }, instructions: { type: "string" } } } });
  else list.push({ name: "report_failure", readOnly: true, description: "End this task as FAILED. Call it when the task cannot be done as instructed: a tool it needs is not in your tool list, a required step is impossible with the tools you have, or access is refused. Give the reason (which tool or step is missing). Do not substitute a different method instead. After calling it, end your reply with one short line.", inputSchema: { type: "object", additionalProperties: false, required: ["reason"], properties: { reason: { type: "string", description: "What is missing or impossible, e.g. 'browser_navigate is not available'." } } } }, { name: "notify_user", description: "Send the person a message in the agent chat (and a push notification when they are away). Use it only for something worth their attention: a reminder they asked for, an important email, a conflict, a change they are tracking. Keep it short and specific; put the point in the first sentence, since the notification shows the message itself. Set urgent only when they should stop what they are doing and act soon (a deadline within hours, a reply someone is waiting on, something failing that needs them); urgent notifications ring and pop up, the rest arrive silently.", inputSchema: { type: "object", additionalProperties: false, required: ["message"], properties: { message: { type: "string" }, urgent: { type: "boolean", description: "Interrupt the person now. Default false." } } } });
  return list;
}

type AgentSession = NonNullable<ToolRequestContext["agent"]>;
/**
 * A run nobody watches may have read text that tells it what to do, so it reaches no further than its own task: not
 * another task (which may be allowed more than this run is), and not the words of one the person gave special access to.
 * The main chat, where the person is, may change any of the agent's tasks.
 */
function taskToChange(agent: AgentSession, id: string, newInstructions: boolean): AgentSchedule {
  const task = getAgentSchedule(agent.userId, id);
  if (agent.autonomous && (!agent.runId || getAgentRun(agent.userId, agent.runId)?.scheduleId !== id)) throw new Error("An automatic run may only change the scheduled task that started it. Tell the person what should change instead.");
  if (task?.target !== "agent") throw new Error("Schedule not found.");
  if (agent.autonomous && newInstructions && (task.tools || task.toolLevels || task.storageFolder)) throw new Error("The person gave this task its own tools or permissions for the instructions it has, so only they can change those. Leave a note for the next run with scheduled_task_control instead.");
  return task;
}
/** What an automatic run schedules may use what the run itself may, and no more. */
function inheritedLimits(agent: AgentSession): Pick<AgentRunLimits, "tools" | "toolLevels" | "storageFolder"> {
  if (!agent.autonomous) return {};
  const run = agent.runId ? getAgentRun(agent.userId, agent.runId) : undefined, limits = run && limitsOfRun(run);
  if (!limits) throw new Error("This run's own limits are not known, so it cannot schedule work.");
  const { tools, toolLevels, storageFolder } = limits;
  return { ...(tools ? { tools } : {}), ...(toolLevels ? { toolLevels } : {}), ...(storageFolder ? { storageFolder } : {}) };
}

/** Instructions written by an automatic run must not carry private text into a later run's web address (see addresses.ts). */
function checkAddresses(agent: AgentSession, request: ToolRequestContext, instructions: string | undefined) {
  if (!agent.autonomous || !instructions) return;
  const run = agent.runId ? getAgentRun(agent.userId, agent.runId) : undefined;
  const given = addressesIn([run?.instructions, readAgentProfile(agent.userId)?.settings.instructions].filter(Boolean).join("\n"));
  const unknown = unknownAddress(addressesIn((instructions.match(/https?:\/\/\S+/g) ?? []).join("\n")), request.history(), given);
  if (unknown) throw new Error(`The instructions name an address that neither the person nor a search gave (${unknown.slice(0, 200)}). Leave it out and describe what to look for.`);
}

const str = (value: unknown) => typeof value === "string" ? value : undefined;
const timeArg = (value: unknown) => value === null ? null : str(value);

/** The agent's own tools, offered only in agent sessions. */
export function agentToolSource(handlers: AgentToolHandlers): ToolProviderSource {
  return {
    id: "agent",
    providers(request: ToolRequestContext): ToolProvider[] {
      const agent = request.agent;
      if (!agent) return [];
      const offered = specs(agent.mode);
      const provider: ToolProvider = {
        manifest: manifest(offered.map(spec => spec.name)),
        tools: () => offered,
        async execute(name, args) {
          const userId = agent.userId;
          if (name === "workboard_list") {
            const kind = str(args.kind);
            const out: Record<string, unknown> = {};
            if (!kind || ITEM_KINDS.includes(kind)) for (const itemKind of kind ? [kind] : ITEM_KINDS) out[`${itemKind}s`] = listAgentItems(userId, itemKind as AgentItemKind).slice(0, 200);
            if (!kind || kind === "schedules") out.schedules = listAgentSchedules(userId, { target: "agent" }).slice(0, 200);
            if (!kind || kind === "subagents") out.subagents = listAgentRuns(userId, { limit: 20 }).runs.map(({ id, kind: runKind, title, status, result, error, createdAt, finishedAt }) => ({ id, kind: runKind, title, status, result: result?.slice(0, 1500), error, createdAt, finishedAt }));
            return { result: out };
          }
          if (name === "workboard_add") return { result: addAgentItem(userId, { kind: str(args.kind) as AgentItemKind, title: str(args.title), body: str(args.body), status: str(args.status), startsAt: str(args.starts_at), endsAt: str(args.ends_at) }) };
          if (name === "workboard_update") return { result: updateAgentItem(userId, String(args.id || ""), { title: str(args.title), body: str(args.body), status: str(args.status), startsAt: timeArg(args.starts_at), endsAt: timeArg(args.ends_at) }) };
          if (name === "workboard_remove") return { result: { removed: removeAgentItem(userId, String(args.id || "")) } };
          if (name === "notify_wakeup" || name === "update_wakeup") checkAddresses(agent, request, str(args.instructions));
          if (name === "notify_wakeup") return { result: addAgentSchedule(userId, { ...inheritedLimits(agent), ...(request.storageFolder ? { storageFolder: request.storageFolder } : {}), title: str(args.title), instructions: str(args.instructions), at: str(args.at), inMinutes: typeof args.in_minutes === "number" ? args.in_minutes : undefined, everyMinutes: typeof args.every_minutes === "number" ? args.every_minutes : undefined, timeZone: request.clientContext?.timeZone }, handlers.minIntervalMinutes(userId)) };
          if (name === "update_wakeup") {
            const id = String(args.id || ""), task = taskToChange(agent, id, str(args.instructions) !== undefined);
            checkTaskFolder(request.storageFolder, task, request.conversationId);
            const updated = updateAgentSchedule(userId, id, { title: str(args.title), instructions: str(args.instructions), at: str(args.at), everyMinutes: typeof args.every_minutes === "number" ? args.every_minutes : undefined, enabled: typeof args.enabled === "boolean" ? args.enabled : undefined }, handlers.minIntervalMinutes(userId));
            handlers.releaseSchedule?.(userId, id);
            return { result: updated };
          }
          if (name === "cancel_wakeup") { const id = String(args.id || ""); taskToChange(agent, id, false); const removed = removeAgentSchedule(userId, id); handlers.releaseSchedule?.(userId, id); return { result: { removed } }; }
          if (name === "spawn_subagent") return { result: await handlers.spawnSubagent(userId, { title: String(args.title || ""), instructions: String(args.instructions || "") }) };
          if (name === "report_failure") {
            if (!agent.runId) return { result: { error: "Only a subagent can report a failed task." } };
            const reason = String(args.reason || "").trim().slice(0, 2000);
            if (!reason) return { result: { recorded: false, error: "Give the reason: which tool or step is missing. The task is not marked as failed." } };
            handlers.reportFailure(userId, { runId: agent.runId, reason });
            return { result: { recorded: true, note: "The task is marked failed. End your reply now with one short line; do not try another method." } };
          }
          if (name === "suggest_action") {
            const options = choiceOptions(args.options);
            if (!String(args.title || "").trim() || !options) return { result: { shown: false, error: "A title and at least one option are required." } };
            return { result: { shown: true, note: "The card is shown. The person's tap arrives as their next message; wait for it before acting." } };
          }
          if (name === "set_progress") {
            if (!agent.runId) return { result: { error: "Only a subagent has a task to report progress on." } };
            handlers.setProgress(userId, { runId: agent.runId, step: String(args.step || ""), summary: str(args.summary) });
            return { result: { recorded: true } };
          }
          if (name === "request_input") {
            if (!agent.runId) return { result: { error: "Only a subagent can pause its task for input." } };
            const question = String(args.question || "").trim().slice(0, 2000);
            if (!question) return { result: { error: "A question is required." } };
            handlers.requestInput(userId, { runId: agent.runId, question, options: choiceOptions(args.options) });
            return { result: { recorded: true, note: "The task will pause for the person's answer when this reply ends. End your reply now with a few short lines on what you found so far." } };
          }
          if (name === "notify_user") { await handlers.notifyUser(userId, { message: String(args.message || ""), runId: agent.runId, urgent: args.urgent === true }); return { result: { delivered: true } }; }
          throw new Error(`Unknown agent tool ${name}.`);
        },
      };
      return [provider];
    },
  };
}
