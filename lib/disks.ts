import { existsSync, promises as fs, readFileSync, statfsSync, statSync, accessSync, constants, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import { dataDir, db, fixedDatabasePath } from "./database.ts";
import { beginCopy, databaseIn, isOwnCopy, readLocations, uploadsIn, writeLocations, type StoragePart } from "./storage-locations.ts";
import { chatsCount } from "./storage-usage.ts";

/** The disks under NeuralNetUI: how full they are, with what, and how much of them has been promised to accounts. */
export class StorageError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.name = "StorageError"; this.status = status; }
}
export type DiskSegments = { chats: number; files: number; trash: number; app: number; other: number; free: number };
export type DiskInfo = { id: string; path: string; name: string; total: number; free: number; used: number; holds: Array<"database" | "uploads" | "app">; segments: DiskSegments; added: boolean; error?: string };
export type Reservation = { promised: number; used: number; outstanding: number; free: number; over: boolean; accounts: number };
export type StorageOverview = {
  disks: DiskInfo[]; reservation: Reservation;
  locations: { database: string; uploads: string; databaseFixed: boolean; pending: Partial<Record<StoragePart, string>>; leftovers: Array<{ path: string; bytes: number }>; lastMove?: { part: StoragePart; to: string; at: string; error?: string } };
  candidates: string[]; copy?: { to: string; done: number; total: number; error?: string }; dataDir: string;
};

const deviceOf = (target: string) => String(statSync(target).dev);
const uploadsPath = () => { const link = path.join(dataDir, "uploads"); return existsSync(link) ? realpathSync(link) : link; };
const databasePath = () => path.resolve(db.name);

async function folderBytes(folder: string): Promise<number> {
  let sum = 0;
  let entries; try { entries = await fs.readdir(folder, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const target = path.join(folder, entry.name);
    if (entry.isDirectory()) sum += await folderBytes(target);
    else if (entry.isFile()) sum += (await fs.stat(target).catch(() => undefined))?.size || 0;
  }
  return sum;
}
let measured: { at: number; data: number; uploads: number; database: number } | undefined;
/** Walking the folders is the slow part; half a minute old is new enough for a bar. */
async function measure() {
  if (measured && Date.now() - measured.at < 30_000) return measured;
  const file = databasePath(), size = (target: string) => { try { return statSync(target).size; } catch { return 0; } };
  const uploads = uploadsPath(), inside = (target: string) => !path.relative(dataDir, target).startsWith("..") && !path.isAbsolute(path.relative(dataDir, target));
  const uploadsBytes = await folderBytes(uploads), database = size(file) + size(`${file}-wal`) + size(`${file}-shm`);
  const whole = await folderBytes(dataDir); // does not follow the link of moved uploads
  measured = { at: Date.now(), uploads: uploadsBytes, database, data: Math.max(0, whole - (inside(uploads) ? uploadsBytes : 0) - (inside(file) ? database : 0)) };
  return measured;
}

/** Folders where another disk is attached, as far as Linux tells: real file systems that are writable. */
function mountedFolders() {
  let table: string; try { table = readFileSync("/proc/self/mountinfo", "utf8"); } catch { return []; }
  const found: string[] = [];
  for (const line of table.split("\n")) {
    const [left, right] = line.split(" - "); if (!right) continue;
    const point = left.split(" ")[4]?.replace(/\\040/g, " ") || "", type = right.split(" ")[0];
    if (!/^(ext[234]|xfs|btrfs|zfs|f2fs|ntfs3?|fuseblk|exfat|vfat|nfs4?|cifs|smb3|9p|virtiofs|bcachefs)$/.test(type) || point === "/" || /^\/(proc|sys|dev|run|boot|etc|var\/lib\/docker)(\/|$)/.test(point)) continue;
    try { if (!statSync(/* turbopackIgnore: true */ point).isDirectory()) continue; accessSync(/* turbopackIgnore: true */ point, constants.W_OK); } catch { continue; }
    if (path.resolve(/* turbopackIgnore: true */ point) !== dataDir && !dataDir.startsWith(`${point}/`)) found.push(point);
  }
  return [...new Set(found)];
}

const sum = (sql: string) => (db.prepare(sql).get() as { bytes: number | null }).bytes || 0;

export function reservation(free: number): Reservation {
  const counted = chatsCount();
  const chats = (deleted: "IS NULL" | "IS NOT NULL") => counted ? `COALESCE((SELECT SUM(s.bytes) FROM conversations c JOIN conversation_sizes s ON s.conversation_id = c.id WHERE c.user_id = u.id AND c.deleted_at ${deleted}), 0)` : "0";
  const row = db.prepare(`SELECT COUNT(*) AS accounts, SUM(quota + trash) AS promised, SUM(used + trashed) AS used, SUM(MAX(0, quota - used) + MAX(0, trash - trashed)) AS outstanding FROM (
    SELECT u.storage_quota_bytes AS quota, u.trash_quota_bytes AS trash,
      COALESCE((SELECT SUM(size) FROM uploads WHERE user_id = u.id AND deleted_at IS NULL), 0) + ${chats("IS NULL")} AS used,
      COALESCE((SELECT SUM(size) FROM uploads WHERE user_id = u.id AND deleted_at IS NOT NULL), 0) + ${chats("IS NOT NULL")} AS trashed FROM users u)`).get() as { accounts: number; promised: number | null; used: number | null; outstanding: number | null };
  return { accounts: row.accounts, promised: row.promised || 0, used: row.used || 0, outstanding: row.outstanding || 0, free, over: (row.outstanding || 0) > free };
}

declare global { var neuralUploadsCopy: { to: string; done: number; total: number; error?: string } | undefined; }

export async function storageOverview(): Promise<StorageOverview> {
  const locations = readLocations(dataDir), sizes = await measure(), uploads = uploadsPath(), database = databasePath();
  const disks = new Map<string, DiskInfo>();
  const add = (target: string, hold?: DiskInfo["holds"][number], added = false) => {
    try {
      const id = deviceOf(target), info = statfsSync(target), known = disks.get(id);
      if (known) { if (hold) known.holds.push(hold); known.added ||= added; return known; }
      const total = info.blocks * info.bsize, free = info.bavail * info.bsize;
      // Space only root may use counts as used: accounts can never have it.
      const disk: DiskInfo = { id, path: target, name: path.basename(target) || target, total, free, used: total - free, holds: hold ? [hold] : [], segments: { chats: 0, files: 0, trash: 0, app: 0, other: 0, free }, added };
      disks.set(id, disk); return disk;
    } catch (error) {
      const disk: DiskInfo = { id: `missing:${target}`, path: target, name: path.basename(target), total: 0, free: 0, used: 0, holds: hold ? [hold] : [], segments: { chats: 0, files: 0, trash: 0, app: 0, other: 0, free: 0 }, added, error: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : String((error as Error).message) };
      disks.set(disk.id, disk); return disk;
    }
  };
  const home = add(dataDir, "app"), databaseDisk = add(path.dirname(database), "database"), uploadsDisk = add(existsSync(uploads) ? uploads : dataDir, "uploads");
  for (const folder of locations.disks || []) add(folder, undefined, true);
  const chats = sum("SELECT SUM(s.bytes) AS bytes FROM conversation_sizes s JOIN conversations c ON c.id = s.conversation_id WHERE c.deleted_at IS NULL"), trashedChats = sum("SELECT SUM(s.bytes) AS bytes FROM conversation_sizes s JOIN conversations c ON c.id = s.conversation_id WHERE c.deleted_at IS NOT NULL");
  const files = sum("SELECT SUM(size) AS bytes FROM uploads WHERE deleted_at IS NULL"), trashedFiles = sum("SELECT SUM(size) AS bytes FROM uploads WHERE deleted_at IS NOT NULL");
  databaseDisk.segments.chats += chats; databaseDisk.segments.trash += trashedChats; databaseDisk.segments.app += Math.max(0, sizes.database - chats - trashedChats);
  uploadsDisk.segments.files += files; uploadsDisk.segments.trash += trashedFiles; uploadsDisk.segments.app += Math.max(0, sizes.uploads - files - trashedFiles);
  home.segments.app += sizes.data;
  for (const disk of disks.values()) disk.segments.other = Math.max(0, disk.used - disk.segments.chats - disk.segments.files - disk.segments.trash - disk.segments.app);
  const leftovers = [];
  for (const item of locations.leftovers || []) if (existsSync(item)) leftovers.push({ path: item, bytes: statSync(item).isDirectory() ? await folderBytes(item) : statSync(item).size });
  const known = new Set((locations.disks || []).map(item => path.resolve(item)));
  return { disks: [...disks.values()], reservation: reservation(uploadsDisk.free), dataDir,
    locations: { database, uploads, databaseFixed: Boolean(fixedDatabasePath), pending: locations.pending || {}, leftovers, ...(locations.lastMove ? { lastMove: locations.lastMove } : {}) },
    candidates: mountedFolders().filter(item => !known.has(path.resolve(item))), ...(globalThis.neuralUploadsCopy ? { copy: globalThis.neuralUploadsCopy } : {}) };
}

function checkedFolder(value: unknown) {
  const folder = String(value || "").trim();
  if (!folder || !path.isAbsolute(folder)) throw new StorageError("디스크가 연결된 폴더의 전체 경로를 입력해 주세요. 예: /app/disks/data1");
  const target = path.resolve(folder);
  try { if (!statSync(target).isDirectory()) throw new Error(); } catch { throw new StorageError(`서버에서 ${target} 폴더를 찾을 수 없습니다. 디스크가 연결되어 있는지 확인해 주세요.`); }
  try { accessSync(target, constants.R_OK | constants.W_OK); } catch { throw new StorageError(`${target} 폴더에 쓸 수 없습니다. 폴더의 권한을 확인해 주세요.`); }
  return target;
}

export function addDisk(value: unknown) {
  const folder = checkedFolder(value), locations = readLocations(dataDir);
  if (folder === dataDir || (locations.disks || []).includes(folder)) throw new StorageError("이미 추가된 디스크입니다.", 409);
  writeLocations(dataDir, { ...locations, disks: [...(locations.disks || []), folder] });
  return { folder, sameDisk: deviceOf(folder) === deviceOf(dataDir) };
}
export function removeDisk(value: unknown) {
  const folder = path.resolve(String(value || "")), locations = readLocations(dataDir);
  const uses = [databasePath(), uploadsPath(), ...Object.values(locations.pending || {})].some(item => item === folder || item?.startsWith(`${folder}${path.sep}`));
  if (uses) throw new StorageError("데이터가 들어 있는 디스크는 뺄 수 없습니다. 먼저 데이터를 다른 디스크로 옮겨 주세요.", 409);
  writeLocations(dataDir, { ...locations, disks: (locations.disks || []).filter(item => item !== folder) });
}

/**
 * Asks for a move, which the next start carries out. Uploaded files are copied ahead while the server runs, so that
 * the restart only has to copy what changed since.
 */
export async function planMove(part: unknown, value: unknown) {
  if (part !== "database" && part !== "uploads") throw new StorageError("옮길 항목이 올바르지 않습니다.");
  if (part === "database" && fixedDatabasePath) throw new StorageError("데이터베이스 위치가 서버 환경 변수(NEURAL_CHAT_DB_PATH)로 정해져 있어 여기서 바꿀 수 없습니다.", 409);
  if (globalThis.neuralUploadsCopy && !globalThis.neuralUploadsCopy.error) throw new StorageError("파일을 복사하는 중입니다. 끝난 뒤 다시 시도해 주세요.", 409);
  const folder = checkedFolder(value), locations = readLocations(dataDir), home = folder === dataDir;
  if (!home && !(locations.disks || []).includes(folder)) throw new StorageError("먼저 디스크를 추가해 주세요.");
  const target = part === "database" ? databaseIn(folder) : uploadsIn(folder), current = part === "database" ? databasePath() : uploadsPath();
  if (path.resolve(target) === path.resolve(current)) throw new StorageError("이미 그 디스크에 있습니다.", 409);
  // A copy this installation began and a restart cut off goes on where it stopped; the files already there are skipped.
  if (!home && existsSync(target) && !(part === "uploads" && isOwnCopy(target, dataDir))) throw new StorageError(`${target} 이(가) 이미 있습니다. 다른 설치의 데이터일 수 있어 덮어쓰지 않습니다.`, 409);
  measured = undefined;
  const sizes = await measure(), needed = part === "database" ? sizes.database : sizes.uploads, free = statfsSync(folder);
  if (deviceOf(folder) !== deviceOf(path.dirname(current)) && free.bavail * free.bsize < needed * 1.1 + 50 * 1024 ** 2) throw new StorageError("그 디스크에 남은 공간이 부족합니다.", 409);
  const commit = () => { const latest = readLocations(dataDir); writeLocations(dataDir, { ...latest, pending: { ...latest.pending, [part]: folder } }); };
  if (part === "database" || home) { commit(); return; }
  const copy: { to: string; done: number; total: number; error?: string } = { to: folder, done: 0, total: sizes.uploads };
  globalThis.neuralUploadsCopy = copy;
  void (async () => {
    try { await beginCopy(target, dataDir); await copyTreeLive(current, target, bytes => { copy.done += bytes; }); commit(); globalThis.neuralUploadsCopy = undefined; }
    catch (error) { copy.error = error instanceof Error ? error.message : String(error); await fs.rm(target, { recursive: true, force: true }).catch(() => undefined); }
  })();
}
/** The same copy without holding up the server. */
async function copyTreeLive(source: string, target: string, onFile: (bytes: number) => void): Promise<void> {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) { await copyTreeLive(from, to, onFile); continue; }
    if (!entry.isFile() || /\.(tmp|bak)$/.test(entry.name)) continue;
    const info = await fs.stat(from).catch(() => undefined); if (!info) continue;
    const known = await fs.stat(to).catch(() => undefined);
    if (known?.size === info.size && Math.abs(known.mtimeMs - info.mtimeMs) <= 1500) { onFile(info.size); continue; }
    await fs.copyFile(from, to); await fs.utimes(to, info.atime, info.mtime); onFile(info.size);
  }
}
export function cancelMove(part: unknown) {
  const locations = readLocations(dataDir), pending = { ...locations.pending };
  if (part === "database" || part === "uploads") {
    const folder = pending[part]; delete pending[part];
    // Only the copy made ahead for this move; nothing uses it yet.
    if (part === "uploads" && folder && folder !== dataDir) rmSync(uploadsIn(folder), { recursive: true, force: true });
  }
  if (globalThis.neuralUploadsCopy?.error) globalThis.neuralUploadsCopy = undefined;
  writeLocations(dataDir, { ...locations, pending });
}
/** Deletes an old copy a finished move left behind. Only paths we noted ourselves. */
export async function deleteLeftover(value: unknown) {
  const locations = readLocations(dataDir), item = (locations.leftovers || []).find(entry => entry === value);
  if (!item || path.resolve(item) === databasePath() || path.resolve(item) === uploadsPath()) throw new StorageError("이전 사본을 찾을 수 없습니다.", 404);
  await fs.rm(item, { recursive: true, force: true });
  writeLocations(dataDir, { ...locations, leftovers: (locations.leftovers || []).filter(entry => entry !== item) });
  measured = undefined;
}
