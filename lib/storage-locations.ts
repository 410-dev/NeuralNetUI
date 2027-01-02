import Database from "better-sqlite3";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Where the database and the uploaded files live. Both start in the data folder; a server administrator can move
 * either to another disk. The move itself happens while the server starts, before anything has opened the data
 * (applyStorageMoves): copy, check, switch, and keep the old copy until someone deletes it.
 *
 * The choice is kept in the data folder (storage-locations.json), which therefore always stays where it is. The
 * uploads folder becomes a link to its new place, so nothing else has to know about it.
 */
export type StoragePart = "database" | "uploads";
export type StorageLocations = { disks?: string[]; database?: string; uploads?: string; pending?: Partial<Record<StoragePart, string>>; leftovers?: string[]; lastMove?: { part: StoragePart; to: string; at: string; error?: string } };

const DATABASE_NAME = "neural-chat.sqlite3", MARKER = ".neuralnetui-storage";
const fileOf = (dataDir: string) => path.join(dataDir, "storage-locations.json");

export function readLocations(dataDir: string): StorageLocations {
  try { return JSON.parse(readFileSync(fileOf(dataDir), "utf8")) as StorageLocations; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    // Guessing here could start the server on the wrong database.
    throw new Error(`${fileOf(dataDir)} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
}
export function writeLocations(dataDir: string, value: StorageLocations) {
  const target = fileOf(dataDir), temporary = `${target}.new`;
  writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temporary, target);
}

/** In a folder the uploads are being copied to, until the move is done; names the installation that copies. */
const COPYING = ".neuralnetui-copying";
export function beginCopy(target: string, dataDir: string) { mkdirSync(target, { recursive: true }); writeFileSync(path.join(target, COPYING), path.resolve(dataDir)); }
export function isOwnCopy(target: string, dataDir: string) { try { return readFileSync(path.join(target, COPYING), "utf8") === path.resolve(dataDir); } catch { return false; } }

const stampNow = () => new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
export const databaseIn = (folder: string) => path.join(folder, DATABASE_NAME);
export const uploadsIn = (folder: string) => path.join(folder, "uploads");

/** Copies what is missing or changed; called once while the server runs and again, for the rest, while it starts. */
export function copyTree(source: string, target: string, onFile?: (bytes: number) => void) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) { copyTree(from, to, onFile); continue; }
    if (!entry.isFile()) continue;
    const info = statSync(from), known = existsSync(to) ? statSync(to) : undefined;
    if (!known || known.size !== info.size || Math.abs(known.mtimeMs - info.mtimeMs) > 1500) { copyFileSync(from, to); utimesSync(to, info.atime, info.mtime); }
    onFile?.(info.size);
  }
}

function moveDatabase(dataDir: string, current: string, folder: string, locations: StorageLocations) {
  const target = databaseIn(folder), partial = `${target}.partial`;
  if (path.resolve(target) === path.resolve(current)) return;
  if (existsSync(target)) throw new Error(`${target} already exists.`);
  mkdirSync(folder, { recursive: true });
  rmSync(partial, { force: true });
  if (existsSync(current)) {
    const source = new Database(current);
    try { source.pragma("busy_timeout = 5000"); source.pragma("wal_checkpoint(TRUNCATE)"); source.prepare("VACUUM INTO ?").run(partial); }
    finally { source.close(); }
    const copy = new Database(partial, { readonly: true });
    try { if (copy.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("The copied database did not pass its check."); }
    finally { copy.close(); }
    renameSync(partial, target);
  }
  // From here on the new place counts. Written before the old file is set aside, so a crash in between loses nothing.
  if (path.resolve(folder) === path.resolve(dataDir)) delete locations.database; else locations.database = target;
  writeLocations(dataDir, locations);
  if (existsSync(current)) {
    const kept = `${current}.moved-${stampNow()}`;
    renameSync(current, kept);
    for (const suffix of ["-wal", "-shm"]) rmSync(`${current}${suffix}`, { force: true });
    locations.leftovers = [...(locations.leftovers || []), kept];
  }
}

const isLink = (target: string) => { try { return lstatSync(target).isSymbolicLink(); } catch { return false; } };

function moveUploads(dataDir: string, folder: string, locations: StorageLocations) {
  const link = path.join(dataDir, "uploads"), home = path.resolve(folder) === path.resolve(dataDir);
  const current = existsSync(link) ? realpathSync(link) : link, target = uploadsIn(folder);
  if (!home && path.resolve(target) === path.resolve(current)) return;
  if (home && !isLink(link)) return;
  const destination = home ? `${link}.incoming` : target;
  if (existsSync(current)) copyTree(current, destination); else mkdirSync(destination, { recursive: true });
  writeFileSync(path.join(destination, MARKER), "NeuralNetUI uploads\n");
  let leftover: string | undefined;
  if (isLink(link)) { unlinkSync(link); leftover = current; }
  else if (existsSync(link)) { leftover = `${link}.moved-${stampNow()}`; renameSync(link, leftover); }
  if (home) { renameSync(destination, link); delete locations.uploads; }
  else { symlinkSync(target, link, "dir"); locations.uploads = target; }
  rmSync(path.join(link, COPYING), { force: true });
  if (leftover) locations.leftovers = [...(locations.leftovers || []), leftover];
}

/**
 * Runs before the database is opened: carries out what the administrator asked for and returns the database's path.
 * A move that fails is noted and the server starts with the data where it was. A disk that is missing stops the
 * server: starting anyway would create a new, empty database in its place.
 */
export function applyStorageMoves(dataDir: string, fixedDatabase?: string): string {
  const standard = databaseIn(dataDir);
  const locations = existsSync(fileOf(dataDir)) ? readLocations(dataDir) : {};
  const pending = locations.pending || {};
  if (pending.database || pending.uploads) {
    delete locations.pending;
    writeLocations(dataDir, locations);
    for (const part of ["uploads", "database"] as const) {
      const folder = pending[part];
      if (!folder || part === "database" && fixedDatabase) continue;
      console.log(`Moving ${part} to ${folder}…`);
      let error: string | undefined;
      try { if (part === "database") moveDatabase(dataDir, locations.database || standard, folder, locations); else moveUploads(dataDir, folder, locations); }
      catch (problem) { error = problem instanceof Error ? problem.message : String(problem); console.error(`Moving ${part} failed; it stays where it was.`, problem); }
      locations.lastMove = { part, to: folder, at: new Date().toISOString(), ...(error ? { error } : {}) };
      writeLocations(dataDir, locations);
    }
  }
  if (locations.uploads && !existsSync(path.join(locations.uploads, MARKER))) throw new Error(`The disk with the uploaded files is not there (${locations.uploads}). Attach it and start NeuralNetUI again.`);
  if (fixedDatabase) return fixedDatabase;
  if (locations.database && !existsSync(locations.database)) throw new Error(`The disk with the database is not there (${locations.database}). Attach it and start NeuralNetUI again.`);
  return locations.database || standard;
}
