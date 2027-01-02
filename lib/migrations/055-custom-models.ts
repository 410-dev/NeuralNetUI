import type { Migration } from "./index.ts";

/**
 * Custom models get rows of their own (lib/custom-models.ts). The rows are filled when the settings are first read, not
 * here: only lib/config.ts can tell readable settings from others, and the entries in app_config stay as they are.
 */
export const customModels: Migration = {
  version: 55, name: "custom models in their own table",
  up: connection => connection.exec(`
    CREATE TABLE IF NOT EXISTS custom_models (
      id TEXT PRIMARY KEY,
      owner_id TEXT,
      position INTEGER NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS custom_models_owner_idx ON custom_models(owner_id);`),
};
