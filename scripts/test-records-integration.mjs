// What administrators see of other accounts: only auditors, only after giving a reason the person is told, and then
// lists, previews, archives and putting back what was deleted.
import assert from "node:assert/strict";
import { done, startApp } from "./lib/app.mjs";

const app = await startApp();
const member = await app.addUser("member"), auditor = await app.addUser("auditor", { role: "admin" });
const route = `/api/users/${member.id}/audit`, see = query => app.json(`${route}?${query}`, "GET", undefined, auditor.options);

// ---- who may
assert.equal(await app.status(`${route}?view=files`, "GET", undefined, auditor.options), 403);
assert.equal(await app.status(`/api/users/${auditor.id}`, "PATCH", { auditEnabled: true }, auditor.options), 403, "nobody makes themselves an auditor");
await app.json(`/api/users/${auditor.id}`, "PATCH", { auditEnabled: true });
assert.equal(await app.status(route, "GET", undefined, member.options), 403);
assert.equal(await app.status(`${route}?view=files`, "GET", undefined, auditor.options), 423, "locked until there is a reason");
assert.equal(await app.status(route, "POST", { action: "unlock", reason: " " }, auditor.options), 400);
await app.json(route, "POST", { action: "unlock", reason: "Integration test" }, auditor.options);
const { notices } = await app.json("/api/audit-notices", "GET", undefined, member.options);
assert.deepEqual(notices.map(notice => notice.reason), ["Integration test"], "the person is told");
await app.json("/api/audit-notices", "POST", { ids: [notices[0].id] }, member.options);
assert.deepEqual((await app.json("/api/audit-notices", "GET", undefined, member.options)).notices, []);

// ---- files
const { attachment: file } = await app.json("/api/storage/files", "POST", { name: "report.txt", kind: "text", content: "numbers" }, member.options);
assert.deepEqual((await see("view=files&q=report")).files.map(item => item.id), [file.id]);
await app.json("/api/storage", "DELETE", { ids: [file.id] }, member.options);
const deleted = await see("view=files&state=deleted");
assert.equal(deleted.total, 1); assert.ok(deleted.files[0].deletedAt); assert.equal(deleted.trashUsedBytes, 7);
await app.json(route, "PATCH", { resource: "file", id: file.id, action: "restore" }, auditor.options);
assert.equal(await app.status(`/api/uploads/${file.id}`, "GET", undefined, member.options), 200);
const archive = await app.request(`${route}?download=media`, "GET", undefined, auditor.options);
assert.equal(archive.headers.get("content-type"), "application/zip");
assert.equal(Buffer.from(await archive.arrayBuffer()).readUInt32LE(0), 0x04034b50);

// ---- chats, with the branches that are not open
for (let index = 1; index <= 21; index++) {
  const chat = await app.conversation(`chat-${index}`, "none", `message ${index}`, { options: member.options }), [main] = chat.branches;
  const fork = { ...main, id: `fork-${index}`, name: "Fork", parentBranchId: main.id, messages: [{ ...main.messages[0], id: `fork-message-${index}`, content: `fork ${index}.` }] };
  const { revision } = await app.json(`/api/conversations/${chat.id}`, "GET", undefined, member.options);
  await app.json(`/api/conversations/${chat.id}`, "PUT", { ...chat, branches: [main, fork], revision }, member.options);
}
const second = await see("view=conversations&page=2");
assert.deepEqual([second.total, second.page, second.pageSize, second.items.length, second.items[0].branchCount], [21, 2, 10, 10, 2]);
assert.equal((await see("view=conversations&page=3")).items.length, 1);
assert.deepEqual((await see(`view=conversations&q=${encodeURIComponent("fork 7.")}`)).items.map(item => item.id), ["chat-7"]);
assert.equal((await see("view=conversation&conversationId=chat-7")).conversation.branches[1].messages[0].content, "fork 7.");
assert.equal(await app.status("/api/conversations/chat-7", "DELETE", undefined, member.options), 204);
assert.deepEqual((await see("view=conversations&state=deleted")).items.map(item => item.id), ["chat-7"]);
assert.ok((await see("view=conversation&conversationId=chat-7")).conversation.deletedAt);
await app.json(route, "PATCH", { resource: "conversation", id: "chat-7", action: "restore" }, auditor.options);
assert.equal(await app.status("/api/conversations/chat-7", "GET", undefined, member.options), 200);

// ---- the looking is recorded itself
const { entries } = await app.json("/api/system/audit-log?pageSize=100");
for (const action of ["user.audit.unlock", "user.audit.conversation.inspect", "user.audit.media.export"]) assert.ok(entries.some(entry => entry.action === action && entry.actor.username === "auditor" && entry.target.username === "member"), action);
done("the right, the reason and the notice, files, chats with their branches, restoring, archives, and the log of it");
