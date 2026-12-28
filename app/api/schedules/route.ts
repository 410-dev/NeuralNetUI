import { authErrorResponse, requireUser } from "@/lib/auth";
import { addAgentSchedule, getAgentSchedule, listAgentSchedules, removeAgentSchedule, updateAgentSchedule } from "@/lib/agent/store";
import { markAgentChanged, releaseScheduleSessions } from "@/lib/agent/runtime";
import { ensureScheduleClock } from "@/lib/schedules/clock";
import { planAgentAccess } from "@/lib/plans";
import { chatTitles, presentSchedule, scheduleInputFromBody, usableChat } from "@/lib/schedules/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function guard(request: Request) {
  const user = requireUser(request); const access = planAgentAccess(user.id);
  if (!access.enabled) throw Object.assign(new Error("Scheduled tasks are not available on this plan."), { status: 403 });
  return { user, access };
}
const fail = (message: string, status = 400) => Object.assign(new Error(message), { status });

function checkChat(userId: string, target: unknown, conversationId: unknown) {
  if (target !== "chat" || typeof conversationId !== "string" || !conversationId) return;
  const state = usableChat(userId, conversationId);
  if (state === "missing") throw fail("That chat does not exist any more.");
  if (state === "temporary") throw fail("A temporary chat is deleted when it is closed, so nothing can run in it.");
  if (state === "agent") throw fail("The agent's chats take agent tasks only.");
}

/** Every scheduled task of the account: chat tasks and the agent's own. */
export async function GET(request: Request) {
  try {
    const user = requireUser(request); ensureScheduleClock();
    const access = planAgentAccess(user.id);
    if (!access.enabled) return Response.json({ access, schedules: [] });
    const conversationId = new URL(request.url).searchParams.get("conversationId") || undefined;
    const tasks = listAgentSchedules(user.id).filter(task => !conversationId || task.conversationId === conversationId);
    const titles = chatTitles(user.id, tasks);
    return Response.json({ access, schedules: tasks.map(task => presentSchedule(task, titles)) });
  } catch (error) { return authErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const { user, access } = guard(request);
    const body = await request.json() as Record<string, unknown>;
    checkChat(user.id, body.target, body.conversationId);
    const task = addAgentSchedule(user.id, scheduleInputFromBody(body), access.minIntervalMinutes);
    markAgentChanged(user.id);
    return Response.json({ schedule: presentSchedule(task, chatTitles(user.id, [task])) }, { status: 201 });
  } catch (error) { return authErrorResponse(error); }
}

export async function PATCH(request: Request) {
  try {
    const { user, access } = guard(request);
    const body = await request.json() as Record<string, unknown>;
    const id = String(body.id || "");
    const current = getAgentSchedule(user.id, id);
    if (!current) throw fail("Scheduled task not found.", 404);
    checkChat(user.id, body.target ?? current.target, "conversationId" in body ? body.conversationId : undefined);
    const task = updateAgentSchedule(user.id, id, scheduleInputFromBody(body), access.minIntervalMinutes);
    markAgentChanged(user.id);
    if (task.target === "agent") void releaseScheduleSessions(user.id, id).catch(() => undefined);
    return Response.json({ schedule: presentSchedule(task, chatTitles(user.id, [task])) });
  } catch (error) { return authErrorResponse(error); }
}

export async function DELETE(request: Request) {
  try {
    const { user } = guard(request);
    const body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 200) : [String(body.id || "")];
    for (const id of ids) { removeAgentSchedule(user.id, id); void releaseScheduleSessions(user.id, id).catch(() => undefined); }
    markAgentChanged(user.id);
    return new Response(null, { status: 204 });
  } catch (error) { return authErrorResponse(error); }
}
