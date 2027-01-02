import { db } from "./database";

declare global {
  var neuralRetentionTimer: ReturnType<typeof setInterval> | undefined;
  var neuralRetentionRun: Promise<void> | undefined;
  var neuralLeftoversAt: number | undefined;
}
const LEFTOVERS_EVERY_MS = 3600_000;

/** What a crash or a closed tab left behind, once at the start and then every hour. */
async function removeLeftovers() {
  if (Date.now() - (globalThis.neuralLeftoversAt ?? 0) < LEFTOVERS_EVERY_MS) return;
  globalThis.neuralLeftoversAt = Date.now();
  const [{ cleanupWorkFolders }, { cleanupLostUploads }, { cleanupStorageUploadSessions }, { removeOrphanedPersonal }, { removeOrphanedChatFolders }] = await Promise.all([import("./document-processing"), import("./upload-cleanup"), import("./storage-chunk-upload"), import("./personal-store"), import("./drive-tree")]);
  await cleanupWorkFolders(); await cleanupStorageUploadSessions(); await cleanupLostUploads(); removeOrphanedPersonal(); removeOrphanedChatFolders();
}

export function runRetentionMaintenance() {
  globalThis.neuralRetentionRun ??= (async () => {
    const [{ readConfig }, { discardTemporaryConversations, purgeTrash }] = await Promise.all([import("./config"), import("./conversations")]);
    const config = await readConfig(), users = db.prepare("SELECT id FROM users").all() as Array<{ id: string }>;
    for (const user of users) { await purgeTrash(user.id, config.userStorageSettings.trashRetentionDays); await discardTemporaryConversations(user.id); }
    await removeLeftovers();
    await (await import("./lmf-maintenance")).sweepLmfSessions();
  })().catch(error => console.error("Retention maintenance failed", error)).finally(() => { globalThis.neuralRetentionRun = undefined; });
  return globalThis.neuralRetentionRun;
}

export function ensureRetentionMaintenanceScheduled() {
  if (globalThis.neuralRetentionTimer) return;
  void runRetentionMaintenance();
  const timer = setInterval(() => void runRetentionMaintenance(), 60_000);
  timer.unref?.(); globalThis.neuralRetentionTimer = timer;
}
