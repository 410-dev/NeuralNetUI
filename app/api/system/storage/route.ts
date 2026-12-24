import { AuthError, authErrorResponse, logAdminAudit, requireAdmin } from "@/lib/auth";
import { addDisk, cancelMove, deleteLeftover, planMove, removeDisk, storageOverview } from "@/lib/disks";
import { db } from "@/lib/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try { requireAdmin(request); return Response.json(await storageOverview()); } catch (error) { return authErrorResponse(error); }
}

/** Disks and where the data lives. Only the super admin: a wrong move takes the whole service down. */
export async function POST(request: Request) {
  try {
    const actor = requireAdmin(request);
    if (actor.role !== "superadmin") throw new AuthError("최고 관리자만 디스크를 관리할 수 있습니다.", 403);
    const body = await request.json() as Record<string, unknown>;
    let extra = {};
    if (body.action === "add") extra = addDisk(body.path);
    else if (body.action === "remove") removeDisk(body.path);
    else if (body.action === "move") await planMove(body.part, body.path);
    else if (body.action === "cancel") cancelMove(body.part);
    else if (body.action === "delete-leftover") await deleteLeftover(body.path);
    else if (body.action === "restart") {
      // Docker and systemd start the server again; the data is moved on the way up. Not a clean exit code, because
      // systemd's Restart=on-failure would leave a clean exit alone.
      setTimeout(() => { try { db.close(); } catch { /* leaving anyway */ } process.exit(1); }, 700);
      return Response.json({ restarting: true });
    }
    else throw new AuthError("지원하지 않는 작업입니다.", 400);
    logAdminAudit(actor.id, actor.id, `storage.${String(body.action)}`, JSON.stringify({ part: body.part, path: body.path }));
    return Response.json({ ...extra, overview: await storageOverview() });
  } catch (error) { return authErrorResponse(error); }
}
