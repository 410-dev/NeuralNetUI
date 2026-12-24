import { collectHandoff, failure } from "@/lib/sso";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The mobile app waits here while the person signs in with the system browser. */
export async function POST(request: Request) {
  try {
    const { secret } = await request.json() as { secret?: unknown }, done = await collectHandoff(request, String(secret || ""), publicOrigin(request));
    if (!done) return Response.json({ waiting: true }, { status: 202 });
    const headers = new Headers({ "Cache-Control": "no-store" });
    for (const item of done.cookies) headers.append("Set-Cookie", item);
    return Response.json({ code: done.code }, { headers });
  } catch (error) { return Response.json({ error: failure(error, "sign-in from the app") }, { status: 400 }); }
}
