import { requireUser } from "@/lib/auth";
import { moveItems } from "@/lib/drive-tree";
import { driveErrorResponse, folderId, idList } from "../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try { const user = requireUser(request), body = await request.json(); return Response.json(moveItems(user.id, { fileIds: idList(body.fileIds), folderIds: idList(body.folderIds), target: folderId(body.target) })); }
  catch (error) { return driveErrorResponse(error); }
}
