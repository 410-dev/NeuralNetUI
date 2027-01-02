/** Starts server-side clocks when the server starts, not on the first request: the agent must run after a restart. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Before the first request: computers reconnect as soon as the port answers.
  const { installComputerHub } = await import("./lib/computer-hub");
  installComputerHub();
  const { releaseAllPlanAdmissions } = await import("./lib/plans");
  releaseAllPlanAdmissions();
  // Leftovers of downloads that were running when the last server ended.
  const { clearWorkFolders } = await import("./lib/work-files");
  await clearWorkFolders();
  const { announceSetupCode } = await import("./lib/setup-code");
  announceSetupCode();
  const { ensureAgentScheduler } = await import("./lib/agent/runtime");
  ensureAgentScheduler();
  const { ensureScheduleClock } = await import("./lib/schedules/clock");
  ensureScheduleClock();
  const { ensureRetentionMaintenanceScheduled } = await import("./lib/retention-maintenance");
  ensureRetentionMaintenanceScheduled();
  const { ensureSsoChecks } = await import("./lib/sso");
  ensureSsoChecks();
}
