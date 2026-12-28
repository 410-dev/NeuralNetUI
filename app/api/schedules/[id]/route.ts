import { authErrorResponse, requireUser } from "@/lib/auth";
import { getAgentSchedule } from "@/lib/agent/store";
import { runScheduleNow } from "@/lib/agent/runtime";
import { planAgentAccess } from "@/lib/plans";
import { chatTitles, presentSchedule, scheduleHistory } from "@/lib/schedules/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One task with its recent runs. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = requireUser(request); const { id } = await context.params;
    const task = getAgentSchedule(user.id, id);
    if (!task) return Response.json({ error: "Scheduled task not found." }, { status: 404 });
    return Response.json({ schedule: presentSchedule(task, chatTitles(user.id, [task])), runs: scheduleHistory(user.id, task) });
  } catch (error) { return authErrorResponse(error); }
}

/** Runs the task now, outside its timing. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = requireUser(request); const { id } = await context.params;
    if (!planAgentAccess(user.id).enabled) return Response.json({ error: "Scheduled tasks are not available on this plan." }, { status: 403 });
    return Response.json(await runScheduleNow(user.id, id), { status: 202 });
  } catch (error) { return authErrorResponse(error); }
}
