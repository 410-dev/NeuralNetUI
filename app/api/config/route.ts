import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { globalConfig, publicConfig, readConfig, writeConfigForUser, type ConfigScope } from "@/lib/config";
import { accountById, AuthError, authErrorResponse, requireUser, type AuthUser } from "@/lib/auth";

export const dynamic = "force-dynamic";

/** ?scope=global: the workspace's own values, for the global settings mode. ?scope=personal: this account only. */
function scopeOf(request: Request, user: AuthUser): ConfigScope {
  const scope = new URL(request.url).searchParams.get("scope");
  if (scope !== "global") return scope === "personal" ? "personal" : undefined;
  if (user.role !== "admin" && user.role !== "superadmin") throw new AuthError("Administrator access required.", 403);
  return "global";
}
const answer = async (user: AuthUser, scope: ConfigScope) => { const config = await readConfig(); return NextResponse.json(scope === "global" ? globalConfig(config, user) : publicConfig(config, user)); };

export async function GET(request: Request) {
  try { const user = requireUser(request); return await answer(user, scopeOf(request, user)); }
  catch (error) { return authErrorResponse(error); }
}

/** Saves and answers with what a new GET returns: the page goes on with the answer, so a value it lacked would be lost at the next save. */
export async function PUT(request: Request) {
  try {
    const incoming = await request.json();
    const user = requireUser(request);
    const scope = scopeOf(request, user);
    await writeConfigForUser(incoming, user, scope);
    return await answer(accountById(user.id) || user, scope);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof ZodError ? error.issues[0]?.message : error instanceof Error ? error.message : "설정을 저장하지 못했습니다.", ...(error instanceof AuthError && error.code ? { code: error.code } : {}) },
      { status: error && typeof error === "object" && "status" in error ? Number(error.status) : 400 },
    );
  }
}
