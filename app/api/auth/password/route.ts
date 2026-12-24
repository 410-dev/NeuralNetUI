import { limited } from "@/lib/login-limit";
import { authErrorResponse, changePassword, clearSession, requireUser } from "@/lib/auth";

export const runtime = "nodejs";

export async function PUT(request: Request) {
  try {
    const user = requireUser(request); const body = await request.json();
    await limited(user.username, request, () => changePassword(user, String(body.currentPassword || ""), String(body.newPassword || "")), 400);
    return Response.json({ ok: true }, { headers: { "Set-Cookie": clearSession(request) } });
  } catch (error) { return authErrorResponse(error); }
}
