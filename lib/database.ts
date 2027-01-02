import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { applyStorageMoves } from "./storage-locations.ts";
import { runMigrations } from "./migrations/index.ts";

export const dataDir = path.resolve(
  /* turbopackIgnore: true */ process.env.NEURAL_CHAT_DATA_DIR || path.join(process.cwd(), "data"),
);

/** Set by the environment, the database's place is not the administrator's to change in the settings. */
export const fixedDatabasePath = process.env.NEURAL_CHAT_DB_PATH ? path.resolve(/* turbopackIgnore: true */ process.env.NEURAL_CHAT_DB_PATH) : undefined;

declare global {
  // Keep one connection across route bundles and development reloads.
  var neuralChatDatabase: Database.Database | undefined;
}

function openDatabase() {
  mkdirSync(dataDir, { recursive: true });
  const databasePath = applyStorageMoves(dataDir, fixedDatabasePath);
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const connection = new Database(databasePath);
  connection.pragma("foreign_keys = ON");
  connection.pragma("journal_mode = WAL");
  connection.pragma("synchronous = NORMAL");
  connection.pragma("busy_timeout = 5000");
  connection.pragma("wal_autocheckpoint = 1000");

  connection.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const version = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (version.version < 1) {
    connection.transaction(() => {
      connection.exec(`
        CREATE TABLE app_config (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          value TEXT NOT NULL CHECK (json_valid(value)),
          updated_at TEXT NOT NULL
        );

        CREATE TABLE conversations (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          model_id TEXT NOT NULL,
          reasoning_preset_id TEXT,
          active_branch_id TEXT NOT NULL
            REFERENCES branches(id) DEFERRABLE INITIALLY DEFERRED,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE branches (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          parent_branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
          forked_from_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
          position INTEGER NOT NULL CHECK (position >= 0),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (conversation_id, position)
        );

        CREATE TABLE messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          revision_group_id TEXT,
          role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
          content TEXT NOT NULL,
          reasoning TEXT,
          reasoning_duration_seconds REAL CHECK (reasoning_duration_seconds IS NULL OR reasoning_duration_seconds >= 0),
          created_at TEXT NOT NULL
        );

        CREATE TABLE branch_messages (
          branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          position INTEGER NOT NULL CHECK (position >= 0),
          PRIMARY KEY (branch_id, position),
          UNIQUE (branch_id, message_id)
        );

        CREATE TABLE uploads (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          mime_type TEXT NOT NULL CHECK (mime_type LIKE 'image/%'),
          size INTEGER NOT NULL CHECK (size >= 0),
          width INTEGER CHECK (width IS NULL OR width > 0),
          height INTEGER CHECK (height IS NULL OR height > 0),
          created_at TEXT NOT NULL
        );

        CREATE TABLE message_attachments (
          message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE RESTRICT,
          position INTEGER NOT NULL CHECK (position >= 0),
          PRIMARY KEY (message_id, position),
          UNIQUE (message_id, upload_id)
        );

        CREATE TABLE storage_migrations (
          name TEXT PRIMARY KEY,
          completed_at TEXT NOT NULL
        );

        CREATE INDEX conversations_updated_at_idx ON conversations(updated_at DESC);
        CREATE INDEX branches_conversation_id_idx ON branches(conversation_id);
        CREATE INDEX messages_conversation_id_idx ON messages(conversation_id);
        CREATE INDEX branch_messages_message_id_idx ON branch_messages(message_id);
        CREATE INDEX message_attachments_upload_id_idx ON message_attachments(upload_id);
      `);
      connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(1, new Date().toISOString());
    })();
  }

  const currentVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (currentVersion.version < 2) {
    connection.transaction(() => {
      connection.exec(`
        CREATE TABLE users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL COLLATE NOCASE UNIQUE,
          display_name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          role TEXT NOT NULL CHECK (role IN ('superadmin', 'admin', 'user')),
          preferences TEXT NOT NULL DEFAULT '{}',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        ALTER TABLE conversations ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;
        ALTER TABLE uploads ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE CASCADE;

        CREATE INDEX conversations_user_updated_idx ON conversations(user_id, updated_at DESC);
        CREATE INDEX uploads_user_idx ON uploads(user_id);
        CREATE INDEX sessions_token_idx ON sessions(token_hash);
        CREATE INDEX sessions_expiry_idx ON sessions(expires_at);
      `);
      connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(2, new Date().toISOString());
    })();
  }

  const tokenUsageVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (tokenUsageVersion.version < 3) {
    connection.transaction(() => {
      connection.exec(`
        ALTER TABLE messages ADD COLUMN input_tokens INTEGER CHECK (input_tokens IS NULL OR input_tokens >= 0);
        ALTER TABLE messages ADD COLUMN output_tokens INTEGER CHECK (output_tokens IS NULL OR output_tokens >= 0);
        ALTER TABLE messages ADD COLUMN reasoning_tokens INTEGER CHECK (reasoning_tokens IS NULL OR reasoning_tokens >= 0);
        ALTER TABLE messages ADD COLUMN total_tokens INTEGER CHECK (total_tokens IS NULL OR total_tokens >= 0);
        ALTER TABLE messages ADD COLUMN completion_duration_seconds REAL CHECK (completion_duration_seconds IS NULL OR completion_duration_seconds >= 0);
      `);
      connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(3, new Date().toISOString());
    })();
  }

  const streamTimingVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (streamTimingVersion.version < 4) {
    connection.transaction(() => {
      connection.exec(`
        ALTER TABLE messages ADD COLUMN time_to_first_token_seconds REAL
          CHECK (time_to_first_token_seconds IS NULL OR time_to_first_token_seconds >= 0);
      `);
      connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(4, new Date().toISOString());
    })();
  }

  const toolEventsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (toolEventsVersion.version < 5) {
    connection.transaction(() => {
      connection.exec(`
        ALTER TABLE messages ADD COLUMN tool_events TEXT
          CHECK (tool_events IS NULL OR json_valid(tool_events));
      `);
      connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(5, new Date().toISOString());
    })();
  }

  const documentUploadsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (documentUploadsVersion.version < 6) {
    connection.pragma("foreign_keys = OFF");
    try {
      connection.transaction(() => {
        connection.exec(`
          CREATE TABLE uploads_v6 (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            mime_type TEXT NOT NULL CHECK (mime_type LIKE 'image/%' OR mime_type = 'application/pdf'),
            size INTEGER NOT NULL CHECK (size >= 0),
            width INTEGER CHECK (width IS NULL OR width > 0),
            height INTEGER CHECK (height IS NULL OR height > 0),
            created_at TEXT NOT NULL,
            user_id TEXT REFERENCES users(id) ON DELETE CASCADE
          );
          INSERT INTO uploads_v6(id, name, mime_type, size, width, height, created_at, user_id)
            SELECT id, name, mime_type, size, width, height, created_at, user_id FROM uploads;
          DROP TABLE uploads;
          ALTER TABLE uploads_v6 RENAME TO uploads;
          CREATE INDEX uploads_user_idx ON uploads(user_id);
        `);
        connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(6, new Date().toISOString());
      })();
    } finally {
      connection.pragma("foreign_keys = ON");
    }
    const violations = connection.pragma("foreign_key_check") as unknown[];
    if (violations.length) throw new Error("Database migration 6 left invalid attachment references.");
  }

  const residencyVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (residencyVersion.version < 7) {
    connection.transaction(() => {
      connection.exec(`
        CREATE TABLE model_usage (
          server_key TEXT NOT NULL,
          model_id TEXT NOT NULL,
          use_count INTEGER NOT NULL DEFAULT 0 CHECK (use_count >= 0),
          last_used INTEGER NOT NULL,
          PRIMARY KEY (server_key, model_id)
        );
      `);
      connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(7, new Date().toISOString());
    })();
  }

  const harnessVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (harnessVersion.version < 8) connection.transaction(() => {
    connection.exec(`ALTER TABLE conversations ADD COLUMN title_managed INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE messages ADD COLUMN context_tokens INTEGER;
      CREATE TABLE context_summaries (branch_id TEXT PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL, covered_count INTEGER NOT NULL, summary TEXT NOT NULL);`);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(8, new Date().toISOString());
  })();
  const temporaryChatVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (temporaryChatVersion.version < 9) connection.transaction(() => {
    connection.exec(`ALTER TABLE conversations ADD COLUMN temporary INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX conversations_temporary_idx ON conversations(user_id, temporary, updated_at);`);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(9, new Date().toISOString());
  })();
  const messageStepsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (messageStepsVersion.version < 10) connection.transaction(() => {
    connection.exec(`ALTER TABLE messages ADD COLUMN steps TEXT CHECK (steps IS NULL OR json_valid(steps));`);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(10, new Date().toISOString());
  })();
  const userStorageVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (userStorageVersion.version < 11) connection.transaction(() => {
    connection.exec(`
      ALTER TABLE users ADD COLUMN storage_quota_bytes INTEGER NOT NULL DEFAULT 536870912
        CHECK (storage_quota_bytes >= 1048576 AND storage_quota_bytes <= 10995116277760);
      ALTER TABLE uploads ADD COLUMN retained INTEGER NOT NULL DEFAULT 0 CHECK (retained IN (0, 1));
      CREATE TABLE admin_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        detail TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX admin_audit_created_idx ON admin_audit_log(created_at DESC);
      CREATE INDEX admin_audit_target_idx ON admin_audit_log(target_user_id, created_at DESC);
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(11, new Date().toISOString());
  })();
  const generalFileStorageVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (generalFileStorageVersion.version < 12) {
    connection.pragma("foreign_keys = OFF");
    try {
      connection.transaction(() => {
        connection.exec(`
          CREATE TABLE uploads_v12 (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            mime_type TEXT NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 255),
            size INTEGER NOT NULL CHECK (size >= 0),
            width INTEGER CHECK (width IS NULL OR width > 0),
            height INTEGER CHECK (height IS NULL OR height > 0),
            created_at TEXT NOT NULL,
            user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
            retained INTEGER NOT NULL DEFAULT 0 CHECK (retained IN (0, 1))
          );
          INSERT INTO uploads_v12(id,name,mime_type,size,width,height,created_at,user_id,retained)
            SELECT id,name,mime_type,size,width,height,created_at,user_id,retained FROM uploads;
          DROP TABLE uploads;
          ALTER TABLE uploads_v12 RENAME TO uploads;
          CREATE INDEX uploads_user_idx ON uploads(user_id);
        `);
        connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(12, new Date().toISOString());
      })();
    } finally { connection.pragma("foreign_keys = ON"); }
    const violations = connection.pragma("foreign_key_check") as unknown[];
    if (violations.length) throw new Error("Database migration 12 left invalid attachment references.");
  }
  const retentionVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (retentionVersion.version < 13) connection.transaction(() => {
    connection.exec(`
      ALTER TABLE users ADD COLUMN audit_enabled INTEGER NOT NULL DEFAULT 0 CHECK (audit_enabled IN (0, 1));
      ALTER TABLE users ADD COLUMN trash_quota_bytes INTEGER NOT NULL DEFAULT 1073741824
        CHECK (trash_quota_bytes >= 1048576 AND trash_quota_bytes <= 21990232555520);
      UPDATE users SET trash_quota_bytes = storage_quota_bytes * 2;
      ALTER TABLE conversations ADD COLUMN deleted_at TEXT;
      ALTER TABLE uploads ADD COLUMN deleted_at TEXT;
      CREATE INDEX conversations_user_deleted_idx ON conversations(user_id, deleted_at, updated_at DESC);
      CREATE INDEX uploads_user_deleted_idx ON uploads(user_id, deleted_at, created_at DESC);
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(13, new Date().toISOString());
  })();
  const quotaDefaultsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (quotaDefaultsVersion.version < 14) connection.transaction(() => {
    connection.exec(`
      ALTER TABLE users ADD COLUMN storage_quota_uses_default INTEGER NOT NULL DEFAULT 0 CHECK (storage_quota_uses_default IN (0, 1));
      ALTER TABLE users ADD COLUMN trash_quota_uses_default INTEGER NOT NULL DEFAULT 0 CHECK (trash_quota_uses_default IN (0, 1));
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(14, new Date().toISOString());
  })();
  const storageUploadSessionsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (storageUploadSessionsVersion.version < 15) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE storage_upload_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        size INTEGER NOT NULL CHECK (size >= 0),
        completed_upload_id TEXT REFERENCES uploads(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      );
      CREATE INDEX storage_upload_sessions_user_idx ON storage_upload_sessions(user_id, completed_upload_id, created_at);
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(15, new Date().toISOString());
  })();
  const plansVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (plansVersion.version < 16) connection.transaction(() => {
    const stamp = new Date().toISOString();
    const defaultPlanId = "default-free";
    connection.exec(`
      CREATE TABLE plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        storage_quota_bytes INTEGER NOT NULL CHECK (storage_quota_bytes >= 1048576 AND storage_quota_bytes <= 10995116277760),
        served_model_ids TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(served_model_ids)),
        model_weights TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(model_weights)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE plan_token_limits (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        duration_seconds INTEGER NOT NULL CHECK (duration_seconds BETWEEN 3600 AND 31536000),
        token_limit INTEGER NOT NULL CHECK (token_limit > 0),
        token_scope TEXT NOT NULL CHECK (token_scope IN ('input', 'output', 'both')),
        position INTEGER NOT NULL DEFAULT 0 CHECK (position >= 0)
      );
      CREATE INDEX plan_token_limits_plan_idx ON plan_token_limits(plan_id, position);
      ALTER TABLE users ADD COLUMN plan_id TEXT REFERENCES plans(id) ON DELETE SET NULL;
      CREATE INDEX users_plan_idx ON users(plan_id);
      CREATE TABLE token_usage_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
        output_tokens INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
        created_at TEXT NOT NULL
      );
      CREATE INDEX token_usage_events_user_time_idx ON token_usage_events(user_id, created_at);
      CREATE TABLE token_usage_resets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        max_window_seconds INTEGER NOT NULL CHECK (max_window_seconds >= 3600),
        reset_at TEXT NOT NULL
      );
      CREATE INDEX token_usage_resets_user_time_idx ON token_usage_resets(user_id, reset_at DESC);
      CREATE TABLE reset_credits (
        id TEXT PRIMARY KEY,
        target_type TEXT NOT NULL CHECK (target_type IN ('user', 'plan')),
        target_id TEXT NOT NULL,
        max_window_seconds INTEGER NOT NULL CHECK (max_window_seconds >= 3600),
        expires_at TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX reset_credits_target_idx ON reset_credits(target_type, target_id, expires_at);
      CREATE TABLE reset_credit_redemptions (
        credit_id TEXT NOT NULL REFERENCES reset_credits(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        redeemed_at TEXT NOT NULL,
        PRIMARY KEY (credit_id, user_id)
      );
    `);
    // The first plan starts from the workspace default so an upgraded install keeps its capacity policy.
    connection.prepare("INSERT INTO plans(id,name,storage_quota_bytes,served_model_ids,model_weights,created_at,updated_at) VALUES (?,?,?,'[]','{}',?,?)")
      .run(defaultPlanId, "Free", workspaceStorageDefaults(connection).storage ?? 536870912, stamp, stamp);
    connection.prepare("UPDATE users SET plan_id=? WHERE plan_id IS NULL").run(defaultPlanId);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(16, stamp);
  })();
  const usageAdmissionVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (usageAdmissionVersion.version < 17) connection.transaction(() => {
    connection.exec(`CREATE TABLE token_usage_admissions (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL
    );`);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(17, new Date().toISOString());
  })();
  const planTrashVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (planTrashVersion.version < 18) connection.transaction(() => {
    // Plans own a trash quota beside their active quota; existing plans start at twice their active capacity.
    connection.exec(`ALTER TABLE plans ADD COLUMN trash_quota_bytes INTEGER NOT NULL DEFAULT 1073741824 CHECK (trash_quota_bytes >= 1048576 AND trash_quota_bytes <= 21990232555520);`);
    const trash = workspaceStorageDefaults(connection).trash;
    if (trash) connection.prepare("UPDATE plans SET trash_quota_bytes=?").run(trash);
    else connection.prepare("UPDATE plans SET trash_quota_bytes=MIN(storage_quota_bytes*2,21990232555520)").run();
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(18, new Date().toISOString());
  })();
  const mcpConnectionsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (mcpConnectionsVersion.version < 19) connection.transaction(() => {
    connection.exec(`
      ALTER TABLE plans ADD COLUMN mcp_enabled INTEGER NOT NULL DEFAULT 0 CHECK (mcp_enabled IN (0, 1));
      ALTER TABLE plans ADD COLUMN max_mcp_connections INTEGER NOT NULL DEFAULT 0 CHECK (max_mcp_connections >= 0 AND max_mcp_connections <= 100);
      CREATE TABLE mcp_connections (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        auth_type TEXT NOT NULL CHECK (auth_type IN ('oauth', 'api_key', 'none')),
        credential TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(user_id, name)
      );
      CREATE INDEX mcp_connections_user_idx ON mcp_connections(user_id, created_at);
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(19, new Date().toISOString());
  })();
  const mcpToolPolicyVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (mcpToolPolicyVersion.version < 20) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE mcp_tool_policies (
        connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
        tool_name TEXT NOT NULL,
        policy TEXT NOT NULL CHECK (policy IN ('blocked', 'always_ask', 'session_ask', 'always_allow')),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (connection_id, tool_name)
      );
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(20, new Date().toISOString());
  })();
  const artifactStorageVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (artifactStorageVersion.version < 21) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE artifact_storage_links (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        artifact_key TEXT NOT NULL,
        upload_id TEXT NOT NULL UNIQUE REFERENCES uploads(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, conversation_id, artifact_key)
      );
      CREATE INDEX artifact_storage_links_conversation_idx ON artifact_storage_links(conversation_id, updated_at DESC);
    `);
    connection.prepare("INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(21, new Date().toISOString());
  })();
  const artifactHtmlPolicyVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (artifactHtmlPolicyVersion.version < 22) connection.transaction(() => {
    // Preserve existing JavaScript previews for upgraded plans.
    const columns=connection.prepare("PRAGMA table_info(plans)").all() as Array<{name:string}>;
    if(!columns.some(column=>column.name==="artifact_html_enabled"))connection.exec("ALTER TABLE plans ADD COLUMN artifact_html_enabled INTEGER NOT NULL DEFAULT 1 CHECK (artifact_html_enabled IN (0, 1));");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(22, new Date().toISOString());
  })();
  const mcpToolTimeoutVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (mcpToolTimeoutVersion.version < 23) connection.transaction(() => {
    const columns=connection.prepare("PRAGMA table_info(mcp_connections)").all() as Array<{name:string}>;
    if(!columns.some(column=>column.name==="tool_timeout_seconds"))connection.exec("ALTER TABLE mcp_connections ADD COLUMN tool_timeout_seconds INTEGER NOT NULL DEFAULT 20 CHECK (tool_timeout_seconds >= 5 AND tool_timeout_seconds <= 600);");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(23, new Date().toISOString());
  })();
  const conversationPinVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (conversationPinVersion.version < 24) connection.transaction(() => {
    // Pinned chats sit above the rest of the history list, newest pin first.
    const columns=connection.prepare("PRAGMA table_info(conversations)").all() as Array<{name:string}>;
    if(!columns.some(column=>column.name==="pinned_at"))connection.exec("ALTER TABLE conversations ADD COLUMN pinned_at TEXT;");
    // "Apply to everyone" is gone: the admin's model and template order is the default now. Defaults that were only
    // stamped onto accounts by that button match the old workspace default and are cleared; choices people made stay.
    try {
      const row = connection.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string } | undefined;
      const config = row ? JSON.parse(row.value) : undefined;
      const workspace = config?.preferences || {};
      const stamped = { defaultModelId: workspace.defaultModelId, defaultReasoningPresetId: workspace.defaultReasoningPresetId };
      if (typeof stamped.defaultModelId === "string" || typeof stamped.defaultReasoningPresetId === "string") {
        const users = connection.prepare("SELECT id, preferences FROM users").all() as Array<{ id: string; preferences: string }>;
        const update = connection.prepare("UPDATE users SET preferences = ? WHERE id = ?");
        for (const user of users) {
          let preferences: Record<string, unknown>; try { preferences = JSON.parse(user.preferences || "{}"); } catch { continue; }
          let changed = false;
          for (const key of ["defaultModelId", "defaultReasoningPresetId"] as const) if (typeof stamped[key] === "string" && preferences[key] === stamped[key]) { delete preferences[key]; changed = true; }
          if (changed) update.run(JSON.stringify(preferences), user.id);
        }
        delete workspace.defaultModelId; delete workspace.defaultReasoningPresetId;
        connection.prepare("UPDATE app_config SET value = ? WHERE id = 1").run(JSON.stringify(config));
      }
    } catch { /* An unreadable configuration keeps its stored defaults. */ }
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(24, new Date().toISOString());
  })();
  const messageTimingVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (messageTimingVersion.version < 25) connection.transaction(() => {
    // Prompt-processing total and end-to-end duration for the response-statistics popover.
    const columns = connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "prompt_processing_seconds")) connection.exec("ALTER TABLE messages ADD COLUMN prompt_processing_seconds REAL;");
    if (!columns.some(column => column.name === "total_duration_seconds")) connection.exec("ALTER TABLE messages ADD COLUMN total_duration_seconds REAL;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(25, new Date().toISOString());
  })();
  const sessionPromptVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (sessionPromptVersion.version < 26) connection.transaction(() => {
    // A chat's own system prompts (JSON: model id, then reasoning preset id), edited from the reasoning menu.
    const columns = connection.prepare("PRAGMA table_info(conversations)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "system_prompt_overrides")) connection.exec("ALTER TABLE conversations ADD COLUMN system_prompt_overrides TEXT;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(26, new Date().toISOString());
  })();
  const contextStateVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (contextStateVersion.version < 27) connection.transaction(() => {
    // What each branch sends to the model: summary, dropped details and context-view edits (JSON, see lib/context-state.ts).
    connection.exec(`CREATE TABLE IF NOT EXISTS context_states (branch_id TEXT PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
      state TEXT NOT NULL, updated_at TEXT NOT NULL);`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(27, new Date().toISOString());
  })();
  const planToolsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (planToolsVersion.version < 28) connection.transaction(() => {
    // Built-in tools a plan switches off (JSON array of provider ids). New tools stay allowed until a plan turns them off.
    const columns = connection.prepare("PRAGMA table_info(plans)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "disabled_tool_ids")) connection.exec("ALTER TABLE plans ADD COLUMN disabled_tool_ids TEXT NOT NULL DEFAULT '[]';");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(28, new Date().toISOString());
  })();
  const auditUnlockVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (auditUnlockVersion.version < 29) connection.transaction(() => {
    // Outside organization mode an auditor must state a reason to open a user's records; the user is told on their next visit.
    connection.exec(`CREATE TABLE IF NOT EXISTS audit_unlocks (
        id TEXT PRIMARY KEY,
        actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        reason TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        acknowledged_at TEXT
      );
      CREATE INDEX IF NOT EXISTS audit_unlocks_target_idx ON audit_unlocks(target_user_id, created_at DESC);`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(29, new Date().toISOString());
  })();
  const lmfSessionVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (lmfSessionVersion.version < 30) connection.transaction(() => {
    // The LMFuseFramework session each chat continues, per connection and model (a session is bound to one model).
    connection.exec(`CREATE TABLE IF NOT EXISTS lmf_sessions (
        conversation_id TEXT NOT NULL,
        connection_id TEXT NOT NULL,
        model TEXT NOT NULL,
        session_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, connection_id, model)
      );`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(30, new Date().toISOString());
  })();
  const messageModelVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (messageModelVersion.version < 31) connection.transaction(() => {
    // Which model answered, and for a routing model which provider and model it was routed to.
    const columns = connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "model_name")) connection.exec("ALTER TABLE messages ADD COLUMN model_name TEXT;");
    if (!columns.some(column => column.name === "routed_model")) connection.exec("ALTER TABLE messages ADD COLUMN routed_model TEXT;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(31, new Date().toISOString());
  })();
  const agentVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (agentVersion.version < 32) connection.transaction(() => {
    // The personal agent: one long main chat per account, subagent sessions, its workboard, schedules and push devices.
    // Conversations are rewritten on every save, so the agent tables refer to them without a foreign key.
    connection.exec(`CREATE TABLE IF NOT EXISTS agent_profiles (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        settings TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)),
        next_heartbeat_at TEXT,
        last_heartbeat_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS agent_conversations (
        conversation_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('main', 'sub')),
        run_id TEXT
      );
      CREATE TABLE IF NOT EXISTS agent_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('todo', 'event', 'memory')),
        title TEXT NOT NULL,
        body TEXT,
        status TEXT,
        starts_at TEXT,
        ends_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_items_user_idx ON agent_items(user_id, kind, updated_at DESC);
      CREATE TABLE IF NOT EXISTS agent_schedules (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('once', 'recurring')),
        title TEXT NOT NULL,
        instructions TEXT NOT NULL,
        next_run_at TEXT,
        interval_minutes INTEGER CHECK (interval_minutes IS NULL OR interval_minutes >= 1),
        enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
        last_run_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS agent_schedules_due_idx ON agent_schedules(enabled, next_run_at);
      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT,
        kind TEXT NOT NULL CHECK (kind IN ('task', 'heartbeat', 'schedule')),
        schedule_id TEXT,
        title TEXT NOT NULL,
        instructions TEXT NOT NULL,
        report TEXT NOT NULL DEFAULT 'if_needed' CHECK (report IN ('always', 'if_needed')),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')),
        result TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS agent_runs_user_idx ON agent_runs(user_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        endpoint TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS app_secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at TEXT NOT NULL);`);
    const planColumns = connection.prepare("PRAGMA table_info(plans)").all() as Array<{ name: string }>;
    if (!planColumns.some(column => column.name === "agent_enabled")) connection.exec("ALTER TABLE plans ADD COLUMN agent_enabled INTEGER NOT NULL DEFAULT 0 CHECK (agent_enabled IN (0, 1));");
    if (!planColumns.some(column => column.name === "agent_min_interval_minutes")) connection.exec("ALTER TABLE plans ADD COLUMN agent_min_interval_minutes INTEGER NOT NULL DEFAULT 30 CHECK (agent_min_interval_minutes >= 1);");
    const messageColumns = connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    // "notice": something the agent told the person on its own; "context": a result shown to the model, not the person.
    if (!messageColumns.some(column => column.name === "agent_kind")) connection.exec("ALTER TABLE messages ADD COLUMN agent_kind TEXT;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(32, new Date().toISOString());
  })();
  const vmVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (vmVersion.version < 33) connection.transaction(() => {
    // "vm": the account's virtual computer, an MCP connection that does not count toward the plan's MCP limit.
    const columns = connection.prepare("PRAGMA table_info(mcp_connections)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "kind")) connection.exec("ALTER TABLE mcp_connections ADD COLUMN kind TEXT NOT NULL DEFAULT 'user' CHECK (kind IN ('user', 'vm'));");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(33, new Date().toISOString());
  })();
  const oauthVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (oauthVersion.version < 34) connection.transaction(() => {
    // OAuth sign-in for MCP connections: client, endpoints, scopes and the refresh token (JSON); the access token stays in credential.
    const columns = connection.prepare("PRAGMA table_info(mcp_connections)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "oauth")) connection.exec("ALTER TABLE mcp_connections ADD COLUMN oauth TEXT;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(34, new Date().toISOString());
  })();
  const definitionsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (definitionsVersion.version < 35) connection.transaction(() => {
    // How a connection's tool definitions reach the model (lib/mcp-tool-definitions.ts). Google's Workspace MCP
    // servers describe every field at manual length, so they start out sending definitions on demand.
    const columns = connection.prepare("PRAGMA table_info(mcp_connections)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "tool_definitions")) connection.exec("ALTER TABLE mcp_connections ADD COLUMN tool_definitions TEXT NOT NULL DEFAULT 'trimmed' CHECK (tool_definitions IN ('full', 'trimmed', 'on_demand'));");
    connection.exec("UPDATE mcp_connections SET tool_definitions = 'full' WHERE kind = 'vm'");
    connection.exec("UPDATE mcp_connections SET tool_definitions = 'on_demand' WHERE url LIKE 'https://gmailmcp.googleapis.com/%' OR url LIKE 'https://calendarmcp.googleapis.com/%'");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(35, new Date().toISOString());
  })();
  const definitionTokensVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (definitionTokensVersion.version < 36) connection.transaction(() => {
    // Estimated size of the tool definitions a reply's last request carried, for the context donut.
    const columns = connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "tool_definition_tokens")) connection.exec("ALTER TABLE messages ADD COLUMN tool_definition_tokens INTEGER;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(36, new Date().toISOString());
  })();
  const prefixVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (prefixVersion.version < 37) connection.transaction(() => {
    // Agent chat: the time line the model reads in front of a message (not shown in the chat).
    const columns = connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "context_prefix")) connection.exec("ALTER TABLE messages ADD COLUMN context_prefix TEXT;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(37, new Date().toISOString());
  })();
  const vmDefinitionsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (vmDefinitionsVersion.version < 38) connection.transaction(() => {
    // The virtual computer's ~50 tool definitions (about 21,000 characters) go on demand like Gmail's.
    connection.exec("UPDATE mcp_connections SET tool_definitions = 'on_demand' WHERE kind = 'vm'");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(38, new Date().toISOString());
  })();
  const calibrationVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (calibrationVersion.version < 39) connection.transaction(() => {
    // The donut's calibration (a reply's real context next to the estimate of the same history), the subagent run a
    // main-chat message came from, and each run's model and token totals.
    const messageColumns = connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>;
    if (!messageColumns.some(column => column.name === "context_calibration")) connection.exec("ALTER TABLE messages ADD COLUMN context_calibration TEXT;");
    if (!messageColumns.some(column => column.name === "agent_run_id")) connection.exec("ALTER TABLE messages ADD COLUMN agent_run_id TEXT;");
    const runColumns = connection.prepare("PRAGMA table_info(agent_runs)").all() as Array<{ name: string }>;
    if (!runColumns.some(column => column.name === "model_name")) connection.exec("ALTER TABLE agent_runs ADD COLUMN model_name TEXT;");
    if (!runColumns.some(column => column.name === "input_tokens")) connection.exec("ALTER TABLE agent_runs ADD COLUMN input_tokens INTEGER;");
    if (!runColumns.some(column => column.name === "output_tokens")) connection.exec("ALTER TABLE agent_runs ADD COLUMN output_tokens INTEGER;");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(39, new Date().toISOString());
  })();
  const runLinkVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (runLinkVersion.version < 40) connection.transaction(() => {
    // Main-chat messages from before 39 get their subagent run where it is unambiguous: a result names its run and
    // arrived within a minute of the run finishing; a notice falls inside exactly one run of the same account.
    const runs = connection.prepare("SELECT id, user_id, title, started_at, finished_at FROM agent_runs WHERE started_at IS NOT NULL").all() as Array<{ id: string; user_id: string; title: string; started_at: string; finished_at: string | null }>;
    const candidates = connection.prepare(`SELECT m.id, m.agent_kind, m.content, m.created_at, c.user_id FROM messages m JOIN conversations c ON c.id = m.conversation_id
      WHERE m.agent_run_id IS NULL AND (m.agent_kind = 'notice' OR (m.agent_kind = 'context' AND m.content LIKE '[Subagent result · %'))`).all() as Array<{ id: string; agent_kind: string; content: string; created_at: string; user_id: string }>;
    const link = connection.prepare("UPDATE messages SET agent_run_id = ? WHERE id = ?");
    for (const message of candidates) {
      const at = Date.parse(message.created_at), own = runs.filter(run => run.user_id === message.user_id);
      const match = message.agent_kind === "context"
        ? own.filter(run => run.finished_at && message.content.startsWith(`[Subagent result · ${run.title} · `) && Math.abs(Date.parse(run.finished_at) - at) < 60_000)
          .sort((a, b) => Math.abs(Date.parse(a.finished_at!) - at) - Math.abs(Date.parse(b.finished_at!) - at)).slice(0, 1)
        : own.filter(run => Date.parse(run.started_at) <= at && (!run.finished_at || at <= Date.parse(run.finished_at)));
      if (match.length === 1) link.run(match[0].id, message.id);
    }
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(40, new Date().toISOString());
  })();
  // FCM tokens of the mobile app, with the Firebase project it was built for (to tell a mismatch with the server key).
  const nativePushVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (nativePushVersion.version < 41) connection.transaction(() => {
    connection.exec(`CREATE TABLE IF NOT EXISTS native_push_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      user_agent TEXT,
      project_id TEXT,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    );`);
    const columns = connection.prepare("PRAGMA table_info(native_push_tokens)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "project_id")) connection.exec("ALTER TABLE native_push_tokens ADD COLUMN project_id TEXT");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(41, new Date().toISOString());
  })();
  // Per-schedule subagent overrides: model, reasoning preset and the tools its runs may use (JSON list; NULL = agent settings).
  const scheduleOverrideVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (scheduleOverrideVersion.version < 42) connection.transaction(() => {
    const columns = connection.prepare("PRAGMA table_info(agent_schedules)").all() as Array<{ name: string }>;
    if (!columns.some(column => column.name === "model_id")) connection.exec("ALTER TABLE agent_schedules ADD COLUMN model_id TEXT");
    if (!columns.some(column => column.name === "reasoning_preset_id")) connection.exec("ALTER TABLE agent_schedules ADD COLUMN reasoning_preset_id TEXT");
    if (!columns.some(column => column.name === "tools")) connection.exec("ALTER TABLE agent_schedules ADD COLUMN tools TEXT");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(42, new Date().toISOString());
  })();
  // Conversational tasks: a run can stop for the person's input ('needs_input') and be resumed by a reply; it keeps its
  // progress steps, a one-line summary, the open question, when the person marked it done and when it last changed.
  const taskThreadVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (taskThreadVersion.version < 43) {
    connection.pragma("foreign_keys = OFF");
    try {
      connection.transaction(() => {
        const columns = (connection.prepare("PRAGMA table_info(agent_runs)").all() as Array<{ name: string }>).map(column => column.name);
        const optional = (name: string) => columns.includes(name) ? name : "NULL";
        connection.exec(`
          CREATE TABLE agent_runs_v43 (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            conversation_id TEXT,
            kind TEXT NOT NULL CHECK (kind IN ('task', 'heartbeat', 'schedule')),
            schedule_id TEXT,
            title TEXT NOT NULL,
            instructions TEXT NOT NULL,
            report TEXT NOT NULL DEFAULT 'if_needed' CHECK (report IN ('always', 'if_needed')),
            status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'needs_input', 'completed', 'failed', 'cancelled')),
            result TEXT,
            error TEXT,
            created_at TEXT NOT NULL,
            started_at TEXT,
            finished_at TEXT,
            model_name TEXT,
            input_tokens INTEGER,
            output_tokens INTEGER,
            summary TEXT,
            steps TEXT,
            question TEXT,
            acknowledged_at TEXT,
            updated_at TEXT
          );
          INSERT INTO agent_runs_v43(id, user_id, conversation_id, kind, schedule_id, title, instructions, report, status, result, error, created_at, started_at, finished_at, model_name, input_tokens, output_tokens, acknowledged_at, updated_at)
            SELECT id, user_id, conversation_id, kind, schedule_id, title, instructions, report, status, result, error, created_at, started_at, finished_at, ${optional("model_name")}, ${optional("input_tokens")}, ${optional("output_tokens")},
              CASE WHEN status IN ('completed', 'failed', 'cancelled') THEN COALESCE(finished_at, created_at) END, COALESCE(finished_at, started_at, created_at) FROM agent_runs;
          DROP TABLE agent_runs;
          ALTER TABLE agent_runs_v43 RENAME TO agent_runs;
          CREATE INDEX IF NOT EXISTS agent_runs_user_idx ON agent_runs(user_id, created_at DESC);
        `);
        connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(43, new Date().toISOString());
      })();
    } finally { connection.pragma("foreign_keys = ON"); }
  }
  // Computers that connect to us by themselves (lib/computers.ts), the one-time codes that let them in, and the apps
  // (Claude, ChatGPT) allowed to use them. Only new tables: an older version runs on this database unchanged.
  const computersVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (computersVersion.version < 44) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE IF NOT EXISTS computers (
        id TEXT PRIMARY KEY,
        user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        connection_id TEXT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('full', 'light', 'host')),
        secret_hash TEXT NOT NULL,
        invite_hash TEXT,
        invite_expires_at TEXT,
        info TEXT,
        shared INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
        created_at TEXT NOT NULL,
        last_seen_at TEXT
      );
      CREATE INDEX IF NOT EXISTS computers_user_idx ON computers(user_id);
      CREATE TABLE IF NOT EXISTS computer_setups (
        id TEXT PRIMARY KEY,
        code_hash TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        for_other INTEGER NOT NULL DEFAULT 0 CHECK (for_other IN (0, 1)),
        stage TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS oauth_clients (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        redirect_uris TEXT NOT NULL,
        auth_method TEXT NOT NULL,
        secret_hash TEXT,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
        redirect_uri TEXT NOT NULL,
        code_challenge TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS computer_grants (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL REFERENCES oauth_clients(id) ON DELETE CASCADE,
        app_name TEXT NOT NULL,
        refresh_hash TEXT NOT NULL,
        previous_refresh_hash TEXT,
        rotated_at TEXT,
        refresh_expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_used_at TEXT
      );
      CREATE TABLE IF NOT EXISTS computer_grant_tokens (
        token_hash TEXT PRIMARY KEY,
        grant_id TEXT NOT NULL REFERENCES computer_grants(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS computer_app_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
        app_name TEXT NOT NULL,
        tool TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(44, new Date().toISOString());
  })();
  // How many bytes each chat takes, kept up to date by triggers: adding it up from the messages takes seconds. Also
  // people waiting for an administrator to accept their sign-up. New tables and triggers only, as above.
  const usageVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (usageVersion.version < 45) connection.transaction(() => {
    const size = (row: string) => `octet_length(${row}.content) + COALESCE(octet_length(${row}.reasoning), 0) + COALESCE(octet_length(${row}.tool_events), 0) + COALESCE(octet_length(${row}.steps), 0)`;
    connection.exec(`
      CREATE TABLE IF NOT EXISTS conversation_sizes (conversation_id TEXT PRIMARY KEY, bytes INTEGER NOT NULL DEFAULT 0);
      INSERT OR REPLACE INTO conversation_sizes(conversation_id, bytes) SELECT m.conversation_id, SUM(${size("m")}) FROM messages m GROUP BY m.conversation_id;
      CREATE TRIGGER IF NOT EXISTS message_size_insert AFTER INSERT ON messages BEGIN
        INSERT INTO conversation_sizes(conversation_id, bytes) SELECT NEW.conversation_id, 0 WHERE NOT EXISTS (SELECT 1 FROM conversation_sizes WHERE conversation_id = NEW.conversation_id);
        UPDATE conversation_sizes SET bytes = bytes + ${size("NEW")} WHERE conversation_id = NEW.conversation_id;
      END;
      CREATE TRIGGER IF NOT EXISTS message_size_update AFTER UPDATE OF content, reasoning, tool_events, steps ON messages BEGIN
        UPDATE conversation_sizes SET bytes = MAX(0, bytes + (${size("NEW")}) - (${size("OLD")})) WHERE conversation_id = NEW.conversation_id;
      END;
      CREATE TRIGGER IF NOT EXISTS message_size_delete AFTER DELETE ON messages BEGIN
        UPDATE conversation_sizes SET bytes = MAX(0, bytes - (${size("OLD")})) WHERE conversation_id = OLD.conversation_id;
      END;
      CREATE TRIGGER IF NOT EXISTS conversation_size_delete AFTER DELETE ON conversations BEGIN
        DELETE FROM conversation_sizes WHERE conversation_id = OLD.id;
      END;
      CREATE TABLE IF NOT EXISTS signup_requests (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(45, new Date().toISOString());
  })();
  // Single sign-on: the connection, which SSO person an account belongs to, and which sessions came from it.
  const ssoVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (ssoVersion.version < 46) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE IF NOT EXISTS sso_settings (id INTEGER PRIMARY KEY CHECK (id = 1), value TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sso_identities (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        login_id TEXT NOT NULL,
        tenant_id TEXT NOT NULL DEFAULT '',
        tenant_name TEXT NOT NULL DEFAULT '',
        refresh_token TEXT,
        active INTEGER NOT NULL DEFAULT 1,
        role_from_sso INTEGER NOT NULL DEFAULT 0,
        linked_at TEXT NOT NULL,
        last_sign_in_at TEXT,
        checked_at TEXT,
        UNIQUE (issuer, subject)
      );
      CREATE TABLE IF NOT EXISTS sso_sessions (
        session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        issuer TEXT NOT NULL,
        subject TEXT NOT NULL,
        sid TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS sso_sessions_subject ON sso_sessions(issuer, subject);`);
    // The SSO person behind a waiting sign-up, as JSON; empty for one made with a password.
    if (!(connection.prepare("PRAGMA table_info(signup_requests)").all() as Array<{ name: string }>).some(column => column.name === "sso")) connection.exec("ALTER TABLE signup_requests ADD COLUMN sso TEXT");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(46, new Date().toISOString());
  })();
  const failuresVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (failuresVersion.version < 47) connection.transaction(() => {
    // Accounts a model server tried for a reply and that failed (LMFuseFramework routing), as JSON.
    if (!(connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some(column => column.name === "provider_failures")) connection.exec("ALTER TABLE messages ADD COLUMN provider_failures TEXT");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(47, new Date().toISOString());
  })();
  // Scheduled tasks: agent schedules grow into tasks that can also wake a normal chat, repeat on a calendar or cron
  // rule, run only while a condition holds and end by themselves. Only new columns and a new table.
  const scheduledTasksVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (scheduledTasksVersion.version < 48) connection.transaction(() => {
    const columns = (connection.prepare("PRAGMA table_info(agent_schedules)").all() as Array<{ name: string }>).map(column => column.name);
    const add = (name: string, definition: string) => { if (!columns.includes(name)) connection.exec(`ALTER TABLE agent_schedules ADD COLUMN ${name} ${definition}`); };
    add("target", "TEXT NOT NULL DEFAULT 'agent'");
    add("conversation_id", "TEXT");
    add("source_conversation_id", "TEXT");
    add("mode", "TEXT NOT NULL DEFAULT 'prompt'");
    add("rule", "TEXT");
    add("time_zone", "TEXT");
    add("run_condition", "TEXT");
    add("stop_condition", "TEXT");
    add("ends_at", "TEXT");
    add("max_runs", "INTEGER");
    add("run_count", "INTEGER NOT NULL DEFAULT 0");
    add("notify", "INTEGER NOT NULL DEFAULT 1");
    add("tool_state", "TEXT");
    add("memo", "TEXT");
    add("last_status", "TEXT");
    add("last_error", "TEXT");
    add("end_reason", "TEXT");
    add("defer_count", "INTEGER NOT NULL DEFAULT 0");
    connection.exec(`
      CREATE TABLE IF NOT EXISTS schedule_runs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        schedule_id TEXT NOT NULL,
        conversation_id TEXT,
        user_message_id TEXT,
        assistant_message_id TEXT,
        status TEXT NOT NULL,
        note TEXT,
        error TEXT,
        started_at TEXT NOT NULL,
        finished_at TEXT
      );
      CREATE INDEX IF NOT EXISTS schedule_runs_schedule_idx ON schedule_runs(schedule_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS schedule_runs_conversation_idx ON schedule_runs(conversation_id, seq);
      CREATE INDEX IF NOT EXISTS schedule_runs_user_idx ON schedule_runs(user_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS agent_schedules_conversation_idx ON agent_schedules(conversation_id);`);
    // The scheduled task a chat message came from, as JSON ({ id, title, runId, mode }).
    if (!(connection.prepare("PRAGMA table_info(messages)").all() as Array<{ name: string }>).some(column => column.name === "scheduled_task")) connection.exec("ALTER TABLE messages ADD COLUMN scheduled_task TEXT");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(48, new Date().toISOString());
  })();
  // Requests a computer received, for its dashboard. A new table only, as above.
  const computerCallsVersion = connection.prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").get() as { version: number };
  if (computerCallsVersion.version < 49) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE IF NOT EXISTS computer_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        connection_id TEXT NOT NULL REFERENCES mcp_connections(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT '',
        tool TEXT NOT NULL,
        ok INTEGER NOT NULL,
        duration_ms INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS computer_calls_connection_idx ON computer_calls(connection_id, id);`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(49, new Date().toISOString());
  })();
  // The account's toolbox (lib/toolbox.ts): default levels and the places of removed tools. Only a new table and new
  // nullable columns. Checked by its own number, since later migrations may have been recorded first.
  if (!connection.prepare("SELECT 1 FROM schema_migrations WHERE version = 50").get()) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE IF NOT EXISTS toolbox_entries (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tool_id TEXT NOT NULL,
        kind TEXT,
        name TEXT,
        address TEXT,
        level TEXT,
        policies TEXT,
        removed_at TEXT,
        PRIMARY KEY (user_id, tool_id)
      );`);
    const add = (table: string, name: string, type: string) => { if (!(connection.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some(column => column.name === name)) connection.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type};`); };
    add("agent_schedules", "tool_levels", "TEXT");
    add("agent_schedules", "storage_folder", "TEXT");
    add("computer_setups", "replacement", "TEXT");
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(50, new Date().toISOString());
  })();
  // Folders of the private storage. New tables only, so an earlier version still opens this database. The check is for
  // this very migration: 50 and 51 come from separate work and may arrive in either order.
  if (!connection.prepare("SELECT 1 FROM schema_migrations WHERE version = 51").get()) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE IF NOT EXISTS drive_folders (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        parent_id TEXT REFERENCES drive_folders(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS drive_folders_name_idx ON drive_folders(user_id, COALESCE(parent_id, ''), name_key);
      CREATE INDEX IF NOT EXISTS drive_folders_parent_idx ON drive_folders(parent_id);
      CREATE TABLE IF NOT EXISTS drive_files (
        upload_id TEXT PRIMARY KEY REFERENCES uploads(id) ON DELETE CASCADE,
        folder_id TEXT NOT NULL REFERENCES drive_folders(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS drive_files_folder_idx ON drive_files(folder_id);
      -- No references on purpose, as losing a row means full access: a chat whose folder was deleted must keep having
      -- none, and saving a chat deletes and inserts its row, which would cascade. setChatFolder clears up after chats.
      CREATE TABLE IF NOT EXISTS conversation_folders (
        conversation_id TEXT PRIMARY KEY,
        folder_id TEXT NOT NULL,
        access TEXT NOT NULL CHECK (access IN ('read', 'write'))
      );`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(51, new Date().toISOString());
  })();
  // Personalization: what ordinary chats remember about the person, and what each chat keeps for itself (its switches, the
  // system prompts it was given, the memories it was told). New tables only, so an earlier version still opens this database.
  if (!connection.prepare("SELECT 1 FROM schema_migrations WHERE version = 52").get()) connection.transaction(() => {
    connection.exec(`
      CREATE TABLE IF NOT EXISTS user_memories (
        id TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, id)
      );
      -- No reference to conversations: saving a chat deletes and inserts its row, which would cascade.
      CREATE TABLE IF NOT EXISTS conversation_personal (
        conversation_id TEXT PRIMARY KEY,
        switches TEXT,
        prompts TEXT,
        memory TEXT
      );`);
    connection.prepare("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (?, ?)").run(52, new Date().toISOString());
  })();
  runMigrations(connection);
  return connection;
}

function workspaceStorageDefaults(connection: Database.Database): { storage?: number; trash?: number } {
  try {
    const row = connection.prepare("SELECT value FROM app_config WHERE id = 1").get() as { value: string } | undefined;
    const settings = row ? JSON.parse(row.value)?.userStorageSettings : undefined;
    const valid = (value: unknown, max: number) => Number.isSafeInteger(value) && Number(value) >= 1024 ** 2 && Number(value) <= max ? Number(value) : undefined;
    return { storage: valid(settings?.defaultQuotaBytes, 10 * 1024 ** 4), trash: valid(settings?.defaultTrashQuotaBytes, 20 * 1024 ** 4) };
  } catch { return {}; }
}

export const db = globalThis.neuralChatDatabase ?? openDatabase();
globalThis.neuralChatDatabase = db;

export function storageMigrationCompleted(name: string) {
  return Boolean(db.prepare("SELECT 1 FROM storage_migrations WHERE name = ?").get(name));
}

export function completeStorageMigration(name: string) {
  db.prepare("INSERT OR IGNORE INTO storage_migrations(name, completed_at) VALUES (?, ?)").run(name, new Date().toISOString());
}
