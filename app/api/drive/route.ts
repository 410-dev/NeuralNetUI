import { requireUser } from "@/lib/auth";
import { driveListing } from "@/lib/drive";
import type { StorageSort } from "@/lib/uploads";
import { driveErrorResponse, folderId } from "./respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = requireUser(request), query = new URL(request.url).searchParams;
    return Response.json(driveListing(user.id, { folderId: folderId(query.get("folder")), query: query.get("q") || "", sort: (query.get("sort") || "name_asc") as StorageSort, offset: Math.floor(Number(query.get("offset")) || 0) }));
  } catch (error) { return driveErrorResponse(error); }
}
