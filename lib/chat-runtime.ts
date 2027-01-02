import { agentConversation } from "./agent/store";
import { registerChatDisposal } from "./chat-disposal";
import { MAX_VIEWERS, currentFrame, discardJob, frameOf, inProgress, jobs, snapshot } from "./chat/live";
import { agentRepetitionRules } from "./chat/loop-watch";
import { writeReply } from "./chat/reply";
import { runtimeModel } from "./chat/request";
import type { AgentJobOptions, ChatJob, ScheduledJobOptions, StartChatJobInput, Viewer } from "./chat/types";
import { readConfig } from "./config";
import { compactionRunning } from "./context-store";
import { ChatConflictError, readConversation, replyingChat, setConversationSystemPrompts } from "./conversations";
import { chatFolder, setChatFolder } from "./drive-tree";
import { setChatSwitches } from "./personal-store";
import { acquirePlanAdmission, assertPlanAccess, releasePlanAdmission } from "./plans";
import { normalizeRepetitionSettings } from "./repetition.ts";
import { assertRoomForChat } from "./storage-usage";
import { readSystemPromptOverrides } from "./system-prompt";
import { requestToolState } from "./tools/state";
import type { Conversation, UserRole } from "./types";

// The life of a reply: starting one, watching it, answering its questions and stopping it. How it is written is in lib/chat.
export { cancelChatTool } from "./chat/tool-round";
export type { AgentJobOptions, ChatJobSnapshot, ScheduledJobOptions, StartChatJobInput } from "./chat/types";

/**
 * The reply already being written here, for a request that asks for that very reply again (a page that reconnects).
 * Anything else is refused: it would neither be answered nor saved. An unattended run is always refused, since its own
 * reply would never start and its settle handler never be called.
 */
function runningReply(input: StartChatJobInput, userId: string, unattended: boolean): ChatJob | undefined {
  if (compactionRunning(input.conversationId)) throw new ChatConflictError("replying", "이 채팅의 컨텍스트를 압축하고 있습니다. 끝난 뒤 다시 시도해 주세요.");
  const existing = jobs.get(input.conversationId);
  if (!existing || existing.userId !== userId || !inProgress(existing)) return undefined;
  if (unattended) throw new Error("Another reply started in this chat first.");
  if (existing.message.id !== input.assistantMessageId) throw replyingChat();
  return existing;
}

export async function startChatJob(input: StartChatJobInput, userId: string, userRole: UserRole = "user", options: { agent?: AgentJobOptions; scheduled?: ScheduledJobOptions } = {}) {
  // The agent's own sessions start only through the agent runtime, which supplies their tools and rules.
  if (!options.agent && agentConversation(input.conversationId)) throw new Error("This chat belongs to the agent. Send messages from the agent screen.");
  const unattended = Boolean(options.scheduled) || options.agent?.mode === "sub";
  const joined = runningReply(input, userId, unattended);
  if (joined) return snapshot(joined);
  const conversation = await readConversation(input.conversationId, userId);
  if (!conversation) throw new Error("Conversation not found.");
  if (!conversation.branches.some((branch) => branch.id === input.branchId)) throw new Error("Conversation branch not found.");
  const config = await readConfig();
  // From here to the new job nothing waits, so no second reply can slip in between.
  const meanwhile = runningReply(input, userId, unattended);
  if (meanwhile) return snapshot(meanwhile);
  assertRoomForChat(userId);
  const { base } = runtimeModel(config, input, userId);
  // Agent sessions run beside the person's own chats, so they do not take the one-reply-at-a-time slot; limits still apply.
  const takesSlot = !options.agent && !options.scheduled;
  if (takesSlot) acquirePlanAdmission(userId, base.id, base.sourceModel); else assertPlanAccess(userId, base.id, base.sourceModel);
  try { return beginJob(input, userId, userRole, options, conversation, config); }
  // writeReply() gives the slot back when the reply ends; one that never began has to do it here.
  catch (error) { if (takesSlot) releasePlanAdmission(userId); throw error; }
}

function beginJob(input: StartChatJobInput, userId: string, userRole: UserRole, options: { agent?: AgentJobOptions; scheduled?: ScheduledJobOptions }, conversation: Conversation, config: Awaited<ReturnType<typeof readConfig>>) {
  const existing = jobs.get(input.conversationId);
  // The folder chosen before a chat's first message arrives with that message; from then on the stored one counts. A
  // scheduled task hands its folder to the chat it opens, but does not give one to a chat that is already going.
  const opening = !conversation.branches.some(branch => branch.messages.some(message => message.role === "assistant"));
  if (!options.agent && (opening || !options.scheduled) && !chatFolder(input.conversationId)) {
    const folder = requestToolState(input.tools).providers.storage?.folder;
    if (folder) setChatFolder(userId, input.conversationId, folder);
  }
  if (input.systemPromptOverrides) setConversationSystemPrompts(input.conversationId, userId, input.systemPromptOverrides);
  if (!options.agent && input.personalization !== undefined) setChatSwitches(userId, input.conversationId, input.personalization);
  const job: ChatJob = {
    agent: options.agent, scheduled: options.scheduled, userId, userRole, input, conversation: input.systemPromptOverrides ? { ...conversation, systemPromptOverrides: readSystemPromptOverrides(input.systemPromptOverrides) } : conversation, status: "running", waitPhase: "preparing-response", controller: new AbortController(), viewers: new Set(), lastFrame: { size: 0, at: 0 }, waiting: new Map(),
    repetitionRules: agentRepetitionRules(normalizeRepetitionSettings(config.harnessSettings?.repetitionDetection), Boolean(options.agent)), repetitionCheck: { size: 0, at: 0 },
    startedAt: Date.now(), waitPhaseStartedAt: Date.now(),
    message: { id: input.assistantMessageId, revisionGroupId: input.revisionGroupId, role: "assistant", content: "", reasoning: "", toolEvents: [], createdAt: new Date().toISOString(), ...(options.scheduled?.mark ? { scheduledTask: options.scheduled.mark } : {}) },
  };
  if (existing) discardJob(existing);
  jobs.set(input.conversationId, job);
  job.unregister = registerChatDisposal(input.conversationId, userId, () => discardJob(job));
  void writeReply(job); return snapshot(job);
}

export function getChatJob(conversationId: string, userId: string) {
  const job = jobs.get(conversationId); return job?.userId === userId ? job : undefined;
}

/** Whether a reply is being written in this chat (or waits for a tool approval). */
export function chatReplying(conversationId: string) {
  const job = jobs.get(conversationId); return job?.status === "running" || job?.status === "waiting";
}

export function subscribeToChatJob(job: ChatJob) {
  let viewer: Viewer;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      viewer = { controller };
      controller.enqueue(currentFrame(job));
      if (!inProgress(job)) { controller.enqueue(frameOf("done")); controller.close(); return; }
      // The oldest connection makes room; a page that lost its connection comes back with a new one.
      const [oldest] = job.viewers;
      if (job.viewers.size >= MAX_VIEWERS) { job.viewers.delete(oldest); try { oldest.controller.close(); } catch { /* gone already */ } }
      job.viewers.add(viewer);
    },
    pull(controller) {
      // Everything sent so far was read. One that fell behind gets the state it missed.
      if (viewer.stalledAt === undefined || !job.viewers.has(viewer)) return;
      viewer.stalledAt = undefined; controller.enqueue(currentFrame(job));
    },
    cancel() { job.viewers.delete(viewer); },
  });
}

export function submitChatToolInput(job: ChatJob, toolCallId: string, value: unknown) {
  const resolver = job.waiting.get(toolCallId); if (!resolver) throw new Error("This tool is not waiting for input."); resolver(value); return snapshot(job);
}

export function stopChatJob(job: ChatJob) { job.controller.abort(); }
