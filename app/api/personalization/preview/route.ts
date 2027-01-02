import { agentConversation } from "@/lib/agent/store";
import { authErrorResponse, requireUser } from "@/lib/auth";
import { runtimeModel } from "@/lib/chat/request";
import { readConfig } from "@/lib/config";
import { isTemporaryConversation } from "@/lib/conversations";
import { effectiveContextWindowTokens } from "@/lib/model-context";
import { chatSwitches, ownsConversation } from "@/lib/personal-store";
import { personalPlan } from "@/lib/personal-runtime";
import { normalizePersonalSwitches } from "@/lib/personalization";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the next request of this chat carries after its system prompt, for the context view. */
export async function POST(request: Request) {
  try {
    const user = requireUser(request), body = await request.json().catch(() => ({})) as { conversationId?: string; modelId?: string; aliasBaseModelId?: string; switches?: unknown };
    const conversationId = typeof body.conversationId === "string" && ownsConversation(user.id, body.conversationId) ? body.conversationId : undefined;
    const config = await readConfig();
    let contextWindow: number | undefined;
    try { contextWindow = effectiveContextWindowTokens(runtimeModel(config, { modelId: String(body.modelId || ""), aliasBaseModelId: body.aliasBaseModelId }, user.id).model, config.models); } catch { /* no usable model is selected */ }
    const plan = conversationId && agentConversation(conversationId)
      ? personalPlan({ userId: user.id, conversationId, place: "agent", contextWindow })
      : personalPlan({ userId: user.id, conversationId, place: "chat", contextWindow, switches: normalizePersonalSwitches(body.switches, chatSwitches(user.id, conversationId)), temporary: conversationId ? isTemporaryConversation(conversationId, user.id) : false });
    return Response.json({ sections: plan.sections, tools: plan.tools });
  } catch (error) { return authErrorResponse(error); }
}
