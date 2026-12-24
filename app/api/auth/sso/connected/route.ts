import { logAdminAudit, sessionUser } from "@/lib/auth";
import { failure, flowCookie, flowFrom, redirect, withResult } from "@/lib/sso";
import { checkProvider, connectTo, finishConnect, readSso, SsoError, type ConnectRequest } from "@/lib/sso-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The SSO's administrator answered the connection request made in Settings > Policies. */
export async function GET(request: Request) {
  const flow = flowFrom<ConnectRequest & { connecting?: boolean; sessionId: string }>(request);
  if (!flow?.connecting) return redirect("/#sso=connect-expired");
  const clear = flowCookie(undefined, flow.origin);
  try {
    const actor = sessionUser(flow.sessionId);
    if (actor?.role !== "superadmin") throw new SsoError("connect-expired");
    const connected = await finishConnect(flow, new URL(request.url).searchParams);
    await checkProvider({ ...readSso(), ...connected });
    connectTo(connected);
    logAdminAudit(actor.id, actor.id, "sso.connect", JSON.stringify({ issuer: connected.issuer, clientId: connected.clientId }));
    return redirect(withResult(flow.origin, "connected"), [clear]);
  } catch (error) { return redirect(withResult(flow.origin, failure(error, "connection")), [clear]); }
}
