import assert from "node:assert/strict";
import test from "node:test";
import { ConversationSaveError, saveChange } from "./client-persistence.ts";
import { askNext, messagesOf } from "./open-chat.ts";
import type { Conversation, StoredMessage } from "./types.ts";

const at = "2027-01-01T00:00:00.000Z";
const user = (id: string): StoredMessage => ({ id, role: "user", content: id, createdAt: at });
const chat = (revision: number | undefined, ...messages: string[]): Conversation => ({ id: "c", title: "c", modelId: "m", activeBranchId: "b", createdAt: at, updatedAt: at, revision, branches: [{ id: "b", name: "b", messages: messages.map(user), createdAt: at, updatedAt: at }] });
const ids = (value?: Conversation | null) => messagesOf(value).map(message => message.id);

/** A server that holds one chat and refuses old copies, like the real one. */
function server(stored: Conversation | null, refuse?: () => Response | undefined) {
  const state = { stored, saves: 0 };
  const request = (async (_url: string, init: RequestInit) => {
    state.saves += 1;
    const refused = refuse?.(); if (refused) return refused;
    const body = JSON.parse(String(init.body)) as Conversation;
    if (state.stored && body.revision !== state.stored.revision) return Response.json({ error: "stale", code: "stale" }, { status: 409 });
    state.stored = { ...body, revision: (state.stored?.revision ?? 0) + 1 };
    return Response.json(state.stored);
  }) as typeof fetch;
  return { state, tools: { request, gone: "gone", load: async () => state.stored! } };
}
const send = (id: string) => (current: Conversation | null) => current ? askNext(current, { branchId: "b", message: user(id), modelId: "m", stamp: at }) : { chat: chat(undefined, id), branchId: "b" };

test("a save from an old copy is made again on top of what was written elsewhere", async () => {
  const { state, tools } = server(chat(5, "q1", "phone1", "phone2")), shown: string[][] = [];
  const result = await saveChange(chat(2, "q1"), send("mine"), { ...tools, onMade: made => shown.push(ids(made.chat)) });
  assert.deepEqual(ids(state.stored), ["q1", "phone1", "phone2", "mine"]);
  assert.deepEqual(shown, [["q1", "mine"], ["q1", "phone1", "phone2", "mine"]]);
  assert.equal(result.saved.revision, 6); assert.deepEqual(ids(result.rebased), ["q1", "phone1", "phone2"]);
});

test("a current copy is saved once, and a new chat is created", async () => {
  const open = server(chat(2, "q1")); await saveChange(chat(2, "q1"), send("mine"), open.tools); assert.equal(open.state.saves, 1);
  const none = server(null); const result = await saveChange(null, send("first"), none.tools); assert.deepEqual(ids(result.saved), ["first"]); assert.equal(result.saved.revision, 1);
});

test("a refusal says why and what the chat is like now", async () => {
  const replying = server(chat(2, "q1"), () => Response.json({ error: "busy", code: "replying" }, { status: 409 }));
  await assert.rejects(saveChange(chat(2, "q1"), send("mine"), replying.tools), (error: ConversationSaveError & { current: Conversation }) => error.code === "replying" && ids(error.current).join() === "q1");
  assert.equal(replying.state.saves, 1);
  // Changed twice in a row: one more try, not an endless one.
  const moving = server(chat(5, "q1", "other"), () => Response.json({ error: "stale", code: "stale" }, { status: 409 }));
  await assert.rejects(saveChange(chat(2, "q1"), send("mine"), moving.tools), (error: ConversationSaveError & { current: Conversation }) => error.code === "stale" && ids(error.current).join() === "q1,other");
  assert.equal(moving.state.saves, 2);
  // The change is about something the newer chat does not have.
  const changed = server(chat(5, "other"));
  await assert.rejects(saveChange(chat(2, "q1"), current => ids(current).includes("q1") ? { chat: current! } : undefined, changed.tools), { code: "gone", message: "gone" });
  assert.deepEqual(ids(changed.state.stored), ["other"]);
});
