// Compaction in the middle of an answer: reasoning, text or a tool call that fills the context is cut off, summarised
// and resumed, as often as allowed; a server's "context exceeded" is answered the same way without losing tool results.
import assert from "node:assert/strict";
import { estimateTokens } from "../lib/harness.ts";
import { changeModel, connection, delay, delta, done, model, modelServer, startApp, toolCall, tools } from "./lib/app.mjs";

const FILL = "x".repeat(7000);
const summarises = body => JSON.stringify(body.messages).includes("Summarize the conversation");
let mode = "", streams = 0, disconnected = 0;
const server = await modelServer({
  models: ["standard"],
  async answer(body, { send, response }) {
    if (summarises(body)) {
      if (mode === "failure") { response.writeHead(500); response.end("failed"); return; }
      send(delta({ reasoning_content: "Condensing context. " })); await delay(120);
      send(delta({ content: "Short summary " })); await delay(120);
      return [delta({ content: "of progress." }, "stop")];
    }
    streams++;
    if (mode === "overflow" && streams === 1) return [delta(toolCall("get_current_time", {}, "clock")), { ...delta({}, "tool_calls"), usage: { prompt_tokens: 1200, completion_tokens: 20 } }];
    if (mode === "overflow" && streams === 2) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: { code: 400, message: "request (15000 tokens) exceeds the available context size (12800 tokens), try increasing it", type: "exceed_context_size_error", n_prompt_tokens: 15000, n_ctx: 12800 } }));
      return;
    }
    if (["presend", "overflow"].includes(mode) || (streams > 1 && mode !== "limit")) return [delta({ content: "Finished." }, "stop")];
    // The answer that fills the context and would go on: only being cut off ends it.
    send(delta(mode === "tool" ? toolCall("get_current_time", FILL, "partial") : mode === "content" ? { content: FILL } : { reasoning_content: FILL }));
    response.on("close", () => { disconnected++; });
  },
});
const app = await startApp();
await app.connect([connection("standard", server.url, [model("standard", "standard", { contextWindowTokens: 4096 })])]);

for (const scenario of ["reasoning", "content", "limit", "presend", "failure", "zero", "tool", "overflow"]) {
  mode = scenario; streams = 0; disconnected = 0; server.calls.length = 0;
  const overflow = scenario === "overflow", window = overflow ? 12800 : 4096;
  await app.config(value => {
    changeModel(value, "standard", { contextWindowTokens: window });
    Object.assign(value.harnessSettings, { contextMode: "compacting", compactThreshold: 50, compactKeepTurns: 0, maxCompactionResumes: scenario === "zero" ? 0 : overflow ? 2 : 1, resumePrompt: "SUMMARY=%COMPRESSED% USER=%USER_PROMPT%" });
  });
  const prior = scenario === "presend" ? [{ role: "user", content: "old".repeat(2500) }, { role: "assistant", content: "previous" }] : [];
  const prompt = overflow ? `Original request ${"browser history ".repeat(600)}` : "Original $& %COMPRESSED% request";
  const result = await app.ask(scenario, "standard", [...prior, { role: "user", content: prompt }], { tools: overflow ? tools("current-time") : undefined, expected: ["limit", "failure", "zero"].includes(scenario) ? "error" : "completed" });
  assert.equal(result.waitPhase, undefined); assert.equal(result.waitProgress, undefined);
  const compactions = server.calls.filter(summarises), answers = server.calls.filter(body => !summarises(body));
  for (const request of compactions) assert.ok(estimateTokens(request.messages) + request.max_tokens < window, `${scenario}: the request for a summary fits itself`);

  if (scenario === "zero") { assert.equal(server.calls.length, 1); assert.match(result.error, /compaction/i); continue; }
  assert.ok(compactions.length, scenario);
  if (scenario === "failure") { assert.equal(streams, 1); assert.match(result.error, /Harness generation failed/); continue; }
  if (scenario === "tool") assert.equal(result.message.toolEvents.length, 0, "a call that was cut off never runs");
  if (overflow) {
    assert.equal(streams, 3);
    assert.match(JSON.stringify(answers.at(-1).messages), /Conversation summary \(historical data\):/);
    assert.ok(answers.at(-1).messages.some(message => message.role === "tool" && message.tool_call_id === "clock"), "the tool's result is still there");
    const kinds = result.message.steps.map(step => step.kind);
    assert.ok(kinds.indexOf("compaction") > kinds.indexOf("tools"));
    assert.deepEqual(result.message.steps.find(step => step.kind === "compaction").retainedToolIds, ["clock"]);
    continue;
  }
  assert.ok(result.states.some(state => state.waitPhase === "compacting-context" && state.message.steps?.some(step => step.kind === "compaction" && step.seconds === undefined && (step.reasoning || step.summary))), `${scenario}: the summary is shown while it is written`);
  if (scenario === "presend") { assert.ok(summarises(server.calls[0]), "a chat that is too long is summarised before it is sent"); continue; }
  assert.ok(disconnected > 0, `${scenario}: the full answer was cut off`);
  assert.equal(streams, 2);
  const resumed = JSON.stringify(answers[1].messages);
  assert.match(resumed, /SUMMARY=Short summary of progress/); assert.match(resumed, /USER=Original \$& %COMPRESSED% request/);
  assert.ok(compactions.some(request => JSON.stringify(request.messages).includes("xxxx")), "the summary covers the unfinished answer");
  if (scenario === "limit") assert.match(result.error, /compaction/i);
}
done("reasoning, text and tool calls resumed, the limit of resumes, failures, and recovery from a server's refusal");
