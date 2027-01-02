import { messageBeforeKeptTurns } from "../context-state";
import { updateContextState } from "../context-store";
import { contextUsage } from "../context-usage";
import { blindOverflowStep, contextOverflowDetails, contextThresholdReached, CONTINUE_AFTER_DROP_PROMPT, estimateTokens, measuredContextInput, onlyOutputTooLarge, outputRoom, projectedInputTokens, rollingMessages, usesCompactionThreshold, type ContextOverflowDetails } from "../harness";
import { compactForResume, compactToolContext, dropContextDetails, prepareContext, rollContext, type CompactionRecord, type CompactionUpdate, type ContextPersistence } from "../harness-runtime";
import { effectiveContextWindowTokens } from "../model-context";
import { providerMessage } from "../model-errors";
import type { HarnessSettings } from "../types";
import { broadcast } from "./live";
import type { ModelSlot } from "./model-slot";
import type { ReplyPrompt } from "./reply-prompt";
import type { ReplyRequest } from "./reply-request";
import type { TurnResult } from "./stream";
import { beginToolCompaction, completeCompaction, updateCompaction } from "./transcript";
import type { ChatJob, UpstreamMessage } from "./types";

/** The model's window as far as it is known, and how much of it the next request's input is taken to fill. */
export type Room = { window?: number; projected: number };

/** A request the server refused because it did not fit. */
type Refusal = {
  details: ContextOverflowDetails;
  /** The smaller of the window we knew and the one the server named; Infinity when neither is known. */
  window: number;
  /** Our own estimate of the refused input. */
  estimate: number;
  room: Room;
  /** No tool has run yet in round 0: the history is the chat's, not this reply's. */
  round: number;
  /** The error that ends the reply, in the person's words. */
  error: () => Error;
};
type BlindStep = ReturnType<typeof blindOverflowStep>;

/** Requests that only asked for too much output are sent again this often. */
const MAX_OUTPUT_REFUSALS = 3;

/**
 * The messages of a reply while it is written, and everything that keeps them inside the model's window: before the
 * first request, between tool rounds, when the answer itself reaches the threshold, and when the server refuses a
 * request as too long. What is removed here is removed from the requests only; the chat keeps every message.
 */
export class ReplyContext {
  messages: UpstreamMessage[];
  tools: ReplyPrompt["tools"]["definitions"];
  readonly #job: ChatJob;
  readonly #request: ReplyRequest;
  readonly #harness: HarnessSettings;
  readonly #prompt: ReplyPrompt;
  /** The person's newest message, for an answer that is taken up again after a compaction. */
  readonly #question: UpstreamMessage | undefined;
  /** The input as the server (or the stored counters) last measured it, and our own estimate of that same input. */
  #measured: { input: number; estimate?: number };
  #resumes = 0;
  #blindRefusals = 0;
  #outputRefusals = 0;
  #outputCap = Infinity;
  #refusedWindow: number | undefined;
  /** Set for a request that is sent again after a refusal: it was made to fit already. */
  #skipNextCompaction = false;

  constructor(job: ChatJob, request: ReplyRequest, harness: HarnessSettings, prompt: ReplyPrompt) {
    this.#job = job; this.#request = request; this.#harness = harness; this.#prompt = prompt;
    this.messages = prompt.messages; this.tools = prompt.tools.definitions;
    this.#question = prompt.messages.findLast(message => message.role === "user");
    // The composer's donut reads the stored counters; the same reading has to drive compaction, or a request the
    // interface calls 89% full is sent untouched. Tool definitions are counted from this request's own list instead.
    const branch = job.conversation.branches.find(item => item.id === job.input.branchId) || job.conversation.branches[0];
    const stored = contextUsage(branch?.messages.filter(message => message.id !== job.message.id) || [], job.input.sendReasoning === true, "", prompt.systemPrompt, 0, prompt.contextState);
    this.#measured = { input: stored.total - stored.definitions };
  }

  /** Estimated tokens of the whole input: the messages and the tool definitions. */
  estimate() { return estimateTokens(this.messages) + estimateTokens(this.tools); }

  get #compacts() { return this.#harness.contextMode === "compacting"; }
  #recordCompaction = (record: CompactionRecord) => { completeCompaction(this.#job, record); broadcast(this.#job, true); };
  #showCompaction = (record: CompactionUpdate) => updateCompaction(this.#job, record);
  /** What is there now was not measured by anyone: estimates count until the next answer. */
  #forgetMeasurement() { this.#measured = { input: 0 }; }
  #projected() { return projectedInputTokens(this.estimate(), this.#measured.input, this.#measured.estimate); }

  /** Before the first request: trims or summarizes the chat's history, and stores what was summarized for the branch. */
  async prepare() {
    const before = this.messages.length;
    let compacted = false;
    this.messages = await prepareContext(this.#prompt.harnessContext, this.messages, {
      overhead: estimateTokens(this.tools), measured: this.#measured.input,
      onCompaction: record => { compacted = true; completeCompaction(this.#job, record); }, onUpdate: this.#showCompaction,
      persistence: { save: change => this.#store(change) },
    });
    if (compacted || this.messages.length !== before) this.#forgetMeasurement();
    // A send-time compaction happened before any output, so it opens the transcript.
    if (compacted) broadcast(this.#job, true);
    if (this.#measured.input > 0) this.#measured.estimate = this.estimate();
    this.#job.message.contextTokens = estimateTokens(this.messages); broadcast(this.#job, true);
  }

  #store(change: Parameters<ContextPersistence["save"]>[0]) {
    // The stored messages before the newest request and the pairs the compaction kept.
    const { messages, branchId } = this.#job.input, throughMessageId = messageBeforeKeptTurns(messages, change.keptTurns, true);
    if (!throughMessageId) return;
    try {
      updateContextState(branchId, state => ({ ...state,
        ...(change.summary !== undefined ? { summary: { text: change.summary, throughMessageId } } : {}),
        ...(change.droppedDetails ? { droppedThroughMessageId: throughMessageId } : {}) }));
    } catch (error) { console.warn("Context state could not be saved:", error); }
  }

  /** Before every request: makes the input fit, or ends the reply when it cannot be made to. */
  async makeRoom(round: number, slot: ModelSlot): Promise<Room> {
    const configured = effectiveContextWindowTokens(this.#request.model, this.#request.config.models), refused = this.#refusedWindow;
    const window = configured && refused ? Math.min(configured, refused) : configured || refused;
    const compact = round > 0 && !this.#skipNextCompaction; this.#skipNextCompaction = false;
    if (window) {
      const threshold = Math.min(window * .95, window * this.#harness.compactThreshold / 100);
      if (compact && usesCompactionThreshold(this.#harness) && this.#projected() >= threshold) await this.#compactToolRounds(window, threshold, slot);
      if (this.#harness.contextMode === "rolling") {
        const rolled = rollingMessages(this.messages, Math.floor(window * .95) - estimateTokens(this.tools));
        if (rolled.length !== this.messages.length) this.#forgetMeasurement();
        this.messages = rolled;
      }
    }
    const projected = this.#projected();
    if (window && projected > window * .95) throw this.#overflowError({ promptTokens: projected, contextWindow: window });
    this.#job.message.contextTokens = projected;
    this.#job.message.toolDefinitionTokens = this.tools.length ? estimateTokens(this.tools) : undefined;
    return { window, projected };
  }

  /** The tools of this reply filled the window: Drop Details first (no model call), then the base method if still over. */
  async #compactToolRounds(window: number, threshold: number, slot: ModelSlot) {
    if (this.#harness.dropDetailsFirst) this.messages = dropContextDetails(this.messages, undefined, this.#recordCompaction);
    if (this.estimate() >= threshold) {
      if (this.#compacts) {
        slot.give();
        this.#countResume();
        try { await this.#summarizeToolRounds(); }
        catch { this.#job.controller.signal.throwIfAborted(); throw this.#overflowError({ contextWindow: window }); }
      } else this.#roll(window, threshold);
    }
    this.#forgetMeasurement();
    const estimate = this.estimate();
    if (estimate > window * .95) throw this.#overflowError({ promptTokens: estimate, contextWindow: window });
    await slot.take();
  }

  /** Summarizes what came before the newest tool calls, which stay with their results. */
  async #summarizeToolRounds() {
    beginToolCompaction(this.#job);
    this.messages = await compactToolContext(this.#prompt.harnessContext, this.messages, this.#recordCompaction, this.#showCompaction);
  }

  /** Removes the oldest turns until the input is under the threshold, or at least inside the window. */
  #roll(window: number, threshold: number) {
    const definitions = estimateTokens(this.tools);
    try { this.messages = rollContext(this.messages, Math.floor(threshold) - definitions, Math.floor(window * .95) - definitions, this.#recordCompaction); }
    catch { throw this.#overflowError({ contextWindow: window }); }
  }

  #countResume() { if (++this.#resumes > this.#harness.maxCompactionResumes) throw this.#resumeError(); }

  /** Output tokens that still fit next to the input; 0 when the window is unknown. */
  outputRoom({ window, projected }: Room) { return window ? Math.min(this.#outputCap, outputRoom(window, projected)) : 0; }

  /** Where the answer being written has to be cut so that the context can be compacted; nothing when it is never cut. */
  cutAt({ window, projected }: Room) {
    if (!usesCompactionThreshold(this.#harness) || !window) return undefined;
    const threshold = Math.floor(window * this.#harness.compactThreshold / 100);
    return threshold && projected >= threshold ? Math.floor(window * .95) : threshold || undefined;
  }

  /** The input of an answer as its server counted it, where it did. */
  measuredInput(result: TurnResult) { return measuredContextInput(result.usage, this.estimate(), !!this.#job.lmf); }

  /** The answer with its tool calls joins the history; `measured` is the size of the input together with that answer. */
  addAnswer(message: UpstreamMessage, measured: number | undefined) {
    this.messages.push(message);
    if (measured) this.#measured = { input: measured, estimate: this.estimate() };
  }

  /** The answer reached the threshold and was cut: makes room and has the model go on from where it stopped. */
  async resume(result: TurnResult, { window }: Room, slot: ModelSlot) {
    this.#job.controller.signal.throwIfAborted();
    slot.give();
    this.#countResume();
    if (!this.#resumeWithoutDetails(result, window)) {
      if (this.#compacts) await this.#resumeFromSummary(result);
      else {
        // Rolling: the oldest turns go until the partial answer and the request to continue fit.
        this.messages = [...this.messages, ...partialAnswer(result)];
        if (window) this.#roll(window, window * this.#harness.compactThreshold / 100);
      }
    }
    this.#forgetMeasurement();
    if (this.#compacts && this.#overThreshold(this.messages, window)) throw this.#resumeError();
    await slot.take();
  }

  #overThreshold(messages: UpstreamMessage[], window: number | undefined) { return contextThresholdReached(estimateTokens(messages) + estimateTokens(this.tools), window, this.#harness.compactThreshold); }

  /**
   * Drop Details first, without a model call: earlier tool calls, results and reasoning go and the newest finished tool
   * exchange stays. False when it is off, or not enough to get under the threshold.
   */
  #resumeWithoutDetails(result: TurnResult, window: number | undefined) {
    if (!this.#harness.dropDetailsFirst) return false;
    this.messages = dropContextDetails(this.messages, undefined, this.#recordCompaction);
    const resumed = [...this.messages, ...partialAnswer(result)];
    if (this.#overThreshold(resumed, window)) return false;
    this.messages = resumed;
    return true;
  }

  async #resumeFromSummary(result: TurnResult) {
    // Incomplete tool arguments are historical data only; never execute them.
    this.messages.push({ role: "assistant", content: result.content, reasoning_content: result.reasoning, ...(result.calls.length ? { tool_calls: result.calls } : {}) });
    this.messages = await compactForResume(this.#prompt.harnessContext, this.messages, this.#question, this.#recordCompaction, this.#showCompaction);
  }

  /**
   * After a failed request. Returns when the same round can be tried again with what was changed here; throws for every
   * error that is not about the context, and when nothing can be made smaller any more.
   */
  async recover(error: unknown, round: number, room: Room, outputLimit: number | undefined, slot: ModelSlot) {
    const details = contextOverflowDetails(error);
    if (!details) throw error;
    const said = error instanceof Error ? error.message : String(error);
    const refusal: Refusal = { details, window: Math.min(room.window || Infinity, details.contextWindow || Infinity), estimate: this.estimate(), room, round, error: () => this.#overflowError(details, said) };
    // Part of the answer is written already: asking again would write it twice.
    if ((error as Error & { neuralPartialOutput?: boolean }).neuralPartialOutput) throw refusal.error();
    if (Number.isFinite(refusal.window)) this.#refusedWindow = refusal.window;
    slot.give();
    if (this.#askForLessOutput(refusal, outputLimit)) return;
    const step = this.#blindStep(refusal, outputLimit);
    if (step?.retry === "same") {
      console.warn("The model server reported a full context for a request that should fit; sending it once more.");
      this.#retrySameRound(round); return;
    }
    if (step?.retry === "smaller" && !(this.#compacts && room.window)) { this.#rollTo(step.target, refusal); this.#forgetMeasurement(); this.#retrySameRound(round); return; }
    if (usesCompactionThreshold(this.#harness) && Number.isFinite(refusal.window) && ++this.#resumes <= this.#harness.maxCompactionResumes) { await this.#compactRefused(refusal, step, slot); this.#retrySameRound(round); return; }
    if (this.#harness.contextMode === "rolling" && Number.isFinite(refusal.window) && details.promptTokens && details.promptTokens > refusal.window) {
      // Our estimate of what was refused, scaled to the server's own count.
      this.#rollTo(Math.floor(Math.min(refusal.window * .9, refusal.estimate * refusal.window * .85 / details.promptTokens)), refusal);
      this.#measureAgainst(refusal); return;
    }
    throw refusal.error();
  }

  #retrySameRound(round: number) { this.#skipNextCompaction = round > 0; }

  /** The input fits and only the output asked for was too large: the server's count of the input sets the next request's. */
  #askForLessOutput({ details, window, estimate, round }: Refusal, outputLimit: number | undefined) {
    if (!Number.isFinite(window) || !onlyOutputTooLarge(details, window, outputLimit) || ++this.#outputRefusals > MAX_OUTPUT_REFUSALS) return false;
    this.#measured = { input: details.promptTokens!, estimate };
    if (this.#outputRefusals > 1) this.#outputCap = Math.max(1, Math.floor(outputLimit! / 2));
    this.#retrySameRound(round);
    return true;
  }

  /** What to do when the server did not say how large the request was. */
  #blindStep({ details, estimate, room, error }: Refusal, outputLimit: number | undefined): BlindStep {
    if (details.promptTokens) return undefined;
    const step = blindOverflowStep(++this.#blindRefusals, estimate, room.window);
    if (!step) throw error();
    // Its wording is unknown, so the output asked for may be what did not fit.
    if (outputLimit) this.#outputCap = Math.max(1, Math.floor(outputLimit / 2));
    return step;
  }

  #rollTo(target: number, refusal: Refusal) {
    try { this.messages = rollingMessages(this.messages, target - estimateTokens(this.tools)); } catch { throw refusal.error(); }
  }

  /** What is left is measured by the same yardstick as the refused request: the server's count over our estimate. */
  #measureAgainst({ details, estimate }: Refusal) {
    const left = this.estimate(), correction = details.promptTokens ? Math.max(1, details.promptTokens / Math.max(1, estimate)) : 1;
    this.#measured = { input: Math.ceil(left * correction), estimate: left };
  }

  /** Compacts what was refused, in the order the settings ask for, until it fits by the server's own count. */
  async #compactRefused(refusal: Refusal, step: BlindStep, slot: ModelSlot) {
    const { details, window, estimate, room, round } = refusal, definitions = estimateTokens(this.tools);
    // The server's own count can exceed the estimate; aim below its window in estimate units.
    const target = (step?.retry === "smaller" ? step.target : Math.floor(window * .9 * Math.min(1, estimate / Math.max(1, details.promptTokens || estimate)))) - definitions;
    try {
      if (this.#harness.dropDetailsFirst) this.messages = dropContextDetails(this.messages, round > 0 ? undefined : this.messages.findLastIndex(message => message.role === "user"), this.#recordCompaction);
      if (estimateTokens(this.messages) > target) {
        if (!this.#compacts) this.messages = rollContext(this.messages, target, target, this.#recordCompaction);
        else if (round > 0) await this.#summarizeToolRounds();
        else this.messages = await prepareContext(this.#prompt.harnessContext, this.messages, { overhead: definitions, measured: step ? room.window : details.promptTokens, onCompaction: this.#recordCompaction, onUpdate: this.#showCompaction });
      }
    } catch { this.#job.controller.signal.throwIfAborted(); throw refusal.error(); }
    this.#measureAgainst(refusal);
    if (this.#projected() > window * .95) throw refusal.error();
    await slot.take();
  }

  #resumeError() {
    return new Error(this.#request.config.preferences.language === "ko"
      ? "출력 중 컨텍스트 압축 재개 횟수를 초과했습니다. 압축 임계값이 너무 낮거나 모델의 컨텍스트 길이가 너무 짧습니다. 하네스 설정에서 임계값·재개 횟수 또는 모델 컨텍스트 길이를 늘려 주세요."
      : "Context compaction resume limit exceeded. The compaction threshold is too low or the model context window is too short. Increase the threshold, resume limit, or context window.");
  }

  /** `raw` is the model server's own text, given when it named no numbers to show instead. */
  #overflowError(details: ContextOverflowDetails, raw?: string) {
    const { config, model } = this.#request, ko = config.preferences.language === "ko";
    const browsing = this.messages.some(message => Array.isArray(message.tool_calls) && JSON.stringify(message.tool_calls).includes("browser_"));
    const tip = browsing ? (ko ? " 전체 페이지 대신 현재 화면을 캡처하거나 페이지를 나누어 탐색해 주세요." : " Capture the current viewport or browse the page in smaller sections.") : (ko ? " 새 채팅에서 이어 가거나 모델의 컨텍스트 길이를 늘려 주세요." : " Continue in a new chat or give the model a longer context.");
    const said = raw && !details.promptTokens ? providerMessage(raw) : undefined;
    if (said) {
      const estimate = this.estimate(), limit = effectiveContextWindowTokens(model, config.models);
      return new Error(ko
        ? `모델 서버가 컨텍스트를 초과했다고 응답했습니다. 이 요청은 약 ${estimate.toLocaleString()}토큰${limit ? `, 모델의 한도는 ${limit.toLocaleString()}토큰` : ""}입니다.${tip} 서버 응답: ${said.slice(0, 300)}`
        : `The model server reports that its context is exceeded. This request is about ${estimate.toLocaleString()} tokens${limit ? `; the model's limit is ${limit.toLocaleString()}` : ""}.${tip} The server said: ${said.slice(0, 300)}`);
    }
    return new Error(ko
      ? `모델 입력 컨텍스트${details.promptTokens ? ` ${details.promptTokens.toLocaleString()}토큰이` : "가"} 사용 가능한 범위${details.contextWindow ? ` ${details.contextWindow.toLocaleString()}토큰을` : "를"} 초과했고, 안전하게 줄일 수 없습니다.${tip}`
      : `The model input${details.promptTokens ? ` (${details.promptTokens.toLocaleString()} tokens)` : ""} exceeds the available context${details.contextWindow ? ` (${details.contextWindow.toLocaleString()} tokens)` : ""} and could not be reduced safely.${tip}`);
  }
}

/** The partial answer as plain text, followed by a request to go on from where it stopped. */
const partialAnswer = (result: TurnResult): UpstreamMessage[] => result.content.trim() ? [{ role: "assistant", content: result.content }, { role: "user", content: CONTINUE_AFTER_DROP_PROMPT }] : [];
