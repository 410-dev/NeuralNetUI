import { addColumn, type Migration } from "./index.ts";

/**
 * A run keeps the limits it was queued with (limits), messages for the agent's chat wait on disk while it is replying
 * (agent_inbox), and the queue and the task board are found by index.
 */
export const agentRuns: Migration = {
  version: 57, name: "agent runs keep their limits, the agent's inbox",
  up(connection) {
    addColumn(connection, "agent_runs", "limits", "TEXT");
    connection.exec(`
      CREATE INDEX IF NOT EXISTS agent_runs_status_idx ON agent_runs(status, user_id, created_at);
      CREATE INDEX IF NOT EXISTS agent_runs_board_idx ON agent_runs(user_id, COALESCE(updated_at, created_at) DESC);
      CREATE TABLE IF NOT EXISTS agent_inbox (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_inbox_user_idx ON agent_inbox(user_id, seq);`);
  },
};
