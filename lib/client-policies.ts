"use client";
import { useSyncExternalStore } from "react";
import type { EffectivePolicies } from "./policies";

/** The signed-in account's policies, for dialogs far from the configuration. The server enforces them; this only hides what would be refused. */
const OPEN: EffectivePolicies = { chatsCountTowardStorage: true, allowChatExport: true, allowStorageExport: true, allowStorageDownload: true, showTrash: false, signup: "blocked" };
let current = OPEN;
const listeners = new Set<() => void>();
export function setUserPolicies(next: EffectivePolicies | undefined) { const value = next || OPEN; if (JSON.stringify(value) === JSON.stringify(current)) return; current = value; for (const listener of listeners) listener(); }
export const useUserPolicies = () => useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => current, () => OPEN);
