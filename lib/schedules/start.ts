import { readUserPreferences } from "../auth";
import { runtimeModel } from "../chat/request";
import { readConfig } from "../config";
import { connectionForModel } from "../connection-drivers";
import { assertPlanAccess, planAgentAccess, planServesModel } from "../plans";
import { assertRoomForChat } from "../storage-usage";
import { agentModelAllowed } from "../agent/models";
import { advanceAgentSchedule, agentRunLoad, AGENT_RUN_LIMITS, deferAgentSchedule, recordScheduleOutcome, type AgentSchedule } from "../agent/store";
import type { ConnectionConfig, ModelConfig } from "../types";
import { createScheduleRun, recentScheduleRunCount } from "./store";

/**
 * What comes before every scheduled run, whether it writes into a chat or becomes a subagent: may the account run it, is
 * the hour's limit reached, which model does it use, and what happens to the task and the person when the answer is no.
 */

/** Runs one account may start in an hour, across all its tasks. */
export const SCHEDULE_RUNS_PER_HOUR = AGENT_RUN_LIMITS.perHour;
/** A run still waiting for a tool approval after this long is stopped. */
export const APPROVAL_WAIT_LIMIT_MS = 6 * 3600_000;
/** A one-time task that cannot run right now (the limit, its model) is tried again this often, for about six hours. */
const RETRY_MS = 10 * 60_000;
export const MAX_RETRIES = 36;

export const korean = (userId: string) => readUserPreferences(userId).language !== "en";

export type PickedModel = { model: ModelConfig; connection: ConnectionConfig; aliasBaseModelId?: string };
type ModelWish = { modelId?: string; aliasBaseModelId?: string };

/**
 * The model of an unattended run. `pinned` is used or the run fails: it never falls back to another one. Otherwise the
 * first usable of the wishes, the account's default and the workspace's models. `agent` leaves out models an
 * administrator did not open to the agent.
 */
export async function pickModel(userId: string, input: { pinned?: string; wishes?: ModelWish[]; agent?: boolean }): Promise<PickedModel> {
  const config = await readConfig(), ko = korean(userId);
  const prefs = readUserPreferences(userId) as { defaultModelId?: string; aliasBaseModelIds?: Record<string, string> };
  const usable = ({ modelId, aliasBaseModelId }: ModelWish) => {
    if (!modelId) return undefined;
    try {
      const chosenBase = aliasBaseModelId ?? prefs.aliasBaseModelIds?.[modelId];
      const { selected, base } = runtimeModel(config, { modelId, aliasBaseModelId: chosenBase }, userId);
      const connection = connectionForModel(config.connections, base);
      if (!connection || selected.imageGeneration || !planServesModel(userId, base.id, base.sourceModel)) return undefined;
      if (input.agent && (selected.visible === false || !agentModelAllowed(selected, config.models))) return undefined;
      return { base, picked: { model: selected, connection, aliasBaseModelId: selected.isAlias ? chosenBase : undefined } };
    } catch { return undefined; /* not usable for this account: try the next */ }
  };
  const others = () => config.models.filter(model => model.visible !== false && !model.imageGeneration).map(model => ({ modelId: model.id }));
  let found: ReturnType<typeof usable>;
  for (const wish of input.pinned ? [{ modelId: input.pinned }] : [...input.wishes ?? [], { modelId: prefs.defaultModelId }, ...others()]) if ((found = usable(wish))) break;
  if (!found && input.pinned) {
    const pinned = config.models.find(model => model.id === input.pinned), name = pinned?.name || input.pinned;
    // A model that was deleted will not come back by waiting; one that is only out of reach may.
    throw Object.assign(new Error(ko ? `고정한 모델(${name})을 지금 쓸 수 없습니다. 모델이 연결되어 있는지${input.agent ? "와 관리자가 에이전트에서 쓰도록 켰는지" : ""} 확인하거나 작업의 모델 고정을 바꿔 주세요.` : `The pinned model (${name}) is not available now. Check its connection${input.agent ? " and that an administrator opened it to the agent," : ""} or change the task's pinned model.`), { lasting: !pinned });
  }
  if (!found && input.agent) throw new Error(ko ? "에이전트가 쓸 수 있는 모델이 없습니다. 이 계정이 숨긴 모델인지(설정 > 모델), 관리자가 현재 플랜의 모델에 \"에이전트에서 사용 가능\"을 켰는지 확인해 주세요." : "No model is available to the agent: every model it may use is hidden for this account (Settings > Models > Hide model), or an administrator has not switched on \"Usable by the agent\" for one on this plan.");
  if (!found) throw new Error(ko ? "이 계정이 쓸 수 있는 모델이 없습니다." : "No model is available to this account.");
  // Says so when the account's token limit is reached, before anything is written for the run.
  assertPlanAccess(userId, found.base.id, found.base.sourceModel);
  return found.picked;
}

export type ScheduledTask = AgentSchedule & { userId: string };
/** How the person hears about a run that did not start: failed, or put off for a while. */
export type TellPerson = (outcome: "failed" | "delayed", text: string) => void;
type Prepared = { picked: PickedModel; refused?: undefined } | { refused: { reason: "plan" | "rate" | "model"; error: string } };

declare global { var neuralScheduleLimitNotices: Map<string, number> | undefined; }
/** When each account was last told that its hourly limit is reached: once an hour, not with every refused run. */
const limitNotices = globalThis.neuralScheduleLimitNotices ??= new Map<string, number>();

/** Checks a due (or hand-started) run. When it cannot start, the task and the person are dealt with here. */
export async function prepareRun(task: ScheduledTask, options: { manual?: boolean; wishes: ModelWish[]; tell: TellPerson }): Promise<Prepared> {
  const { userId } = task, ko = korean(userId), agent = task.target !== "chat";
  const refuse = (reason: "plan" | "rate" | "model", error: string, lasting = reason === "plan"): Prepared => {
    refuseRun(task, reason, error, lasting, options);
    return { refused: { reason, error } };
  };
  if (!planAgentAccess(userId).enabled) return refuse("plan", ko ? "현재 플랜에서는 예약 작업을 실행할 수 없습니다." : "The plan does not allow scheduled tasks.");
  if ((agent ? agentRunLoad(userId).recent : recentScheduleRunCount(userId)) >= SCHEDULE_RUNS_PER_HOUR) return refuse("rate", ko ? `한 시간에 ${SCHEDULE_RUNS_PER_HOUR}번까지만 실행할 수 있습니다.` : `At most ${SCHEDULE_RUNS_PER_HOUR} runs an hour.`);
  try {
    assertRoomForChat(userId);
    return { picked: await pickModel(userId, { pinned: task.modelId, wishes: options.wishes, agent }) };
  } catch (error) { return refuse("model", error instanceof Error ? error.message : String(error), (error as { lasting?: boolean }).lasting === true); }
}

function refuseRun(task: ScheduledTask, reason: "plan" | "rate" | "model", error: string, lasting: boolean, options: { manual?: boolean; tell: TellPerson }) {
  const retries = task.deferCount ?? 0;
  // The person who pressed "Run now" reads the reason right there.
  const tell = (outcome: "failed" | "delayed", text: string) => { if (!options.manual && task.notify !== false) options.tell(outcome, text); };
  // A one-time task has no next slot, so a passing problem must not use it up: a late reminder beats none.
  if (!options.manual && task.kind === "once" && !lasting && retries < MAX_RETRIES) {
    deferAgentSchedule(task.id, RETRY_MS);
    recordScheduleOutcome(task.id, { status: "deferred", error });
    if (!retries) tell("delayed", korean(task.userId) ? `${error} 10분마다 다시 시도합니다.` : `${error} Trying again every 10 minutes.`);
    return;
  }
  // Chat tasks keep their history here; an agent task's is its runs, and this one never became a run.
  if (task.target === "chat") createScheduleRun(task.userId, { scheduleId: task.id, conversationId: task.conversationId, status: "failed", error });
  recordScheduleOutcome(task.id, { status: "failed", error });
  if (!options.manual) advanceAgentSchedule(task.id, Date.now(), task.nextRunAt);
  if (reason === "rate") {
    if (Date.now() - (limitNotices.get(task.userId) ?? 0) < 3600_000) return;
    limitNotices.set(task.userId, Date.now());
  }
  tell("failed", error);
}
