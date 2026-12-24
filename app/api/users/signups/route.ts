import { authErrorResponse, logAdminAudit, requireAdmin } from "@/lib/auth";
import { acceptSignup, listSignups, rejectSignup } from "@/lib/signup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try { requireAdmin(request); return Response.json({ requests: listSignups() }); } catch (error) { return authErrorResponse(error); }
}
export async function POST(request: Request) {
  try {
    const actor = requireAdmin(request), body = await request.json() as { id?: unknown; accept?: unknown }, id = String(body.id || "");
    if (body.accept === true) logAdminAudit(actor.id, await acceptSignup(id), "user.signup.accept"); else rejectSignup(id);
    return Response.json({ requests: listSignups() });
  } catch (error) { return authErrorResponse(error); }
}
