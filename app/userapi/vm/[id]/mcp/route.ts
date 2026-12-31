import { grantFor, recordCall } from "@/lib/computer-apps";
import { recordComputerCall } from "@/lib/computer-calls";
import { computerFetch, LINK_SCHEME } from "@/lib/computers";
import { db } from "@/lib/database";
import { toolPolicies } from "@/lib/mcp";
import { callObscuraTool, obscuraTools } from "@/lib/obscura";
import { vmCallerId } from "@/lib/vm";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One computer as an MCP server for the apps its owner allowed (Claude, ChatGPT): its own tools and its browser's
 * under one address. NeuralNetUI only passes the calls on; tools the owner blocked are neither listed nor run.
 */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = "A computer that belongs to the user. Call computer_info first. shell_* run scripts in its home folder. For web pages use the browser_* tools: they work in a browser on this computer, in a tab of your own (browser_navigate, then browser_snapshot or browser_markdown). For desktop apps prefer the desktop_* tools when they are offered: read the window as elements with desktop_snapshot and act on them by ref; snapshot again to check the result. screen_capture, mouse and keyboard work on the whole screen. Other people and AIs may use the same computer at the same time.";
// Cloudflare gives up on an answer that stays silent for about 100 seconds; long shell commands take longer.
const BEAT_MS = 15_000;

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };
type Tool = { name: string; description?: string; inputSchema?: unknown; annotations?: unknown };
type Grant = NonNullable<ReturnType<typeof grantFor>>;
const answer = (id: Message["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const failure = (id: Message["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

function ask(grant: Grant, message: unknown, signal: AbortSignal) {
  return computerFetch(grant.user_id)(`${LINK_SCHEME}//${grant.computer_id}/mcp`, { method: "POST", signal, headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "X-NNUI-User": vmCallerId(grant.user_id) }, body: JSON.stringify(message) });
}
function connectionOf(grant: Grant) {
  const row = db.prepare("SELECT m.id, m.enabled FROM computers c JOIN mcp_connections m ON m.id = c.connection_id WHERE c.id = ?").get(grant.computer_id) as { id: string; enabled: number } | undefined;
  if (!row?.enabled) throw new Error("The owner has switched this computer off in NeuralNetUI.");
  return row.id;
}
/** Each app browses in its own session, apart from the owner's chats. */
const browserSession = (grant: Grant) => `app-${grant.id}`;

async function listTools(grant: Grant, signal: AbortSignal): Promise<Tool[]> {
  const policies = toolPolicies(connectionOf(grant));
  const own = (await (await ask(grant, { jsonrpc: "2.0", id: 1, method: "tools/list" }, signal)).json() as { result?: { tools?: Tool[] } }).result?.tools || [];
  const browser = (await obscuraTools(grant.user_id, browserSession(grant)).catch(() => [])).filter(tool => tool.name.startsWith("browser_"));
  return [...own, ...browser].filter(tool => policies.get(tool.name) !== "blocked").map(({ name, description, inputSchema, annotations }: Tool) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) }));
}

/** Runs a tool and streams the answer: progress as the computer reports it, and a sign of life while it is quiet. */
function runTool(grant: Grant, message: Message, signal: AbortSignal) {
  const encoder = new TextEncoder(), name = String(message.params?.name || "");
  const abort = new AbortController();
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (chunk: Uint8Array) => { try { controller.enqueue(chunk); } catch { /* the app went away */ } };
      const event = (payload: unknown) => write(encoder.encode(`event: message\ndata: ${JSON.stringify(payload)}\n\n`));
      write(encoder.encode(": working\n\n"));
      const beat = setInterval(() => write(encoder.encode(": working\n\n")), BEAT_MS);
      const stop = AbortSignal.any([signal, abort.signal]);
      try {
        const connectionId = connectionOf(grant), policy = toolPolicies(connectionId).get(name), started = Date.now();
        if (policy === "blocked") throw new Error(`The owner of this computer has blocked ${name}.`);
        recordCall(grant, name);
        if (name.startsWith("browser_")) event(answer(message.id, await callObscuraTool(grant.user_id, browserSession(grant), name, (message.params?.arguments || {}) as Record<string, unknown>, stop, undefined, grant.app_name)));
        else {
          let ok = false;
          try {
            const response = await ask(grant, message, stop);
            // The answer passes through unread; only its end tells whether the tool reported an error.
            let tail = "";
            const decoder = new TextDecoder();
            if ((response.headers.get("content-type") || "").includes("text/event-stream") && response.body) for (const reader = response.body.getReader();;) { const { value, done } = await reader.read(); if (done) break; write(value); tail = (tail + decoder.decode(value, { stream: true })).slice(-200); }
            else { const body = await response.json(); event(body); tail = JSON.stringify(body).slice(-200); }
            ok = response.ok && !/"isError":\s*true\s*\}\s*\}\s*$/.test(tail);
          } finally { recordComputerCall(connectionId, name, ok, Date.now() - started, grant.app_name); }
        }
      } catch (error) { event(answer(message.id, { content: [{ type: "text", text: `Error: ${error instanceof Error ? error.message : String(error)}` }], isError: true })); }
      finally { clearInterval(beat); try { controller.close(); } catch { /* already closed */ } }
    },
    cancel() { abort.abort(); },
  }), { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params, grant = grantFor(request.headers.get("authorization"), id);
  if (!grant) return Response.json({ error: "Sign in to NeuralNetUI to use this computer." }, { status: 401, headers: { "WWW-Authenticate": `Bearer resource_metadata="${publicOrigin(request)}/.well-known/oauth-protected-resource/userapi/vm/${encodeURIComponent(id)}/mcp", scope="computer"` } });
  if (grant.shared !== 1) return Response.json({ error: "The owner no longer shares this computer with other apps." }, { status: 403 });
  let message: Message;
  try { message = await request.json() as Message; } catch { return Response.json(failure(null, -32700, "Parse error"), { status: 400 }); }
  if (!message || typeof message !== "object" || Array.isArray(message) || typeof message.method !== "string") return Response.json(failure(null, -32600, "Send one JSON-RPC request."), { status: 400 });
  if (message.id === undefined || message.id === null) return new Response(null, { status: 202 });
  try {
    if (message.method === "initialize") {
      const wanted = String(message.params?.protocolVersion || "");
      return Response.json(answer(message.id, { protocolVersion: VERSIONS.includes(wanted) ? wanted : VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: "neuralnetui-computer", title: "NeuralNetUI Computer", version: "1.0.0" }, instructions: INSTRUCTIONS }));
    }
    if (message.method === "ping") return Response.json(answer(message.id, {}));
    if (message.method === "tools/list") return Response.json(answer(message.id, { tools: await listTools(grant, request.signal) }));
    if (message.method === "tools/call") return runTool(grant, message, request.signal);
    return Response.json(failure(message.id, -32601, `Method not found: ${message.method}`));
  } catch (error) { return Response.json(failure(message.id, -32000, error instanceof Error ? error.message : String(error))); }
}

export const GET = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
export const DELETE = () => new Response(null, { status: 200 });
