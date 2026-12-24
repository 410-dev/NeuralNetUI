import { handleLogoutNotice } from "@/lib/sso";
import { isConnected, readSso, reason } from "@/lib/sso-provider";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Back-channel logout: the SSO server itself calls this, without any cookie. The signed notice is the proof. */
export async function POST(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  if (!isConnected(readSso())) return Response.json({ error: "not_found" }, { status: 404, headers });
  try {
    if (Number(request.headers.get("content-length") || 0) > 65_536) throw new Error("The notice is too large.");
    await handleLogoutNotice(new URLSearchParams(await request.text()).get("logout_token") || "");
    return Response.json({}, { headers });
  } catch (error) { console.warn("SSO logout notice refused:", reason(error)); return Response.json({ error: "invalid_request" }, { status: 400, headers }); }
}
