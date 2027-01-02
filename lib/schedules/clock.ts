import { advanceAgentSchedule, dueAgentSchedules, recordScheduleOutcome } from "../agent/store";
import { pumpRuns, startScheduledAgentRun } from "../agent/runtime";
import { failInterruptedScheduledWork, runChatSchedule, watchScheduledRuns } from "./runtime";

/**
 * The scheduled-task clock, apart from the agent's: it checks for due tasks every few seconds, on the second, so a task
 * set for 09:00 starts within a few seconds of 09:00 whether or not anyone uses the agent. Chat tasks write into their
 * chat; agent tasks queue a subagent run.
 */
const TICK_MS = 5_000;
type ClockState = { started: boolean; ticking?: Promise<void>; timer?: ReturnType<typeof setInterval> };
declare global { var neuralScheduleClock: ClockState | undefined; }
const state: ClockState = globalThis.neuralScheduleClock ??= { started: false };

async function tick() {
  const at = Date.now();
  for (const due of dueAgentSchedules(new Date(at))) {
    try {
      if (due.target === "chat") await runChatSchedule(due);
      else await startScheduledAgentRun(due, at);
    } catch (error) {
      console.error(`Scheduled task ${due.id} failed to start`, error);
      // The failure shows on the task, and a slot not used up yet is, instead of failing again every few seconds.
      recordScheduleOutcome(due.id, { status: "failed", error: error instanceof Error ? error.message : String(error) });
      advanceAgentSchedule(due.id, Date.now(), due.nextRunAt);
    }
  }
  watchScheduledRuns();
  // Not awaited: a model server that does not answer must not hold up the next minute's chat tasks.
  void pumpRuns().catch(error => console.error("Agent runs failed to start", error));
}

/** Starts the clock once per server process. */
export function ensureScheduleClock() {
  if (state.started) return;
  state.started = true;
  failInterruptedScheduledWork();
  const run = () => { state.ticking ??= tick().catch(error => console.error("Scheduled task tick failed", error)).finally(() => { state.ticking = undefined; }); };
  // On the second, so runs land close to the minute they are due.
  setTimeout(() => { run(); state.timer = setInterval(run, TICK_MS); state.timer.unref?.(); }, 1_000 - (Date.now() % 1_000) + 50).unref?.();
}
