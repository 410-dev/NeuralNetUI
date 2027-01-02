import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { deletionDetail, DriveRequestError, loadListing, splitInUse, uploadFiles } from "./client-drive.ts";

const realFetch = globalThis.fetch;
(globalThis as { window?: unknown }).window ??= { setTimeout: (work: () => void) => setTimeout(work, 0) };
afterEach(() => { globalThis.fetch = realFetch; });
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const serve = (handle: (url: string, method: string) => Response) => { globalThis.fetch = (async (url: unknown, init?: RequestInit) => handle(String(url), init?.method || "GET")) as typeof fetch; };

test("a refresh brings back as many files as were shown, not only the first page", async () => {
  const all = Array.from({ length: 450 }, (_, at) => ({ id: String(at) }));
  serve(url => { const offset = Number(new URL(url, "http://x").searchParams.get("offset")); return answer({ folders: [], path: [], files: all.slice(offset, offset + 200), total: all.length }); });
  const url = (offset: number) => `/api/drive?offset=${offset}`;
  assert.equal((await loadListing(false, url, 0)).files.length, 200);
  const again = await loadListing(false, url, 400);
  assert.equal(again.files.length, 400); assert.equal(new Set(again.files.map(file => file.id)).size, 400);
});

test("a folder that is gone is told apart from a request that failed", async () => {
  serve(() => answer({ error: "x", code: "not_found" }, 404));
  await assert.rejects(loadListing(false, () => "/api/drive", 0), error => error instanceof DriveRequestError && error.code === "not_found");
  serve(() => answer({ error: "busy" }, 503));
  await assert.rejects(loadListing(false, () => "/api/drive", 0), error => !(error instanceof DriveRequestError));
});

test("the progress reaches the end when one of the files fails", async () => {
  let refused = false;
  serve((url, method) => url === "/api/storage/uploads" ? answer({ id: "s", totalChunks: 1, chunkSize: 100 }) : method === "PUT" && !refused ? (refused = true, answer({ error: "no" }, 400)) : answer(refused && method === "PUT" ? { error: "no" } : {}, refused && method === "PUT" ? 400 : 200));
  const percents: number[] = [];
  const done = await uploadFiles(false, [new File(["aaaa"], "a.txt"), new File([""], "b.txt")], null, progress => percents.push(progress.percent));
  assert.ok(done.failed >= 1); assert.match(done.notice, /a\.txt: no/); assert.equal(percents.at(-1), 100);
});

test("files in use are left out of a batch, and the trash is named only to those who can open it", () => {
  const files = [{ id: "a", referenceCount: 0 }, { id: "b", referenceCount: 2 }];
  assert.deepEqual(splitInUse(files), { free: [files[0]], inUse: [files[1]] });
  assert.match(deletionDetail(false, true), /trash/); assert.doesNotMatch(deletionDetail(false, false, true), /trash/);
});
