import { clearSession, getUser } from "@/lib/auth";
import { removeNativePushToken, removePushSubscription } from "@/lib/agent/push";

/** Body (optional): this device's push `endpoint` or `nativeToken`, so it gets no more of the account's notifications. */
export async function POST(request: Request) {
  const body = await request.json().catch(() => ({})) as { endpoint?: unknown; nativeToken?: unknown } | null;
  const user = getUser(request);
  if (user && typeof body?.endpoint === "string") removePushSubscription(user.id, body.endpoint);
  if (user && typeof body?.nativeToken === "string") removeNativePushToken(user.id, body.nativeToken);
  return Response.json({ ok: true }, { headers: { "Set-Cookie": clearSession(request) } });
}
