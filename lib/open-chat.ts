import type { ArtifactDocument, ChatBranch, ChatWaitPhase, Conversation, MessageStep, StoredMessage } from "./types";
import type { RepetitionFinding } from "./repetition";

/**
 * What can happen to the chat on screen, as functions of the chat itself. The chat is the only copy: its messages are
 * read from its active branch. A change gives `undefined` when what it was about is gone, which is how the same change
 * can be tried again on a newer copy of the chat (see use-open-chat.ts).
 */
export type ChatChange = (chat: Conversation) => Conversation | undefined;
/** A change the model answers next, in `branchId`; the answer joins the revisions of `revisionGroupId`. */
export type Ask = { chat: Conversation; branchId: string; revisionGroupId?: string };

export type MissingTool = { name: string; reason: string };
export type ChatJobSnapshot = {
  conversationId: string; branchId: string; status: "running" | "waiting" | "completed" | "stopped" | "error";
  message: StoredMessage; error?: string; errorInCard?: boolean; waitPhase?: ChatWaitPhase; waitProgress?: number;
  repetition?: RepetitionFinding; waitPhaseStartedAt?: number; serverTime?: number;
  /** Tools that are switched on but did not answer, so the model works without them. */
  unavailableTools?: MissingTool[];
};
export const isFinished = (snapshot: Pick<ChatJobSnapshot, "status">) => ["completed", "stopped", "error"].includes(snapshot.status);

export function branchOf(chat: Conversation | null | undefined, branchId = chat?.activeBranchId): ChatBranch | undefined {
  return chat?.branches.find(branch => branch.id === branchId) ?? chat?.branches[0];
}

const NO_MESSAGES: StoredMessage[] = [];
export const messagesOf = (chat: Conversation | null | undefined) => branchOf(chat)?.messages ?? NO_MESSAGES;

/** Gives the revisions of chats stored before revision groups existed their group. */
export function normalizeConversationRevisions(record: Conversation): Conversation {
  const branches = record.branches.map(branch => ({ ...branch, messages: branch.messages.map(message => ({ ...message })) }));
  const groupByMessageId = new Map<string, string>();
  for (const branch of branches) {
    for (const message of branch.messages) {
      const knownGroup = message.revisionGroupId || groupByMessageId.get(message.id);
      if (knownGroup) { message.revisionGroupId = knownGroup; groupByMessageId.set(message.id, knownGroup); }
    }
    if (!branch.forkedFromMessageId || !branch.parentBranchId) continue;
    const parent = branches.find(candidate => candidate.id === branch.parentBranchId); if (!parent) continue;
    const sourceIndex = parent.messages.findIndex(message => message.id === branch.forkedFromMessageId); if (sourceIndex < 0) continue;
    const source = parent.messages[sourceIndex], revision = branch.messages[sourceIndex];
    if (!revision || revision.id === source.id || revision.role !== source.role) continue;
    const groupId = source.revisionGroupId || groupByMessageId.get(source.id) || source.id;
    revision.revisionGroupId = groupId; groupByMessageId.set(revision.id, groupId);
  }
  return { ...record, branches };
}

const changeBranch = (chat: Conversation, branchId: string, messages: StoredMessage[], stamp?: string): Conversation => ({
  ...chat, ...(stamp ? { updatedAt: stamp } : {}),
  branches: chat.branches.map(branch => branch.id === branchId ? { ...branch, messages, ...(stamp ? { updatedAt: stamp } : {}) } : branch),
});

/** The person's next message, at the end of the branch they wrote it in. One that is there already moves to the end. */
export function askNext(chat: Conversation, input: { branchId?: string; message: StoredMessage; modelId: string; reasoningPresetId?: string; stamp: string }): Ask | undefined {
  const branch = branchOf(chat, input.branchId); if (!branch) return undefined;
  const messages = [...branch.messages.filter(message => message.id !== input.message.id), input.message];
  return { chat: { ...changeBranch(chat, branch.id, messages, input.stamp), activeBranchId: branch.id, modelId: input.modelId, reasoningPresetId: input.reasoningPresetId }, branchId: branch.id };
}

/** The reply as it is now: in place of its earlier state, or after the messages of its branch. Everything else stays. */
export function withReply(chat: Conversation, branchId: string, reply: StoredMessage): Conversation {
  const branch = chat.branches.find(item => item.id === branchId); if (!branch) return chat;
  const known = branch.messages.some(message => message.id === reply.id);
  return changeBranch(chat, branchId, known ? branch.messages.map(message => message.id === reply.id ? reply : message) : [...branch.messages, reply]);
}

export function switchBranch(chat: Conversation, branchId: string, stamp: string): Conversation | undefined {
  return chat.branches.some(branch => branch.id === branchId) ? { ...chat, activeBranchId: branchId, updatedAt: stamp } : undefined;
}

type Fork = { messageId: string; branchId: string; name: string; stamp: string };
function fork(chat: Conversation, { messageId, branchId, name, stamp }: Fork, path: (before: StoredMessage[], original: StoredMessage) => StoredMessage[], forkedFrom: (original: StoredMessage, following?: StoredMessage) => StoredMessage) {
  const holds = (branch: ChatBranch | undefined) => branch?.messages.some(message => message.id === messageId);
  const active = branchOf(chat), source = holds(active) ? active : chat.branches.find(holds);
  const index = source?.messages.findIndex(message => message.id === messageId) ?? -1;
  if (!source || index < 0) return undefined;
  const original = source.messages[index], from = forkedFrom(original, source.messages[index + 1]);
  const branch: ChatBranch = { id: branchId, name: `${name} ${chat.branches.length + 1}`, parentBranchId: source.id, forkedFromMessageId: from.id,
    messages: path(source.messages.slice(0, index), original), createdAt: stamp, updatedAt: stamp };
  return { chat: { ...chat, activeBranchId: branchId, updatedAt: stamp, branches: [...chat.branches, branch] }, from };
}

/** A new branch that ends with an edited copy of the message; what followed stays in the old branch. */
export function editInNewBranch(chat: Conversation, input: Fork & { edit: (original: StoredMessage) => StoredMessage }): Ask | undefined {
  const made = fork(chat, input, (before, original) => [...before, { ...input.edit(original), revisionGroupId: original.revisionGroupId || original.id }], original => original);
  return made && { chat: made.chat, branchId: input.branchId };
}

/** A new branch up to the request, for another answer: of this reply, or of the one after this request. */
export function regenerate(chat: Conversation, input: Fork): Ask | undefined {
  const made = fork(chat, input, (before, original) => original.role === "assistant" ? before : [...before, original],
    (original, following) => original.role === "user" && following?.role === "assistant" ? following : original);
  return made && { chat: made.chat, branchId: input.branchId, revisionGroupId: made.from.role === "assistant" ? made.from.revisionGroupId || made.from.id : undefined };
}

/** Changes one message in every branch that holds it. */
export function changeMessage(chat: Conversation, messageId: string, change: (message: StoredMessage) => StoredMessage | undefined, stamp: string): Conversation | undefined {
  const original = chat.branches.flatMap(branch => branch.messages).find(message => message.id === messageId);
  const changed = original && change(original); if (!changed) return undefined;
  return { ...chat, updatedAt: stamp, branches: chat.branches.map(branch => branch.messages.some(message => message.id === messageId)
    ? { ...branch, updatedAt: stamp, messages: branch.messages.map(message => message.id === messageId ? changed : message) } : branch) };
}

export function withArtifact(message: StoredMessage, eventId: string, artifact: ArtifactDocument): StoredMessage | undefined {
  if (!message.toolEvents?.some(event => event.id === eventId)) return undefined;
  return { ...message, toolEvents: message.toolEvents.map(event => event.id !== eventId ? event
    : { ...event, result: { ...(event.result && typeof event.result === "object" ? event.result as Record<string, unknown> : {}), artifact } }) };
}

/** Keeps a finished /compact on the last reply of the branch it worked on; `undefined` without a reply. */
export function withCompaction(chat: Conversation, branchId: string, step: Extract<MessageStep, { kind: "compaction" }>, stamp: string): Conversation | undefined {
  const reply = chat.branches.find(branch => branch.id === branchId)?.messages.findLast(message => message.role === "assistant");
  return reply && changeMessage(chat, reply.id, message => ({ ...message, steps: [...(message.steps || []), step] }), stamp);
}

/**
 * The chat after a small change stored on its own, such as its prompts. The new number is taken only when nothing else
 * was written in between; otherwise the next save has to find out.
 */
export function withRevision(chat: Conversation, revision: unknown): Conversation {
  return typeof revision === "number" && chat.revision !== undefined && revision === chat.revision + 1 ? { ...chat, revision } : chat;
}

/** What the server says about the open chat every few seconds: whether it has something this page has not seen. */
export function chatMovedOn(chat: Conversation, pulse: { updatedAt?: string; scheduledSeq?: number }) {
  return (pulse.scheduledSeq ?? 0) > (chat.scheduledSeq ?? 0) || Boolean(pulse.updatedAt && pulse.updatedAt !== chat.updatedAt);
}

/** A message the agent has taken but not yet put into its chat (it does after the reply it is writing). */
export type Echo = { message: StoredMessage; known: string[] };
export const echoOf = (chat: Conversation | null, message: StoredMessage): Echo => ({ message, known: messagesOf(chat).map(item => item.id) });
/** The echoes the chat does not hold yet. The server gives a message its own id, so they are matched by their text. */
export function openEchoes(messages: StoredMessage[], echoes: Echo[]): Echo[] {
  const taken = new Set<string>();
  return echoes.filter(({ message, known }) => {
    const arrived = messages.find(item => item.role === "user" && item.content === message.content && !known.includes(item.id) && !taken.has(item.id));
    if (arrived) taken.add(arrived.id);
    return !arrived;
  });
}

export type MessageRevision = { messageId: string; branchId: string; updatedAt: string };
/**
 * The revisions of every message by revision group, each with the latest branch that shows it. A list that says the
 * same as in `previous` is that one again, so that a reply being written does not redraw the other messages.
 */
export function messageRevisionsOf(chat: Conversation | null, previous: Map<string, MessageRevision[]> = new Map()): Map<string, MessageRevision[]> {
  const groups = new Map<string, Map<string, MessageRevision>>();
  for (const branch of chat?.branches || []) for (const message of branch.messages) {
    const groupId = message.revisionGroupId || message.id, group = groups.get(groupId) ?? new Map<string, MessageRevision>();
    const known = group.get(message.id);
    if (!known || branch.updatedAt.localeCompare(known.updatedAt) > 0) group.set(message.id, { messageId: message.id, branchId: branch.id, updatedAt: branch.updatedAt });
    groups.set(groupId, group);
  }
  return new Map([...groups].map(([groupId, group]) => {
    const list = [...group.values()], old = previous.get(groupId);
    const same = old?.length === list.length && old.every((item, index) => item.messageId === list[index].messageId && item.branchId === list[index].branchId);
    return [groupId, same ? old! : list];
  }));
}
