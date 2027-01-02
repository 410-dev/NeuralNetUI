import { authErrorResponse, createFirstUser, createSession } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { assertSetupCode, forgetSetupCode } from "@/lib/setup-code";

export const runtime = "nodejs";

/** `setupCode`: from the server log (lib/setup-code.ts). Without the right one the answer is 403 with code "setup-code". */
export async function POST(request: Request) {
  try {
    const body = await request.json() as { username?: string; displayName?: string; password?: string; setupCode?: unknown };
    assertSetupCode(body.setupCode);
    const config = await readConfig();
    const id = await createFirstUser(body, {
      storage: config.userStorageSettings.defaultQuotaBytes,
      trash: config.userStorageSettings.defaultTrashQuotaBytes,
    });
    forgetSetupCode();
    return Response.json({ ok: true }, { status: 201, headers: { "Set-Cookie": createSession(id, request) } });
  } catch (error) { return authErrorResponse(error); }
}
