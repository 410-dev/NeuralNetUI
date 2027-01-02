import { authErrorResponse, requireUser, sessionIdOf, setupRequired } from "@/lib/auth";
import { appPurpose, openHandoff, redirect, required, startSso, failure, withResult, type SsoKind } from "@/lib/sso";
import { readSso, SsoError } from "@/lib/sso-provider";
import { ssoMessage } from "@/lib/sso-messages";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const KINDS: SsoKind[] = ["login", "link", "confirm"];

/** A plain sign-in, or (with `app`) the page the mobile app opens in the system browser. */
export async function GET(request: Request) {
  const url = new URL(request.url), app = url.searchParams.get("app") || "";
  try {
    const settings = required(), origin = publicOrigin(request);
    if (setupRequired()) throw new SsoError("off");
    // The SSO server only sends people back to the addresses it knows, so sign-in moves there.
    if (!settings.origins.includes(origin)) return redirect(settings.origins[0] + "/api/auth/sso/start" + url.search);
    const kind = app ? KINDS.find(item => item === url.searchParams.get("kind")) : "login";
    if (!kind) throw new SsoError("failed", "Unknown kind of sign-in.");
    if (app) openHandoff(request, app, kind);
    const started = await startSso(settings, origin, { kind, back: url.searchParams.get("return"), app });
    return redirect(started.url, started.cookies);
  } catch (error) { const code = failure(error, "sign-in"); return redirect(app ? `/sso/approve#${code}` : withResult("", code)); }
}

/** Connecting the signed-in account, or confirming that it is really them. Needs the session cookie, which other sites' requests lack. */
export async function POST(request: Request) {
  try {
    const settings = required(), origin = publicOrigin(request), body = await request.json() as { kind?: unknown; query?: unknown };
    if (!settings.origins.includes(origin)) throw new SsoError("address", `SSO는 ${settings.origins[0]} 주소에서 사용할 수 있습니다. 그 주소로 접속해 주세요.`);
    const query = typeof body.query === "string" ? body.query : undefined;
    if (query === undefined) requireUser(request); // only the page that hands a computer to an app also serves people who are not signed in
    if (query !== undefined && (body.kind !== "confirm" || query.length > 1400)) throw new SsoError("failed");
    const started = await startSso(settings, origin, { kind: body.kind === "link" ? "link" : "confirm", sessionId: sessionIdOf(request), purpose: query === undefined ? "password" : appPurpose(query), back: query === undefined ? "/" : `/oauth/authorize?${query}` });
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const item of started.cookies) headers.append("Set-Cookie", item);
    return Response.json({ url: started.url }, { headers });
  } catch (error) {
    // The code, for the page to say it in its own language; the text is for pages loaded before it was sent.
    if (error instanceof SsoError) { const code = failure(error, "sign-in"); return Response.json({ code, error: code === "address" ? error.message : ssoMessage(code, true), ...(code === "address" ? { address: readSso().origins[0] } : {}) }, { status: 400 }); }
    return authErrorResponse(error);
  }
}
