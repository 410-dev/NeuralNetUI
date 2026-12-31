import { authErrorResponse, requireUser } from "@/lib/auth";
import { computerPresence } from "@/lib/computers";
import { db } from "@/lib/database";
import { getChatJob } from "@/lib/chat-runtime";
import { markChatViewed, scheduledRunIn } from "@/lib/schedules/runtime";
import { scheduledSeqOf } from "@/lib/schedules/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What the open chat needs to notice scheduled work: whether a scheduled run is writing into it now, the latest run that
 * did (so the browser reloads the chat instead of saving over it), and how many active tasks it has. Also tells the
 * server the chat is being looked at, so its results need no push notification. `computer` is for the sidebar.
 */
export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    const conversationId = new URL(request.url).searchParams.get("conversationId") || "";
    const active = (db.prepare("SELECT COUNT(*) AS n FROM agent_schedules WHERE user_id = ? AND enabled = 1").get(user.id) as { n: number }).n;
    const computer = computerPresence(user.id) ?? null;
    if (!conversationId) return Response.json({ activeTotal: active, computer });
    const owned = db.prepare("SELECT updated_at FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, user.id) as { updated_at: string } | undefined;
    if (!owned) return Response.json({ activeTotal: active, computer });
    markChatViewed(user.id, conversationId);
    const job = getChatJob(conversationId, user.id);
    const chatTasks = (db.prepare("SELECT COUNT(*) AS n FROM agent_schedules WHERE user_id = ? AND enabled = 1 AND conversation_id = ?").get(user.id, conversationId) as { n: number }).n;
    return Response.json({
      activeTotal: active, computer, chatTasks, scheduledSeq: scheduledSeqOf(conversationId), updatedAt: owned.updated_at,
      busy: Boolean(job && (job.status === "running" || job.status === "waiting")), scheduledBusy: scheduledRunIn(conversationId),
    });
  } catch (error) { return authErrorResponse(error); }
}
