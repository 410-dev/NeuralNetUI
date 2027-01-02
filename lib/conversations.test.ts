import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Conversation, StoredMessage } from "./types.ts";

const root = await mkdtemp(path.join(os.tmpdir(), "neural-conversations-test-"));
process.env.NEURAL_CHAT_DATA_DIR = path.join(root, "data"); process.env.NEURAL_CHAT_SECRETS_DIR = path.join(root, "secrets");
await import("./testing/app-modules.ts");
const { db } = await import("./database.ts");
const chats = await import("./conversations" as string) as typeof import("./conversations");
const { saveArtifactFile, saveTextFile } = await import("./uploads.ts");
const { chatBytes, deletedChatBytes } = await import("./storage-usage.ts");
const { MESSAGE_FIELDS } = await import("./message-fields.ts");
const { runMigrations } = await import("./migrations/index.ts");
test.after(async () => { db.close(); await rm(root, { recursive: true, force: true }); });

const stamp = "2026-12-01T00:00:00.000Z";
function addUser(name: string, quota = 64 * 1024 * 1024, trash = 64 * 1024 * 1024) {
  db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, storage_quota_bytes, trash_quota_bytes, created_at, updated_at) VALUES (?, ?, ?, 'x', 'user', ?, ?, ?, ?)").run(name, name, name, quota, trash, stamp, stamp);
  return name;
}
const message = (id: string, content: string, role: StoredMessage["role"] = "user", extra: Partial<StoredMessage> = {}): StoredMessage => ({ id, role, content, createdAt: stamp, ...extra });
const chat = (id: string, messages: StoredMessage[], extra: Partial<Conversation> = {}): Conversation => ({ id, title: `Chat ${id}`, modelId: "m", activeBranchId: `${id}-main`, createdAt: stamp, updatedAt: stamp, branches: [{ id: `${id}-main`, name: "Main", messages, createdAt: stamp, updatedAt: stamp }], ...extra });
const read = async (id: string, user: string) => (await chats.readConversation(id, user))!;
const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected;

const everything: Required<Omit<StoredMessage, "attachments">> = {
  id: "full", revisionGroupId: "group", role: "assistant", content: "answer", reasoning: "why", reasoningDurationSeconds: 1.5, inputTokens: 1, outputTokens: 2, reasoningTokens: 3, totalTokens: 6,
  completionDurationSeconds: 2.5, timeToFirstTokenSeconds: .5, contextTokens: 9, toolDefinitionTokens: 4, promptProcessingSeconds: .25, totalDurationSeconds: 3.25, modelName: "Model", routedModel: "a/b",
  providerFailures: [{ provider: "p", label: "P", error: "no", auth: true }], finishReason: "length", agentKind: "notice", contextPrefix: "[now]", agentRunId: "run", scheduledTask: { id: "t", title: "T", runId: "r", mode: "wake" },
  contextCalibration: { real: 3, estimated: 2, counted: 1 }, steps: [{ kind: "content", text: "answer" }], toolEvents: [{ id: "e", name: "n", status: "completed", arguments: { a: 1 }, result: "r", startedAt: stamp, completedAt: stamp }], createdAt: stamp,
};

test("every field of a message survives a save, and the schema, the table and the columns agree", async () => {
  const user = addUser("fields");
  await chats.writeConversation(chat("fields-1", [message("fields-q", "q"), everything]), user);
  assert.deepEqual((await read("fields-1", user)).branches[0].messages[1], everything);
  assert.deepEqual(Object.keys(chats.messageSchema.shape).sort(), [...Object.keys(MESSAGE_FIELDS), "attachments"].sort());
  const columns = (db.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).map(row => row.name).filter(name => name !== "conversation_id");
  assert.deepEqual(columns.sort(), Object.values(MESSAGE_FIELDS).map(field => field.column).sort());
});

test("a page with an older copy cannot save over newer messages", async () => {
  const user = addUser("stale");
  const first = await chats.writeConversation(chat("stale-1", [message("s1", "one")]), user, undefined, {});
  const phone = await read("stale-1", user), pc = await read("stale-1", user);
  assert.equal(phone.revision, first.revision);
  phone.branches[0].messages.push(message("s2", "from the phone"));
  const saved = await chats.writeConversation(phone, user, undefined, { revision: phone.revision });
  assert.ok(saved.revision! > phone.revision!);
  pc.branches[0].messages.push(message("s3", "from the pc"));
  await assert.rejects(chats.writeConversation(pc, user, undefined, { revision: pc.revision }), code("stale"));
  await assert.rejects(chats.writeConversation(pc, user, undefined, {}), code("stale"), "a page that says nothing is an old one");
  assert.deepEqual((await read("stale-1", user)).branches[0].messages.map(item => item.id), ["s1", "s2"]);
  // A title or a pin is not something a save could undo.
  chats.renameConversation("stale-1", user, "New"); chats.setConversationPinned("stale-1", user, true);
  const next = await chats.writeConversation({ ...saved, branches: [{ ...saved.branches[0], messages: [...saved.branches[0].messages, message("s3", "again")] }] }, user, undefined, { revision: saved.revision });
  assert.equal(next.title, "New"); assert.equal(next.revision, saved.revision! + 1);
  chats.setConversationSystemPrompts("stale-1", user, { m: { p: "hello" } });
  await assert.rejects(chats.writeConversation(next, user, undefined, { revision: next.revision }), code("stale"));
});

test("branches can be reordered, added and removed, and what refers to the rest stays", async () => {
  const user = addUser("branches"), a = message("b1", "q"), b = message("b2", "a", "assistant"), c = message("b3", "q2", "user", { revisionGroupId: "b1" });
  const base = chat("br", [a, b]);
  await chats.writeConversation({ ...base, branches: [...base.branches, { id: "br-2", name: "Two", parentBranchId: "br-main", forkedFromMessageId: "b1", messages: [c], createdAt: stamp, updatedAt: stamp }] }, user);
  db.prepare("INSERT INTO context_states(branch_id, state, updated_at) VALUES ('br-main', '{}', ?)").run(stamp);
  const stored = await read("br", user);
  await chats.writeConversation({ ...stored, activeBranchId: "br-2", branches: [stored.branches[1], stored.branches[0]] }, user);
  assert.deepEqual((await read("br", user)).branches.map(branch => [branch.id, branch.messages.map(item => item.id)]), [["br-2", ["b3"]], ["br-main", ["b1", "b2"]]]);
  const turned = await read("br", user);
  turned.branches[1].messages = [b, a, message("b4", "new")];
  await chats.writeConversation(turned, user);
  assert.deepEqual((await read("br", user)).branches[1].messages.map(item => item.id), ["b2", "b1", "b4"]);
  await chats.writeConversation({ ...turned, activeBranchId: "br-main", branches: [{ ...turned.branches[1], messages: [b] }] }, user);
  assert.deepEqual((await read("br", user)).branches.map(branch => branch.messages.map(item => item.id)), [["b2"]]);
  assert.equal(db.prepare("SELECT COUNT(*) FROM messages WHERE conversation_id = 'br'").pluck().get(), 1);
  assert.equal(db.prepare("SELECT COUNT(*) FROM context_states WHERE branch_id = 'br-main'").pluck().get(), 1);
  const bytes = db.prepare("SELECT SUM(octet_length(content) + COALESCE(octet_length(reasoning), 0)) FROM messages WHERE conversation_id = 'br'").pluck().get();
  assert.equal(chatBytes(user), bytes);
});

test("a chat save keeps the link of an artifact, so a correction rewrites the same file", async () => {
  const user = addUser("artifact");
  await chats.writeConversation(chat("art", [message("a1", "make a report")]), user);
  assert.equal((await saveArtifactFile("Report", "html", "<p>1</p>", user, "art")).action, "created");
  const stored = await read("art", user); stored.branches[0].messages.push(message("a2", "done", "assistant"));
  await chats.writeConversation(stored, user);
  const again = await saveArtifactFile("Report", "html", "<p>2</p>", user, "art");
  assert.deepEqual([again.action, again.fileName], ["updated", "Report.html"]);
});

test("a reply is written on its own, in one place, and not after its job ended", async () => {
  const user = addUser("reply");
  await chats.writeConversation(chat("rep", [message("r1", "question")], { systemPromptOverrides: { m: { p: "keep" } } }), user);
  const before = await read("rep", user);
  const reply = message("r2", "par", "assistant", { toolEvents: [] });
  const one = chats.saveReply(user, "rep", "rep-main", reply);
  const two = chats.saveReply(user, "rep", "rep-main", { ...reply, content: "partial and done", reasoning: "r" }, () => true);
  assert.deepEqual([one.revision, two.revision], [before.revision! + 1, before.revision! + 2]);
  const after = await read("rep", user);
  assert.equal(after.revision, two.revision); assert.equal(after.updatedAt, two.updatedAt); assert.deepEqual(after.systemPromptOverrides, before.systemPromptOverrides);
  assert.deepEqual(after.branches[0].messages.map(item => [item.id, item.content]), [["r1", "question"], ["r2", "partial and done"]]);
  assert.equal(chatBytes(user), Buffer.byteLength("question" + "partial and done" + "r"));
  assert.throws(() => chats.saveReply(user, "rep", "rep-main", reply, () => false), /deleted or its task/);
  assert.throws(() => chats.saveReply("stale", "rep", "rep-main", reply), /deleted or its task/);
  assert.throws(() => chats.saveReply(user, "rep", "stale-1-main", reply), /branch not found/);
  chats.discardReply(user, "rep", "r2"); chats.discardReply(user, "rep", "r1");
  assert.deepEqual((await read("rep", user)).branches[0].messages.map(item => item.id), ["r1"], "only replies are taken back");
});

test("a message id of somebody else's chat is refused and never shown", async () => {
  const victim = addUser("victim"), other = addUser("other");
  await chats.writeConversation(chat("vic", [message("v1", "SECRET", "assistant")]), victim);
  await assert.rejects(chats.writeConversation(chat("mine", [message("v1", "")]), other), /another chat/);
  assert.equal(await chats.readConversation("mine", other), null);
  await chats.writeConversation(chat("mine", [message("o1", "hi")]), other);
  assert.throws(() => chats.saveReply(other, "mine", "mine-main", message("v1", "x", "assistant")), /another chat/);
  await assert.rejects(chats.writeConversation({ ...chat("mine2", []), activeBranchId: "vic-main", branches: [{ id: "vic-main", name: "x", messages: [], createdAt: stamp, updatedAt: stamp }] }, other), /another chat/);
  // A link an older version made.
  db.prepare("INSERT INTO branch_messages(branch_id, message_id, position) VALUES ('mine-main', 'v1', 1)").run();
  assert.deepEqual((await read("mine", other)).branches[0].messages.map(item => item.content), ["hi"]);
  assert.equal((await read("vic", victim)).branches[0].messages[0].content, "SECRET");
});

test("a full account can shrink, switch and delete chats but not add to them", async () => {
  const user = addUser("full", 1024 * 1024);
  await chats.writeConversation(chat("fu", [message("f1", "x".repeat(900_000)), message("f2", "y".repeat(200_000), "assistant")]), user);
  const stored = await read("fu", user), client = () => ({ revision: chats.conversationRevision("fu", user) });
  await assert.rejects(chats.writeConversation({ ...stored, branches: [{ ...stored.branches[0], messages: [...stored.branches[0].messages, message("f3", "more")] }] }, user, undefined, client()), (error: unknown) => (error as { status?: number }).status === 507);
  await chats.writeConversation({ ...stored, title: "Same size" }, user, undefined, client());
  await chats.writeConversation({ ...stored, branches: [{ ...stored.branches[0], messages: [stored.branches[0].messages[0]] }] }, user, undefined, client());
  await chats.writeConversation(stored, user); // what the server itself writes, a running reply for instance, is never cut off
  await chats.deleteConversation("fu", user);
  assert.equal(chatBytes(user), 0);
});

test("deleted chats count toward the trash: the oldest go when it is too full", async () => {
  const user = addUser("trash", undefined, 1024 * 1024);
  for (const [index, id] of ["t1", "t2", "t3"].entries()) {
    await chats.writeConversation(chat(id, [message(`${id}-m`, "z".repeat(500_000))]), user); await chats.deleteConversation(id, user);
    db.prepare("UPDATE conversations SET deleted_at = ? WHERE id = ?").run(new Date(Date.now() - (10 - index) * 60_000).toISOString(), id);
  }
  const file = await saveTextFile("new", "text", "w".repeat(1000), user); db.prepare("UPDATE uploads SET deleted_at = ? WHERE id = ?").run(new Date().toISOString(), file.id);
  assert.equal(await chats.purgeTrash(user, 30), 1);
  assert.equal(deletedChatBytes(user), 1_000_000);
  assert.deepEqual(db.prepare("SELECT id FROM conversations WHERE user_id = ? ORDER BY id").pluck().all(user), ["t2", "t3"]);
  assert.equal(db.prepare("SELECT COUNT(*) FROM uploads WHERE id = ?").pluck().get(file.id), 1, "the newer file stays");
});

test("the agent's chat is not deleted with a file it uses", async () => {
  const user = addUser("agent"), file = await saveTextFile("notes", "text", "n", user);
  const attachments = [{ id: file.id, name: file.name, mimeType: file.mimeType, size: file.size, url: file.url }];
  await chats.writeConversation(chat("ag", [message("g1", "read this", "user", { attachments })]), user);
  await chats.writeConversation(chat("ord", [message("g2", "and here", "user", { attachments })]), user);
  db.prepare("INSERT INTO agent_conversations(conversation_id, user_id, kind) VALUES ('ag', ?, 'main')").run(user);
  assert.deepEqual((await chats.conversationsReferencingUpload(file.id, user)).map(item => [item.id, item.agent]).sort(), [["ag", true], ["ord", undefined]]);
  await assert.rejects(chats.deleteReferencedConversationsAndUpload(file.id, ["ag", "ord"], user), /에이전트/);
  await assert.rejects(chats.deleteConversation("ag", user), /에이전트/);
  assert.equal(db.prepare("SELECT COUNT(*) FROM conversations WHERE user_id = ? AND deleted_at IS NOT NULL").pluck().get(user), 0);
});

test("a temporary chat outlives another tab's list and ends when its own tab leaves it", async () => {
  const user = addUser("temporary"), fresh = new Date().toISOString();
  for (const id of ["tmp1", "tmp2"]) await chats.writeConversation(chat(id, [message(`${id}-m`, "x")], { temporary: true, updatedAt: fresh }), user);
  await chats.writeConversation(chat("tmp-old", [], { temporary: true }), user);
  assert.equal(await chats.discardTemporaryConversations(user), 1);
  assert.ok(await chats.readConversation("tmp1", user));
  await chats.deleteConversation("tmp1", user);
  assert.equal(db.prepare("SELECT COUNT(*) FROM conversations WHERE id = 'tmp1'").pluck().get(), 0);
  assert.equal(await chats.deleteAllConversations(user), 0);
  assert.equal(await chats.readConversation("tmp2", user), null);
});

test("search finds short Korean words, other cases and titles, once per branch", async () => {
  const user = addUser("search");
  await chats.writeConversation(chat("se1", [message("k1", "오늘 서울의 날씨는 맑습니다"), message("k2", "ÉCOLE Привет", "assistant")], { updatedAt: "2026-12-03T00:00:00.000Z" }), user);
  const base = chat("se2", [message("k3", "nothing here")], { title: "날씨 기록", updatedAt: "2026-12-02T00:00:00.000Z" });
  await chats.writeConversation({ ...base, branches: [...base.branches, { id: "se2-b", name: "B", messages: [message("k4", "More Weather talk")], createdAt: stamp, updatedAt: stamp }] }, user);
  const found = async (query: string) => (await chats.searchConversations(user, query)).map(item => item.branchId);
  assert.deepEqual(await found("날씨"), ["se1-main", "se2-main", "se2-b"]);
  assert.deepEqual(await found("weather"), ["se2-b"]);
  assert.deepEqual(await found("école"), ["se1-main"]); assert.deepEqual(await found("привет"), ["se1-main"]);
  assert.deepEqual(await found("100%"), []); assert.deepEqual(await found("  "), []);
  const [hit] = await chats.searchConversations(user, "weather"); assert.equal(hit.otherBranch, true); assert.match(hit.content, /Weather/);
  assert.deepEqual((await chats.listConversationsPage(user, { query: "날씨" })).items.map(item => item.id), ["se1", "se2"]);
  assert.equal((await chats.listConversationsPage(user, { query: "se2" })).total, 1);
  const { searchPastChats } = await import("./chat-reference" as string) as typeof import("./chat-reference");
  assert.deepEqual((await searchPastChats(user, "none", { query: "날씨 서울" })).chats.map(item => item.chat_id), ["se1", "se2"]);
  const stopped = AbortSignal.abort(); await assert.rejects(chats.searchConversations(user, "x", stopped));
});

test("migrations 53 and 54 bring the agent's deleted chat back and can meet a database of the version before", async () => {
  const user = addUser("migrated");
  await chats.writeConversation(chat("mig", []), user);
  db.prepare("INSERT INTO agent_profiles(user_id, conversation_id, created_at, updated_at) VALUES (?, 'mig', ?, ?)").run(user, stamp, stamp);
  db.prepare("UPDATE conversations SET deleted_at = ? WHERE id = 'mig'").run(stamp);
  db.exec("DELETE FROM schema_migrations WHERE version IN (53, 54)");
  runMigrations(db);
  assert.equal(db.prepare("SELECT deleted_at FROM conversations WHERE id = 'mig'").pluck().get(), null);
  const plan = (db.prepare("EXPLAIN QUERY PLAN DELETE FROM messages WHERE conversation_id = 'x'").all() as Array<{ detail: string }>).map(row => row.detail).join("\n");
  assert.doesNotMatch(plan, /SCAN branches/);
});
