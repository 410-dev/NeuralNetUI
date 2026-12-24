import { limited } from "@/lib/login-limit";
import { authenticate, authErrorResponse, getUser } from "@/lib/auth";
import { approveAuthorization, readAuthorization, redirectBack, requestedComputer } from "@/lib/computer-apps";
import { appPurpose, clearProof, proofFor } from "@/lib/sso";
import { identityOf } from "@/lib/sso-identity";
import { usableSso } from "@/lib/sso-provider";
import { hasPassword } from "@/lib/account-state";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";


/** What the approval page shows. The page reads it itself, because an app's redirect arrives without our cookie. */
export async function GET(request: Request) {
  try {
    const authorization = readAuthorization(new URL(request.url).searchParams), user = getUser(request);
    const app = { name: authorization.client.name, returnsTo: new URL(authorization.redirectUri).host || authorization.redirectUri.split(":")[0] };
    const settings = usableSso();
    if (!user) return Response.json({ app, user: null, sso: Boolean(settings) });
    const account = { username: user.username, displayName: user.displayName, hasPassword: hasPassword(user.id) }, sso = Boolean(settings) && identityOf(user.id)?.issuer === settings?.issuer;
    const confirmed = proofFor(request, appPurpose(new URL(request.url).search.slice(1))) === user.id;
    try { const computer = requestedComputer(user.id, authorization); return Response.json({ app, user: account, sso, confirmed, computer: { name: computer.name } }); }
    catch (error) { return Response.json({ app, user: account, error: (error as Error).message }); }
  } catch (error) { return authErrorResponse(error); }
}

/** The person's answer. Allowing asks for the password (or a sign-in at the SSO server) again: it hands a whole computer to another service. */
export async function POST(request: Request) {
  try {
    const body = await request.json() as { query?: unknown; allow?: unknown; username?: unknown; password?: unknown };
    const authorization = readAuthorization(new URLSearchParams(String(body.query || ""))), origin = publicOrigin(request);
    if (body.allow !== true) return Response.json({ redirect: redirectBack(authorization, origin, { error: "access_denied" }) });
    const signedIn = getUser(request);
    if (signedIn && proofFor(request, appPurpose(String(body.query || ""))) === signedIn.id) return Response.json({ redirect: approveAuthorization(signedIn.id, authorization, origin) }, { headers: { "Set-Cookie": clearProof(origin) } });
    const username = signedIn?.username || String(body.username || "").trim();
    const user = await limited(username, request, () => authenticate(username, String(body.password || "")));
    return Response.json({ redirect: approveAuthorization(user.id, authorization, origin) });
  } catch (error) { return authErrorResponse(error); }
}
