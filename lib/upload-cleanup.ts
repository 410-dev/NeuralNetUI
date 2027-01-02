import { promises as fs } from "node:fs";
import path from "node:path";
import { db } from "./database.ts";
import { ensureLegacyUploadsMigrated, uploadsDir } from "./uploads.ts";

/**
 * Finds what a stop of the server left in the uploads folder. A row is deleted before its files and a file is put in
 * place before its row, so files without a row may remain, as may half-written temporary ones.
 */
const DAY_MS = 86400_000;
/** Names this app gives: "<id>.original", "<id>.thumbnail", "<id>.pdf.json", "<id>.model-v3-1024.jpg". */
const OWN = /^([a-zA-Z0-9_-]+)\.(?:original|thumbnail|pdf\.json|model[a-z0-9-]*\.jpg)$/;
const UNFINISHED = /^(?:\.artifact-[0-9a-f-]{36}|[a-zA-Z0-9_-]+\.[a-zA-Z0-9.-]+?\.[0-9a-f-]{36})\.(tmp|restore|bak|backup)$/;

// A file counts as lost only when it was without a row a day ago as well: a database put back by mistake can still be exchanged.
const firstSeen = new Map<string, number>();

export async function cleanupLostUploads(now = Date.now()) {
  await ensureLegacyUploadsMigrated();
  const files = await fs.readdir(uploadsDir).catch(() => [] as string[]);
  const old = async (file: string) => { const info = await fs.lstat(path.join(uploadsDir, file)).catch(() => undefined); return Boolean(info?.isFile() && now - info.mtimeMs > DAY_MS && now - info.ctimeMs > DAY_MS); };
  const remove = async (file: string) => { await fs.unlink(path.join(uploadsDir, file)).catch(() => undefined); return 1; };
  const present = new Set(files);
  let removed = 0;
  for (const file of files) {
    const end = UNFINISHED.exec(file)?.[1];
    if (!end || !await old(file)) continue;
    // Older versions set the old content aside before an edit; a stop right then left it as the only copy.
    const original = file.slice(0, -(end.length + 38));
    if ((end === "bak" || end === "backup") && OWN.test(original) && !present.has(original)) { await fs.rename(path.join(uploadsDir, file), path.join(uploadsDir, original)).catch(() => undefined); present.add(original); continue; }
    removed += await remove(file);
  }
  // "<id>.json" is the description from before the database; a file that still has one and no row was never taken over.
  const own = files.flatMap(file => { const id = OWN.exec(file)?.[1]; return id && !present.has(`${id}.json`) ? [{ file, id }] : []; });
  const known = new Set((db.prepare("SELECT id FROM uploads WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify([...new Set(own.map(item => item.id))])) as Array<{ id: string }>).map(row => row.id));
  const lost = own.filter(item => !known.has(item.id)), names = new Set(lost.map(item => item.file));
  for (const file of firstSeen.keys()) if (!names.has(file)) firstSeen.delete(file);
  // Mostly strangers: this is not the database that belongs to this folder.
  if (lost.length > 20 && lost.length > own.length / 2) { console.warn(`${lost.length} of ${own.length} uploaded files are not in the database; none were removed.`); return removed; }
  for (const { file } of lost) {
    const since = firstSeen.get(file);
    if (since === undefined) { firstSeen.set(file, now); continue; }
    if (now - since < DAY_MS || !await old(file)) continue;
    removed += await remove(file); firstSeen.delete(file);
  }
  return removed;
}
