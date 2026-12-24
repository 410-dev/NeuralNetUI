import { oauthErrorResponse, revokeToken } from "@/lib/computer-apps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try { revokeToken(new URLSearchParams(await request.text()), request.headers.get("authorization")); return new Response(null, { status: 200 }); }
  catch (error) { return oauthErrorResponse(error); }
}
