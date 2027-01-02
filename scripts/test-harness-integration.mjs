// What the harness does around a chat: a long one is summarised once and the summary reused, or its oldest turns are
// left out; titles are written by the base model, before or after the answer; the person's own title always wins.
import assert from "node:assert/strict";
import { connection, done, model, modelServer, startApp } from "./lib/app.mjs";

const SUMMARY = "Earlier facts retained in summary.", TITLE = "Generated title";
const server = await modelServer({
  models: ["base", "large"],
  answer: body => body.messages[0].content === "TITLE" ? TITLE : JSON.stringify(body.messages).includes("Summarize the conversation") ? SUMMARY : "Answer",
});
const app = await startApp({ language: "ko" });
const reasoning = { reasoningSupported: true, reasoningEfforts: ["off", "on"] };
await app.connect([connection("test", server.url, [model("base", "test", { ...reasoning, contextWindowTokens: 4000 }), model("large", "test", { ...reasoning, contextWindowTokens: 12000 })])], value => {
  value.models.push({ ...value.models[0], id: "alias", name: "Alias", isAlias: true });
  Object.assign(value.harnessSettings, { contextMode: "compacting", compactThreshold: 50, compactKeepTurns: 0, compactModelId: "large", titlePrompt: "TITLE" });
});
const user = content => ({ role: "user", content }), sent = () => JSON.stringify(server.calls.at(-1).messages);

// ---- compacting: the chosen model summarises, the chat itself keeps every word
const old = "original searchable elephant ".repeat(400);
const chat = await app.conversation("compact", "alias", [user(old), { role: "assistant", content: "prior answer" }, user("continue")]);
chat.branches.push({ ...chat.branches[0], id: "other", name: "Other", messages: [{ ...chat.branches[0].messages[0], id: "branch-only", content: "branch-exclusive zebra" }] });
const loadedRevision = async id => (await app.json(`/api/conversations/${id}`)).revision;
await app.json("/api/conversations/compact", "PUT", { ...chat, revision: await loadedRevision("compact") });
assert.equal((await (await app.reply(chat)).end).status, "completed");
assert.equal(server.calls[0].model, "large"); assert.equal(server.calls[0].reasoning_effort, "none");
assert.ok(sent().includes("Earlier facts retained")); assert.ok(!sent().includes("elephant"));
let saved = await app.json("/api/conversations/compact");
const main = value => value.branches.find(branch => branch.id === "compact-main").messages;
assert.equal(main(saved)[0].content, old); assert.equal(main(saved).at(-1).contextTokens, 15, "the count the server reported");

// ---- search finds the whole text, also in a branch that is not open
assert.equal((await app.json("/api/conversations?q=elephant")).results[0].id, "compact");
const [hit] = (await app.json("/api/conversations?q=zebra")).results;
assert.equal(hit.otherBranch, true); assert.equal(hit.branchId, "other");

// ---- a page that does not know the new title yet does not undo it
await app.json("/api/conversations/compact", "PATCH", { title: "Manual title" });
await app.json("/api/conversations/compact", "PUT", { ...saved, title: "Stale title" });
saved = await app.json("/api/conversations/compact");
assert.equal(saved.title, "Manual title");

// ---- the next turn uses the stored summary
server.calls.length = 0;
main(saved).push({ id: "next", role: "user", content: "another prompt", createdAt: new Date().toISOString() });
await app.json("/api/conversations/compact", "PUT", saved);
assert.equal((await (await app.reply(saved)).end).status, "completed");
assert.equal(server.calls.length, 1, "the summary is not written again"); assert.ok(sent().includes("Earlier facts retained"));

// ---- titles
for (const timing of ["before", "after"]) {
  await app.config(value => { Object.assign(value.harnessSettings, { titleEnabled: true, titleTiming: timing }); });
  server.calls.length = 0;
  await app.ask(`title-${timing}`, "alias", "hello");
  assert.equal((await app.json(`/api/conversations/title-${timing}`)).title, TITLE);
  const title = server.calls[timing === "before" ? 0 : 1];
  assert.equal(server.calls.length, 2); assert.equal(title.messages[0].content, "TITLE"); assert.equal(title.model, "base");
}

// ---- rolling: the oldest turns are left out, without a summary
await app.config(value => { Object.assign(value.harnessSettings, { contextMode: "rolling", titleEnabled: false }); });
server.calls.length = 0;
await app.ask("rolling", "alias", [user("rolling oldest ".repeat(1000)), { role: "assistant", content: "answer" }, user("new")]);
assert.equal(server.calls.length, 1); assert.equal(server.calls[0].messages.at(-1).content, "new"); assert.ok(!sent().includes("rolling oldest"));

const invalid = await app.config(); invalid.harnessSettings.compactThreshold = 100;
assert.equal(await app.status("/api/config", "PUT", invalid), 400);
done("compaction and its reuse, full history and search, titles, rolling context, validation");
