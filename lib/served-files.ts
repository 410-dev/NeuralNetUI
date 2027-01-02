import { isTextAttachmentType } from "./text-attachments.ts";

/**
 * How a stored file leaves the server, for the owner's route and the auditor's. Only these types are shown in place; the
 * stored type of anything else may come from outside (a restored backup) and could be a page that runs as the viewer.
 */
const INLINE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif"]);
export const showsInline = (mimeType: string) => INLINE_IMAGES.has(mimeType) || mimeType === "application/pdf" || isTextAttachmentType(mimeType);

export function fileHeaders({ name, mimeType }: { name: string; mimeType: string }, { thumbnail = false, download = false }: { thumbnail?: boolean; download?: boolean }) {
  const inline = thumbnail || !download && showsInline(mimeType);
  // Text opens as plain text, so markup in a file is shown rather than rendered.
  const type = thumbnail ? "image/jpeg" : inline && isTextAttachmentType(mimeType) ? "text/plain; charset=utf-8" : mimeType;
  return {
    "Content-Type": type,
    "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name)}`,
    "Cache-Control": "private, no-store",
    "Vary": "Cookie",
    "X-Content-Type-Options": "nosniff",
    // Browsers do not show a PDF in a sandboxed page; its viewer keeps the document's scripts to itself.
    "Content-Security-Policy": `frame-ancestors 'self'${type === "application/pdf" && inline ? "" : "; sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"}`,
  };
}
