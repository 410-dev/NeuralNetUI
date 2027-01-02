import { promises as fs } from "node:fs";
import { SERVER_RESPONSE_TIMEOUT_MS, withSlowProgress } from "../chat-progress";
import { chatHeaders } from "../connection-drivers";
import { generateCompatibleImage } from "../image-generation";
import { assertPlanAccess, recordTokenUsage } from "../plans";
import { readUpload, saveGeneratedImage } from "../uploads";
import type { ReplyRequest } from "./reply-request";
import { generatedImageFolder } from "./request";
import { setWaitPhase } from "./transcript";
import type { ChatJob } from "./types";

type SourceType = "image/png" | "image/jpeg" | "image/webp";

/** A model that makes pictures: the newest message is the prompt, its pictures are what to edit, and the result is the reply. */
export async function writeImageReply(job: ChatJob, { config, connection, model, chargeModelId, route, systemPrompt }: ReplyRequest, startedAt: number) {
  if (connection.driver !== "openai") throw new Error("Image generation currently requires an OpenAI-compatible connection.");
  const latest = job.input.messages.findLast(message => message.role === "user");
  const userPrompt = latest?.content.trim() || "";
  if (!userPrompt) throw new Error("GPT Image 2 requires a text prompt.");
  if (model.imageInput === false && latest?.attachments?.length) throw new Error("The selected image-generation model does not accept image input.");
  const sourceImages = await Promise.all((latest?.attachments || []).map(async attachment => {
    const stored = await readUpload(attachment.id, job.userId);
    if (!["image/png", "image/jpeg", "image/webp"].includes(stored.metadata.mimeType)) throw new Error("Image editing accepts PNG, JPEG, and WebP attachments only.");
    return { data: await fs.readFile(stored.paths.original), name: stored.metadata.name, mimeType: stored.metadata.mimeType as SourceType };
  }));
  assertPlanAccess(job.userId, model.id, model.sourceModel);
  const headers = chatHeaders(connection, process.env.OPENAI_API_KEY || "", job.input.conversationId);
  const generated = await withSlowProgress(() => generateCompatibleImage({
    baseUrl: connection.baseUrl, headers, model: model.sourceModel, prompt: [systemPrompt, userPrompt].filter(Boolean).join("\n\n"),
    maximumBytes: config.toolSettings.imageUploadLimitMb * 1024 * 1024,
    sourceImages,
    signal: job.controller.signal,
  }), () => setWaitPhase(job, "waiting-server"), SERVER_RESPONSE_TIMEOUT_MS);
  job.controller.signal.throwIfAborted();
  const stored = await saveGeneratedImage(generated.image, job.userId,
    `generated-image-${new Date().toISOString().replace(/[:.]/g, "-")}.${generated.extension}`, undefined, generated.mimeType, generatedImageFolder(job));
  const { inputTokens, outputTokens } = generated.usage;
  job.message = {
    ...job.message, attachments: [stored.metadata],
    ...generated.usage,
    contextTokens: (inputTokens || 0) + (outputTokens || 0),
    completionDurationSeconds: Math.max(.001, (performance.now() - startedAt) / 1000),
  };
  recordTokenUsage(job.userId, chargeModelId, inputTokens, outputTokens);
  route.record(inputTokens, outputTokens);
}
