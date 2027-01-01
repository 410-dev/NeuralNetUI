import { requireUser } from "@/lib/auth";
import { allFolders, createFolder } from "@/lib/drive-tree";
import { driveErrorResponse, folderId } from "../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Every folder of the account, for folder pickers. */
export async function GET(request: Request) {
  try { const user = requireUser(request); return Response.json({ folders: allFolders(user.id).map(({ id, parentId, name }) => ({ id, parentId, name })) }); }
  catch (error) { return driveErrorResponse(error); }
}
export async function POST(request: Request) {
  try { const user = requireUser(request), body = await request.json(); return Response.json({ folder: createFolder(user.id, folderId(body.parentId), body.name) }, { status: 201 }); }
  catch (error) { return driveErrorResponse(error); }
}
