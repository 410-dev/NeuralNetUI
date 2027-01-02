import type { Migration } from "./index.ts";

/** Context lengths measured after replies, apart from the workspace settings (lib/custom-models.ts). */
export const contextWindows: Migration = {
  version: 56, name: "measured context windows",
  up: connection => connection.exec("CREATE TABLE IF NOT EXISTS model_context_windows (model_id TEXT PRIMARY KEY, tokens INTEGER, updated_at TEXT NOT NULL)"),
};
