import { exchangeToken, oauthErrorResponse } from "@/lib/computer-apps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try { return Response.json(exchangeToken(new URLSearchParams(await request.text()), request.headers.get("authorization")), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return oauthErrorResponse(error); }
}
