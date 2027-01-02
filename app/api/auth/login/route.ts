import { limited } from "@/lib/login-limit";
import { waitingPasswordHash } from "@/lib/signup";
import { authenticate, authErrorResponse, createSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const username = String(body.username || ""), password = String(body.password || "");
    const user = await limited(username, request, () => authenticate(username, password, waitingPasswordHash(username)));
    return Response.json({ user: { id: user.id, username: user.username, displayName: user.displayName, role: user.role } }, { headers: { "Set-Cookie": createSession(user.id, request) } });
  } catch (error) { return authErrorResponse(error); }
}
