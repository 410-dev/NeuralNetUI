import type Database from "better-sqlite3";
import { chatRevision } from "./053-chat-revision.ts";
import { uploadPurpose } from "./054-upload-purpose.ts";
import { customModels } from "./055-custom-models.ts";
import { contextWindows } from "./056-context-windows.ts";
import { agentRuns } from "./057-agent-runs.ts";
import { finishReasons } from "./059-finish-reasons.ts";

/**
 * Schema changes from version 53 on, one file each, applied once in order inside a transaction. Versions 1 to 52 stay in
 * lib/database.ts as they were released. A migration is skipped by its own number, never by "the highest so far": work
 * from different branches may arrive in either order. Prefer new tables and nullable columns, so that the version
 * before still opens the database after a rollback.
 */
export type Migration = { version: number; name: string; up: (connection: Database.Database) => void };

const MIGRATIONS: Migration[] = [chatRevision, uploadPurpose, customModels, contextWindows, agentRuns, finishReasons];

export function runMigrations(connection: Database.Database, migrations: Migration[] = MIGRATIONS) {
  const applied = connection.prepare("SELECT 1 FROM schema_migrations WHERE version = ?");
  for (const migration of [...migrations].sort((a, b) => a.version - b.version)) connection.transaction(() => {
    if (applied.get(migration.version)) return;
    migration.up(connection);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(migration.version, new Date().toISOString());
  }).immediate();
}

/** For ALTER TABLE in a migration that may meet a column an earlier attempt or another branch added. */
export function addColumn(connection: Database.Database, table: string, column: string, definition: string) {
  const columns = connection.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some(item => item.name === column)) connection.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
