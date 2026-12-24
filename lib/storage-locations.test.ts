import assert from "node:assert/strict";
import test from "node:test";
import Database from "better-sqlite3";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyStorageMoves, databaseIn, readLocations, writeLocations } from "./storage-locations.ts";

const setup = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "neural-places-")), data = path.join(root, "data"), disk = path.join(root, "disk");
  mkdirSync(path.join(data, "uploads"), { recursive: true }); mkdirSync(disk);
  const db = new Database(databaseIn(data)); db.pragma("journal_mode = WAL"); db.exec("CREATE TABLE t(v); INSERT INTO t VALUES (42)"); db.close();
  writeFileSync(path.join(data, "uploads", "a.original"), "hello");
  return { root, data, disk };
};
const value = (file: string) => { const db = new Database(file, { readonly: true }); try { return (db.prepare("SELECT v FROM t").get() as { v: number }).v; } finally { db.close(); } };

test("nothing to do keeps everything in the data folder", () => {
  const { data } = setup();
  assert.equal(applyStorageMoves(data), databaseIn(data));
  assert.equal(applyStorageMoves(data, "/fixed.sqlite3"), "/fixed.sqlite3");
});

test("database and files move to another disk and back, keeping the old copies", () => {
  const { data, disk } = setup();
  writeLocations(data, { disks: [disk], pending: { database: disk, uploads: disk } });
  const moved = applyStorageMoves(data);
  assert.equal(moved, databaseIn(disk)); assert.equal(value(moved), 42);
  assert.ok(lstatSync(path.join(data, "uploads")).isSymbolicLink());
  assert.equal(readFileSync(path.join(data, "uploads", "a.original"), "utf8"), "hello");
  const state = readLocations(data);
  assert.equal(state.pending, undefined); assert.equal(state.leftovers?.length, 2); assert.ok(state.leftovers!.every(existsSync)); assert.equal(state.lastMove?.error, undefined);
  assert.equal(applyStorageMoves(data), moved, "later starts use the new place");
  writeFileSync(path.join(data, "uploads", "b.original"), "later");
  writeLocations(data, { ...readLocations(data), pending: { database: data, uploads: data } });
  assert.equal(applyStorageMoves(data), databaseIn(data)); assert.equal(value(databaseIn(data)), 42);
  assert.ok(!lstatSync(path.join(data, "uploads")).isSymbolicLink());
  assert.equal(readFileSync(path.join(data, "uploads", "b.original"), "utf8"), "later");
});

test("a missing disk stops the start instead of creating an empty database", () => {
  const { data, disk } = setup();
  writeLocations(data, { pending: { database: disk, uploads: disk } }); applyStorageMoves(data);
  renameSync(disk, `${disk}.off`); mkdirSync(disk);
  assert.throws(() => applyStorageMoves(data), /uploaded files is not there/);
  assert.ok(!existsSync(databaseIn(disk)));
  rmSync(disk, { recursive: true }); renameSync(`${disk}.off`, disk);
  rmSync(databaseIn(disk));
  assert.throws(() => applyStorageMoves(data), /database is not there/);
});

test("a move that cannot work leaves the data where it was", () => {
  const { data, disk } = setup();
  writeFileSync(databaseIn(disk), "someone else's");
  writeLocations(data, { pending: { database: disk } });
  assert.equal(applyStorageMoves(data), databaseIn(data)); assert.equal(value(databaseIn(data)), 42);
  assert.match(readLocations(data).lastMove!.error!, /already exists/);
  assert.equal(readFileSync(databaseIn(disk), "utf8"), "someone else's");
});
