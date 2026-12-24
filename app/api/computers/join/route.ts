import { authErrorResponse } from "@/lib/auth";
import { joinComputer, markInstalling } from "@/lib/computers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Called by the computer itself, with the one-time code from its install command. */
export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    if (body.stage === "installing") { markInstalling(body.code); return Response.json({ ok: true }); }
    return Response.json(joinComputer(body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return authErrorResponse(error); }
}
