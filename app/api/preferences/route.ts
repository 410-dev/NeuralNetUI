import { accountById, authErrorResponse, requireUser } from "@/lib/auth";
import { patchPreferences, publicConfig, readConfig } from "@/lib/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Saves just the preferences named in the body ({ defaultModelId: "..." }); null clears one. For choices made outside
 * the settings: sending a whole configuration for them would write back everything else this page loaded earlier.
 */
export async function PATCH(request: Request) {
  try {
    const user = requireUser(request);
    await patchPreferences(await request.json(), user);
    return Response.json(publicConfig(await readConfig(), accountById(user.id) || user));
  } catch (error) { return authErrorResponse(error); }
}
