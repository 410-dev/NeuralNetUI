"use client";

import type { Components } from "react-markdown";
import { RemoteMedia } from "./remote-media";

/** Images in Markdown a model wrote: another host's waits for a click (see remote-media.tsx). */
export const markdownMedia: Components = {
  img: ({ src, alt }) => { const url = typeof src === "string" ? src : ""; return <RemoteMedia url={url}><img src={url} alt={alt || ""} loading="lazy" /></RemoteMedia>; },
};
