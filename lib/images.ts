import sharp, { type SharpOptions } from "sharp";

/**
 * The only way into the image library. It decides by itself what a file is, and its SVG reader follows references to
 * files next to the picture, so every reader except those of the accepted formats is switched off, and what it found
 * has to be what the file's signature said.
 */
sharp.block({ operation: ["VipsForeignLoad"] });
sharp.unblock({ operation: ["VipsForeignLoadJpeg", "VipsForeignLoadPng", "VipsForeignLoadWebp", "VipsForeignLoadNsgif", "VipsForeignLoadHeif"] });

const FORMATS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp", "image/avif": "heif" };

export async function openImage(source: string | Buffer, mimeType: string, options: SharpOptions) {
  const image = sharp(source, options), metadata = await image.metadata();
  if (metadata.format !== FORMATS[mimeType]) throw new Error("The picture is not of the type it claims to be.");
  return { image, metadata };
}
