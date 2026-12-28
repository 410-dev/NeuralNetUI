import { NextResponse } from "next/server";
import { promoteConversation, renameConversation, setConversationPinned, setConversationSystemPrompts, deleteConversation, readConversation, writeConversation } from "@/lib/conversations";
import { authErrorResponse, requireUser } from "@/lib/auth";
import { getChatJob } from "@/lib/chat-runtime";
import { disposeConversationTools } from "@/lib/tools";
import { settlePendingTools } from "@/lib/conversation-messages";
import { readConfig } from "@/lib/config";
import { DEFAULT_HARNESS_SETTINGS } from "@/lib/harness";
import { harnessCompletion } from "@/lib/harness-runtime";
import { connectionForModel } from "@/lib/connection-drivers";
import { scheduledMessageIdsAfter, scheduledSeqOf } from "@/lib/schedules/store";
import { scheduledRunIn } from "@/lib/schedules/runtime";
import type { Conversation, StoredMessage } from "@/lib/types";

/**
 * A save from a browser that has not seen the latest scheduled runs (its scheduledSeq is older) gets their messages put
 * back where they were, after the message before them, instead of dropping them. Saves without a number (older clients,
 * other callers) are taken as they are.
 */
async function withUnseenScheduledMessages(input: Conversation, id: string, userId: string): Promise<{ input: Conversation; changed: boolean }> {
  const known = Number(input.scheduledSeq);
  if (!Number.isFinite(known) || !Array.isArray(input.branches)) return { input, changed: false };
  const latest = scheduledSeqOf(id);
  if (known >= latest) return { input, changed: false };
  const ids = new Set(scheduledMessageIdsAfter(id, known));
  if (!ids.size) return { input, changed: false };
  const stored = await readConversation(id, userId);
  if (!stored) return { input, changed: false };
  const present = new Set(input.branches.flatMap(branch => (branch.messages || []).map(message => message.id)));
  let changed = false;
  const branches = input.branches.map(branch => {
    const source = stored.branches.find(item => item.id === branch.id);
    if (!source) return branch;
    const messages: StoredMessage[] = [...(branch.messages || [])];
    source.messages.forEach((message, index) => {
      if (!ids.has(message.id) || present.has(message.id)) return;
      // After the nearest earlier message the save still has, or at the end.
      let at = messages.length;
      for (let back = index - 1; back >= 0; back--) { const position = messages.findIndex(item => item.id === source.messages[back].id); if (position >= 0) { at = position + 1; break; } }
      messages.splice(at, 0, message); present.add(message.id); changed = true;
    });
    return { ...branch, messages };
  });
  return { input: { ...input, branches }, changed };
}

/**
 * Titles a chat the user just promoted out of temporary mode, following the harness settings the
 * automatic path uses: the first request always, plus the first response unless titles are
 * configured to be written before the model answers.
 */
async function titleFromFirstExchange(id: string, userId: string) {
  const config = await readConfig();
  const harness = config.harnessSettings || DEFAULT_HARNESS_SETTINGS;
  if (!harness.titleEnabled) return undefined;
  const conversation = await readConversation(id, userId);
  const branch = conversation?.branches.find((item) => item.id === conversation.activeBranchId) || conversation?.branches[0];
  const request = branch?.messages.find((message) => message.role === "user");
  if (!request) return undefined;
  const response = harness.titleTiming === "before" ? "" : branch?.messages.find((message) => message.role === "assistant")?.content || "";
  const model = config.models.find((item) => item.id === (harness.titleModelId || conversation?.modelId));
  if (!model || !connectionForModel(config.connections, model)) return undefined;
  const controller = new AbortController();
  const context = { config, model, userId, signal: controller.signal, onPhase: () => undefined };
  const answer = await harnessCompletion(context, harness.titleModelId, harness.titleEffort, harness.titlePrompt,
    JSON.stringify({ user: request.content.slice(0, 2000), assistant: response.slice(0, 2000) }), 256);
  const title = answer.text.split(/\r?\n/)[0].replace(/^["'#*]+|["'*]+$/g, "").trim().slice(0, 200);
  return title || undefined;
}

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  let user; try { user = requireUser(request); } catch (error) { return authErrorResponse(error); }
  let conversation = await readConversation(id, user.id);
  const active = () => { const job = getChatJob(id, user.id); return job && (job.status === "running" || job.status === "waiting"); };
  if (conversation && !active() && conversation.branches.some(branch => branch.messages.some(message => message.toolEvents?.some(event => event.status === "waiting" || event.status === "calling")))) {
    const recovered = { ...conversation, branches: conversation.branches.map(branch => ({ ...branch, messages: settlePendingTools(branch.messages) })) };
    await writeConversation(recovered, user.id, () => !active()).catch(() => undefined);
    conversation = await readConversation(id, user.id);
  }
  return conversation ? NextResponse.json({ ...conversation, scheduledSeq: scheduledSeqOf(id) }) : NextResponse.json({ error: "대화를 찾지 못했습니다." }, { status: 404 });
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const user = requireUser(request);
    const input = await request.json();
    if (input.id !== id) return NextResponse.json({ error: "대화 ID가 일치하지 않습니다." }, { status: 400 });
    // A scheduled task is answering in this chat: its reply would overwrite this save when it ends.
    if (scheduledRunIn(id)) return NextResponse.json({ error: "예약 작업이 이 채팅에서 응답하는 중입니다. 응답이 끝난 뒤 다시 시도해 주세요." }, { status: 409 });
    const merged = await withUnseenScheduledMessages(input, id, user.id);
    const saved = await writeConversation(merged.input, user.id);
    return NextResponse.json({ ...saved, scheduledSeq: scheduledSeqOf(id), ...(merged.changed ? { scheduledMerged: true } : {}) });
  } catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "대화를 저장하지 못했습니다." }, { status: 400 }); }
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params; const user = requireUser(request);
    await deleteConversation(id, user.id);
    await disposeConversationTools(user.id, [id]);
    return new Response(null, { status: 204 });
  }
  catch (error) { return NextResponse.json({ error: error instanceof Error ? error.message : "대화를 삭제하지 못했습니다." }, { status: 400 }); }
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  let user; try { user = requireUser(request); } catch (error) { return authErrorResponse(error); }
  const { id } = await context.params;
  const body = await request.json().catch(() => ({}));
  if (body.promote === true) {
    if (!promoteConversation(id, user.id)) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    // A failed title must not undo the save the user just asked for.
    const title = await titleFromFirstExchange(id, user.id).catch(() => undefined);
    if (title) renameConversation(id, user.id, title, true);
    return NextResponse.json({ promoted: true, ...(title ? { title } : {}) });
  }
  if (body.systemPromptOverrides && typeof body.systemPromptOverrides === "object") {
    return setConversationSystemPrompts(id, user.id, body.systemPromptOverrides) ? NextResponse.json({ saved: true }) : NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }
  if (typeof body.pinned === "boolean") {
    return setConversationPinned(id, user.id, body.pinned) ? NextResponse.json({ pinned: body.pinned }) : NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }
  try {
    return renameConversation(id, user.id, body.title) ? NextResponse.json({ title: String(body.title).trim() }) : NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  } catch { return NextResponse.json({ error: "Title must contain 1–200 characters" }, { status: 400 }); }
}
