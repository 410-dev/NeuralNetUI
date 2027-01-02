import assert from "node:assert/strict";
import test from "node:test";
import { blindOverflowStep, contextOverflowDetails, contextThresholdReached, measuredContextInput, onlyOutputTooLarge, outputRoom, projectedInputTokens, DEFAULT_HARNESS_SETTINGS, estimateTokens, rollingMessages, textWeight, weightTokens } from "./harness.ts";

test("resume substitution is literal and non-recursive; threshold includes equality", async () => {
  const { resumePrompt, contextThresholdReached } = await import("./harness.ts");
  assert.equal(resumePrompt("%COMPRESSED% / %USER_PROMPT%", "$& %USER_PROMPT%", "%COMPRESSED%"), "$& %USER_PROMPT% / %COMPRESSED%");
  assert.equal(contextThresholdReached(800, 1000, 80), true);
  assert.equal(contextThresholdReached(799, 1000, 80), false);
  assert.equal(contextThresholdReached(900, undefined, 80), false);
});

test("rolling removes complete turns and preserves system, latest prompt and source history", () => {
  const messages = [{role:"system",content:"rules"}, {role:"user",content:"old".repeat(1000)}, {role:"assistant",content:"",tool_calls:[{id:"a"}]}, {role:"tool",content:"result"}, {role:"user",content:"latest"}];
  assert.deepEqual(rollingMessages(messages,100), [messages[0],messages[4]]);
  assert.equal(messages.length,5);
});
test("an oversized latest turn fails explicitly without dropping its prompt", () => {
  assert.throws(() => rollingMessages([{role:"user",content:"x".repeat(1000)}],20), /latest turn/);
});
test("multilingual estimate and conservative defaults", () => {
  assert.ok(estimateTokens("한글") > estimateTokens("ab"));
  assert.equal(DEFAULT_HARNESS_SETTINGS.maxOutputTokens,0);
  assert.equal(DEFAULT_HARNESS_SETTINGS.titleEnabled,false);
  assert.equal(DEFAULT_HARNESS_SETTINGS.titleEffort,"off");
  assert.equal(DEFAULT_HARNESS_SETTINGS.artifactAutoSaveToStorage,true);
});

test("the compaction decision never uses the smaller of estimate and measurement", () => {
  // A tokenizer charging more than the structural estimate must still trigger compaction.
  assert.equal(projectedInputTokens(1200, 3600), 3600);
  assert.equal(projectedInputTokens(4000, 1200), 4000);
  assert.equal(projectedInputTokens(500, undefined), 500);
  assert.equal(projectedInputTokens(500, 0), 500);
  assert.equal(projectedInputTokens(500, Number.NaN), 500);
  assert.equal(projectedInputTokens(4000, 3600, 3000), 4600);
  assert.equal(projectedInputTokens(2500, 3600, 3000), 3600);
  // 89% of a window crosses an 80% threshold once the measurement is taken into account.
  const window = 4000;
  assert.equal(contextThresholdReached(projectedInputTokens(1000, 3560), window, 80), true);
  assert.equal(contextThresholdReached(projectedInputTokens(1000, undefined), window, 80), false);
});

test("image estimates honor internal vision budgets and context overflow errors are normalized", () => {
  assert.equal(estimateTokens({ type: "image_url", image_url: { url: "data:image/jpeg;base64,x" }, _neural_context_tokens: 24000 }), 24000);
  assert.deepEqual(contextOverflowDetails(new Error('Engine protocol predict request returned 400: {"error":{"type":"exceed_context_size_error","n_prompt_tokens":186236,"n_ctx":128000}}')), { promptTokens: 186236, contextWindow: 128000 });
  assert.equal(contextOverflowDetails(new Error("connection refused")), undefined);
  for (const text of ["Your input exceeds the context window of this model.", "Context size has been exceeded."]) assert.deepEqual(contextOverflowDetails(new Error(text)), {});
  for (const text of ["context deadline exceeded", "You exceeded your current quota. Context: billing", "Rate limit exceeded for this context"]) assert.equal(contextOverflowDetails(new Error(text)), undefined, text);
  assert.deepEqual(contextOverflowDetails(new Error("This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.")), { promptTokens: 130000, contextWindow: 128000 });
  assert.deepEqual(contextOverflowDetails(new Error("prompt is too long: 215000 tokens > 200000 maximum")), { promptTokens: 215000, contextWindow: 200000 });
});

test("an overflow without numbers is retried as it is when it should fit, then made smaller, then given up", () => {
  assert.deepEqual(blindOverflowStep(1, 20_000, 102_400), { retry: "same" });
  assert.deepEqual(blindOverflowStep(2, 20_000, 102_400), { retry: "smaller", target: 14_000 });
  assert.deepEqual(blindOverflowStep(1, 80_000, 102_400), { retry: "smaller", target: 56_000 });
  assert.deepEqual(blindOverflowStep(1, 90_000), { retry: "same" });
  assert.equal(blindOverflowStep(4, 20_000, 102_400), undefined);
});

test("Drop Details keeps the conversation text and removes tool content and reasoning", async () => {
  const { dropDetails, dropDetailsBeforeLatestTools, VISUAL_TOOL_CONTENT_PREFIX } = await import("./harness.ts");
  const call = [{ id: "c1", type: "function", function: { name: "internet_search", arguments: "{}" } }];
  const messages = [
    { role: "system", content: "rules" },
    { role: "user", content: "find it" },
    { role: "assistant", content: "", reasoning_content: "thinking", tool_calls: call },
    { role: "tool", content: "{\"results\":[]}", tool_call_id: "c1" },
    { role: "user", content: [{ type: "text", text: `${VISUAL_TOOL_CONTENT_PREFIX}browser tool:` }] },
    { role: "assistant", content: "Here it is.", reasoning_content: "more thinking" },
    { role: "user", content: "thanks" },
  ];
  assert.deepEqual(dropDetails(messages, 6), [
    { role: "system", content: "rules" },
    { role: "user", content: "find it" },
    { role: "assistant", content: "Here it is." },
    { role: "user", content: "thanks" },
  ]);
  // Inside a reply the newest tool exchange stays, and texts left side by side are joined.
  const inReply = [
    { role: "user", content: "go" },
    { role: "assistant", content: "Step one.", tool_calls: call },
    { role: "tool", content: "a", tool_call_id: "c1" },
    { role: "assistant", content: "Step two.", tool_calls: [{ ...call[0], id: "c2" }] },
    { role: "tool", content: "b", tool_call_id: "c2" },
  ];
  assert.deepEqual(dropDetailsBeforeLatestTools(inReply), [
    { role: "user", content: "go" },
    { role: "assistant", content: "Step one.\n\nStep two.", tool_calls: [{ ...call[0], id: "c2" }] },
    { role: "tool", content: "b", tool_call_id: "c2" },
  ]);
});

test("token counts read short in transcript labels", async () => {
  const { formatTokenCount } = await import("./harness.ts");
  assert.deepEqual([999, 1000, 1250, 9_960, 50_400, 1_400_000].map(formatTokenCount), ["999", "1k", "1.3k", "10k", "50k", "1.4M"]);
});

test("compaction prompt goes after the conversation by default and honors {CHAT_CONTENT}", async () => {
  const { compactionMessages } = await import("./harness.ts");
  assert.deepEqual(compactionMessages("Summarize.", "CHAT"), [{ role: "user", content: "CHAT\n\nSummarize." }]);
  assert.deepEqual(compactionMessages("Summarize.", "CHAT", "before"), [{ role: "system", content: "Summarize." }, { role: "user", content: "CHAT" }]);
  assert.deepEqual(compactionMessages("A {CHAT_CONTENT} B $&", "x$'y", "before"), [{ role: "user", content: "A x$'y B $&" }]);
});

test("executable headers are matched against the host", async () => {
  const { executableTarget, targetMatchesHost } = await import("./managed-binaries.ts");
  const elf = Buffer.alloc(64); elf.writeUInt32BE(0x7f454c46, 0); elf[4] = 2; elf[5] = 1; elf.writeUInt16LE(0x3e, 18);
  assert.deepEqual(executableTarget(elf), { os: "linux", archs: ["x64"] });
  assert.equal(targetMatchesHost(executableTarget(elf), { os: "linux", arch: "x64" }), true);
  assert.equal(targetMatchesHost(executableTarget(elf), { os: "linux", arch: "arm64" }), false);
  elf.writeUInt16LE(0xb7, 18);
  assert.deepEqual(executableTarget(elf), { os: "linux", archs: ["arm64"] });
  const macho = Buffer.alloc(32); macho.writeUInt32LE(0xfeedfacf, 0); macho.writeInt32LE(0x0100000c, 4);
  assert.deepEqual(executableTarget(macho), { os: "darwin", archs: ["arm64"] });
  const pe = Buffer.alloc(0x100); pe.write("MZ", 0, "latin1");
  assert.equal(executableTarget(pe), undefined, "Windows programs are not accepted");
  assert.equal(executableTarget(Buffer.from("#!/bin/sh\necho hi\n")), undefined);
});

test("YouTube links, subtitle tracks and paging", async () => {
  const yt = await import("./youtube-subtitles.ts");
  assert.equal(yt.videoUrl("https://youtu.be/dQw4w9WgXcQ?t=3").id, "dQw4w9WgXcQ");
  assert.equal(yt.videoUrl("youtube.com/shorts/dQw4w9WgXcQ").id, "dQw4w9WgXcQ");
  assert.throws(() => yt.videoUrl("https://example.com/watch?v=dQw4w9WgXcQ"));
  assert.throws(() => yt.videoUrl("https://www.youtube.com/playlist?list=PL123"));
  const info = { language: "ko", subtitles: { en: [{ ext: "vtt", url: "u1" }] }, automatic_captions: { "ko-orig": [{ ext: "json3", url: "u2" }], en: [{ ext: "json3", url: "u3" }] } };
  assert.equal(yt.chooseTrack(info, "", ["ko", "en"]).language, "en");
  assert.deepEqual({ ...yt.chooseTrack({ ...info, subtitles: {} }, "", ["ko"]), formats: undefined }, { language: "ko", kind: "auto", translated: false, formats: undefined });
  const cues = yt.parseSubtitles(JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: "Hello &amp; welcome" }] }, { tStartMs: 1000, segs: [{ utf8: "world" }] }, { tStartMs: 9000, segs: [{ utf8: "Later" }] }] }), "json3");
  assert.equal(yt.transcriptText(cues, true), "[0:00] Hello & welcome world\n\n[0:09] Later");
  const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOne\n\n00:00:02.000 --> 00:00:03.000\nOne\nTwo\n";
  assert.deepEqual(yt.parseSubtitles(vtt, "vtt").map(cue => cue[1]), ["One", "Two"]);
  const first = yt.page("alpha beta gamma delta", 0, 12);
  assert.equal(first.text, "alpha beta");
  assert.equal(yt.page("alpha beta gamma delta", first.next!, 100).text, " gamma delta");
});

test("the context size LMF reports wins over its summed prompt tokens; an implausible LMF sum is not trusted", () => {
  // codex called its model twice on a 229k conversation: prompt_tokens 458k, context 229k.
  assert.equal(measuredContextInput({ inputTokens: 458_634, contextInputTokens: 229_500 }, 200_000, true), 229_500);
  assert.equal(measuredContextInput({ inputTokens: 458_634 }, 200_000, true), undefined);
  assert.equal(measuredContextInput({ inputTokens: 230_000 }, 200_000, true), 230_000);
  assert.equal(measuredContextInput({ inputTokens: 458_634 }, 200_000, false), 458_634);
  assert.equal(measuredContextInput({}, 200_000, true), undefined);
});

test("a refusal over the output asked for is told apart from an input that is too long", () => {
  const refusals = [
    "request exceeds the context window: prompt (2424 tokens) + max tokens (99981) exceeds the context (102400); requests are never truncated. Send a smaller max_tokens (at most 99968 here)",
    "This model's maximum context length is 102400 tokens. However, you requested 102405 tokens (2424 in the messages, 99981 in the completion).",
    "'max_tokens' is too large: 99981. This model's maximum context length is 102400 tokens and your request has 2424 input tokens (99981 > 102400 - 2424).",
  ];
  for (const text of refusals) {
    const details = contextOverflowDetails(new Error(text))!;
    assert.deepEqual(details, { promptTokens: 2424, contextWindow: 102400 }, text);
    assert.equal(onlyOutputTooLarge(details, 102400, 99981), true);
  }
  assert.equal(onlyOutputTooLarge({ promptTokens: 110_000 }, 102400, 1000), false);
  assert.equal(onlyOutputTooLarge({ promptTokens: 2424 }, 102400, 4096), false);
  assert.equal(onlyOutputTooLarge({ promptTokens: 2424 }, 102400), false);
  // The reported case: estimated 2,387, really 2,424. The output asked for now leaves room for that.
  assert.ok(outputRoom(102400, 2387) + 2424 <= 102400 - 8);
  assert.ok(outputRoom(102400, 90_000) > 11_000);
  assert.ok(outputRoom(4096, 4000) >= 1);
});

test("a long chat is trimmed in one pass, and a growing text is counted piece by piece", () => {
  const turn = (index: number) => [{ role: "user", content: `question ${index}` }, { role: "assistant", content: "x".repeat(2000) }];
  const messages = [{ role: "system", content: "rules" }, ...Array.from({ length: 10_000 }, (_, index) => turn(index)).flat()];
  const started = performance.now(), rolled = rollingMessages(messages, 30_000);
  // Counting everything again for each turn took minutes here.
  assert.ok(performance.now() - started < 5_000);
  assert.ok(estimateTokens(rolled) <= 30_000 && estimateTokens(rolled) > 29_000);
  assert.deepEqual([rolled[0].role, rolled[1].role, rolled.at(-2)?.content], ["system", "user", "question 9999"]);
  assert.throws(() => rollingMessages([{ role: "user", content: "x".repeat(9000) }], 100), /latest turn/);
  const text = "한글 and English 😀. ".repeat(50), pieces = [...text].map(textWeight).reduce((sum, weight) => sum + weight, 0);
  assert.ok(Math.abs(weightTokens(pieces) - estimateTokens(text)) <= 1);
});
