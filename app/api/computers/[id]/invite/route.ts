import { authErrorResponse, requireUser } from "@/lib/auth";
import { renewInvite } from "@/lib/computers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A new link for a computer that still waits for its owner. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try { return Response.json({ invite: renewInvite(requireUser(request).id, (await params).id) }); }
  catch (error) { return authErrorResponse(error); }
}
