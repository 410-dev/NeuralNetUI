import { agentAccess, markAgentChanged } from "@/lib/agent/runtime";
import { authErrorResponse, requireUser } from "@/lib/auth";
import { addMemory, clearMemories, removeMemory, updateMemory, type MemoryStore } from "@/lib/personal-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The person's own changes to what models remember about them. */
async function change(request: Request, apply: (userId: string, store: MemoryStore, body: Record<string, unknown>) => unknown, status = 200) {
  try {
    const user = requireUser(request), body = await request.json().catch(() => ({})) as Record<string, unknown>;
    const store = body.store === "agent" ? "agent" : body.store === "chat" ? "chat" : undefined;
    if (!store) return Response.json({ error: "store must be chat or agent." }, { status: 400 });
    if (store === "agent" && !agentAccess(user.id).enabled) return Response.json({ error: "The agent is not available on this plan." }, { status: 403 });
    const result = apply(user.id, store, body);
    if (store === "agent") markAgentChanged(user.id);
    return Response.json(result, { status });
  } catch (error) { return authErrorResponse(error); }
}

export const POST = (request: Request) => change(request, (userId, store, body) => ({ memory: addMemory(userId, store, body.text) }), 201);
export const PATCH = (request: Request) => change(request, (userId, store, body) => ({ memory: updateMemory(userId, store, String(body.id || ""), body.text) }));
/** One memory by id, or with `all: true` every memory of the store. */
export const DELETE = (request: Request) => change(request, (userId, store, body) => ({ removed: body.all === true ? clearMemories(userId, store) : Number(removeMemory(userId, store, String(body.id || ""))) }));
