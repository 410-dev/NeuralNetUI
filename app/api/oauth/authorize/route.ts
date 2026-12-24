import { authenticate, authErrorResponse, AuthError, getUser } from "@/lib/auth";
import { approveAuthorization, readAuthorization, redirectBack, requestedComputer } from "@/lib/computer-apps";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WINDOW_MS = 10 * 60_000, MAX_FAILURES = 5;
declare global { var neuralApprovalFailures: Map<string, number[]> | undefined; }

/** What the approval page shows. The page reads it itself, because an app's redirect arrives without our cookie. */
export async function GET(request: Request) {
  try {
    const authorization = readAuthorization(new URL(request.url).searchParams), user = getUser(request);
    const app = { name: authorization.client.name, returnsTo: new URL(authorization.redirectUri).host || authorization.redirectUri.split(":")[0] };
    if (!user) return Response.json({ app, user: null });
    const account = { username: user.username, displayName: user.displayName };
    try { const computer = requestedComputer(user.id, authorization); return Response.json({ app, user: account, computer: { name: computer.name } }); }
    catch (error) { return Response.json({ app, user: account, error: (error as Error).message }); }
  } catch (error) { return authErrorResponse(error); }
}

/** The person's answer. Allowing asks for the password again: it hands a whole computer to another service. */
export async function POST(request: Request) {
  try {
    const body = await request.json() as { query?: unknown; allow?: unknown; username?: unknown; password?: unknown };
    const authorization = readAuthorization(new URLSearchParams(String(body.query || ""))), origin = publicOrigin(request);
    if (body.allow !== true) return Response.json({ redirect: redirectBack(authorization, origin, { error: "access_denied" }) });
    const username = getUser(request)?.username || String(body.username || "").trim();
    const failures: Map<string, number[]> = globalThis.neuralApprovalFailures ??= new Map(), key = username.toLowerCase();
    const recent = (failures.get(key) || []).filter(at => Date.now() - at < WINDOW_MS);
    if (recent.length >= MAX_FAILURES) throw new AuthError("비밀번호를 여러 번 잘못 입력했습니다. 10분 뒤에 다시 시도해 주세요.", 429);
    let user;
    try { user = await authenticate(username, String(body.password || "")); }
    catch (error) { failures.set(key, [...recent, Date.now()]); if (failures.size > 5000) failures.clear(); throw error; }
    failures.delete(key);
    return Response.json({ redirect: approveAuthorization(user.id, authorization, origin) });
  } catch (error) { return authErrorResponse(error); }
}
