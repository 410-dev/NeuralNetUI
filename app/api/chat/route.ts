import { authErrorResponse, requireUser } from "@/lib/auth";
import { readChatRequest } from "@/lib/chat-request";
import { startChatJob } from "@/lib/chat-runtime";
import { conversationError } from "@/lib/conversation-route";
import { ChatConflictError } from "@/lib/conversations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const user = requireUser(request);
    const snapshot = await startChatJob(readChatRequest(await request.json()), user.id, user.role);
    return Response.json(snapshot, { status: 202 });
  } catch (error) {
    // The code tells the page that the message was not taken, so that it keeps the text.
    if (error instanceof ChatConflictError) return conversationError(error, "");
    const auth = authErrorResponse(error); if (auth.status !== 500) return auth;
    return Response.json({ error: error instanceof Error ? error.message : "채팅 작업을 시작하지 못했습니다." }, { status: 400 });
  }
}
