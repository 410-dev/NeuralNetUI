import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const root = await mkdtemp(path.join(os.tmpdir(), "neural-drive-test-"));
process.env.NEURAL_CHAT_DATA_DIR = root;
const { db } = await import("./database.ts");
const tree = await import("./drive-tree.ts");
const { deleteDriveItems, driveListing, searchDrive } = await import("./drive.ts");
const { executeFolderStorageTool, folderStorageToolDefinition } = await import("./storage-folder-tool.ts");
const { moveUploadsToTrash, readUpload, restoreUpload, saveArtifactFile, saveHostFile, saveTextFile, storagePage } = await import("./uploads.ts");
const { beginStorageUpload, completeStorageUpload, writeStorageUploadChunk } = await import("./storage-chunk-upload.ts");
const { isReadOnlyCall } = await import("./agent/policy.ts");
const states = await import("./tools/state.ts");
const settings = { maxToolRounds: 8, maxMultipleChoiceQuestions: 3, maxAttachmentsPerMessage: 12, textDownloadLimitMb: 1, textCharacterLimit: 24_000, imageDownloadLimitMb: 10, imageUploadLimitMb: 20, pdfSizeLimitMb: 25, pdfPageLimit: 100, pdfTextCharacterLimit: 100_000, pdfVisionPageLimit: 6, pdfProcessingTimeoutSeconds: 30, temporaryFileTtlMinutes: 60, orphanUploadTtlHours: 24 };
const code = (value: string) => (error: unknown) => (error as { code?: string }).code === value;

function account() {
  const id = crypto.randomUUID(), stamp = new Date().toISOString();
  db.prepare("INSERT INTO users(id,username,display_name,password_hash,role,preferences,storage_quota_bytes,created_at,updated_at) VALUES(?,?,?,?,?,'{}',?,?,?)").run(id, `drive-${id}`, "Drive", "unused", "user", 4 * 1024 * 1024, stamp, stamp);
  return id;
}
function chat(userId: string) {
  const id = `chat-${crypto.randomUUID()}`, stamp = new Date().toISOString();
  db.transaction(() => {
    db.prepare("INSERT INTO conversations(id,title,model_id,active_branch_id,created_at,updated_at,user_id) VALUES(?,?,?,?,?,?,?)").run(id, "Chat", "m", `b-${id}`, stamp, stamp, userId);
    db.prepare("INSERT INTO branches(id,conversation_id,name,position,created_at,updated_at) VALUES(?,?,'Main',0,?,?)").run(`b-${id}`, id, stamp, stamp);
  })();
  return id;
}
const text = (userId: string, name: string, folderId?: string) => saveTextFile(name, "text", `body of ${name}`, userId, folderId ? { folderId } : undefined);
type Result = { result: Record<string, any>; content?: Array<{ type: string; text?: string }> };
const tool = (userId: string, scope: { id: string; access: "read" | "write" }, limits = { maxWrites: 20 }) => (args: Record<string, unknown>) => executeFolderStorageTool(args, userId, settings, scope, limits) as Promise<Result>;

test("folders: names, cycles, depth and ownership", async () => {
  const me = account(), other = account();
  const a = tree.createFolder(me, null, "Reports"), b = tree.createFolder(me, a.id, "2026"), c = tree.createFolder(me, b.id, "Q4");
  assert.throws(() => tree.createFolder(me, null, "reports"), code("name_taken"));
  for (const bad of ["", "..", "a/b", "a\\b", "x".repeat(121)]) assert.throws(() => tree.createFolder(me, null, bad), code("name_invalid"));
  tree.createFolder(other, null, "Reports");
  assert.throws(() => tree.createFolder(other, a.id, "In another's folder"), code("not_found"));
  assert.throws(() => tree.renameFolder(other, a.id, "Mine now"), code("not_found"));
  assert.throws(() => tree.moveItems(me, { folderIds: [a.id], target: a.id }), code("cycle"));
  assert.throws(() => tree.moveItems(me, { folderIds: [a.id], target: c.id }), code("cycle"));
  const file = await text(me, "one.txt", c.id);
  assert.throws(() => tree.moveItems(other, { fileIds: [file.id], target: null }), code("not_found"));
  // All or none: the second item fails, so the first stays where it was.
  assert.throws(() => tree.moveItems(me, { fileIds: [file.id, "missing"], target: null }), code("not_found"));
  assert.equal(tree.fileFolder(me, file.id), c.id);
  assert.equal(tree.moveItems(me, { folderIds: [c.id], fileIds: [file.id], target: null }).moved, 2);
  assert.equal(tree.fileFolder(me, file.id), null);
  const twin = tree.createFolder(me, a.id, "q4");
  assert.throws(() => tree.moveItems(me, { folderIds: [twin.id], target: null }), code("name_taken"));
  let parent: string | null = null;
  for (let level = 0; level < tree.MAX_FOLDER_DEPTH; level++) parent = tree.createFolder(other, parent, `level ${level}`).id;
  assert.throws(() => tree.createFolder(other, parent, "too deep"), code("too_deep"));
  const pair = tree.createFolder(other, null, "pair"); 
  assert.throws(() => tree.moveItems(other, { folderIds: [pair.id], target: parent }), code("too_deep"));
});

test("a listing shows one folder; a search looks below it", async () => {
  const me = account(), a = tree.createFolder(me, null, "자료"), b = tree.createFolder(me, a.id, "회의 자료");
  await text(me, "root notes.txt"); await text(me, "회의록.txt", a.id); await text(me, "회의 메모.txt", b.id);
  const top = driveListing(me, { folderId: null });
  assert.deepEqual([top.folders.map(item => [item.name, item.items]), top.files.map(item => item.name), top.total], [[["자료", 2]], ["root notes.txt"], 1]);
  const found = driveListing(me, { folderId: a.id, query: "회의" });
  assert.deepEqual(found.folders.map(item => item.name), ["회의 자료"]);
  assert.deepEqual(found.files.map(item => [item.name, item.location]).sort(), [["회의 메모.txt", ["자료", "회의 자료"]], ["회의록.txt", ["자료"]]].sort());
  assert.equal(searchDrive(me, { folderId: b.id, query: "root" }).total, 0);
  assert.equal((await storagePage(me)).total, 3, "the storage manager still lists every file");
});

test("deleting a folder trashes its files; they come back in the root", async () => {
  const me = account(), a = tree.createFolder(me, null, "Old"), b = tree.createFolder(me, a.id, "Inner");
  const one = await text(me, "one.txt", a.id), two = await text(me, "two.txt", b.id), kept = await text(me, "kept.txt");
  assert.deepEqual(await deleteDriveItems(me, { folderIds: [a.id] }), { files: 2, folders: 2 });
  assert.equal(tree.allFolders(me).length, 0);
  assert.equal((await storagePage(me, { state: "deleted" })).total, 2);
  await restoreUpload(two.id, me);
  assert.deepEqual(driveListing(me, { folderId: null }).files.map(item => item.id).sort(), [two.id, kept.id].sort());
  // A file deleted by itself returns to its folder while that exists.
  const c = tree.createFolder(me, null, "New"); tree.moveItems(me, { fileIds: [two.id], target: c.id });
  await moveUploadsToTrash([two.id], me); await restoreUpload(two.id, me);
  assert.equal(tree.fileFolder(me, two.id), c.id);
  assert.ok(one.id);
  // More files than one manual selection may hold.
  const many = tree.createFolder(me, null, "Many"); for (let index = 0; index < 120; index++) await text(me, `${index}.txt`, many.id);
  assert.equal((await deleteDriveItems(me, { folderIds: [many.id] })).files, 120);
});

test("a folder holding a file attached to a chat is not deleted", async () => {
  const me = account(), folder = tree.createFolder(me, null, "Used"), file = await text(me, "used.txt", folder.id), free = await text(me, "free.txt", folder.id);
  const id = chat(me), message = crypto.randomUUID();
  db.prepare("INSERT INTO messages(id,conversation_id,role,content,created_at) VALUES(?,?,'user','hi',?)").run(message, id, new Date().toISOString());
  db.prepare("INSERT INTO message_attachments(message_id,upload_id,position) VALUES(?,?,0)").run(message, file.id);
  await assert.rejects(deleteDriveItems(me, { folderIds: [folder.id] }), code("in_use"));
  assert.ok(tree.getFolder(me, folder.id)); await readUpload(free.id, me);
});

test("uploads arrive in their folder, or in the root when it is gone", async () => {
  const me = account(), folder = tree.createFolder(me, null, "Inbox");
  const send = async () => { const session = await beginStorageUpload({ name: "a.txt", size: 2, folderId: folder.id }, me); await writeStorageUploadChunk(session.id, 0, me, Buffer.from("hi")); return session.id; };
  const first = await completeStorageUpload(await send(), me); assert.equal(tree.fileFolder(me, first.id), folder.id);
  const pending = await send(); await deleteDriveItems(me, { folderIds: [folder.id] });
  assert.equal(tree.fileFolder(me, (await completeStorageUpload(pending, me)).id), null);
  await assert.rejects(beginStorageUpload({ name: "a.txt", size: 2, folderId: folder.id }, me), code("not_found"));
});

test("a session with a folder reaches nothing outside it", async () => {
  const me = account(), other = account();
  const parent = tree.createFolder(me, null, "Parent"), given = tree.createFolder(me, parent.id, "Given"), inner = tree.createFolder(me, given.id, "Inner"), sibling = tree.createFolder(me, parent.id, "Sibling");
  const above = await text(me, "above.txt", parent.id), beside = await text(me, "beside.txt", sibling.id), atRoot = await text(me, "root.txt"), deep = await text(me, "deep.txt", inner.id), mine = await text(me, "mine.txt", given.id);
  const foreign = await text(other, "foreign.txt");
  const call = tool(me, { id: given.id, access: "write" });
  const listed = await call({ action: "list" });
  assert.deepEqual([listed.result.files.map((item: any) => item.path), listed.result.folders.map((item: any) => item.path)], [["mine.txt"], ["Inner"]]);
  assert.deepEqual((await call({ action: "search", query: "txt" })).result.files.map((item: any) => item.path).sort(), ["Inner/deep.txt", "mine.txt"]);
  assert.match((await call({ action: "read", path: "Inner/deep.txt" })).content!.at(-1)!.text!, /body of deep/);
  assert.match((await call({ action: "read", file_id: deep.id })).content!.at(-1)!.text!, /body of deep/);
  for (const file of [above, beside, atRoot, foreign]) for (const action of ["read", "edit", "rename", "move", "delete"]) await assert.rejects(call({ action, file_id: file.id, content: "x", name: "x", destination: "" }), code("not_found"), `${action} ${file.name}`);
  for (const where of ["../above.txt", "Inner/../../above.txt"]) await assert.rejects(call({ action: "read", path: where }), code("outside"));
  for (const id of [parent.id, sibling.id]) for (const action of ["list", "rename", "move", "delete"]) await assert.rejects(call({ action, folder_id: id, name: "x", destination: "" }), code("not_found"));
  for (const action of ["rename", "move", "delete"]) await assert.rejects(call({ action, folder_id: given.id, name: "x", destination: "Inner" }), code("outside"));
  await assert.rejects(call({ action: "delete", path: "" }), code("outside"));
  assert.throws(() => tree.moveItems(me, { fileIds: [mine.id], target: sibling.id, within: given.id }), code("outside"));
  assert.throws(() => tree.moveItems(me, { fileIds: [beside.id], target: given.id, within: given.id }), code("outside"));
  // Nothing outside changed.
  for (const file of [above, beside, atRoot]) assert.equal((await readUpload(file.id, me)).metadata.name, file.name);
  // A file moved out is out of reach; one moved in is reachable; a moved folder stays the same folder.
  tree.moveItems(me, { fileIds: [mine.id], target: sibling.id }); await assert.rejects(call({ action: "read", file_id: mine.id }), code("not_found"));
  tree.moveItems(me, { fileIds: [beside.id], target: inner.id }); await call({ action: "read", file_id: beside.id });
  tree.moveItems(me, { folderIds: [given.id], target: null }); await call({ action: "read", file_id: deep.id }); await assert.rejects(call({ action: "read", file_id: above.id }), code("not_found"));
  await assert.rejects(tool(other, { id: given.id, access: "write" })({ action: "list" }), code("scope_missing"));
});

test("a deleted or unreadable folder gives no access instead of full access", async () => {
  const me = account(), folder = tree.createFolder(me, null, "Gone"), file = await text(me, "root.txt");
  const call = tool(me, { id: folder.id, access: "write" });
  await deleteDriveItems(me, { folderIds: [folder.id] });
  for (const args of [{ action: "list" }, { action: "search", query: "root" }, { action: "read", file_id: file.id }, { action: "write", path: "new.txt", content: "x" }]) await assert.rejects(call(args), code("scope_missing"));
  assert.throws(() => tree.saveTarget(me, { id: folder.id, access: "write" }), code("scope_missing"));
  for (const broken of ["", 5, {}, [], { id: "../x" }, { id: 7, access: "write" }]) assert.equal(states.normalizeStorageFolder(broken)?.id, "invalid");
  assert.equal(states.normalizeStorageFolder(undefined), undefined); assert.equal(states.normalizeStorageFolder(null), undefined);
});

test("writing inside the folder: create, edit, rename, move, folders, trash and the limits", async () => {
  const me = account(), folder = tree.createFolder(me, null, "Work"), call = tool(me, { id: folder.id, access: "write" });
  await call({ action: "create_folder", path: "drafts" });
  const made = await call({ action: "write", path: "drafts/plan", kind: "markdown", content: "# One" });
  assert.equal(made.result.file.path, "drafts/plan.md");
  await assert.rejects(call({ action: "write", path: "drafts/PLAN.md", content: "x" }), /already exists/);
  await assert.rejects(call({ action: "write", path: "nowhere/plan.md", content: "x" }), code("not_found"));
  await call({ action: "edit", path: "drafts/plan.md", content: "# Two" });
  assert.match((await call({ action: "read", path: "drafts/plan.md" })).content!.at(-1)!.text!, /# Two/);
  await call({ action: "rename", path: "drafts/plan.md", name: "final.md" });
  assert.equal((await call({ action: "move", path: "drafts/final.md", destination: "" })).result.file.path, "final.md");
  assert.equal((await call({ action: "delete", path: "final.md" })).result.filesInTrash, 1);
  assert.equal((await storagePage(me, { state: "deleted" })).total, 1);
  await call({ action: "delete", path: "drafts" }); assert.deepEqual(tree.childFolders(me, folder.id), []);
  const limited = (limits: { maxWrites: number; writesUsed?: number; changesUsed?: number }) => tool(me, { id: folder.id, access: "write" }, limits);
  await assert.rejects(limited({ maxWrites: 2, writesUsed: 2 })({ action: "write", path: "a.txt", content: "" }), /2-file storage write limit/);
  await limited({ maxWrites: 2, writesUsed: 2, changesUsed: 19 })({ action: "create_folder", path: "still allowed" });
  await assert.rejects(limited({ maxWrites: 2, changesUsed: 20 })({ action: "create_folder", path: "b" }), /limit of 20 changes/);
});

test("a read-only folder allows list, search and read only", async () => {
  const me = account(), folder = tree.createFolder(me, null, "Look"), file = await text(me, "a.txt", folder.id), scope = { id: folder.id, access: "read" as const }, call = tool(me, scope);
  await call({ action: "list" }); await call({ action: "read", path: "a.txt" });
  for (const action of ["write", "save_url", "edit", "rename", "move", "create_folder", "delete"]) await assert.rejects(call({ action, path: "a.txt", file_id: file.id, content: "x", name: "x", url: "http://example.com/x", destination: "" }), code("read_only"), action);
  const definition = folderStorageToolDefinition(scope, "Look", 5) as any;
  assert.deepEqual(definition.function.parameters.properties.action.enum, ["list", "search", "read"]);
  for (const action of ["list", "search", "read"]) assert.equal(isReadOnlyCall("storage", "storage_access", { action }), true);
  for (const action of ["write", "save_url", "edit", "rename", "move", "create_folder", "delete"]) assert.equal(isReadOnlyCall("storage", "storage_access", { action }), false);
});

test("files other tools save stay in the folder", async () => {
  const me = account(), folder = tree.createFolder(me, null, "Out"), other = tree.createFolder(me, null, "Other"), conversation = chat(me);
  const target = tree.saveTarget(me, { id: folder.id, access: "write" }), source = path.join(root, "download.bin"); await writeFile(source, "data");
  assert.equal(tree.fileFolder(me, (await saveHostFile(source, me, "d.bin", target)).metadata.id), folder.id);
  await assert.rejects(saveHostFile(source, me, "d.bin", { folderId: other.id, within: folder.id }), code("outside"));
  const before = await saveArtifactFile("Page", "html", "<p>1</p>", me, conversation);
  const inside = await saveArtifactFile("Page", "html", "<p>2</p>", me, conversation, target);
  assert.notEqual(inside.attachment.id, before.attachment.id, "the copy outside the folder is not rewritten"); assert.equal(tree.fileFolder(me, inside.attachment.id), folder.id);
  assert.equal((await saveArtifactFile("Page", "html", "<p>3</p>", me, conversation, target)).attachment.id, inside.attachment.id);
  assert.equal(tree.saveTarget(me, undefined), undefined);
});

test("the folder belongs to one chat", () => {
  const me = account(), other = account(), a = chat(me), b = chat(me), folder = { id: "f1", access: "read" as const };
  tree.setChatFolder(me, a, folder);
  assert.deepEqual(tree.chatFolder(a), folder); assert.equal(tree.chatFolder(b), undefined);
  assert.throws(() => tree.setChatFolder(other, a, undefined), code("not_found"));
  // Saving a chat deletes its row and inserts it again; the folder has to survive that, or the chat gets everything.
  db.transaction(() => { const row = db.prepare("SELECT * FROM conversations WHERE id = ?").get(a) as Record<string, unknown>, branch = db.prepare("SELECT * FROM branches WHERE conversation_id = ?").get(a) as Record<string, unknown>; db.prepare("DELETE FROM conversations WHERE id = ?").run(a);
    for (const [table, value] of [["conversations", row], ["branches", branch]] as const) db.prepare(`INSERT INTO ${table}(${Object.keys(value).join(",")}) VALUES (${Object.keys(value).map(key => `@${key}`).join(",")})`).run(value); })();
  assert.deepEqual(tree.chatFolder(a), folder);
  tree.setChatFolder(me, a, undefined); assert.equal(tree.chatFolder(a), undefined);
  const base = states.setStorageFolder(states.normalizeToolState({ version: 2, providers: { storage: { enabled: true, options: { write: true } } } }), folder);
  assert.deepEqual(states.normalizeToolState(JSON.parse(JSON.stringify(base))).providers.storage.folder, folder);
  assert.deepEqual(states.mergeToolState(base, { version: 2, providers: { storage: { enabled: false } } }).providers.storage.folder, folder);
  assert.equal(states.mergeToolState(base, { version: 2, providers: { storage: { enabled: true, folder: null } } }).providers.storage.folder, undefined);
  assert.equal(states.persistableToolState(base).providers.storage.folder, undefined);
  assert.equal(states.clearFunctionSelections(base).providers.storage.folder, undefined);
});

test("backup images carry folders, and merge into folders of the same name", async () => {
  const me = account(), a = tree.createFolder(me, null, "Keep"), b = tree.createFolder(me, a.id, "Sub"), file = await text(me, "in sub.txt", b.id), conversation = chat(me);
  tree.setChatFolder(me, conversation, { id: b.id, access: "write" });
  const image = JSON.parse(JSON.stringify(tree.driveBackupRows(me)));
  await deleteDriveItems(me, { folderIds: [a.id] }); await restoreUpload(file.id, me);
  const again = tree.createFolder(me, null, "keep");
  tree.restoreDriveRows(me, image, "merge", new Set([file.id]), new Set([conversation]));
  assert.deepEqual(tree.folderPath(me, tree.fileFolder(me, file.id)).map(item => item.name), ["keep", "Sub"]); assert.equal(tree.folderPath(me, b.id)[0].id, again.id);
  assert.deepEqual(tree.chatFolder(conversation), { id: b.id, access: "write" });
  tree.createFolder(me, null, "Extra"); tree.restoreDriveRows(me, image, "replace", new Set([file.id]), new Set([conversation]));
  assert.deepEqual(tree.allFolders(me).map(item => item.name).sort(), ["Keep", "Sub"]);
  // A damaged image cannot make a cycle.
  const loop = [{ id: "x1", parent_id: "x2", name: "X1" }, { id: "x2", parent_id: "x1", name: "X2" }];
  tree.restoreDriveRows(me, { drive_folders: loop, drive_files: [], conversation_folders: [] }, "merge", new Set(), new Set());
  assert.ok(tree.folderPath(me, "x1").length <= 2);
  assert.throws(() => tree.restoreDriveRows(account(), image, "merge", new Set(), new Set()), code("not_found"));
});

test("the migration runs by its own number, before or after number 50, and keeps the files", async () => {
  for (const has50 of [true, false]) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "neural-drive-migration-")), file = path.join(dir, "neural-chat.sqlite3");
    const me = account(), kept = await text(me, "kept.txt");
    db.pragma("wal_checkpoint(TRUNCATE)"); await copyFile(path.join(root, "neural-chat.sqlite3"), file);
    const old = new Database(file);
    old.exec("DROP TABLE conversation_folders; DROP TABLE drive_files; DROP TABLE drive_folders; DELETE FROM schema_migrations WHERE version IN (50, 51);");
    if (has50) old.exec("INSERT INTO schema_migrations(version, applied_at) VALUES (50, 'x')");
    old.close();
    execFileSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", `await import(${JSON.stringify(path.resolve("lib/database.ts"))})`], { env: { ...process.env, NEURAL_CHAT_DATA_DIR: dir }, stdio: "pipe" });
    const now = new Database(file, { readonly: true });
    assert.deepEqual(now.prepare("SELECT version FROM schema_migrations WHERE version = 51").all(), [{ version: 51 }]);
    assert.equal((now.prepare("SELECT COUNT(*) AS n FROM drive_folders").get() as { n: number }).n, 0);
    assert.ok(now.prepare("SELECT 1 FROM uploads WHERE id = ?").get(kept.id)); assert.deepEqual(now.pragma("foreign_key_check"), []); now.close();
  }
});
