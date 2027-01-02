import { restoreToolHistory } from "../conversation-messages";
import type { RoleTurns } from "../role-turns";
import { wrapUserTurn } from "../role-turns";
import type { ModelConfig, ToolSettings } from "../types";
import { readUploadModelContent } from "../uploads";
import type { StartChatJobInput, UpstreamMessage } from "./types";
import { promises as fs } from "node:fs";

export async function upstreamMessages(input: StartChatJobInput, userId: string, systemPrompt: string, settings: ToolSettings, model: ModelConfig, roleTurns?: RoleTurns): Promise<UpstreamMessage[]> {
  const converted = await Promise.all(input.messages.filter((message) => message.content || message.attachments?.length || message.toolEvents?.length).map(async (message) => {
    const attachments = message.role === "user" ? message.attachments || [] : [];
    const attachmentContent = attachments.length ? (await Promise.all(attachments.map(({ id }) => readUploadModelContent(id, userId, settings, model)))).flat() : [];
    if (model.imageInput === false && attachmentContent.some(part => part.type === "image_file" || part.type === "image_url")) throw new Error("The selected model does not accept image input.");
    // The agent chat's time line goes in front of what was written (also after a context-view edit of the text).
    const written = message.contextPrefix ? `${message.contextPrefix}\n${message.content}` : message.content;
    // Role turn markers go around the whole user text, also when the message is only attachments.
    const text = roleTurns?.enabled && message.role === "user" ? wrapUserTurn(written, roleTurns) : written;
    const content = attachments.length ? [...(text ? [{ type: "text", text }] : []), ...attachmentContent] : text;
    return restoreToolHistory({ role: message.role, content, toolEvents: message.toolEvents, ...(input.sendReasoning && message.role === "assistant" && message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}) });
  }));
  return [...(systemPrompt ? [{ role: "system", content: systemPrompt }] : []), ...converted.flat()];
}

/** OpenAI-compatible HTTP has no local-file primitive; materialize only for that fallback path. */
export async function materializeImageFiles(body: Record<string, unknown>) {
  const messages = Array.isArray(body.messages) ? body.messages as UpstreamMessage[] : [];
  const converted = await Promise.all(messages.map(async message => {
    if (!Array.isArray(message.content)) return message;
    const content = await Promise.all(message.content.map(async (part: Record<string, unknown>) => {
      if (part.type !== "image_file" || typeof part.file_path !== "string" || typeof part.mime_type !== "string") return part;
      const data = await fs.readFile(part.file_path);
      return { type:"image_url", image_url:{ url:`data:${part.mime_type};base64,${data.toString("base64")}` }, ...(part._neural_context_tokens ? { _neural_context_tokens:part._neural_context_tokens } : {}) };
    }));
    return { ...message, content };
  }));
  return { ...body, messages:converted };
}
