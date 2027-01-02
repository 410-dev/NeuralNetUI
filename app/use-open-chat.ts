"use client";

import { useMemo, useRef, useState } from "react";
import { forgetStoredChats } from "@/lib/browser-store";
import { createClientId } from "@/lib/client-id";
import { readServerEvents } from "@/lib/client-events";
import { ConversationSaveError, saveChange } from "@/lib/client-persistence";
import { ClientResponseError, readApiResponse } from "@/lib/client-response";
import { normalizeContextState, type ContextState } from "@/lib/context-state";
import type { CompactCommand } from "@/lib/compact-command";
import {
  askNext, branchOf, chatMovedOn, echoOf, isFinished, messagesOf, normalizeConversationRevisions, openEchoes, regenerate,
  switchBranch, withCompaction, withReply, type Ask, type ChatChange, type ChatJobSnapshot, type Echo, type MissingTool,
} from "@/lib/open-chat";
import type { RepetitionFinding } from "@/lib/repetition";
import type { ChatWaitPhase, Conversation, Locale, MessageStep, StoredAttachment, StoredMessage } from "@/lib/types";
import { USAGE_REFRESH_EVENT } from "@/lib/usage-popover";
import type { CopySet } from "./chat-copy";
import { serverClock } from "./chat-parts";
import type { CompletionOptions, QueuedPrompt } from "./chat-types";

const now = () => new Date().toISOString();
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const textOf = (caught: unknown) => caught instanceof Error ? caught.message : String(caught);
type CompactionStep = Extract<MessageStep, { kind: "compaction" }>;

/** What a request says besides the chat: the model it goes to and the tools, prompts and switches that go along. */
export type ChatRequest = { modelId: string; aliasBaseModelId?: string; reasoningPresetId?: string; body: Record<string, unknown> };
export type OpenChatHandlers = {
  c: CopySet; locale: Locale;
  /** The request for these options, or for what is chosen on screen; undefined without a usable model. */
  request: (options?: CompletionOptions) => ChatRequest | undefined;
  onError: (message: string) => void;
  onNotice: (message: string) => void;
  /** Text that was not sent goes back into the composer. */
  onUnsent: (prompts: Array<{ content: string; attachments: StoredAttachment[] }>) => void;
  /** A new chat is stored and has its own address now. */
  onCreated: (chat: Conversation) => void;
  onHistoriesChanged: () => Promise<void>;
  onSignedOut: () => void;
  onSnapshot: (snapshot: ChatJobSnapshot, ownReply: boolean) => void;
  onAsked: (request: ChatRequest, chatId: string) => void;
  onAnswered: (request: ChatRequest, chatId: string) => void;
  onContextState: (key: string, state: ContextState) => void;
};

/**
 * The chat on screen: loading, changing, sending, the queue, following a reply and saving.
 *
 * - `conversation` is the only copy. Messages are read from it, and every change is a function of it (lib/open-chat.ts).
 * - `openRef` holds one AbortController for as long as the same chat stays open. Whatever was started for it takes the
 *   signal along and looks at it after each await: once it is aborted, the screen belongs to another chat.
 * - Saves go one after another, each on top of what the one before left.
 * - A page saves with the revision it loaded. On "stale" the change is made again on the newer chat (saveChange); on
 *   "replying" the message waits in the queue for the other reply.
 */
export function useOpenChat(handlers: OpenChatHandlers) {
  const handlersRef = useRef(handlers); handlersRef.current = handlers;
  const on = () => handlersRef.current;
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const currentRef = useRef<Conversation | null>(null);
  const openRef = useRef<AbortController>(undefined); openRef.current ??= new AbortController();
  const loadRef = useRef<AbortController>(undefined);
  const followRef = useRef<AbortController>(undefined);
  const [isGenerating, setIsGenerating] = useState(false), generatingRef = useRef(false);
  /** The reply being written; an echo or nothing at all may stand below it. */
  const [liveReplyId, setLiveReplyId] = useState("");
  const [pendingWait, setPendingWait] = useState<{ messageId: string; phase: ChatWaitPhase; progress?: number; startedAt?: number } | null>(null);
  const [repetition, setRepetition] = useState<{ messageId: string; finding: RepetitionFinding } | null>(null);
  /** Kept after the reply has ended, until the next one or another chat: it is not part of the stored message. */
  const [missingTools, setMissingTools] = useState<{ messageId: string; tools: MissingTool[] }>();
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([]), queueRef = useRef<QueuedPrompt[]>([]);
  const [echoes, setEchoes] = useState<Echo[]>([]);
  /** A /compact in progress (or finished without a reply to keep it on), shown below the thread. */
  const [compaction, setCompaction] = useState<{ key: string; live: boolean; step: CompactionStep }>(), compactionRef = useRef<{ key: string; live: boolean }>(undefined);
  const retryRef = useRef(""), ownReplyRef = useRef(""), refreshingRef = useRef(false);
  const savesRef = useRef(0), lastSaveRef = useRef<Promise<unknown>>(Promise.resolve());

  const signal = () => openRef.current!.signal;
  function show(chat: Conversation | null) {
    currentRef.current = chat; setConversation(chat);
    setEchoes(current => { if (!current.length) return current; const open = openEchoes(messagesOf(chat), current); return open.length === current.length ? current : open; });
  }
  function generating(value: boolean) { generatingRef.current = value; setIsGenerating(value); }
  function replaceQueue(next: QueuedPrompt[]) { queueRef.current = next; setQueuedPrompts(next); }
  function idle() { generating(false); setLiveReplyId(""); setPendingWait(null); setRepetition(null); }
  function showCompaction(next: { key: string; live: boolean; step: CompactionStep } | undefined) { compactionRef.current = next; setCompaction(next); }
  const keyOf = (chat: Conversation | null) => chat ? `${chat.id}:${branchOf(chat)?.id}` : "";
  const compacting = () => Boolean(compactionRef.current?.live && compactionRef.current.key.split(":")[0] === currentRef.current?.id);
  /** A reply or a /compact works on this chat: a message waits for it, and other changes are refused. */
  const busy = () => generatingRef.current || compacting();

  /** Says what went wrong; after the end of the session that is the sign-in screen. */
  function report(caught: unknown) {
    on().onError(textOf(caught));
    if ((caught instanceof ClientResponseError || caught instanceof ConversationSaveError) && caught.status === 401) on().onSignedOut();
  }

  async function load(id: string, stop?: AbortSignal) {
    const response = await fetch(`/api/conversations/${encodeURIComponent(id)}`, { cache: "no-store", signal: stop });
    return normalizeConversationRevisions(await readApiResponse<Conversation>(response, on().locale));
  }

  /** Puts another chat (or none) on the screen. What was still queued for the old one goes back into the composer. */
  function replace(chat: Conversation | null, discard = false) {
    const previous = currentRef.current, unsent = queueRef.current;
    if (chat && previous?.id === chat.id) { if (!generatingRef.current && !savesRef.current) show(chat); return; }
    openRef.current!.abort(); openRef.current = new AbortController(); followRef.current?.abort(); followRef.current = undefined;
    idle(); retryRef.current = ""; setEchoes([]); setMissingTools(undefined); replaceQueue([]);
    show(chat);
    if (unsent.length && !discard) on().onUnsent(unsent);
    // A temporary chat ends when the page leaves it. One that is still being created is removed by ask() below.
    if (previous?.temporary && previous.revision !== undefined) void removeTemporary(previous.id);
  }
  const removeTemporary = (id: string) => { forgetStoredChats([id]); return fetch(`/api/conversations/${encodeURIComponent(id)}`, { method: "DELETE", keepalive: true }).catch(() => undefined); };

  /** Empties the screen for a new chat; an answer to an earlier click does not come back over it. */
  function close(discard = false) { loadRef.current?.abort(); replace(null, discard); }

  /** Opens a saved chat; the one on screen stays, with its reply, until the new one is there. The last click wins. */
  async function open(id: string, arrived: (chat: Conversation) => void, branchId?: string): Promise<"opened" | "missing" | "overtaken"> {
    loadRef.current?.abort(); const request = loadRef.current = new AbortController();
    let chat: Conversation;
    try { chat = await load(id, request.signal); }
    catch (caught) {
      if (request.signal.aborted) return "overtaken";
      if (caught instanceof ClientResponseError && caught.status === 404) return "missing";
      if (caught instanceof ClientResponseError && caught.status === 401) on().onSignedOut();
      throw caught;
    }
    if (request.signal.aborted) return "overtaken";
    replace(chat); arrived(chat);
    if (branchId && branchId !== chat.activeBranchId && !await change(chat => switchBranch(chat, branchId, now()))) return "opened";
    void follow(true);
    return "opened";
  }

  /** Shows a chat the caller loaded, as the same open chat (the agent's, which arrives with its state). */
  function adopt(chat: Conversation) { if (!savesRef.current) show(chat); }

  /** Runs a save after the ones before it. `work` gets the chat as they left it, or `chat` when another one is open. */
  function saving<T>(chat: Conversation | null, work: (chat: Conversation | null) => Promise<T>): Promise<T> {
    const stop = signal(); savesRef.current += 1;
    const run = lastSaveRef.current.then(() => work(stop.aborted ? chat : currentRef.current));
    lastSaveRef.current = run.catch(() => undefined);
    return run.finally(() => { savesRef.current -= 1; });
  }

  /** Saves a change that needs no answer from the model. False when it was refused; the screen then shows the stored chat. */
  async function change(make: ChatChange): Promise<boolean> {
    const before = currentRef.current, stop = signal(); if (!before || generatingRef.current) return false;
    let shown: Conversation | undefined;
    try {
      const { saved } = await saving(before, chat => saveChange(chat, chat => { const next = chat && make(chat); return next ? { chat: next } : undefined; }, {
        load, gone: on().c.chatChangedElsewhere, onMade: made => { if (!stop.aborted) show(shown = made.chat); },
      }));
      // Another change may have been made on screen meanwhile: it keeps its place and goes on with the new revision.
      if (!stop.aborted) show(currentRef.current === shown ? saved : { ...currentRef.current!, revision: saved.revision, updatedAt: saved.updatedAt });
      void on().onHistoriesChanged().catch(() => undefined);
      return true;
    } catch (caught) {
      if (stop.aborted) { report(caught); return false; }
      show((caught as { current?: Conversation }).current ?? before);
      if (caught instanceof ConversationSaveError && caught.code === "replying") { on().onError(on().c.chatReplyingElsewhere); await reload(stop); void follow(true); }
      else report(caught);
      return false;
    }
  }

  /** Shows the stored chat; what is there stays when it cannot be read. */
  async function reload(stop: AbortSignal) {
    const id = currentRef.current?.id; if (!id) return false;
    const latest = await load(id, stop).catch(() => undefined);
    if (latest && !stop.aborted) show(latest);
    return Boolean(latest);
  }

  /**
   * Makes a change, saves it and asks the model for the reply to it. `prompt` is the person's text in it, which is
   * never lost: it waits in the queue while another reply runs, or goes back into the composer.
   */
  async function ask(make: (chat: Conversation | null, request: ChatRequest) => Ask | undefined, options?: CompletionOptions, prompt?: { content: string; attachments: StoredAttachment[]; queued?: QueuedPrompt }) {
    const stop = signal(), { c } = on();
    const request = on().request(options);
    if (!request) { on().onError(c.noModel); if (prompt) on().onUnsent([prompt]); return; }
    const reply: StoredMessage = { id: createClientId("assistant"), role: "assistant", content: "", reasoning: "", createdAt: now() };
    const withPlaceholder = (chat: Conversation, made: Ask) => withReply(chat, made.branchId, { ...reply, revisionGroupId: made.revisionGroupId });
    /** What cannot go out now, with everything that was waiting behind it. */
    const giveBack = (unsent: typeof prompt) => {
      const waiting = stop.aborted ? [] : queueRef.current; if (waiting.length) replaceQueue([]);
      const prompts = [...(unsent ? [unsent] : []), ...waiting]; if (prompts.length) on().onUnsent(prompts);
    };
    generating(true); setLiveReplyId(reply.id); setPendingWait({ messageId: reply.id, phase: "preparing-response" }); on().onError("");
    let made: Ask, saved: Conversation, created = false;
    try {
      ({ made, saved } = await saving(currentRef.current, chat => saveChange(chat, chat => make(chat && { ...chat, modelId: request.modelId, reasoningPresetId: request.reasoningPresetId }, request), {
        load, gone: c.chatChangedElsewhere, onMade: made => { created ||= made.chat.revision === undefined; if (!stop.aborted) show(withPlaceholder(made.chat, made)); },
      })));
    } catch (caught) {
      if (stop.aborted) { report(caught); giveBack(prompt); return; }
      idle(); show((caught as { current?: Conversation | null }).current ?? null);
      if (caught instanceof ConversationSaveError && caught.code === "replying") await waitForOther(stop, prompt);
      else { report(caught); giveBack(prompt); }
      return;
    }
    const left = stop.aborted;
    if (left && saved.temporary) { void removeTemporary(saved.id); return; }
    if (!left) { show(withPlaceholder(saved, made)); if (created) on().onCreated(saved); on().onAsked(request, saved.id); }
    void on().onHistoriesChanged().catch(() => undefined);
    ownReplyRef.current = reply.id;
    // Once it is saved the question is asked, also when the person has gone on to another chat.
    const asked = branchOf(saved, made.branchId)?.messages || [];
    try {
      const response = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        ...request.body, conversationId: saved.id, branchId: made.branchId, assistantMessageId: reply.id, revisionGroupId: made.revisionGroupId,
        modelId: request.modelId, aliasBaseModelId: request.aliasBaseModelId, reasoningPresetId: request.reasoningPresetId,
        messages: asked.map(message => ({ id: message.id, role: message.role, content: message.content, ...(message.contextPrefix ? { contextPrefix: message.contextPrefix } : {}), reasoning_content: message.reasoning, toolEvents: message.toolEvents, attachments: message.attachments?.map(({ id }) => ({ id })) })),
      }) });
      const snapshot = await readApiResponse<Partial<ChatJobSnapshot>>(response, on().locale);
      // The reply of another tab started first: this one was not taken.
      if (snapshot.message && snapshot.message.id !== reply.id) throw new ClientResponseError(c.chatReplyingElsewhere, 409, "replying");
    } catch (caught) {
      if (stop.aborted) return;
      idle(); show(saved);
      if (caught instanceof ClientResponseError && caught.code === "replying") await waitForOther(stop, prompt, true);
      else { report(caught); giveBack(undefined); }
      return;
    }
    // Left and opened again meanwhile: the chat was loaded before this reply existed.
    if (stop.aborted) { if (currentRef.current?.id === saved.id) void follow(true); return; }
    await follow();
    if (!stop.aborted) on().onAnswered(request, saved.id);
  }

  /** Another reply runs in this chat: the message goes to the front of the queue, which is sent when that one ends. */
  async function waitForOther(stop: AbortSignal, prompt?: { content: string; attachments: StoredAttachment[]; queued?: QueuedPrompt }, stored = false) {
    const tries = (prompt?.queued?.tries || 0) + 1;
    // A message the chat already holds is not handed back: it would be there twice. It can be asked again from its place.
    if (!prompt?.queued || tries > 15) { on().onError(on().c.chatReplyingElsewhere); if (prompt && !stored) on().onUnsent([prompt]); }
    else replaceQueue([{ ...prompt.queued, tries }, ...queueRef.current]);
    await reload(stop);
    // A /compact of another tab, or a scheduled run that is just ending, holds the chat without a reply to follow.
    if (tries > 1) await pause(Math.min(1000 * tries, 5000));
    if (!stop.aborted) void follow(true);
  }

  /**
   * Follows the reply being written in the open chat until it ends, over lost connections, then loads the stored chat
   * and sends what was queued. `quiet`: there may be none.
   */
  async function follow(quiet = false) {
    const open = signal(), id = currentRef.current?.id;
    if (!id || quiet && followRef.current) return;
    followRef.current?.abort();
    const own = followRef.current = new AbortController(), stop = own.signal;
    let last: ChatJobSnapshot | undefined, failures = 0;
    try {
      while (!stop.aborted && !(last && isFinished(last))) {
        try {
          const response = await fetch(`/api/chat/${encodeURIComponent(id)}`, { signal: stop, cache: "no-store" });
          if (response.status === 401) { on().onSignedOut(); return; }
          if (response.status === 403) { await readApiResponse(response, on().locale).catch(caught => on().onError(textOf(caught))); return; }
          if (response.status === 404) break;
          if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
          for await (const { data } of readServerEvents(response.body)) {
            if (stop.aborted) return;
            if (data === "[DONE]") continue;
            const next = JSON.parse(data) as ChatJobSnapshot; failures = 0;
            // A reply that had ended before the chat was opened is in the stored chat, perhaps changed since.
            if (last || !quiet || !isFinished(next)) receive(next);
            last = next;
            if (isFinished(next)) break;
          }
          if (!last || !isFinished(last)) throw new Error("The connection ended.");
        } catch {
          if (stop.aborted) return;
          failures += 1; await pause(Math.min(900 * 2 ** (failures - 1), 10_000));
        }
      }
      if (stop.aborted) return;
      // A routing model whose accounts all failed: the card above the reply already says which and why.
      if (last?.error && !last.errorInCard) on().onError(last.error);
      if (last) window.dispatchEvent(new Event(USAGE_REFRESH_EVENT));
      // What was received stays on screen when the stored chat cannot be read; the next save finds out what is missing.
      if (last || !quiet) {
        if (!await reload(open) && !last && !stop.aborted) on().onError(on().c.chatJobMissing);
        void on().onHistoriesChanged().catch(() => undefined);
      }
    } finally {
      if (followRef.current === own) { followRef.current = undefined; if (!open.aborted && (last || !quiet)) idle(); }
    }
    if (!stop.aborted) settle();
  }

  function receive(next: ChatJobSnapshot) {
    const running = !isFinished(next);
    if (next.serverTime) serverClock.offset = Date.now() - next.serverTime;
    if (running) { generating(true); setLiveReplyId(next.message.id); }
    setPendingWait(next.waitPhase ? { messageId: next.message.id, phase: next.waitPhase, progress: next.waitProgress, startedAt: next.waitPhaseStartedAt === undefined ? undefined : next.waitPhaseStartedAt + serverClock.offset } : null);
    setRepetition(running && next.repetition ? { messageId: next.message.id, finding: next.repetition } : null);
    setMissingTools(current => next.unavailableTools?.length ? current?.messageId === next.message.id && current.tools.length === next.unavailableTools.length ? current : { messageId: next.message.id, tools: next.unavailableTools } : current);
    if (currentRef.current) show(withReply(currentRef.current, next.branchId, next.message));
    on().onSnapshot(next, ownReplyRef.current === next.message.id);
  }

  /** After a reply or a /compact: the retry the person asked for, or the next queued message. */
  function settle() {
    if (busy()) return;
    const retry = retryRef.current, [next, ...rest] = queueRef.current; retryRef.current = "";
    if (retry) {
      const messages = messagesOf(currentRef.current);
      // Nothing may have been kept of the stopped reply: then its request is asked again.
      const target = messages.find(message => message.id === retry) ?? messages.findLast(message => message.role === "user");
      if (target) { regenerateMessage(target.id); return; }
    }
    if (!next) return;
    replaceQueue(rest); sendPrompt(next);
  }

  function sendPrompt(prompt: QueuedPrompt) {
    const message: StoredMessage = { id: prompt.id, role: "user", content: prompt.content, attachments: prompt.attachments, createdAt: now(), ...(prompt.contextPrefix ? { contextPrefix: prompt.contextPrefix } : {}) };
    const branchId = branchOf(currentRef.current)?.id;
    void ask((chat, request) => chat ? askNext(chat, { branchId, message, modelId: request.modelId, reasoningPresetId: request.reasoningPresetId, stamp: now() }) : prompt.start(message, request),
      prompt, { content: prompt.content, attachments: prompt.attachments, queued: prompt });
  }

  /** Sends the person's message now, or after the reply or /compact that is going on. */
  function send(prompt: QueuedPrompt) {
    if (!busy() && !queueRef.current.length) { sendPrompt(prompt); return; }
    replaceQueue([...queueRef.current, prompt]); settle();
  }

  /** Changes the chat and asks for the reply to the change, unless something is going on in it. */
  function changeAndAsk(make: (chat: Conversation) => Ask | undefined, prompt?: { content: string; attachments: StoredAttachment[] }) {
    if (compacting()) { on().onError(on().c.compactBusy); if (prompt) on().onUnsent([prompt]); return; }
    if (!generatingRef.current) void ask(chat => chat ? make(chat) : undefined, undefined, prompt);
  }
  function regenerateMessage(messageId: string) {
    const { c } = on(), request = messagesOf(currentRef.current).find(message => message.id === messageId)?.role === "user";
    const fork = { messageId, branchId: createClientId("branch"), name: request ? c.branchRegeneratedRequest : c.branchRegeneratedResponse, stamp: now() };
    changeAndAsk(chat => regenerate(chat, fork));
  }

  const stop = async () => { const id = currentRef.current?.id; if (id) await fetch(`/api/chat/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => undefined); };
  /** Stops the reply; `retryId` asks for the same reply again once the stop has settled. */
  async function stopReply(retryId = "") { retryRef.current = retryId; setRepetition(null); await stop(); }

  /** Another tab, a device or a scheduled run may have written into the chat: shows that while nothing goes on here. */
  async function refresh(pulse: { updatedAt?: string; scheduledSeq?: number; busy?: boolean; scheduledBusy?: boolean }) {
    const chat = currentRef.current, stop = signal();
    const occupied = () => stop.aborted || generatingRef.current || savesRef.current > 0 || Boolean(followRef.current);
    if (!chat || chat.revision === undefined || refreshingRef.current || occupied()) return;
    const running = pulse.busy || pulse.scheduledBusy;
    if (!running && !chatMovedOn(chat, pulse)) return;
    refreshingRef.current = true;
    try {
      const latest = await load(chat.id, stop).catch(() => undefined);
      if (!latest || occupied() || currentRef.current !== chat) return;
      show(latest);
      if (running) void follow(true);
      void on().onHistoriesChanged().catch(() => undefined);
    } finally { refreshingRef.current = false; }
  }

  /**
   * /compact and /compact summarize: compact this branch's context now instead of sending a message. The work streams
   * into a compaction block at the end of the thread (thinking and summary as they are written, then the time and
   * the tokens saved), and the finished block is kept on the last reply. Messages sent meanwhile wait in the queue.
   */
  async function compact(mode: CompactCommand, model: { modelId?: string; aliasBaseModelId?: string }) {
    const { c, locale } = on(), chat = currentRef.current, branch = branchOf(chat);
    if (!chat || !branch?.messages.length) { on().onError(c.compactNothing); return; }
    if (generatingRef.current || compactionRef.current?.live) { on().onError(c.compactBusy); return; }
    const key = keyOf(chat); let step: CompactionStep = { kind: "compaction", startedAt: Date.now() - serverClock.offset };
    on().onError(""); on().onNotice("");
    showCompaction({ key, live: true, step });
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(chat.id)}/compact`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ branchId: branch.id, mode, ...model }) });
      if (!response.ok || !response.body) await readApiResponse(response, locale);
      type Done = { state: unknown; method: "drop" | "summary" | "none"; savedTokens: number; seconds: number; startedAt: number; summary?: string; reasoning?: string };
      let done: Done | undefined;
      for await (const { event, data } of readServerEvents(response.body!)) {
        const payload = JSON.parse(data);
        if (event === "update") { step = { ...step, ...(payload.summary ? { summary: payload.summary } : {}), ...(payload.reasoning ? { reasoning: payload.reasoning } : {}) }; showCompaction({ key, live: true, step }); }
        else if (event === "error") throw new Error(payload.error || c.compactFailed);
        else if (event === "done") done = payload as Done;
      }
      if (!done) throw new Error(c.compactFailed);
      // The server has kept the smaller context. What is left is the block in the transcript, if its chat is still here.
      const here = currentRef.current?.id === chat.id;
      if (here) on().onContextState(key, normalizeContextState(done.state));
      showCompaction(undefined);
      if (!here) return;
      if (done.method === "none") { on().onNotice(c.compactNothingLeft); return; }
      const finished: CompactionStep = { kind: "compaction", seconds: done.seconds, startedAt: done.startedAt, savedTokens: done.savedTokens,
        ...(done.method === "drop" ? { method: "drop" as const } : {}), ...(done.summary ? { summary: done.summary } : {}), ...(done.reasoning ? { reasoning: done.reasoning } : {}) };
      const replied = branchOf(currentRef.current, branch.id)?.messages.some(message => message.role === "assistant");
      if (!replied) showCompaction({ key, live: false, step: finished });
      else await change(current => withCompaction(current, branch.id, finished, now()));
    } catch (caught) { showCompaction(undefined); if (currentRef.current?.id === chat.id) on().onError(textOf(caught)); }
    finally { if (currentRef.current?.id === chat.id) settle(); }
  }

  const stored = messagesOf(conversation);
  const messages = useMemo(() => echoes.length ? [...stored, ...echoes.map(echo => echo.message)] : stored, [stored, echoes]);

  return {
    conversation, messages, activeBranch: branchOf(conversation), isGenerating, liveReplyId, pendingWait, repetition, missingTools, queuedPrompts, compaction,
    /** The chat as it is now, for code that runs after an await. */
    current: () => currentRef.current, signal, following: () => Boolean(followRef.current), busy,
    open, close, adopt, load, follow, refresh, change, changeAndAsk, regenerateMessage, send, stop, stopReply, compact,
    /** A change the server has stored on its own (title, prompts): only the copy on screen follows. */
    patch: (make: (chat: Conversation) => Conversation) => { if (currentRef.current) show(make(currentRef.current)); },
    removeQueued: (id: string) => replaceQueue(queueRef.current.filter(item => item.id !== id)),
    echo: (message: StoredMessage) => setEchoes(current => [...current, echoOf(currentRef.current, message)]),
    dropEcho: (id: string) => setEchoes(current => current.filter(item => item.message.id !== id)),
  };
}
export type OpenChat = ReturnType<typeof useOpenChat>;
