import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, beforeEach, test } from "node:test";
import "../testing/app-loader.ts";

const { db } = await import("../database.ts");
const { readConfig, writeConfig } = await import("../config.ts");
const { readConversation, writeConversation } = await import("../conversations.ts");
const { loadContextState } = await import("../context-store.ts");
const { modelResidency } = await import("../residency-runtime.ts");
const chat = await import("../chat-runtime.ts");
type AgentJobOptions = import("../chat-runtime.ts").AgentJobOptions;
type HarnessSettings = import("../types.ts").HarnessSettings;

/** What the model server answers: text and calls as a stream, or a refusal. */
type Answer = { text?: string; calls?: string[]; refuse?: string; image?: string };
type Body = { messages: Array<{ role: string; content: unknown }>; max_tokens?: number; stream?: boolean };
let answers: Answer[] = [], requests: Body[] = [], summaries = 0, held = 0, atServer: number[] = [];
const server = http.createServer(async (incoming, response) => {
  let raw = ""; for await (const piece of incoming) raw += piece;
  const body = JSON.parse(raw) as Body, asked = JSON.stringify(body.messages ?? "");
  const own = asked.includes("for another assistant to continue") ? { text: "THE SUMMARY" } : asked.includes("descriptive title") ? { text: "\"A title\"\nmore" } : undefined;
  if (own?.text === "THE SUMMARY") summaries++;
  if (!own) { requests.push(body); if (body.messages) atServer.push(held); }
  const answer: Answer = own ?? (answers.length > 1 ? answers.shift()! : answers[0]);
  if (answer.refuse) { response.writeHead(400); return response.end(answer.refuse); }
  if (answer.image) return response.end(JSON.stringify({ data: [{ b64_json: answer.image }], usage: { input_tokens: 11, output_tokens: 22 } }));
  if (!body.stream) return response.end(JSON.stringify({ choices: [{ message: { content: answer.text } }] }));
  const send = (value: object) => response.write(`data: ${JSON.stringify(value)}\n\n`);
  if (answer.text) send({ choices: [{ delta: { content: answer.text } }] });
  for (const [index, name] of (answer.calls ?? []).entries()) send({ choices: [{ delta: { tool_calls: [{ index, id: `c${index}`, type: "function", function: { name, arguments: "{}" } }] } }] });
  send({ choices: [{ delta: {}, finish_reason: answer.calls ? "tool_calls" : "stop" }] });
  response.end("data: [DONE]\n\n");
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
after(() => { server.closeAllConnections(); server.close(); setTimeout(() => process.exit(), 200).unref(); });
// How many hold the model: a reply may not keep it during its own compaction, nor ask without it.
const acquire = modelResidency.acquire.bind(modelResidency);
modelResidency.acquire = async input => { const release = await acquire(input); held++; let given = false; return () => { if (!given) held--; given = true; release(); }; };

const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, stamp = new Date().toISOString();
const model = (id: string, extra: object = {}) => ({ id, sourceModel: id, name: id, connectionId: "a", isAlias: false, visible: true, agentEnabled: true, reasoningSupported: false, reasoningEfforts: [], reasoningPresets: [], contextWindowTokens: 8192, ...extra });
const models = [model("m"), model("wide", { contextWindowTokens: 14_000 }), model("painter", { imageGeneration: true })];
const original = await readConfig();
const configure = (harness: Partial<HarnessSettings> = {}) => writeConfig({ ...original, connections: [{ id: "a", name: "A", driver: "openai", baseUrl, apiKey: "", modelWaitPolicy: "serial", models }], models, harnessSettings: { ...original.harnessSettings, contextMode: "compacting", titleEnabled: false, ...harness } } as never);
db.prepare("INSERT INTO plans(id, name, storage_quota_bytes, served_model_ids, agent_enabled, agent_min_interval_minutes, created_at, updated_at) VALUES ('p', 'p', 536870912, '[\"m\",\"wide\",\"painter\"]', 1, 1, ?, ?)").run(stamp, stamp);
beforeEach(async () => { answers = []; requests = []; atServer = []; summaries = 0; await configure(); });

const words = (count: number, seed = "w") => Array.from({ length: count }, (_, index) => `${seed}${(index * 7919) % 9973}`).join(" ");
const turns = (count: number, size: number) => Array.from({ length: count }, (_, index) => [{ role: "user" as const, content: `q${index} ${words(size)}` }, { role: "assistant" as const, content: `a${index} ${words(size, "a")}` }]).flat();
const overflow = (tokens: number, window: number) => ({ refuse: `request (${tokens} tokens) exceeds the available context size (${window} tokens)` });
const tooMuchOutput = (input: number) => ({ refuse: `This model's maximum context length is 8192 tokens. However, you requested 8300 tokens (${input} in the messages, ${8300 - input} in the completion).` });
/** The tools of ordinary chats that would only make the requests longer. */
const fewTools = { version: 2, providers: Object.fromEntries(["storage", "scheduled-tasks", "multiple-choice", "artifact", "a2ui-express", "personal-memory", "chat-reference"].map(id => [id, { enabled: false }])) };
let count = 0;

async function reply({ modelId = "m", history = [] as ReturnType<typeof turns>, question = "go", agent = undefined as AgentJobOptions | undefined } = {}) {
  const id = `chat${++count}`, userId = `u${count}`, branch = `${id}-b`;
  db.prepare("INSERT INTO users(id, username, display_name, password_hash, role, preferences, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'x', 'user', '{}', 'p', ?, ?)").run(userId, userId, userId, stamp, stamp);
  const messages = [...history, { role: "user" as const, content: question }].map((message, index) => ({ id: `${id}-${index}`, createdAt: stamp, ...message }));
  await writeConversation({ id, title: "T", modelId, activeBranchId: branch, createdAt: stamp, updatedAt: stamp, branches: [{ id: branch, name: "Main", messages, createdAt: stamp, updatedAt: stamp }] }, userId);
  await chat.startChatJob({ conversationId: id, branchId: branch, assistantMessageId: `${id}-a`, modelId, messages, tools: fewTools, clientContext: { language: "en" } }, userId, "user", { agent });
  const job = chat.getChatJob(id, userId)!;
  for (let wait = 0; ["running", "waiting"].includes(job.status); wait++) { assert.ok(wait < 800, "the reply ends"); await new Promise(resolve => setTimeout(resolve, 10)); }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(held, 0, "the model is given back");
  assert.ok(atServer.every(holders => holders === 1), "no request without the model, and never two holds on it");
  const stored = (await readConversation(id, userId))!;
  return { job, title: stored.title, message: stored.branches[0].messages.at(-1)!, context: loadContextState(branch), userId };
}
function agentWith(run: (name: string, signal: AbortSignal) => unknown, extra: Partial<AgentJobOptions> = {}): AgentJobOptions {
  return { mode: "main", autonomous: false, systemPrompt: "agent", compactPercent: 80, ...extra, sources: [{ id: "test", providers: () => [{
    manifest: { id: "test", origin: "builtin", section: "agent", order: 0, icon: "monitor", label: { en: "T", ko: "T" }, description: { en: "", ko: "" }, defaultEnabled: true, functions: [{ name: "look", label: { en: "look", ko: "look" } }] } as never,
    tools: () => [{ name: "look", description: "look", inputSchema: { type: "object", properties: {} } }],
    execute: async (name, _args, ctx) => ({ result: await run(name, ctx.signal) }),
  }] }] };
}
const text = (body: Body) => JSON.stringify(body.messages);

test("a refused request is compacted and sent again; the summary is for this reply only", async () => {
  answers = [overflow(9000, 8192), { text: "Fits." }];
  const { job, message, context } = await reply({ history: turns(4, 90) });
  assert.deepEqual([job.status, message.content, requests.length, summaries], ["completed", "Fits.", 2, 1]);
  assert.match(text(requests[1]), /THE SUMMARY/); assert.ok(text(requests[1]).length < text(requests[0]).length);
  assert.equal(context.summary, undefined);
});

test("a history over the threshold is summarized before it is sent, and the branch keeps the summary", async () => {
  answers = [{ text: "Hello." }];
  const { message, context } = await reply({ history: turns(14, 130) });
  assert.equal(message.content, "Hello."); assert.match(text(requests[0]), /THE SUMMARY/);
  assert.equal(context.summary?.text, "THE SUMMARY"); assert.ok(context.summary?.throughMessageId);
  assert.equal(message.steps?.[0].kind, "compaction");
});

test("when only the output asked for was too large, nothing of the chat is given up", async () => {
  answers = [tooMuchOutput(3000), tooMuchOutput(3300), { text: "Fits." }];
  const { message } = await reply();
  assert.equal(message.content, "Fits."); assert.equal(summaries, 0);
  assert.deepEqual(requests.map(text), Array(3).fill(text(requests[0])));
  const [first, second, third] = requests.map(request => request.max_tokens!);
  assert.ok(first > second && second > third, `${first} > ${second} > ${third}`);
});

test("an overflow without numbers: the same request once more, then a smaller one, then the server's words", async () => {
  const blind = { refuse: "Context size has been exceeded." };
  await configure({ contextMode: "rolling" });
  answers = [blind, blind, { text: "Fits." }];
  assert.equal((await reply({ history: turns(4, 60) })).message.content, "Fits.");
  assert.equal(text(requests[1]), text(requests[0])); assert.ok(text(requests[2]).length < text(requests[1]).length);
  answers = [blind];
  const { job } = await reply({ history: turns(4, 60) });
  assert.equal(job.status, "error"); assert.match(job.error!, /The server said: Context size has been exceeded/);
});

test("an answer that reaches the threshold is cut, compacted and taken up again, as often as allowed", async () => {
  const long = { text: words(3600) };
  answers = [long, { text: " And the rest." }];
  const { message } = await reply();
  assert.ok(message.content.endsWith(" And the rest.")); assert.equal(summaries > 0, true);
  assert.match(text(requests[1]), /Continue the interrupted response/);
  await configure({ maxCompactionResumes: 1 }); answers = [long];
  const { job } = await reply();
  assert.equal(job.status, "error"); assert.match(job.error!, /resume limit exceeded/);
});

test("without details first: the partial answer goes on without a model call for a summary", async () => {
  await configure({ contextMode: "rolling", dropDetailsFirst: true });
  answers = [{ text: words(3600) }, { text: " And the rest." }];
  const { message } = await reply({ history: turns(3, 120) });
  assert.ok(message.content.endsWith(" And the rest.")); assert.equal(summaries, 0);
  assert.match(text(requests[1]), /Continue the response exactly where it stopped/);
});

test("tool results that fill the window are summarized between rounds; the newest stay, and no tool runs twice", async () => {
  let ran = 0;
  answers = [...Array.from({ length: 5 }, () => ({ calls: ["look"] })), { text: "Done." }];
  const { job, message } = await reply({ modelId: "wide", agent: agentWith(() => `result ${++ran} ${words(900, `r${ran}x`)}`) });
  assert.deepEqual([job.status, message.content, ran, message.toolEvents?.length], ["completed", "Done.", 5, 5]);
  assert.ok(summaries > 0); assert.match(text(requests.at(-1)!), /THE SUMMARY/); assert.match(text(requests.at(-1)!), /result 5/); assert.doesNotMatch(text(requests.at(-1)!), /result 1 /);
  assert.ok(message.steps?.some(step => step.kind === "compaction"));
});

test("one result larger than the window ends the reply with a readable error, its tool call kept", async () => {
  answers = [{ calls: ["look"] }, { text: "Never." }];
  const { job, message } = await reply({ agent: agentWith(() => words(4000)) });
  assert.equal(job.status, "error"); assert.match(job.error!, /exceeds the available context \(8,192 tokens\)/); assert.equal(requests.length, 1);
  assert.equal(message.toolEvents?.[0].status, "completed");
});

test("a call over the agent's time limit is cancelled and the reply goes on", async () => {
  answers = [{ calls: ["look"] }, { text: "Went on." }];
  const { job, message } = await reply({ modelId: "wide", agent: agentWith((_name, signal) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })), { toolTimeoutMs: 1 }) });
  assert.deepEqual([job.status, message.content, message.toolEvents?.[0].status], ["completed", "Went on.", "error"]);
  assert.match(JSON.stringify(message.toolEvents?.[0].result), /time limit/);
});

test("the first answer names the chat, before or after it; later ones do not", async () => {
  for (const titleTiming of ["before", "after"] as const) {
    await configure({ titleEnabled: true, titleTiming }); answers = [{ text: "Hello." }];
    assert.equal((await reply()).title, "A title", titleTiming);
    assert.equal((await reply({ history: turns(1, 3) })).title, "T");
  }
});

test("a picture model answers with the picture, charged by its own count", async () => {
  const { default: sharp } = await import("sharp");
  answers = [{ image: (await sharp({ create: { width: 4, height: 4, channels: 3, background: "#333" } }).png().toBuffer()).toString("base64") }];
  const { job, message, userId } = await reply({ modelId: "painter", question: "a square" });
  assert.deepEqual([job.status, message.attachments?.length, message.attachments?.[0].mimeType], ["completed", 1, "image/png"]);
  assert.deepEqual({ ...db.prepare("SELECT model_id, input_tokens, output_tokens FROM token_usage_events WHERE user_id = ?").get(userId) as object }, { model_id: "painter", input_tokens: 11, output_tokens: 22 });
});
