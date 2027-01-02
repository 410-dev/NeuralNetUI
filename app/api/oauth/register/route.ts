import { clientAddress } from "@/lib/login-limit";
import { oauthErrorResponse, OAuthError, registerClient } from "@/lib/computer-apps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const text = await request.text();
    if (text.length > 64_000) throw new OAuthError("invalid_client_metadata", "The registration is too large.", 413);
    let body: unknown; try { body = JSON.parse(text); } catch { /* reported below */ }
    if (!body || typeof body !== "object") throw new OAuthError("invalid_client_metadata", "Send a JSON object.");
    return Response.json(registerClient(body as Record<string, unknown>, clientAddress(request)), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return oauthErrorResponse(error); }
}
