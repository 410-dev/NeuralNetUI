import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = mkdtempSync(path.join(os.tmpdir(), "neural-files-test-"));
process.env.NEURAL_CHAT_DATA_DIR = path.join(root, "data"); process.env.TMPDIR = path.join(root, "tmp");
mkdirSync(process.env.TMPDIR);
const { db, dataDir } = await import("./database.ts");
const uploads = await import("./uploads.ts");
const { cleanupWorkFolders, pdfModelContent, sniffRasterMimeType } = await import("./document-processing.ts");
const { cleanupLostUploads } = await import("./upload-cleanup.ts");
const { fileHeaders } = await import("./served-files.ts");
const { assertRoom } = await import("./storage-usage.ts");
const { beginStorageUpload, completeStorageUpload, writeStorageUploadChunk } = await import("./storage-chunk-upload.ts");
const { addDisk, planMove, cancelMove } = await import("./disks.ts");
const uploadsDir = uploads.uploadsDir, stamp = new Date().toISOString(), DAY = 86400_000;
test.after(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

function addUser(id: string, quota = 32 * 1024 * 1024) { db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, storage_quota_bytes, created_at, updated_at) VALUES (?, ?, ?, 'x', 'user', ?, ?, ?)").run(id, id, id, quota, stamp, stamp); return id; }
const settings = { maxToolRounds: 8, maxMultipleChoiceQuestions: 3, maxAttachmentsPerMessage: 12, textDownloadLimitMb: 1, textCharacterLimit: 24_000, imageDownloadLimitMb: 10, imageUploadLimitMb: 20, pdfSizeLimitMb: 25, pdfPageLimit: 100, pdfTextCharacterLimit: 100_000, pdfVisionPageLimit: 6, pdfProcessingTimeoutSeconds: 30, temporaryFileTtlMinutes: 60, orphanUploadTtlHours: 24 };
const picture = (format: "png" | "jpeg" | "webp" | "gif" | "avif") => sharp({ create: { width: 60, height: 40, channels: 3, background: "#c03020" } })[format]().toBuffer();

test("pictures of every accepted format get a preview; a disguised SVG is only data", async () => {
  const user = addUser("pictures");
  for (const format of ["png", "jpeg", "webp", "gif", "avif"] as const) {
    const file = path.join(root, `p.${format}`), bytes = await picture(format); writeFileSync(file, bytes);
    assert.equal(sniffRasterMimeType(bytes.subarray(0, 32)), `image/${format}`);
    const { metadata } = await uploads.saveHostFile(file, user); assert.deepEqual([metadata.mimeType, metadata.width, metadata.height], [`image/${format}`, 60, 40]);
    const uploaded = await uploads.saveUpload(new File([new Uint8Array(bytes)], `u.${format}`, { type: `image/${format}` }), new File([new Uint8Array(bytes)], "t", { type: `image/${format}` }), user, settings);
    const [part] = await uploads.readUploadModelContent(uploaded.id, user, settings, { visionImageMode: "max-resolution", visionMaxEdgePixels: 512 });
    assert.equal(part.type === "image_file" && (await sharp(part.file_path).metadata()).format, "jpeg");
  }
  const secret = (await uploads.saveTextFile("secret", "text", "SECRET", user)).id;
  const svg = Buffer.from(`<!--ftypavif--><svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="90" height="90"><image href="${secret}.original" width="90" height="90"/></svg>`);
  const fake = path.join(root, "fake.avif"); writeFileSync(fake, svg);
  assert.equal(sniffRasterMimeType(svg.subarray(0, 32)), undefined);
  const { metadata } = await uploads.saveHostFile(fake, user);
  assert.equal(metadata.mimeType, "application/octet-stream"); assert.equal(existsSync(path.join(uploadsDir, `${metadata.id}.thumbnail`)), false);
  // Not even when the first bytes are right: the reader itself is switched off.
  await assert.rejects(sharp(svg).metadata());
  await assert.rejects(uploads.saveUpload(new File([new Uint8Array(svg)], "a.avif", { type: "image/avif" }), new File([new Uint8Array(svg)], "t", { type: "image/avif" }), user, settings), /signature/);
});

test("only known types are shown in place, and a page never runs", () => {
  const of = (mimeType: string, options = {}) => { const headers = fileHeaders({ name: "보고서", mimeType }, options); return [headers["Content-Disposition"].split(";")[0], headers["Content-Type"], headers["Content-Security-Policy"].includes("sandbox")]; };
  assert.deepEqual(of("image/png"), ["inline", "image/png", true]);
  assert.deepEqual(of("image/svg+xml"), ["attachment", "image/svg+xml", true]);
  assert.deepEqual(of("text/html"), ["inline", "text/plain; charset=utf-8", true]);
  assert.deepEqual(of("application/pdf"), ["inline", "application/pdf", false], "a sandbox would stop the browser's PDF viewer");
  assert.deepEqual(of("application/pdf", { download: true }), ["attachment", "application/pdf", true]);
  assert.deepEqual(of("application/octet-stream"), ["attachment", "application/octet-stream", true]);
  assert.deepEqual(of("image/svg+xml", { thumbnail: true }), ["inline", "image/jpeg", true]);
});

test("a stored reading of a PDF cannot name files of the server", async () => {
  const user = addUser("pdf"), secret = path.join(root, "secret.txt"), file = path.join(root, "a.pdf"); writeFileSync(secret, "TOP SECRET"); writeFileSync(file, "%PDF-1.4");
  const { metadata } = await uploads.saveHostFile(file, user);
  const reading = { pageLimit: 100, characterLimit: 100_000, pageCount: 1, processedPages: 1, text: "t", truncated: false, encrypted: false, renderedPages: [{ page: 1, path: secret, mimeType: "image/jpeg" as const }] };
  writeFileSync(path.join(uploadsDir, `${metadata.id}.pdf.json`), JSON.stringify(reading));
  const parts = await uploads.readUploadModelContent(metadata.id, user, settings);
  assert.deepEqual(parts.map(part => part.type), ["text"]);
  assert.equal((await pdfModelContent(file, "a", settings, reading)).content.length, 1);
});

test("the PDF helper keeps to its memory, draws huge pages small and writes damaged characters", () => {
  const modules = path.join(root, "modules"), script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "process-pdf.py"); mkdirSync(modules);
  const run = (text: string, size: string) => {
    writeFileSync(path.join(modules, "pypdf.py"), `class Page:\n  def extract_text(self): return ${text}\nclass PdfReader:\n  is_encrypted = False\n  pages = [Page()]\n  def __init__(self, *a, **k): pass\n`);
    writeFileSync(path.join(modules, "pypdfium2.py"), `import json\nclass Image:\n  def convert(self, m): return self\n  def save(self, target, **k): open(target, "w").write("x")\n  def close(self): pass\nclass Bitmap(Image):\n  def to_pil(self): return Image()\nclass Page:\n  def get_size(self): return ${size}\n  def render(self, scale): assert max(self.get_size()) * scale <= 1601, scale; return Bitmap()\n  def close(self): pass\nclass PdfDocument:\n  def __init__(self, p): pass\n  def __getitem__(self, i): return Page()\n  def close(self): pass\n`);
    const out = execFileSync("python3", [script, script, "--max-pages", "5", "--max-chars", "1000", "--render-dir", path.join(root, "drawn"), "--max-render-pages", "2"], { env: { ...process.env, PYTHONPATH: modules, PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "ascii" }, stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(out.toString("utf8")) as { text: string; renderedPages: unknown[] };
  };
  assert.match(run("'한국어 \\ud83d 😀'", "(1, 1)").text, /한국어 . 😀/);
  assert.equal(run("''", "(300000, 300000)").renderedPages.length, 1);
  if (process.platform === "linux") assert.throws(() => run("'x' * (2 * 1024 ** 3)", "(1, 1)"), /Unable to read PDF/);
});

test("one rule for the quota: files, uploads on their way and what is being replaced", async () => {
  const user = addUser("quota", 1024 * 1024), file = await uploads.saveTextFile("a", "text", "x".repeat(600_000), user);
  const session = await beginStorageUpload({ name: "b.bin", size: 300_000 }, user);
  assert.throws(() => assertRoom(user, 200_000), /quota exceeded/i);
  assert.doesNotThrow(() => assertRoom(user, 400_000, { exceptSession: session.id }));
  await assert.rejects(uploads.replaceStoredTextFile(file.id, user, "x".repeat(800_000)), /quota exceeded/i);
  assert.equal(readFileSync(path.join(uploadsDir, `${file.id}.original`), "utf8").length, 600_000);
  db.prepare("UPDATE users SET storage_quota_bytes = 1048576 WHERE id = ?").run(user); db.prepare("UPDATE uploads SET size = 2000000 WHERE id = ?").run(file.id);
  await uploads.replaceStoredTextFile(file.id, user, "smaller"); // over the limit, but shrinking
  await uploads.deleteUpload(file.id, user); await uploads.restoreUpload(file.id, user);
  assert.deepEqual(readdirSync(uploadsDir).filter(name => name.startsWith(file.id)), [`${file.id}.original`]);
});

test("uploads on another disk still take files that were staged in the data folder", { skip: !existsSync("/dev/shm") || statSync("/dev/shm").dev === statSync(root).dev }, async () => {
  const user = addUser("disk"), other = mkdtempSync("/dev/shm/neural-files-test-");
  // The folder as the move tool leaves it: a link to the other disk.
  const aside = `${uploadsDir}.aside`; (await import("node:fs")).renameSync(uploadsDir, aside); symlinkSync(other, uploadsDir, "dir");
  try {
    const session = await beginStorageUpload({ name: "x.bin", size: 5 }, user); await writeStorageUploadChunk(session.id, 0, user, Buffer.from("12345"));
    const stored = await completeStorageUpload(session.id, user);
    assert.equal(readFileSync(path.join(other, `${stored.id}.original`), "utf8"), "12345"); assert.equal(readdirSync(other).length, 1);
  } finally { rmSync(uploadsDir); (await import("node:fs")).renameSync(aside, uploadsDir); rmSync(other, { recursive: true }); }
});

test("deleting many files reads the folder once and leaves others alone", async () => {
  mkdirSync(uploadsDir, { recursive: true });
  for (const name of ["del1.original", "del1.model-v3-512.jpg", "del1.pdf.json", "del2.original", "del10.original", "del1-x.original"]) writeFileSync(path.join(uploadsDir, name), "x");
  await uploads.deleteUploadFiles(["del1"], { derivedOnly: true }); assert.ok(existsSync(path.join(uploadsDir, "del1.original")) && !existsSync(path.join(uploadsDir, "del1.pdf.json")));
  await uploads.deleteUploadFiles(["del1", "del2", "gone"]);
  assert.deepEqual(readdirSync(uploadsDir).filter(name => name.startsWith("del")).sort(), ["del1-x.original", "del10.original"]);
  for (const name of ["del1-x.original", "del10.original"]) rmSync(path.join(uploadsDir, name));
});

test("old leftovers go, but never a stored file, a fresh one or somebody else's folder", async () => {
  const user = addUser("clean"), kept = await uploads.saveTextFile("k", "text", "k", user), id = crypto.randomUUID(), now = Date.now();
  const edited = await uploads.saveTextFile("e", "text", "only copy", user), at = (name: string) => path.join(uploadsDir, name);
  (await import("node:fs")).renameSync(at(`${edited.id}.original`), at(`${edited.id}.original.${id}.bak`));
  for (const name of ["lost.original", "lost.thumbnail", `lost.original.${id}.tmp`, `.artifact-${id}.tmp`, "legacy.original", "legacy.json", "readme.txt"]) writeFileSync(at(name), "x");
  const later = now + 2 * DAY;
  await cleanupLostUploads(now); assert.ok(existsSync(at(`lost.original.${id}.tmp`)), "half a minute old: it may be in use");
  await cleanupLostUploads(later); assert.ok(!existsSync(at(`lost.original.${id}.tmp`)) && !existsSync(at(`.artifact-${id}.tmp`)));
  assert.equal(readFileSync(at(`${edited.id}.original`), "utf8"), "only copy");
  assert.ok(!existsSync(at("lost.original")), "without a row on both days");
  for (const name of [`${kept.id}.original`, "legacy.original", "legacy.json", "readme.txt"]) assert.ok(existsSync(at(name)), name);

  const temp = os.tmpdir(), old = new Date(now - DAY);
  for (const name of ["neural-backup-AbC123", "neural-restore-AbC123", "neural-chat-export-AbC123", "neural-backup-tools", "neural-other-AbC123"]) { mkdirSync(path.join(temp, name)); utimesSync(path.join(temp, name), old, old); }
  mkdirSync(path.join(temp, "neural-backup-zzz999"));
  await cleanupWorkFolders(now);
  assert.deepEqual(readdirSync(temp).filter(name => name.startsWith("neural-")).sort(), ["neural-backup-tools", "neural-backup-zzz999", "neural-other-AbC123"]);
});

test("a copy to another disk that a restart cut off goes on; another installation's folder is not touched", async () => {
  const disk = path.join(root, "disk"), target = path.join(disk, "uploads"); mkdirSync(target, { recursive: true }); addDisk(disk);
  writeFileSync(path.join(target, "theirs.original"), "x");
  await assert.rejects(planMove("uploads", disk), /이미 있습니다/);
  writeFileSync(path.join(target, ".neuralnetui-copying"), path.resolve(dataDir));
  await planMove("uploads", disk);
  while (globalThis.neuralUploadsCopy && !globalThis.neuralUploadsCopy.error) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(globalThis.neuralUploadsCopy, undefined);
  for (const name of readdirSync(uploadsDir)) assert.ok(existsSync(path.join(target, name)), name);
  cancelMove("uploads"); assert.ok(!existsSync(target));
});
