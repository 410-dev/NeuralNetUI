import { createReadStream, promises as fs } from "node:fs";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { searchConversations, deleteAllConversations, deleteConversations, deleteConversationsMatching, listConversations, listConversationsPage, purgeTrash, readConversation } from "@/lib/conversations";
import { createZipArchive, type ZipEntry } from "@/lib/zip-archive";
import { conversationError, saveFromPage } from "@/lib/conversation-route";
import { authErrorResponse, requireUser } from "@/lib/auth";
import { readConfig } from "@/lib/config";
import { policiesFor } from "@/lib/policies";
import { disposeConversationTools } from "@/lib/tools";
import { withoutReasoning } from "@/lib/transcript";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Packages the signed-in person's own chats, every branch included, as one archive. Each chat keeps
 * its own file so the export stays separable, and reasoning is dropped on request exactly as the
 * single-chat export drops it.
 */
async function conversationArchive(userId: string, includeReasoning: boolean) {
  const chats = (await listConversations(userId)).map(({ id, title, updatedAt }) => ({ id, title, file: `chats/${title.replace(/[^a-z0-9가-힣_-]+/gi, "-").slice(0, 80) || "chat"}-${id}.json`, updatedAt }));
  if (!chats.length) return null;
  const json = (name: string, value: unknown): ZipEntry => ({ name, data: Buffer.from(JSON.stringify(value, null, 2), "utf8") });
  return createZipArchive((async function* () {
    yield json("chats.json", { exportedAt: new Date().toISOString(), includeReasoning, chats });
    // One chat in memory at a time; others are answered while it is compressed and written.
    for (const { id, file } of chats) {
      const conversation = await readConversation(id, userId);
      if (!conversation) continue;
      yield json(file, includeReasoning ? conversation : { ...conversation, branches: conversation.branches.map((branch) => ({ ...branch, messages: branch.messages.map(withoutReasoning) })) });
    }
  })());
}

export async function GET(request: Request) {
  try {
    const user = requireUser(request);
    const config=await readConfig();await purgeTrash(user.id,config.userStorageSettings.trashRetentionDays);
    const params = new URL(request.url).searchParams;
    if (params.get("download") === "archive") {
      if (!policiesFor(config, user.role).allowChatExport) return NextResponse.json({ error: "관리자가 채팅 내보내기를 허용하지 않았습니다." }, { status: 403 });
      const archive = await conversationArchive(user.id, params.get("reasoning") !== "0");
      if (!archive) return NextResponse.json({ error: "내보낼 채팅이 없습니다." }, { status: 404 });
      const stream = createReadStream(archive.path);
      stream.once("close", () => void fs.rm(archive.directory, { recursive: true, force: true }));
      return new Response(Readable.toWeb(stream) as ReadableStream, { headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(archive.size),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`neuralnetui-chats-${new Date().toISOString().slice(0, 10)}.zip`)}`,
        "Cache-Control": "no-store",
      } });
    }
    if(params.get("manage")==="1")return NextResponse.json(await listConversationsPage(user.id,{page:Number(params.get("page")||1),pageSize:Number(params.get("pageSize")||20),query:String(params.get("q")||""),state:"active",inactiveHours:Number(params.get("inactiveHours")||0)},request.signal));
    const query = params.get("q");
    if (query !== null) return NextResponse.json({ results: await searchConversations(user.id, query, request.signal) });
    return NextResponse.json({ conversations: await listConversations(user.id) });
  }
  catch (error) { return authErrorResponse(error); }
}

export async function POST(request: Request) {
  try {
    const user = requireUser(request), input = await request.json();
    return NextResponse.json(await saveFromPage(input, user.id), { status: 201 });
  } catch (error) { return conversationError(error, "대화를 저장하지 못했습니다."); }
}

export async function DELETE(request: Request) {
  try {
    const user=requireUser(request);const body=await request.json().catch(()=>undefined) as {ids?:unknown[];filter?:{query?:unknown;inactiveHours?:unknown};expected?:unknown}|undefined;
    let ids:string[]=[];let deleted=0;
    if(Array.isArray(body?.ids)){ids=await deleteConversations([...new Set(body.ids.map(String))],user.id);deleted=ids.length;}
    else if(body?.filter){
      const filter={query:String(body.filter.query||""),inactiveHours:Number(body.filter.inactiveHours||0)};
      // `expected` is the number of chats the person agreed to delete.
      if(typeof body.expected==="number"&&(await listConversationsPage(user.id,{...filter,page:1,pageSize:1,state:"active"})).total!==body.expected)return NextResponse.json({error:"조건에 맞는 채팅 수가 그사이 바뀌었습니다. 목록을 확인하고 다시 시도해 주세요.",code:"changed"},{status:409});
      ids=await deleteConversationsMatching(user.id,filter);deleted=ids.length;
    }
    else {ids=(await listConversations(user.id)).map(item=>item.id);deleted=await deleteAllConversations(user.id);}
    await disposeConversationTools(user.id,ids);
    return NextResponse.json({deleted,ids});
  }
  catch (error) { return conversationError(error, "대화를 삭제하지 못했습니다.", 500); }
}
