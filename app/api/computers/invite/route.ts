import { authErrorResponse, requireUser } from "@/lib/auth";
import { acceptInvite, inviteInfo } from "@/lib/computers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a connection link leads to (accept: false), or taking that computer into the signed-in account. */
export async function POST(request: Request) {
  try {
    const user = requireUser(request), body = await request.json() as { invite?: unknown; accept?: unknown; replaces?: unknown };
    return Response.json(body.accept === true ? { id: acceptInvite(user.id, body.invite, body.replaces) } : { computer: inviteInfo(body.invite) });
  } catch (error) { return authErrorResponse(error); }
}
