import { requireUser } from "@/lib/auth";
import { db } from "@/lib/database";
import { chatFolder, requireFolder, setChatFolder } from "@/lib/drive-tree";
import { normalizeStorageFolder } from "@/lib/tools/state";
import { driveErrorResponse } from "../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The folder a chat works in. It applies to the chat's next reply, on every device. */
export async function GET(request: Request) {
  try {
    const user = requireUser(request), id = new URL(request.url).searchParams.get("conversation") || "";
    const owned = db.prepare("SELECT 1 FROM conversations WHERE id = ? AND user_id = ?").get(id, user.id);
    return Response.json({ folder: owned ? chatFolder(id) ?? null : null });
  } catch (error) { return driveErrorResponse(error); }
}
export async function PUT(request: Request) {
  try {
    const user = requireUser(request), body = await request.json(), folder = normalizeStorageFolder(body.folder);
    if (folder) requireFolder(user.id, folder.id);
    setChatFolder(user.id, String(body.conversationId || ""), folder);
    return Response.json({ folder: folder ?? null });
  } catch (error) { return driveErrorResponse(error); }
}
