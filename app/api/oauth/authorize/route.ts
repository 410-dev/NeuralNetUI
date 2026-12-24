import { limited } from "@/lib/login-limit";
import { authenticate, authErrorResponse, getUser } from "@/lib/auth";
import { approveAuthorization, readAuthorization, redirectBack, requestedComputer } from "@/lib/computer-apps";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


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
    const user = await limited(username, request, () => authenticate(username, String(body.password || "")));
    return Response.json({ redirect: approveAuthorization(user.id, authorization, origin) });
  } catch (error) { return authErrorResponse(error); }
}
