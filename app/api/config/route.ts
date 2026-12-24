import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { globalConfig, publicConfig, readConfig, writeConfigForUser, type ConfigScope } from "@/lib/config";
import { AuthError, authErrorResponse, readUserPreferences, requireUser, type AuthUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** ?scope=global: the workspace's own values, for the global settings mode. ?scope=personal: this account only. */
function scopeOf(request: Request, user: AuthUser): ConfigScope {
  const scope = new URL(request.url).searchParams.get("scope");
  if (scope !== "global") return scope === "personal" ? "personal" : undefined;
  if (user.role !== "admin" && user.role !== "superadmin") throw new AuthError("Administrator access required.", 403);
  return "global";
}

export async function GET(request: Request) {
  try { const user = requireUser(request), config = await readConfig(); return NextResponse.json(scopeOf(request, user) === "global" ? globalConfig(config, user) : publicConfig(config, user)); }
  catch (error) { return authErrorResponse(error); }
}

export async function PUT(request: Request) {
  try {
    const incoming = await request.json();
    const user = requireUser(request);
    const scope = scopeOf(request, user);
    const saved = await writeConfigForUser(incoming, user, scope);
    if (scope === "global") return NextResponse.json(globalConfig(saved, user));
    const admin = user.role === "admin" || user.role === "superadmin";
    // Preferences are re-read so the answer carries what was stored, such as personal prompts the server filtered.
    const stored = readUserPreferences(user.id);
    return NextResponse.json(publicConfig(saved, { ...user, displayName: admin ? incoming.profile?.name || user.displayName : user.displayName, preferences: { ...user.preferences, modelSystemPrompts: stored.modelSystemPrompts, sendReasoningToModel: incoming.preferences?.sendReasoningToModel, exportReasoning: incoming.preferences?.exportReasoning, language: incoming.preferences?.language, showModelIdentifiers: incoming.preferences?.showModelIdentifiers, renderStrikethrough: incoming.preferences?.renderStrikethrough, defaultModelId: incoming.preferences?.defaultModelId, defaultReasoningPresetId: incoming.preferences?.defaultReasoningPresetId, aliasBaseModelIds: incoming.preferences?.aliasBaseModelIds, appearance: incoming.preferences?.appearance } }));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : "설정을 저장하지 못했습니다." },
      { status: error && typeof error === "object" && "status" in error ? Number(error.status) : 400 },
    );
  }
}
