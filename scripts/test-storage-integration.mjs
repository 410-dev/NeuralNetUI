// An account's own files: uploads in parts, pages and search, the chats that use a file, deleting, the trash and the
// two limits (files in use, trash).
import assert from "node:assert/strict";
import { done, stamp, startApp } from "./lib/app.mjs";

const app = await startApp(), MB = 1024 * 1024;
await app.json("/api/users/defaults", "PATCH", { defaultStorageQuotaBytes: 2 * MB, defaultTrashQuotaBytes: 4 * MB });
await app.plan({ storageQuotaBytes: 2 * MB, trashQuotaBytes: 4 * MB });
const member = await app.addUser("member"), { options } = member;
const json = (route, method, body) => app.json(route, method, body, options), status = (route, method, body) => app.status(route, method, body, options);
const list = (query = "") => json(`/api/storage?page=1&pageSize=5&sort=name_asc${query}`), names = page => page.files.map(file => file.name);

// ---- uploading
const big = await app.upload("big.bin", Buffer.alloc(1.5 * MB, 7), { options });
const back = Buffer.from(await (await app.request(`/api/uploads/${big.id}?download=1`, "GET", undefined, options)).arrayBuffer());
assert.ok(back.equals(Buffer.alloc(1.5 * MB, 7)));
assert.equal((await list()).usedBytes, 1.5 * MB);
assert.equal(await app.status(`/api/uploads/${big.id}`), 404, "not even the first administrator opens somebody's file by its address");
const refused = await app.request("/api/storage/uploads", "POST", { name: "too-big.bin", size: MB }, options);
assert.ok(refused.status >= 400 && refused.status < 500, `over the limit: ${refused.status}`);

// ---- pages and search
const text = async name => (await json("/api/storage/files", "POST", { name, kind: "text", content: `content of ${name}` })).attachment;
for (let index = 1; index <= 7; index++) await text(`file-${index}.txt`);
let page = await list();
assert.deepEqual([page.total, page.pageCount, ...names(page)], [8, 2, "big.bin", "file-1.txt", "file-2.txt", "file-3.txt", "file-4.txt"]);
assert.deepEqual(names(await list("&q=file-6")), ["file-6.txt"]);

// ---- a file that a chat uses stays; unused ones go to the trash, and the answer is the page that is left
const used = await text("used.txt");
await app.conversation("using", "none", [{ role: "user", content: "see this", attachments: [used] }], { options });
assert.equal((await list("&q=used")).files[0].referenceCount, 1);
assert.deepEqual((await json(`/api/storage/${used.id}/references`)).conversations.map(chat => chat.id), ["using"]);
assert.equal(await status("/api/storage", "DELETE", { ids: [used.id] }), 400);
page = await json("/api/storage", "DELETE", { ids: page.files.slice(1, 3).map(file => file.id), page: 1, pageSize: 5, sort: "name_asc" });
assert.deepEqual(names(page), ["big.bin", "file-3.txt", "file-4.txt", "file-5.txt", "file-6.txt"]);
assert.equal(await status(`/api/uploads/${used.id}`), 200);
await json("/api/storage", "DELETE", { ids: [used.id], deleteReferencedConversations: true, conversationIds: ["using"] });
assert.equal(await status(`/api/uploads/${used.id}`), 404); assert.equal(await status("/api/conversations/using"), 404);

// ---- the trash: put back while it is kept, and no larger than allowed
assert.equal(await status("/api/trash?kind=files"), 403, "people see their trash only when the workspace allows it");
await app.config(value => { value.policies = { ...value.policies, showTrash: true }; });
const trash = async kind => (await json(`/api/trash?kind=${kind}`)).items;
assert.deepEqual((await trash("files")).map(file => file.name).sort(), ["file-1.txt", "file-2.txt", "used.txt"]);
await json("/api/trash", "POST", { kind: "chats", id: "using" }); await json("/api/trash", "POST", { kind: "files", id: used.id });
assert.equal(await status("/api/conversations/using"), 200); assert.equal(await status(`/api/uploads/${used.id}`), 200);
assert.equal(await app.status(`/api/users/${member.id}`, "PATCH", { storageQuotaBytes: MB }), 409, "a limit below what is used is refused");
await app.json(`/api/users/${member.id}`, "PATCH", { trashQuotaBytes: MB });
await json("/api/storage", "DELETE", { ids: [big.id] });
assert.ok(!(await trash("files")).some(file => file.id === big.id), "a file larger than the trash is gone for good");
await json("/api/conversations/using", "DELETE");
app.sql(db => db.prepare("UPDATE conversations SET deleted_at = ? WHERE id = 'using'").run(stamp(61 * 86400_000)));
assert.deepEqual(await trash("chats"), [], "the trash is emptied after its time");

// ---- chats nobody opened for a while, as the chat manager lists them
await app.conversation("old-chat", "none", "searchable", { options, updatedAt: stamp(72 * 3600_000) });
await app.conversation("new-chat", "none", "searchable", { options });
assert.deepEqual((await json("/api/conversations?manage=1&page=1&pageSize=20&inactiveHours=48&q=searchable")).items.map(chat => chat.id), ["old-chat"]);
done("uploads in parts, both limits, pages and search, files in use, deletion with chats, trash and its end, old chats");
