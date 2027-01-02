import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { AuthError, authErrorResponse, requireUser } from "@/lib/auth";
import { createBackupImage, restoreBackupImage, type BackupScope } from "@/lib/backup";
import { readConfig } from "@/lib/config";
import { policiesFor } from "@/lib/policies";
import { validateCredentials } from "@/lib/backup-crypto";
import { APP_VERSION } from "@/lib/version";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const scopes = new Set<BackupScope>(["personal", "global", "accounts", "user"]);
function scopeOf(value: string | null): BackupScope {
  if (!scopes.has(value as BackupScope)) throw Object.assign(new Error("올바른 백업 범위를 선택해 주세요."), { status: 400 });
  return value as BackupScope;
}
function credentialsOf(request: Request) {
  try { return validateCredentials(JSON.parse(decodeURIComponent(request.headers.get("x-backup-credentials") || ""))); }
  catch { throw Object.assign(new Error("백업 소유자의 아이디와 비밀번호를 입력해 주세요."), { status: 400 }); }
}

/** Packing and unpacking use a lot of disk and processor time, so one runs at a time; a short wait costs nobody an upload. */
let working = false;
const PATIENCE_MS = 60_000;
async function exclusive<T>(work: () => Promise<T>): Promise<T> {
  for (const until = Date.now() + PATIENCE_MS; working;) {
    if (Date.now() > until) throw new AuthError("다른 백업 또는 복원이 진행 중입니다. 완료 후 다시 시도해 주세요.", 409);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  working = true;
  try { return await work(); } finally { working = false; }
}

export async function GET(request: Request) {
  try {
    const actor = requireUser(request), params = new URL(request.url).searchParams, scope = scopeOf(params.get("scope") || "personal");
    const policies = policiesFor(await readConfig(), actor.role);
    if (scope === "personal" && !(policies.allowChatExport && policies.allowStorageExport)) throw new AuthError("관리자가 개인 데이터 내보내기를 허용하지 않았습니다.", 403);
    const input = { scope, targetUserId: params.get("userId") || undefined, credentials: credentialsOf(request), request };
    const image = await exclusive(() => createBackupImage(actor, APP_VERSION, input));
    const stream = createReadStream(image.path);
    stream.once("close", () => void image.cleanup());
    return new Response(Readable.toWeb(stream) as ReadableStream, { headers: { "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${image.name}"`, "Cache-Control": "no-store" } });
  } catch (error) { return authErrorResponse(error); }
}

/** The image is the body, or was sent in parts before: then X-Restore-Upload names that upload (purpose "backup"). */
export async function POST(request: Request) {
  try {
    const actor = requireUser(request), header = (name: string) => request.headers.get(name) || undefined;
    const mode = header("x-restore-mode") === "replace" ? "replace" : "merge";
    return Response.json(await restoreBackupImage(actor, { scope: scopeOf(header("x-backup-scope") || "personal"), targetUserId: header("x-target-user-id"), credentials: credentialsOf(request), request, mode, uploadId: header("x-restore-upload") }, exclusive));
  } catch (error) { return authErrorResponse(error); }
}
