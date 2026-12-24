import { createReadStream, existsSync } from "node:fs";
import { Readable } from "node:stream";
import { deleteUpload, purgeDeletedUploads, readUpload, renameStoredFile, replaceStoredTextFile } from "@/lib/uploads";
import { authErrorResponse, requireUser } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { policiesFor } from "@/lib/policies";
import { isTextAttachmentType } from "@/lib/text-attachments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const user = requireUser(request);
    const { metadata, paths } = await readUpload(id, user.id);
    const query = new URL(request.url).searchParams;
    const thumbnail = query.get("variant") === "thumbnail" && metadata.mimeType.startsWith("image/") && existsSync(paths.thumbnail);
    const stream = Readable.toWeb(createReadStream(thumbnail ? paths.thumbnail : paths.original)) as ReadableStream;
    // Text opens as plain text, so markup in an attached file is shown rather than rendered.
    const text = isTextAttachmentType(metadata.mimeType);
    const safeInline = metadata.mimeType.startsWith("image/") || metadata.mimeType === "application/pdf" || text;
    const download = query.get("download") === "1" || !safeInline;
    // Shown in the app stays shown; saving a copy (and types that can only be saved) follows the workspace's policy.
    if (download && !thumbnail && !policiesFor(await readConfig(), user.role).allowStorageDownload) return Response.json({ error: "관리자가 저장소 파일 다운로드를 허용하지 않았습니다." }, { status: 403 });
    return new Response(stream, { headers: {
      "Content-Type": thumbnail ? "image/jpeg" : text && !download ? "text/plain; charset=utf-8" : metadata.mimeType,
      "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(metadata.name)}`,
      "Cache-Control": "private, no-store",
      "Vary": "Cookie",
      "X-Content-Type-Options": "nosniff",
    } });
  } catch { return Response.json({ error: "Attachment not found." }, { status: 404 }); }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try { const { id } = await context.params; const user = requireUser(request); await deleteUpload(id, user.id);const config=await readConfig();await purgeDeletedUploads(user.id,config.userStorageSettings.trashRetentionDays);return new Response(null, { status: 204 }); }
  catch { return Response.json({ error: "Attachment deletion failed." }, { status: 400 }); }
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const declared=Number(request.headers.get("content-length")||0);
    if(declared>20*1024*1024)return Response.json({error:"Edited files are limited to 16 MB."},{status:413});
    const {id}=await context.params,user=requireUser(request),body=await request.json();
    if(typeof body.content!=="string")return Response.json({error:"File content must be text."},{status:400});
    const content=body.content;
    if(Buffer.byteLength(content,"utf8")>16*1024*1024)return Response.json({error:"Edited files are limited to 16 MB."},{status:413});
    return Response.json({attachment:await replaceStoredTextFile(id,user.id,content)});
  } catch(error) {
    if(error&&typeof error==="object"&&"status" in error)return authErrorResponse(error);
    const message=error instanceof Error?error.message:"File update failed.";
    return Response.json({error:message},{status:/not found/i.test(message)?404:400});
  }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const {id}=await context.params,user=requireUser(request),body=await request.json();
    if(typeof body.name!=="string")return Response.json({error:"File name must be text."},{status:400});
    return Response.json({attachment:await renameStoredFile(id,user.id,body.name)});
  } catch(error) {
    if(error&&typeof error==="object"&&"status" in error)return authErrorResponse(error);
    const message=error instanceof Error?error.message:"File rename failed.";
    return Response.json({error:message},{status:/not found/i.test(message)?404:400});
  }
}
