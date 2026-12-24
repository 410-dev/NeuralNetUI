import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { listConversationsPage, purgeExpiredConversations, restoreConversation } from "@/lib/conversations";
import { policiesFor } from "@/lib/policies";
import { purgeDeletedUploads, restoreUpload, storagePage } from "@/lib/uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function allowed(request: Request) {
  const user = requireUser(request), config = await readConfig();
  if (!policiesFor(config, user.role).showTrash) throw new AuthError("관리자가 휴지통 보기를 허용하지 않았습니다.", 403);
  return { user, days: config.userStorageSettings.trashRetentionDays };
}
/** The account's own deleted files and chats, until their retention ends. They can be put back, not purged. */
export async function GET(request: Request) {
  try {
    const { user, days } = await allowed(request), query = new URL(request.url).searchParams, page = Number(query.get("page") || 1);
    await purgeExpiredConversations(user.id, days); await purgeDeletedUploads(user.id, days);
    if (query.get("kind") === "chats") { const result = await listConversationsPage(user.id, { page, pageSize: 12, state: "deleted" }); return Response.json({ items: result.items, page: result.page, pageCount: result.pageCount, total: result.total, retentionDays: days }); }
    const result = await storagePage(user.id, { page, pageSize: 12, state: "deleted" });
    return Response.json({ items: result.files, page: result.page, pageCount: result.pageCount, total: result.total, retentionDays: days });
  } catch (error) { return authErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    const { user } = await allowed(request), body = await request.json() as { kind?: unknown; id?: unknown }, id = String(body.id || "");
    try { if (body.kind === "chats") await restoreConversation(id, user.id); else await restoreUpload(id, user.id); }
    catch (error) { throw new AuthError(/quota/i.test(String((error as Error).message)) ? "저장소에 남은 공간이 부족해 복원할 수 없습니다." : "복원할 항목을 찾을 수 없습니다.", 409); }
    return Response.json({ restored: true });
  } catch (error) { return authErrorResponse(error); }
}
