import { limited } from "@/lib/login-limit";
import { AuthError, authErrorResponse, changePassword, clearSession, requireUser, setFirstPassword } from "@/lib/auth";
import { hasPassword } from "@/lib/account-state";
import { clearProof, proofFor } from "@/lib/sso";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";

export async function PUT(request: Request) {
  try {
    const user = requireUser(request); const body = await request.json();
    if (!hasPassword(user.id)) {
      // Made through SSO: there is no current password to ask for, so the person has just signed in there again.
      if (proofFor(request, "password") !== user.id) throw new AuthError("먼저 SSO로 본인 확인을 해 주세요.", 403);
      await setFirstPassword(user, String(body.newPassword || ""));
      return Response.json({ ok: true, first: true }, { headers: { "Set-Cookie": clearProof(publicOrigin(request)) } });
    }
    await limited(user.username, request, () => changePassword(user, String(body.currentPassword || ""), String(body.newPassword || "")), 400);
    return Response.json({ ok: true }, { headers: { "Set-Cookie": clearSession(request) } });
  } catch (error) { return authErrorResponse(error); }
}
