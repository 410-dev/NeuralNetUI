import { authErrorResponse, requireUser } from "@/lib/auth";
import { createSetup } from "@/lib/computers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A new one-time code for an install command. */
export async function POST(request: Request) {
  try {
    const user = requireUser(request), body = await request.json().catch(() => ({})) as { forOther?: unknown; replaces?: unknown };
    return Response.json(createSetup(user.id, body.forOther === true, body.replaces), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return authErrorResponse(error); }
}
