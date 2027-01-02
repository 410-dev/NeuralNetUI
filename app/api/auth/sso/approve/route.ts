import { answerApproval, failure, pendingApproval } from "@/lib/sso";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The page in the system browser where someone lets the mobile app go on with the sign-in they just made. */
export async function GET(request: Request) {
  try { return Response.json(pendingApproval(request)); } catch (error) { return Response.json({ error: failure(error, "approval") }, { status: 400 }); }
}
export async function POST(request: Request) {
  try { const { allow, app } = await request.json() as { allow?: unknown; app?: unknown }; answerApproval(request, allow === true, app); return Response.json({ ok: true }); }
  catch (error) { return Response.json({ error: failure(error, "approval") }, { status: 400 }); }
}
