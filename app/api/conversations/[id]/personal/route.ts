import { agentConversation } from "@/lib/agent/store";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { readConversation } from "@/lib/conversations";
import { chatSwitches, copyChatPersonal, ownsConversation, removePromptRecord, setChatSwitches } from "@/lib/personal-store";
import { bindOpenedChat, refreshPrompt, shownPromptRecords } from "@/lib/prompt-records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

async function owned(request: Request, context: Params) {
  const user = requireUser(request), { id } = await context.params;
  if (!ownsConversation(user.id, id) || agentConversation(id)) throw new AuthError("대화를 찾지 못했습니다.", 404);
  return { user, id };
}

/** What a chat keeps for itself: its personalization switches and the system prompts it was given. */
export async function GET(request: Request, context: Params) {
  try {
    const { user, id } = await owned(request, context), conversation = await readConversation(id, user.id);
    if (conversation) await bindOpenedChat(user.id, user.role, conversation);
    return Response.json({ switches: chatSwitches(user.id, id), prompts: await shownPromptRecords(user.id, user.role, id) });
  } catch (error) { return authErrorResponse(error); }
}

export async function PUT(request: Request, context: Params) {
  try {
    const { user, id } = await owned(request, context), body = await request.json().catch(() => ({})) as { switches?: unknown };
    setChatSwitches(user.id, id, body.switches);
    return Response.json({ switches: chatSwitches(user.id, id) });
  } catch (error) { return authErrorResponse(error); }
}

/** refresh: take the prompt the settings hold now. remove: forget a recorded one. copy: start with those of `from`. */
export async function POST(request: Request, context: Params) {
  try {
    const { user, id } = await owned(request, context), body = await request.json().catch(() => ({})) as { action?: string; modelId?: unknown; presetId?: unknown; from?: unknown };
    const modelId = String(body.modelId || ""), presetId = typeof body.presetId === "string" && body.presetId ? body.presetId : undefined;
    if (body.action === "refresh") await refreshPrompt(user.id, user.role, id, modelId, presetId);
    else if (body.action === "remove") removePromptRecord(user.id, id, modelId, presetId);
    else if (body.action === "copy" && ownsConversation(user.id, String(body.from || ""))) copyChatPersonal(user.id, String(body.from), id);
    else throw new AuthError("action must be refresh, remove or copy.", 400);
    return Response.json({ prompts: await shownPromptRecords(user.id, user.role, id) });
  } catch (error) { return authErrorResponse(error); }
}
