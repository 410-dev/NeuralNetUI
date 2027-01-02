import { z } from "zod";
import type { StartChatJobInput } from "./chat-runtime.ts";

/** Longer histories than any model reads; each message costs work before the first token. */
export const MAX_REQUEST_MESSAGES = 10_000;

/**
 * The body of POST /api/chat. The history comes from the browser, so it may hold only what a person and the model said:
 * a "system" message would speak with the administrator's authority. Fields not named here pass through as they are.
 */
const requestSchema = z.looseObject({
  conversationId: z.string().min(1), branchId: z.string().min(1), assistantMessageId: z.string().min(1).max(200), modelId: z.string().min(1),
  messages: z.array(z.looseObject({
    role: z.enum(["user", "assistant"]), content: z.string(), contextPrefix: z.string().nullish(), reasoning_content: z.string().nullish(),
    toolEvents: z.array(z.looseObject({ id: z.string(), name: z.string(), status: z.string() })).nullish(),
    attachments: z.array(z.looseObject({ id: z.string() })).nullish(),
  })).max(MAX_REQUEST_MESSAGES),
});

export const readChatRequest = (body: unknown): StartChatJobInput => requestSchema.parse(body) as unknown as StartChatJobInput;
