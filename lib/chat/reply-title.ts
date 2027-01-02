import { renameConversation } from "../conversations";
import { db } from "../database";
import { harnessCompletion } from "../harness-runtime";
import type { HarnessSettings } from "../types";
import type { HarnessContext } from "./reply-prompt";
import type { ChatJob } from "./types";

/** Whether the chat had an answer before this reply. */
const answeredBefore = (job: ChatJob) => job.conversation.branches.some(branch => branch.messages.some(message => message.role === "assistant" && message.content));

/** Names a chat after its first exchange, unless the person named it. A title that fails never costs the reply. */
export async function writeTitle(job: ChatJob, harness: HarnessSettings, context: HarnessContext) {
  if (!harness.titleEnabled || answeredBefore(job)) return;
  const { conversationId } = job.input;
  const row = db.prepare("SELECT title_managed FROM conversations WHERE id = ? AND user_id = ?").get(conversationId, job.userId) as { title_managed: number } | undefined;
  if (!row || row.title_managed) return;
  try {
    const first = job.input.messages.find(message => message.role === "user");
    const exchange = JSON.stringify({ user: first?.content.slice(0, 2000), assistant: job.message.content.slice(0, 2000) });
    const { text } = await harnessCompletion(context, harness.titleModelId, harness.titleEffort, harness.titlePrompt, exchange, 256);
    const title = text.split(/\r?\n/)[0].replace(/^["'#*]+|["'*]+$/g, "").trim().slice(0, 200);
    job.controller.signal.throwIfAborted();
    if (title && renameConversation(conversationId, job.userId, title, true)) job.conversation.title = title;
  } catch (error) { if (job.controller.signal.aborted) throw error; }
}
