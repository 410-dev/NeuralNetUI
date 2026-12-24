import { authErrorResponse, createSession, setupRequired, AuthError } from "@/lib/auth";
import { clientAddress } from "@/lib/login-limit";
import { signUp } from "@/lib/signup";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    if (setupRequired()) throw new AuthError("먼저 최고 관리자 계정을 만들어 주세요.", 409);
    const result = await signUp(await request.json() as Record<string, unknown>, clientAddress(request));
    return result.status === "created" ? Response.json({ status: "created" }, { status: 201, headers: { "Set-Cookie": createSession(result.userId, request) } }) : Response.json({ status: "requested" }, { status: 202 });
  } catch (error) { return authErrorResponse(error); }
}
