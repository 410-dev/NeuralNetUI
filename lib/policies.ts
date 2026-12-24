import type { AppConfig, UserRole } from "./types";

/**
 * Workspace rules an administrator sets in Settings > Policies. The three "allow" rules may be left to follow
 * organization mode (null): allowed normally, not allowed in an organization.
 */
export type SignupMode = "blocked" | "request" | "open";
export type WorkspacePolicies = { chatsCountTowardStorage: boolean; allowChatExport: boolean | null; allowStorageExport: boolean | null; allowStorageDownload: boolean | null; showTrash: boolean; signup: SignupMode };
export type EffectivePolicies = { chatsCountTowardStorage: boolean; allowChatExport: boolean; allowStorageExport: boolean; allowStorageDownload: boolean; showTrash: boolean; signup: SignupMode };
export const DEFAULT_POLICIES: WorkspacePolicies = { chatsCountTowardStorage: true, allowChatExport: null, allowStorageExport: null, allowStorageDownload: null, showTrash: false, signup: "blocked" };

export function effectivePolicies(config: Pick<AppConfig, "organizationMode"> & { policies?: WorkspacePolicies }): EffectivePolicies {
  const policies = { ...DEFAULT_POLICIES, ...config.policies }, open = config.organizationMode !== true;
  return { ...policies, allowChatExport: policies.allowChatExport ?? open, allowStorageExport: policies.allowStorageExport ?? open, allowStorageDownload: policies.allowStorageDownload ?? open };
}
/** The rules as they apply to one account: administrators are not kept from exporting or downloading. */
export function policiesFor(config: Parameters<typeof effectivePolicies>[0], role: UserRole): EffectivePolicies {
  const policies = effectivePolicies(config);
  return role === "user" ? policies : { ...policies, allowChatExport: true, allowStorageExport: true, allowStorageDownload: true };
}
