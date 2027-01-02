import { addColumn, type Migration } from "./index.ts";

export const chatRevision: Migration = {
  version: 53,
  name: "chat revision",
  up(connection) {
    // Raised by every write, so that a save from a page with an older copy is noticed instead of replacing newer messages.
    addColumn(connection, "conversations", "revision", "INTEGER NOT NULL DEFAULT 0");
    // Deleting a message or branch looks for branches that refer to it: without these, in all chats of all accounts.
    connection.exec(`
      CREATE INDEX IF NOT EXISTS branches_forked_from_idx ON branches(forked_from_message_id);
      CREATE INDEX IF NOT EXISTS branches_parent_idx ON branches(parent_branch_id);
    `);
    // "Delete all chats and file" could put the agent's own chat into the trash, from where no screen brings it back.
    connection.exec("UPDATE conversations SET deleted_at = NULL WHERE deleted_at IS NOT NULL AND id IN (SELECT conversation_id FROM agent_profiles)");
  },
};
