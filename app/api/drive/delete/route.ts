import { requireUser } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { deleteDriveItems } from "@/lib/drive";
import { purgeDeletedUploads } from "@/lib/uploads";
import { driveErrorResponse, idList } from "../respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Files go to the trash; the trash's own limits apply right after, as for every other deletion. */
export async function POST(request: Request) {
  try {
    const user = requireUser(request), body = await request.json();
    const deleted = await deleteDriveItems(user.id, { fileIds: idList(body.fileIds), folderIds: idList(body.folderIds) });
    await purgeDeletedUploads(user.id, (await readConfig()).userStorageSettings.trashRetentionDays);
    return Response.json(deleted);
  } catch (error) { return driveErrorResponse(error); }
}
