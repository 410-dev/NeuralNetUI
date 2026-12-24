import { limited } from "@/lib/login-limit";
import { pendingSignup } from "@/lib/signup";
import { authenticate, AuthError, authErrorResponse, createSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const username = String(body.username || ""), password = String(body.password || "");
    // Someone whose sign-up still waits is told so, but only with the right password.
    const user = await limited(username, request, () => authenticate(username, password).catch(async error => { if (await pendingSignup(username, password)) throw new AuthError("가입 신청을 확인하는 중입니다. 관리자가 허용하면 로그인할 수 있습니다.", 403); throw error; }));
    return Response.json({ user: { id: user.id, username: user.username, displayName: user.displayName, role: user.role } }, { headers: { "Set-Cookie": createSession(user.id, request) } });
  } catch (error) { return authErrorResponse(error); }
}
