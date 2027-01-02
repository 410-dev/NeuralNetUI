import type { ToolCallContext, ToolContext, ToolProvider, ToolSpec } from "../tools/types.ts";
import { builtinToolProvider } from "../tools/catalog.ts";
import { db } from "../database.ts";
import { planAgentAccess } from "../plans.ts";
import { agentClock } from "../agent/defaults.ts";
import { addAgentSchedule, checkTaskFolder, getAgentSchedule, listAgentSchedules, removeAgentSchedule, updateAgentSchedule, type AgentSchedule, type AgentScheduleInput } from "../agent/store.ts";
import { describeRule, upcomingOccurrences, validTimeZone, type ScheduleRule } from "./rules.ts";
import { setScheduleControl } from "./control.ts";

export const SCHEDULED_TASKS_PROVIDER_ID = "scheduled-tasks";
const WEEKDAY_NAMES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const TIME = { type: "string", description: "ISO 8601 date-time with offset, e.g. 2026-12-29T09:00:00+09:00" };
const CLOCK = { type: "string", pattern: "^\\d{1,2}:\\d{2}$", description: "Local time HH:MM (24-hour)" };

/** Words for a person (or the model) about when a task runs, in its time zone. */
export function scheduleTimingWords(schedule: Pick<AgentSchedule, "kind" | "rule" | "nextRunAt" | "timeZone">, ko: boolean) {
  if (schedule.kind === "recurring" && schedule.rule) return describeRule(schedule.rule, ko);
  return schedule.nextRunAt ? (ko ? `한 번 · ${agentClock(new Date(schedule.nextRunAt), schedule.timeZone)}` : `Once at ${agentClock(new Date(schedule.nextRunAt), schedule.timeZone)}`) : (ko ? "한 번 (실행됨)" : "Once (done)");
}

/** The next few runs of an enabled task, as epoch ms. */
export function nextRuns(schedule: AgentSchedule, count = 3): number[] {
  if (!schedule.enabled || !schedule.nextRunAt) return [];
  const first = Date.parse(schedule.nextRunAt);
  if (schedule.kind !== "recurring" || !schedule.rule) return [first];
  const list = upcomingOccurrences(schedule.rule, first - 1, validTimeZone(schedule.timeZone), count, first);
  const ends = schedule.endsAt ? Date.parse(schedule.endsAt) : Infinity;
  const left = schedule.maxRuns ? Math.max(0, schedule.maxRuns - (schedule.runCount ?? 0)) : Infinity;
  return list.filter(at => at <= ends).slice(0, Math.min(count, left));
}

/** What the model reads about a task. */
function forModel(schedule: AgentSchedule) {
  return {
    id: schedule.id, title: schedule.title, enabled: schedule.enabled, target: schedule.target === "chat" ? (schedule.conversationId ? "chat" : "new_chat") : "agent",
    ...(schedule.conversationId ? { conversation_id: schedule.conversationId } : {}), mode: schedule.mode, instructions: schedule.instructions.slice(0, 2000),
    timing: scheduleTimingWords(schedule, false), time_zone: schedule.timeZone, next_runs: nextRuns(schedule).map(at => agentClock(new Date(at), schedule.timeZone)),
    ...(schedule.runCondition ? { run_if: schedule.runCondition } : {}), ...(schedule.stopCondition ? { stop_when: schedule.stopCondition } : {}),
    ...(schedule.endsAt ? { end_at: schedule.endsAt } : {}), ...(schedule.maxRuns ? { max_runs: schedule.maxRuns } : {}), runs_so_far: schedule.runCount ?? 0,
    model: schedule.modelId ? `pinned: ${schedule.modelId}` : "follows the chat's model", ...(schedule.lastStatus ? { last_status: schedule.lastStatus } : {}), ...(schedule.endReason ? { ended: schedule.endReason } : {}), ...(schedule.memo ? { note: schedule.memo } : {}),
  };
}

const str = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : typeof value === "string" && value.trim() && Number.isFinite(Number(value)) ? Number(value) : undefined;
const weekdays = (value: unknown) => Array.isArray(value) ? value.map(item => typeof item === "number" ? item % 7 : WEEKDAY_NAMES.indexOf(String(item).trim().toLowerCase().slice(0, 3))).filter(day => day >= 0) : undefined;

/** The repeat rule the arguments describe, if any. */
function ruleFromArgs(args: Record<string, unknown>): ScheduleRule | undefined {
  const every = num(args.every_minutes);
  if (every !== undefined) return { type: "interval", minutes: every, ...(str(args.active_from) && str(args.active_until) ? { window: { start: str(args.active_from)!, end: str(args.active_until)! } } : {}), ...(weekdays(args.weekdays)?.length ? { days: weekdays(args.weekdays) } : {}) };
  if (Array.isArray(args.daily_times) && args.daily_times.length) return { type: "calendar", times: args.daily_times.map(String), ...(weekdays(args.weekdays)?.length ? { days: weekdays(args.weekdays) } : {}), ...(Array.isArray(args.month_days) && args.month_days.length ? { monthDays: args.month_days.map(Number) } : {}) };
  if (str(args.cron)) return { type: "cron", expr: str(args.cron)! };
  return undefined;
}

function inputFromArgs(args: Record<string, unknown>, ctx: ToolContext, creating: boolean): AgentScheduleInput {
  const rule = ruleFromArgs(args);
  const input: AgentScheduleInput = {
    title: str(args.title), instructions: str(args.instructions),
    ...(args.mode === "wake" || args.mode === "prompt" ? { mode: args.mode } : {}),
    ...(rule ? { rule, kind: "recurring" as const } : str(args.at) || num(args.in_minutes) !== undefined ? { kind: "once" as const } : {}),
    ...(str(args.at) ? { at: str(args.at) } : {}), ...(num(args.in_minutes) !== undefined ? { inMinutes: num(args.in_minutes) } : {}),
    ...(str(args.time_zone) || creating ? { timeZone: str(args.time_zone) || ctx.clientContext?.timeZone } : {}),
    ...("run_if" in args ? { runCondition: str(args.run_if) ?? null } : {}), ...("stop_when" in args ? { stopCondition: str(args.stop_when) ?? null } : {}),
    ...("end_at" in args ? { endsAt: str(args.end_at) ?? null } : {}), ...("max_runs" in args ? { maxRuns: num(args.max_runs) ?? null } : {}),
    ...(typeof args.notify === "boolean" ? { notify: args.notify } : {}), ...(typeof args.enabled === "boolean" ? { enabled: args.enabled } : {}),
  };
  // Pinned by default when scheduling: the runs keep the model this reply ran on.
  const pin = typeof args.pin_model === "boolean" ? args.pin_model : creating ? true : undefined;
  if (pin === true && ctx.selection && !ctx.agent) Object.assign(input, { modelId: ctx.selection.modelId, reasoningPresetId: ctx.selection.reasoningPresetId ?? null });
  if (pin === false) Object.assign(input, { modelId: null, reasoningPresetId: null });
  // Changing only the time of a one-time task keeps it one-time; a new `at` on a recurring one moves its next run.
  if (!creating && input.kind === "once" && !rule) delete input.kind;
  return input;
}

const TIMING_PROPERTIES = {
  at: { ...TIME, description: "One time: when to run (ISO 8601 with offset). For a repeating task: when its first run happens." },
  in_minutes: { type: "number", minimum: 0, description: "One time: run this many minutes from now (\"in 2 hours\" → 120)." },
  every_minutes: { type: "number", minimum: 1, description: "Repeat at this interval." },
  active_from: { ...CLOCK, description: "With every_minutes: only run from this local time..." },
  active_until: { ...CLOCK, description: "...until this local time (may wrap past midnight)." },
  daily_times: { type: "array", items: CLOCK, maxItems: 48, description: "Repeat at these local clock times (every day, or on weekdays / month_days)." },
  weekdays: { type: "array", items: { type: "string", enum: WEEKDAY_NAMES }, description: "Only on these days of the week (with daily_times or every_minutes)." },
  month_days: { type: "array", items: { type: "integer", minimum: -1, maximum: 31 }, description: "With daily_times: only on these days of the month; -1 is the last day." },
  cron: { type: "string", description: "Instead of the above: a five-field cron expression in the task's time zone, e.g. \"0 9 * * 1-5\"." },
  time_zone: { type: "string", description: "IANA time zone; defaults to the person's." },
  run_if: { type: "string", description: "Condition checked at the start of every run (e.g. \"the price is under $500\", \"there is new mail from Kim\"). When it does not hold the run leaves no trace and nobody is notified." },
  stop_when: { type: "string", description: "The task ends by itself once this holds (e.g. \"the package was delivered\")." },
  end_at: { ...TIME, description: "No runs after this time." },
  max_runs: { type: "integer", minimum: 1, description: "End after this many runs." },
  notify: { type: "boolean", description: "Send the person a push notification with each result. Default true." },
  pin_model: { type: "boolean", description: "Keep running on the model (and reasoning level) used in this reply, even if the chat switches models later. Default true when scheduling; false lets each run use the chat's model at that time." },
};

function specs(ctx: ToolContext): ToolSpec[] {
  const list: ToolSpec[] = [];
  const scheduled = Boolean(ctx.scheduledRun);
  if (!ctx.agent) {
    if (!scheduled) list.push({
      name: "schedule_task",
      description: "Schedule work for later or on repeat. At each run your instructions arrive as a new message in this chat and you answer them there (mode \"prompt\"), or you are woken up in this chat to pick the work back up (mode \"wake\", for checking back on something you started). Use it for reminders, periodic checks, daily briefings, watching something until a condition holds, or coming back to a task later. Give the timing as exactly one of: at or in_minutes (one time), every_minutes (interval, optionally inside active_from/active_until and on weekdays), daily_times (clock times, optionally with weekdays or month_days), or cron. Optional: run_if (each run first checks it and leaves no trace if it does not hold), stop_when, end_at, max_runs. Write instructions that make sense on their own when they arrive later. Afterwards, tell the person what was scheduled using the returned timing and next_runs.",
      inputSchema: { type: "object", additionalProperties: false, required: ["title", "instructions"], properties: {
        title: { type: "string", description: "A few words naming the task." },
        instructions: { type: "string", description: "What to do at each run, complete and self-contained (what to check, what to compare against, what to tell the person)." },
        mode: { type: "string", enum: ["prompt", "wake"], description: "prompt (default): the instructions are sent as a message. wake: a short wake-up for you to continue the conversation's work; the instructions say why." },
        target: { type: "string", enum: ["this_chat", "new_chat", "agent"], description: "this_chat (default): runs in this chat. new_chat: every run starts a fresh chat (daily briefings). agent: hands it to the person's personal agent, which works on its own and writes to the agent chat when there is something to tell." },
        ...TIMING_PROPERTIES,
      } },
    });
    list.push(
      { name: "list_scheduled_tasks", readOnly: true, description: "List the person's scheduled tasks with their timing, next runs, conditions and state.", inputSchema: { type: "object", additionalProperties: false, properties: { scope: { type: "string", enum: ["this_chat", "all"], description: "this_chat (default) or all of the person's tasks." } } } },
      { name: "update_scheduled_task", description: "Change, pause (enabled false) or resume a scheduled task by id. Omitted fields stay; giving new timing replaces the old timing; empty strings clear run_if, stop_when or end_at.", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" }, title: { type: "string" }, instructions: { type: "string" }, mode: { type: "string", enum: ["prompt", "wake"] }, enabled: { type: "boolean" }, ...TIMING_PROPERTIES } } },
      { name: "cancel_scheduled_task", description: "Delete a scheduled task by id.", inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: { type: "string" } } } },
    );
  }
  if (scheduled) list.push({
    name: "scheduled_task_control", readOnly: true,
    description: "Only in a run a scheduled task started. skip: its run condition does not hold now, so this run is removed and nobody is notified. finish: its stop condition holds (or the work is done for good), so no more runs follow. note: keep a short note for the next run (what you saw, to compare against).",
    inputSchema: { type: "object", additionalProperties: false, required: ["action"], properties: { action: { type: "string", enum: ["skip", "finish", "note"] }, note: { type: "string", description: "For note (also allowed with skip and finish): at most a few lines." } } },
  });
  return list;
}

function conversationFlags(conversationId: string, userId: string) {
  return db.prepare("SELECT temporary, deleted_at FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, userId) as { temporary: number; deleted_at: string | null } | undefined;
}

/** A task this request may change: the person's own, and during a scheduled run only that run's own task. */
function ownTask(ctx: ToolCallContext, id: string) {
  const task = getAgentSchedule(ctx.userId, id);
  if (!task) throw new Error("Scheduled task not found. Call list_scheduled_tasks for the ids.");
  if (ctx.scheduledRun && ctx.scheduledRun.scheduleId !== id) throw new Error("A scheduled run may only change its own task.");
  return task;
}

export const scheduledTasksProvider: ToolProvider = {
  manifest: builtinToolProvider(SCHEDULED_TASKS_PROVIDER_ID)!,
  // Scheduled work runs on the server on its own, which the plan's agent switch governs. The agent's main chat has its
  // own wakeups; its subagents see only the control function, and only in runs a schedule started.
  available: ctx => planAgentAccess(ctx.userId).enabled && (!ctx.agent || Boolean(ctx.scheduledRun)),
  tools: ctx => specs(ctx),
  async execute(name, args, ctx) {
    const minimum = planAgentAccess(ctx.userId).minIntervalMinutes;
    if (name === "scheduled_task_control") {
      if (!ctx.scheduledRun) return { result: { error: "Only a run started by a scheduled task can use this." } };
      const action = String(args.action || "");
      const note = str(args.note)?.slice(0, 4000);
      if (!["skip", "finish", "note"].includes(action)) return { result: { error: "action must be skip, finish or note." } };
      setScheduleControl(ctx.scheduledRun.runId, { ...(action === "skip" ? { skip: true } : {}), ...(action === "finish" ? { finish: true } : {}), ...(note ? { note } : {}) });
      return { result: { recorded: true, note: action === "skip" ? "This run will be removed when your reply ends. End now with one short line." : action === "finish" ? "No more runs will follow this one. Finish this run's answer for the person." : "Saved for the next run." } };
    }
    if (name === "list_scheduled_tasks") {
      const all = args.scope === "all" || ctx.agent;
      const tasks = listAgentSchedules(ctx.userId).filter(task => all || task.conversationId === ctx.conversationId || task.sourceConversationId === ctx.conversationId);
      return { result: { tasks: tasks.slice(0, 100).map(forModel), ...(all ? {} : { note: "Only tasks of this chat. Use scope \"all\" for every task." }) } };
    }
    if (name === "schedule_task") {
      if (ctx.scheduledRun) return { result: { error: "A scheduled run cannot create new tasks." } };
      const target = args.target === "agent" ? "agent" : args.target === "new_chat" ? "new_chat" : "this_chat";
      if (target === "this_chat") {
        const flags = conversationFlags(ctx.conversationId, ctx.userId);
        if (!flags || flags.deleted_at) return { result: { error: "This chat is not saved, so nothing can run in it. Use target new_chat." } };
        if (flags.temporary) return { result: { error: "This is a temporary chat, which is deleted when it is closed. Ask the person to keep the chat first, or use target new_chat." } };
      }
      const input = inputFromArgs(args, ctx, true);
      if (!input.rule && !input.at && input.inMinutes === undefined) return { result: { error: "Give the timing: at, in_minutes, every_minutes, daily_times or cron." } };
      const created = addAgentSchedule(ctx.userId, {
        ...input, target: target === "agent" ? "agent" : "chat", conversationId: target === "this_chat" ? ctx.conversationId : null, sourceConversationId: ctx.conversationId,
        // The chat's tool switches go with the task, so its runs can use what this reply could.
        ...(target !== "agent" && ctx.toolState ? { toolState: ctx.toolState } : {}),
        // An agent task has the agent's own access; a chat limited to a folder passes its limit on.
        ...(target === "agent" && ctx.storageFolder ? { storageFolder: ctx.storageFolder } : {}),
      }, minimum);
      return { result: { scheduled: true, task: forModel(created), ...(target === "agent" ? { note: "The personal agent runs it at its times. It writes to the agent chat only when it has something to tell the person (say so in the instructions) or when a run fails." } : {}) } };
    }
    if (name === "update_scheduled_task") {
      const task = ownTask(ctx, String(args.id || ""));
      checkTaskFolder(ctx.storageFolder, task, ctx.conversationId);
      const input = inputFromArgs(args, ctx, false);
      return { result: { updated: true, task: forModel(updateAgentSchedule(ctx.userId, task.id, input, minimum)) } };
    }
    if (name === "cancel_scheduled_task") {
      const task = ownTask(ctx, String(args.id || ""));
      if (ctx.scheduledRun) { setScheduleControl(ctx.scheduledRun.runId, { finish: true }); return { result: { cancelled: true, note: "No more runs will follow this one." } }; }
      return { result: { cancelled: removeAgentSchedule(ctx.userId, task.id) } };
    }
    throw new Error(`Unknown scheduled task function ${name}.`);
  },
};
