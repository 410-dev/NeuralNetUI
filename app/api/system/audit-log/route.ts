import { AuthError, authErrorResponse, requireAdmin } from "@/lib/auth";
import { auditLogPage } from "@/lib/audit-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** ?page=&pageSize=&q=&userId= — only the superadmin: the log is how administrators are held to account. */
export async function GET(request: Request) {
  try {
    if (requireAdmin(request).role !== "superadmin") throw new AuthError("최고 관리자만 관리 기록을 볼 수 있습니다.", 403);
    const query = new URL(request.url).searchParams;
    return Response.json(auditLogPage({ page: Number(query.get("page")), pageSize: Number(query.get("pageSize")), query: query.get("q") || "", userId: query.get("userId") || "" }), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return authErrorResponse(error); }
}
