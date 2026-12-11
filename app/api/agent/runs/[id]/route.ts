import { authErrorResponse, requireUser } from "@/lib/auth";
import { getAgentRun } from "@/lib/agent/store";
import { readConversation } from "@/lib/conversations";
import { replyToAgentRun } from "@/lib/agent/runtime";
import { agentContextPrefix } from "@/lib/agent/choice";
import { readUpload } from "@/lib/uploads";
import type { StoredAttachment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One subagent run with its session transcript. */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = requireUser(request); const { id } = await context.params;
    const run = getAgentRun(user.id, id);
    if (!run) return Response.json({ error: "Run not found." }, { status: 404 });
    // The hover card on an agent message needs only the run's own record.
    if (new URL(request.url).searchParams.get("summary") === "1") return Response.json({ run });
    const conversation = run.conversationId ? await readConversation(run.conversationId, user.id) : null;
    // Periodic runs can share one chat (and its LMF session); show only this run's part of it.
    if (conversation && run.startedAt) {
      const from = Date.parse(run.startedAt), to = run.finishedAt ? Date.parse(run.finishedAt) : Infinity;
      for (const branch of conversation.branches) branch.messages = branch.messages.filter(message => { const at = Date.parse(message.createdAt); return !Number.isFinite(at) || (at >= from && at <= to); });
    }
    return Response.json({ run, conversation });
  } catch (error) { return authErrorResponse(error); }
}

/** The person's reply in the task's thread: it resumes the run in its own session. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = requireUser(request); const { id } = await context.params;
    const body = await request.json().catch(() => ({})) as { content?: unknown; contextPrefix?: unknown; attachments?: Array<{ id?: unknown }> };
    const content = typeof body.content === "string" ? body.content.slice(0, 200_000) : "";
    const attachments: StoredAttachment[] = [];
    for (const item of (Array.isArray(body.attachments) ? body.attachments : []).slice(0, 50)) attachments.push((await readUpload(String(item?.id || ""), user.id)).metadata as StoredAttachment);
    if (!content.trim() && !attachments.length) return Response.json({ error: "The message is empty." }, { status: 400 });
    const run = await replyToAgentRun(user.id, id, { content, contextPrefix: agentContextPrefix(body.contextPrefix), attachments });
    return Response.json({ run }, { status: 202 });
  } catch (error) { return authErrorResponse(error); }
}
