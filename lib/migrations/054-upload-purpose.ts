import { addColumn, type Migration } from "./index.ts";

export const uploadPurpose: Migration = {
  version: 54,
  name: "upload purpose",
  up(connection) {
    // 'backup': the parts of an image to restore. They go through the same sessions but are not files of the account.
    addColumn(connection, "storage_upload_sessions", "purpose", "TEXT NOT NULL DEFAULT 'file'");
  },
};
