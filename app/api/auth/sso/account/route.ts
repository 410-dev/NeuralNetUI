import { hasPassword } from "@/lib/account-state";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { ssoAccount } from "@/lib/sso";
import { unlinkIdentity } from "@/lib/sso-identity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try { return Response.json(ssoAccount(requireUser(request).id, request), { headers: { "Cache-Control": "no-store" } }); } catch (error) { return authErrorResponse(error); }
}
export async function DELETE(request: Request) {
  try {
    const user = requireUser(request);
    if (!hasPassword(user.id)) throw new AuthError("연결을 끊으면 로그인할 방법이 없습니다. 먼저 비밀번호를 설정해 주세요.", 409);
    unlinkIdentity(user.id);
    return Response.json(ssoAccount(user.id, request));
  } catch (error) { return authErrorResponse(error); }
}
