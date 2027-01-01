import { requireUser } from "@/lib/auth";
import { renameFolder } from "@/lib/drive-tree";
import { driveErrorResponse } from "../../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const user = requireUser(request), { id } = await context.params, body = await request.json(); return Response.json({ folder: renameFolder(user.id, id, body.name) }); }
  catch (error) { return driveErrorResponse(error); }
}
