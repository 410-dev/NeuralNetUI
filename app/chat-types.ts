"use client";

import type { ChatWaitPhase, StoredAttachment, StoredMessage } from "@/lib/types";
import type { ToolProviderManifest } from "@/lib/tools/catalog";
import { DEFAULT_TOOL_STATE, type StorageFolder, type ToolState } from "@/lib/tools/state";
import type { RepetitionFinding } from "@/lib/repetition";
import { createContext } from "react";

export type MessageRevision = { messageId: string; branchId: string; updatedAt: string };
export type QueuedPrompt = {
  id: string;
  content: string;
  attachments: StoredAttachment[];
  modelId: string;
  aliasBaseModelId?: string;
  reasoningPresetId?: string;
  tools: ToolState;
};
export type CompletionOptions = Omit<QueuedPrompt, "id" | "content" | "attachments">;
export type ChatJobSnapshot = { conversationId: string; branchId: string; status: "running" | "waiting" | "completed" | "stopped" | "error"; message: StoredMessage; error?: string; errorInCard?: boolean; waitPhase?: ChatWaitPhase; waitProgress?: number; repetition?: RepetitionFinding; waitPhaseStartedAt?: number; serverTime?: number };
/** The composer's tool menu: every provider offered to this account and this chat's switches for them. */
export type ToolMenu = { state: ToolState; providers: ToolProviderManifest[]; setEnabled: (manifest: ToolProviderManifest, value: boolean) => void; setOption: (manifest: ToolProviderManifest, key: string, value: boolean | number) => void; setFunctions: (manifest: ToolProviderManifest, names: string[]) => void; pickFolder: () => void; setFolder: (folder: StorageFolder | undefined) => void };
export const ToolMenuContext = createContext<ToolMenu>({ state: DEFAULT_TOOL_STATE, providers: [], setEnabled: () => undefined, setOption: () => undefined, setFunctions: () => undefined, pickFolder: () => undefined, setFolder: () => undefined });
