import { agentAccess } from "@/lib/agent/runtime";
import { authErrorResponse, requireUser } from "@/lib/auth";
import { lastPersonalSwitches, listMemories, readPersonalization, saveLastPersonalSwitches, savePersonalization } from "@/lib/personal-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The account's personalization: its settings, the switches a new chat starts with, and (with ?memories=1) what is remembered. */
export async function GET(request: Request) {
  try {
    const user = requireUser(request), agent = agentAccess(user.id).enabled;
    const memories = new URL(request.url).searchParams.get("memories") === "1" ? { chat: listMemories(user.id, "chat"), agent: agent ? listMemories(user.id, "agent") : [] } : undefined;
    return Response.json({ settings: readPersonalization(user.id), switches: lastPersonalSwitches(user.id), agentEnabled: agent, ...(memories ? { memories } : {}) });
  } catch (error) { return authErrorResponse(error); }
}

/** A partial change: `settings` names only the fields that change, `switches` only the parts. */
export async function PUT(request: Request) {
  try {
    const user = requireUser(request), body = await request.json().catch(() => ({})) as { settings?: unknown; switches?: unknown };
    return Response.json({ ...(body.settings ? { settings: savePersonalization(user.id, body.settings) } : {}), ...(body.switches ? { switches: saveLastPersonalSwitches(user.id, body.switches) } : {}) });
  } catch (error) { return authErrorResponse(error); }
}
