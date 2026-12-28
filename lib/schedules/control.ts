/**
 * What the model decided during a scheduled run with scheduled_task_control, read when the run ends: skip (the run
 * condition did not hold, so the run leaves no trace), finish (the stop condition holds, no more runs) and a note for
 * the next run. Kept per run id, across module reloads.
 */
export type ScheduleControl = { skip?: boolean; finish?: boolean; note?: string };
const controls: Map<string, ScheduleControl> = (globalThis as { neuralScheduleControls?: Map<string, ScheduleControl> }).neuralScheduleControls ??= new Map();

export function setScheduleControl(runId: string, patch: ScheduleControl) {
  controls.set(runId, { ...controls.get(runId), ...patch });
}

export function takeScheduleControl(runId: string): ScheduleControl {
  const value = controls.get(runId) ?? {};
  controls.delete(runId);
  return value;
}

/** The model-only lines that tell a run about its conditions and the note the previous run left. */
export function scheduleConditionLines(input: { runCondition?: string; stopCondition?: string; memo?: string }) {
  return [
    input.runCondition ? `Run only if: ${input.runCondition}\nCheck this first (with tools if needed). If it does not hold, call scheduled_task_control with action "skip" and end with one short line: this run is then removed and the person is not notified.` : "",
    input.stopCondition ? `Stop when: ${input.stopCondition}\nWhen this holds, finish this run's work for the person and call scheduled_task_control with action "finish": no more runs follow.` : "",
    input.memo ? `Note the previous run left: ${input.memo}` : "",
    "To leave a note for the next run (what you saw, to compare against next time), call scheduled_task_control with action \"note\".",
  ].filter(Boolean).join("\n\n");
}
