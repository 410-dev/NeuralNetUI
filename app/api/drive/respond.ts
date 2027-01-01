import { authErrorResponse } from "@/lib/auth";
import { DriveError } from "@/lib/drive-tree";

/** Drive errors carry a code, so the explorer can word them in the person's language. */
export function driveErrorResponse(error: unknown) {
  if (error instanceof DriveError) return Response.json({ error: error.message, code: error.code }, { status: error.status });
  return authErrorResponse(error);
}
export const idList = (value: unknown) => Array.isArray(value) ? value.map(String).slice(0, 1001) : [];
export const folderId = (value: unknown) => typeof value === "string" && value ? value : null;
