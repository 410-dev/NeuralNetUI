import { getUser, setupRequired } from "@/lib/auth";
import { ensureRetentionMaintenanceScheduled } from "@/lib/retention-maintenance";
import { ensureAgentScheduler } from "@/lib/agent/runtime";
import { accentColorOf, DEFAULT_LOGIN_APPEARANCE } from "@/lib/appearance";
import { readConfig } from "@/lib/config";
import { usableSso } from "@/lib/sso-provider";
import { effectivePolicies, type SignupMode } from "@/lib/policies";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  ensureRetentionMaintenanceScheduled(); ensureAgentScheduler(); void import("@/lib/schedules/clock").then(module => module.ensureScheduleClock());
  const user = getUser(request);
  // The sign-in screen paints itself before any account exists, so the workspace accent for it
  // travels with the unauthenticated status rather than the per-user configuration.
  let loginAccent = accentColorOf(DEFAULT_LOGIN_APPEARANCE), signup: SignupMode = "blocked";
  try { const config = await readConfig(); loginAccent = accentColorOf(config.loginAppearance); signup = effectivePolicies(config).signup; }
  catch (error) { console.error("Unable to read the sign-in accent", error); }
  return Response.json({
    setupRequired: setupRequired(),
    authenticated: Boolean(user),
    loginAccent,
    signup,
    sso: Boolean(usableSso()),
    user: user ? { id: user.id, username: user.username, displayName: user.displayName, role: user.role, canAudit:user.canAudit } : null,
  });
}
