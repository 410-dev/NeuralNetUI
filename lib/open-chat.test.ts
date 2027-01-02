import assert from "node:assert/strict";
import test from "node:test";
import {
  askNext, changeMessage, chatMovedOn, echoOf, editInNewBranch, messageRevisionsOf, messagesOf, normalizeConversationRevisions, openEchoes,
  regenerate, switchBranch, withArtifact, withCompaction, withReply, withRevision,
} from "./open-chat.ts";
import type { Conversation, StoredMessage } from "./types.ts";

const at = "2027-01-01T00:00:00.000Z", later = "2027-01-02T00:00:00.000Z";
const user = (id: string, content = id): StoredMessage => ({ id, role: "user", content, createdAt: at });
const reply = (id: string, content = id): StoredMessage => ({ id, role: "assistant", content, createdAt: at });
const branch = (id: string, messages: StoredMessage[]) => ({ id, name: id, messages, createdAt: at, updatedAt: at });
const chat = (...branches: Conversation["branches"]): Conversation => ({ id: "chat", title: "Chat", modelId: "m", activeBranchId: branches[0].id, branches, createdAt: at, updatedAt: at, revision: 3 });
const ids = (value: Conversation | undefined) => messagesOf(value).map(message => message.id);

test("a new message goes to the end of the branch it was written in, also on a newer copy of the chat", () => {
  const mine = { branchId: "b", message: user("new"), modelId: "m2", reasoningPresetId: "p", stamp: later };
  const before = chat(branch("b", [user("q1"), reply("a1")]));
  const made = askNext(before, mine)!;
  assert.deepEqual(ids(made.chat), ["q1", "a1", "new"]);
  assert.deepEqual([made.branchId, made.chat.modelId, made.chat.reasoningPresetId, made.chat.updatedAt], ["b", "m2", "p", later]);
  assert.deepEqual(ids(before), ["q1", "a1"], "the chat before is left alone");
  // Another device wrote two messages and opened another branch meanwhile.
  const newer = { ...chat(branch("other", [user("x")]), branch("b", [user("q1"), reply("a1"), user("q2"), reply("a2")])), revision: 7 };
  const again = askNext(newer, mine)!;
  assert.deepEqual(ids(again.chat), ["q1", "a1", "q2", "a2", "new"]);
  assert.equal(again.chat.revision, 7);
  // Its branch was deleted: the one that is open takes it.
  assert.equal(askNext(chat(branch("other", [user("x")])), mine)!.branchId, "other");
  // Already stored when another reply came first: it moves behind that reply instead of appearing twice.
  assert.deepEqual(ids(askNext(chat(branch("b", [user("q1"), user("new"), reply("a1")])), mine)!.chat), ["q1", "a1", "new"]);
});

test("a reply being written replaces only itself", () => {
  const before = chat(branch("b", [user("q1")]), branch("c", [user("z")]));
  const first = withReply(before, "b", reply("live", "He")), second = withReply({ ...first, title: "Renamed" }, "b", reply("live", "Hello"));
  assert.deepEqual(ids(second), ["q1", "live"]); assert.equal(messagesOf(second)[1].content, "Hello"); assert.equal(second.title, "Renamed");
  assert.equal(messagesOf(second)[0], messagesOf(before)[0], "other messages keep their identity");
  assert.equal(second.branches[1], before.branches[1]);
  // What the person added below it meanwhile stays.
  const noted = { ...second, branches: second.branches.map(item => item.id === "b" ? { ...item, messages: [...item.messages, user("more")] } : item) };
  assert.deepEqual(ids(withReply(noted, "b", reply("live", "Hello there"))), ["q1", "live", "more"]);
  assert.equal(withReply(before, "gone", reply("live")), before);
  // A reply in a branch that is not on screen does not appear in the one that is.
  assert.deepEqual(ids(withReply(switchBranch(before, "c", later)!, "b", reply("live"))), ["z"]);
});

test("editing a request opens a branch that ends with the edited text and joins its revisions", () => {
  const made = editInNewBranch(chat(branch("b", [user("q1"), reply("a1"), user("q2"), reply("a2")])), { messageId: "q2", branchId: "n", name: "Request edit", stamp: later, edit: () => user("q2b") })!;
  assert.deepEqual(ids(made.chat), ["q1", "a1", "q2b"]);
  const made2 = made.chat.branches[1];
  assert.deepEqual([made2.parentBranchId, made2.forkedFromMessageId, made2.name, made2.messages[2].revisionGroupId], ["b", "q2", "Request edit 2", "q2"]);
  assert.deepEqual(made.chat.branches[0].messages.length, 4);
  assert.equal(editInNewBranch(chat(branch("b", [user("q1")])), { messageId: "gone", branchId: "n", name: "", stamp: later, edit: message => message }), undefined);
});

test("another answer is asked for from the reply or from its request", () => {
  const source = chat(branch("b", [user("q1"), { ...reply("a1"), revisionGroupId: "g" }, user("q2")]));
  const fork = { branchId: "n", name: "Regenerated", stamp: later };
  const fromReply = regenerate(source, { ...fork, messageId: "a1" })!;
  assert.deepEqual([ids(fromReply.chat), fromReply.revisionGroupId, fromReply.chat.branches[1].forkedFromMessageId], [["q1"], "g", "a1"]);
  const fromRequest = regenerate(source, { ...fork, messageId: "q1" })!;
  assert.deepEqual([ids(fromRequest.chat), fromRequest.revisionGroupId, fromRequest.chat.branches[1].forkedFromMessageId], [["q1"], "g", "a1"]);
  const unanswered = regenerate(source, { ...fork, messageId: "q2" })!;
  assert.deepEqual([ids(unanswered.chat), unanswered.revisionGroupId, unanswered.chat.branches[1].forkedFromMessageId], [["q1", "a1", "q2"], undefined, "q2"]);
});

test("a message is changed in every branch that holds it, unless the change no longer fits", () => {
  const shared = user("q1"), source = chat(branch("b", [shared, reply("a1")]), branch("c", [shared]), branch("d", [user("z")]));
  const made = changeMessage(source, "q1", message => ({ ...message, content: "edited" }), later)!;
  assert.deepEqual(made.branches.map(item => [item.messages[0].content, item.updatedAt]), [["edited", later], ["edited", later], ["z", at]]);
  assert.equal(changeMessage(source, "q1", () => undefined, later), undefined);
  assert.equal(changeMessage(source, "gone", message => message, later), undefined);
  assert.equal(switchBranch(source, "gone", later), undefined);
});

test("artifacts and finished compactions are kept on the message they belong to", () => {
  const tool: StoredMessage = { ...reply("a1"), toolEvents: [{ id: "t", name: "create_artifact", status: "completed", startedAt: at, result: { id: "r" } }] };
  const artifact = { id: "x", title: "X", kind: "markdown", content: "#" } as never;
  assert.deepEqual(withArtifact(tool, "t", artifact)!.toolEvents![0].result, { id: "r", artifact });
  assert.equal(withArtifact(tool, "gone", artifact), undefined);
  // A question sent while the summary was written stays, whatever the chat was like when the command was given.
  const made = withCompaction(chat(branch("b", [user("q1"), reply("a1"), user("sent meanwhile")])), "b", { kind: "compaction", seconds: 2 }, later)!;
  assert.deepEqual(ids(made), ["q1", "a1", "sent meanwhile"]); assert.deepEqual(messagesOf(made)[1].steps, [{ kind: "compaction", seconds: 2 }]);
  assert.equal(withCompaction(chat(branch("b", [user("q1")])), "b", { kind: "compaction" }, later), undefined);
});

test("the revision of a small change is taken only when nothing else was written in between", () => {
  const open = chat(branch("b", []));
  assert.equal(withRevision(open, 4).revision, 4);
  assert.equal(withRevision(open, 6).revision, 3);
  assert.equal(withRevision(open, undefined).revision, 3);
});

test("the open chat notices what was written elsewhere", () => {
  const open = { ...chat(branch("b", [])), scheduledSeq: 2 };
  assert.equal(chatMovedOn(open, { updatedAt: at, scheduledSeq: 2 }), false);
  assert.equal(chatMovedOn(open, {}), false);
  assert.equal(chatMovedOn(open, { updatedAt: at, scheduledSeq: 3 }), true);
  assert.equal(chatMovedOn(open, { updatedAt: later, scheduledSeq: 2 }), true);
});

test("a message the agent has taken stays visible until its chat holds it", () => {
  const before = chat(branch("b", [user("q1", "hi"), reply("live")])), echo = echoOf(before, user("local", "hi")), second = echoOf(before, user("local2", "hi"));
  assert.deepEqual(openEchoes(messagesOf(before), [echo, second]), [echo, second], "an equal message from before is another one");
  const arrived = chat(branch("b", [user("q1", "hi"), reply("live"), user("server", "hi")]));
  assert.deepEqual(openEchoes(messagesOf(arrived), [echo, second]), [second]);
});

test("the revisions of untouched messages keep their identity while a reply is written", () => {
  const fork = editInNewBranch(chat(branch("b", [user("q1"), reply("a1")])), { messageId: "q1", branchId: "n", name: "e", stamp: later, edit: () => user("q1b") })!.chat;
  const first = messageRevisionsOf(fork), second = messageRevisionsOf(withReply(fork, "n", reply("live")), first);
  assert.deepEqual(first.get("q1")!.map(item => [item.messageId, item.branchId]), [["q1", "b"], ["q1b", "n"]]);
  assert.equal(second.get("q1"), first.get("q1")); assert.ok(second.get("live"));
});

test("old chats without revision groups get them from their branches", () => {
  const made = normalizeConversationRevisions(chat(branch("b", [user("q1"), reply("a1")]), { ...branch("n", [user("q1b")]), parentBranchId: "b", forkedFromMessageId: "q1" }));
  assert.equal(made.branches[1].messages[0].revisionGroupId, "q1");
});
