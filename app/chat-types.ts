"use client";

import type { StoredAttachment, StoredMessage } from "@/lib/types";
import type { ToolProviderManifest } from "@/lib/tools/catalog";
import { DEFAULT_TOOL_STATE, type StorageFolder, type ToolState } from "@/lib/tools/state";
import type { Ask } from "@/lib/open-chat";
import { createContext } from "react";

/** What a message goes out with, as chosen when it was sent. */
export type CompletionOptions = { modelId: string; aliasBaseModelId?: string; reasoningPresetId?: string; tools: ToolState };
/** A message of the person on its way to the model, at once or after the reply that is running. */
export type QueuedPrompt = CompletionOptions & {
  id: string;
  content: string;
  attachments: StoredAttachment[];
  /** Only for the model: what a pressed button of a generated UI says. */
  contextPrefix?: string;
  /** The chat this message opens, for one that is not sent into a chat. */
  start: (message: StoredMessage, request: { modelId: string; reasoningPresetId?: string }) => Ask;
  /** How often it had to wait for a reply of another tab or a task. */
  tries?: number;
};
/** The composer's tool menu: every provider offered to this account and this chat's switches for them. */
export type ToolMenu = { state: ToolState; providers: ToolProviderManifest[]; setEnabled: (manifest: ToolProviderManifest, value: boolean) => void; setOption: (manifest: ToolProviderManifest, key: string, value: boolean | number) => void; setFunctions: (manifest: ToolProviderManifest, names: string[]) => void; pickFolder: () => void; setFolder: (folder: StorageFolder | undefined) => void };
export const ToolMenuContext = createContext<ToolMenu>({ state: DEFAULT_TOOL_STATE, providers: [], setEnabled: () => undefined, setOption: () => undefined, setFunctions: () => undefined, pickFolder: () => undefined, setFolder: () => undefined });
