import { recordedCall } from "./computer-calls";
import { isLinked, vmCallerId, vmDefaultPolicy, vmFetch } from "./vm";
import { ComputerError, computerOnline, removeComputer } from "./computers";
import { isVmFileTool, runVmFileTool, VM_FILE_TOOLS } from "./vm-files";
import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport, type AuthProvider, type Tool } from "@modelcontextprotocol/client";
import { z } from "zod";
import { AuthError } from "./auth";
import { db } from "./database";
import { checkReplacement, rememberRemoved, replaceTool } from "./toolbox";
import type { McpAuthType, McpConnection, McpEntitlement, McpToolInfo, McpToolPolicy } from "./types";
import type { ModelContentPart } from "./document-processing";
import { mayReachPrivateNetwork } from "./net/accounts";
import { assertOutboundHost, OutboundError, outboundFetch } from "./net/outbound";
import { describeMcpFailure, mcpStorageLink, mcpToolAlias, type McpStorageLink } from "./mcp-utils";
import { importStreamToStorage } from "./storage-chunk-upload";
import { saveTarget, type FolderScope } from "./drive-tree";
import { configureOAuthNetwork, McpOAuthError, oauthAccessToken, readOAuthConfig, type McpOAuthConfig } from "./mcp-oauth";
import { mcpOAuthPreset } from "./mcp-oauth-presets";
import { TOOL_DEFINITION_MODES, type ToolDefinitionMode } from "./mcp-tool-definitions";
import { statelessListTools, statelessToolCall, usesStatelessProtocol, type ElicitationAnswer, type ElicitationRequest } from "./mcp-stateless";
import { parseJsonText, resultBudget, slimJson, slimText } from "./mcp-result";

const CONNECTION_TIMEOUT_MS = 20_000;
export const DEFAULT_MCP_TOOL_TIMEOUT_SECONDS = 20;
export const MIN_MCP_TOOL_TIMEOUT_SECONDS = 5;
export const MAX_MCP_TOOL_TIMEOUT_SECONDS = 600;
const toolTimeoutMessage = `도구 실행 타임아웃은 ${MIN_MCP_TOOL_TIMEOUT_SECONDS}~${MAX_MCP_TOOL_TIMEOUT_SECONDS}초 사이의 정수여야 합니다.`;
const DEFAULT_TOOL_POLICY: McpToolPolicy = "session_ask";

type McpRow = {
  id: string; user_id: string; name: string; description: string; url: string;
  auth_type: McpAuthType; credential: string; enabled: number; tool_timeout_seconds: number; kind?: "user" | "vm"; oauth?: string | null; tool_definitions?: ToolDefinitionMode; created_at: string; updated_at: string;
};

const oauthSchema = z.object({
  // auto: NeuralNetUI finds the server's authorization server and registers itself when the person signs in.
  mode: z.enum(["auto", "client"]).optional().default("client"),
  clientId: z.string().trim().max(500).optional().default(""),
  clientSecret: z.string().trim().max(2000).optional().default(""),
  // Blank endpoints are filled from a known server's preset.
  authorizationUrl: z.string().trim().max(2000).optional().default("").refine(value => !value || /^https:\/\/[^\s]+$/.test(value), "OAuth 인증 주소는 HTTPS여야 합니다."),
  tokenUrl: z.string().trim().max(2000).optional().default("").refine(value => !value || /^https:\/\/[^\s]+$/.test(value), "OAuth 토큰 주소는 HTTPS여야 합니다."),
  scopes: z.array(z.string().trim().min(1).max(500)).max(50).optional().default([]),
}).refine(value => value.mode === "auto" || value.clientId, { message: "OAuth 클라이언트 ID를 입력하거나 자동 등록을 고르세요.", path: ["clientId"] });

const connectionSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500).optional().default(""),
  url: z.string().trim().url().max(2000).refine(value => { const url=new URL(value);return ["http:", "https:"].includes(url.protocol)&&!url.username&&!url.password; }, "MCP URL은 사용자 정보가 없는 HTTP(S) 주소여야 합니다."),
  authType: z.enum(["oauth", "api_key", "none"]),
  credential: z.string().max(8000).optional().default(""),
  enabled: z.boolean().optional().default(true),
  toolTimeoutSeconds: z.number().int().min(MIN_MCP_TOOL_TIMEOUT_SECONDS, toolTimeoutMessage).max(MAX_MCP_TOOL_TIMEOUT_SECONDS, toolTimeoutMessage).optional(),
  kind: z.enum(["user", "vm"]).optional().default("user"),
  oauth: oauthSchema.optional(),
  toolDefinitions: z.enum(TOOL_DEFINITION_MODES as [ToolDefinitionMode, ...ToolDefinitionMode[]]).optional(),
});

/** New connections: the virtual computer sends everything; Google's Workspace servers on demand; others capped. */
function defaultToolDefinitions(url: string, kind: "user" | "vm"): ToolDefinitionMode {
  // The virtual computer offers about 50 tools (shell, files, browser, input cards): names first, details on demand.
  if (kind === "vm") return "on_demand";
  try { if (/^(gmailmcp|calendarmcp)\.googleapis\.com$/.test(new URL(url).hostname)) return "on_demand"; } catch { /* invalid URLs are refused by the schema */ }
  return "trimmed";
}
/** Shell commands on a virtual computer can run for minutes; they report progress, but start with a long limit. */
const VM_TOOL_TIMEOUT_SECONDS = 600;

function publicConnection(row: McpRow): McpConnection {
  const oauth = row.auth_type === "oauth" ? readOAuthConfig(row.oauth) : undefined;
  return { id: row.id, name: row.name, description: row.description || undefined, url: row.url, authType: row.auth_type, hasCredential: Boolean(row.credential), enabled: row.enabled === 1, toolTimeoutSeconds: row.tool_timeout_seconds, kind: row.kind === "vm" ? "vm" : "user", toolDefinitions: row.tool_definitions || (row.kind === "vm" ? "on_demand" : "trimmed"),
    ...(oauth ? { oauth: { mode: oauth.auto ? "auto" as const : "client" as const, ...(oauth.issuer ? { issuer: oauth.issuer } : {}), registered: Boolean(oauth.clientId), clientId: oauth.auto ? "" : oauth.clientId, hasClientSecret: Boolean(oauth.clientSecret), authorizationUrl: oauth.authorizationUrl, tokenUrl: oauth.tokenUrl, scopes: oauth.scopes, signedIn: Boolean(row.credential || oauth.refreshToken), canRefresh: Boolean(oauth.refreshToken), ...(oauth.expiresAt ? { expiresAt: new Date(oauth.expiresAt).toISOString() } : {}) } } : {}),
    createdAt: row.created_at, updatedAt: row.updated_at };
}

/**
 * The OAuth record to store for an "oauth" connection given as a client (id, secret, endpoints, scopes): a blank
 * secret keeps the saved one, and the sign-in (tokens) survives only while the client and endpoints stay the same.
 * Endpoints and scopes left out are filled from a known server's preset (Google's Workspace MCP servers).
 */
function oauthRecord(input: z.infer<typeof oauthSchema>, url: string, previous?: McpRow): { oauth: string; keepTokens: boolean } {
  const preset = mcpOAuthPreset(url);
  const before = previous ? readOAuthConfig(previous.oauth) : undefined;
  // Automatic: the registration and sign-in stay while the MCP URL does; a new URL discovers and registers again.
  if (input.mode === "auto") {
    const keep = Boolean(before?.auto && previous?.url === url);
    return { oauth: JSON.stringify(keep && before ? before : { auto: true, clientId: "", authorizationUrl: "", tokenUrl: "", scopes: [] }), keepTokens: keep };
  }
  const next: McpOAuthConfig = { clientId: input.clientId, clientSecret: input.clientSecret || before?.clientSecret, authorizationUrl: input.authorizationUrl || preset?.authorizationUrl || "", tokenUrl: input.tokenUrl || preset?.tokenUrl || "", scopes: input.scopes.length ? input.scopes : preset?.scopes || [] };
  if (!next.authorizationUrl || !next.tokenUrl) throw new AuthError("OAuth 인증 주소와 토큰 주소를 입력해 주세요.", 400);
  const keepTokens = Boolean(before && before.clientId === next.clientId && before.tokenUrl === next.tokenUrl && before.authorizationUrl === next.authorizationUrl && before.scopes.join(" ") === next.scopes.join(" ") && previous?.url === url);
  return { oauth: JSON.stringify(keepTokens && before ? { ...next, refreshToken: before.refreshToken, expiresAt: before.expiresAt, account: before.account } : next), keepTokens };
}

/** The saved key, for the server it was entered for. Sent to another one, it would show a key that is never shown again. */
function savedCredential(saved: McpRow, url: string): string {
  if (saved.credential && new URL(saved.url).origin !== new URL(url).origin) throw new AuthError("서버 주소가 바뀌었습니다. 저장된 키는 이전 서버의 것이므로 토큰 또는 API 키를 다시 입력해 주세요.", 400);
  return saved.credential;
}

export function mcpEntitlement(userId: string): McpEntitlement {
  const row = db.prepare(`SELECT p.mcp_enabled AS enabled,p.max_mcp_connections AS maximum,
    (SELECT COUNT(*) FROM mcp_connections m WHERE m.user_id=u.id AND m.kind='user') AS used
    FROM users u LEFT JOIN plans p ON p.id=u.plan_id WHERE u.id=?`).get(userId) as { enabled: number | null; maximum: number | null; used: number } | undefined;
  return { enabled: row?.enabled === 1, maxConnections: row?.maximum || 0, usedConnections: row?.used || 0 };
}

export function listMcpConnections(userId: string): McpConnection[] {
  return (db.prepare("SELECT * FROM mcp_connections WHERE user_id=? ORDER BY kind='vm' DESC,created_at,name").all(userId) as McpRow[]).map(publicConnection);
}

function ownedRow(userId: string, id: string): McpRow {
  const row = db.prepare("SELECT * FROM mcp_connections WHERE id=? AND user_id=?").get(id, userId) as McpRow | undefined;
  if (!row) throw new AuthError("MCP 연결을 찾을 수 없습니다.", 404);
  return row;
}

function assertEntitled(userId: string, adding = false) {
  const entitlement = mcpEntitlement(userId);
  if (!entitlement.enabled) throw new AuthError("현재 플랜에서는 MCP 연결을 사용할 수 없습니다.", 403);
  if (adding && entitlement.usedConnections >= entitlement.maxConnections) throw new AuthError(`현재 플랜의 MCP 등록 한도(${entitlement.maxConnections}개)에 도달했습니다.`, 409);
  return entitlement;
}

export function createMcpConnection(userId: string, input: unknown): McpConnection {
  const value = connectionSchema.parse(input);
  // The virtual computer is separate from the plan's MCP allowance; an account has at most one.
  if (value.kind === "vm") { if (db.prepare("SELECT 1 FROM mcp_connections WHERE user_id=? AND kind='vm'").get(userId)) throw new AuthError("가상 컴퓨터는 하나만 등록할 수 있습니다.", 409); }
  else assertEntitled(userId, true);
  const oauth = value.authType === "oauth" && value.oauth ? oauthRecord(value.oauth, value.url) : undefined;
  // An OAuth client signs in after saving; a connection without one takes a pasted token or key.
  if (value.authType !== "none" && !oauth && !value.credential.trim()) throw new AuthError("선택한 인증 방식의 토큰 또는 API 키를 입력해 주세요.", 400);
  const replacement = checkReplacement(userId, (input as { replaces?: unknown }).replaces, value.kind);
  let id: string = randomUUID(); const stamp = new Date().toISOString();
  try {
    db.transaction(() => {
    db.prepare("INSERT INTO mcp_connections(id,user_id,name,description,url,auth_type,credential,enabled,tool_timeout_seconds,kind,oauth,tool_definitions,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(id, userId, value.name, value.description, value.url, value.authType, value.authType === "none" || oauth ? "" : value.credential.trim(), value.enabled ? 1 : 0, value.toolTimeoutSeconds ?? (value.kind === "vm" ? VM_TOOL_TIMEOUT_SECONDS : DEFAULT_MCP_TOOL_TIMEOUT_SECONDS), value.kind, oauth?.oauth ?? null, value.toolDefinitions ?? defaultToolDefinitions(value.url, value.kind), stamp, stamp);
    if (replacement) id = replaceTool(userId, id, replacement);
    })();
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new AuthError("같은 이름의 MCP 연결이 이미 있습니다.", 409);
    throw error;
  }
  return publicConnection(ownedRow(userId, id));
}

export function updateMcpConnection(userId: string, id: string, input: unknown): McpConnection {
  const previous = ownedRow(userId, id), value = connectionSchema.parse(input);
  if (previous.kind !== "vm") assertEntitled(userId);
  const oauth = value.authType === "oauth" && value.oauth ? oauthRecord(value.oauth, value.url, previous.auth_type === "oauth" ? previous : undefined) : undefined;
  // OAuth without a sign-in method is a pasted token: the old sign-in record (and its token) go.
  const pasted = value.authType === "oauth" && !oauth;
  const credential = value.authType === "none" ? "" : oauth ? (oauth.keepTokens ? previous.credential : "") : value.credential.trim() || (value.authType === previous.auth_type && !(pasted && previous.oauth) ? savedCredential(previous, value.url) : "");
  if (value.authType !== "none" && !oauth && !credential) throw new AuthError("선택한 인증 방식의 토큰 또는 API 키를 입력해 주세요.", 400);
  try {
    db.prepare("UPDATE mcp_connections SET name=?,description=?,url=?,auth_type=?,credential=?,enabled=?,tool_timeout_seconds=?,oauth=?,tool_definitions=?,updated_at=? WHERE id=? AND user_id=?")
      .run(value.name, value.description, value.url, value.authType, credential, value.enabled ? 1 : 0, value.toolTimeoutSeconds ?? previous.tool_timeout_seconds, oauth ? oauth.oauth : null, value.toolDefinitions ?? previous.tool_definitions ?? defaultToolDefinitions(previous.url, previous.kind === "vm" ? "vm" : "user"), new Date().toISOString(), id, userId);
  } catch (error) {
    if (String(error).includes("UNIQUE")) throw new AuthError("같은 이름의 MCP 연결이 이미 있습니다.", 409);
    throw error;
  }
  return publicConnection(ownedRow(userId, id));
}

export function deleteMcpConnection(userId: string, id: string) {
  const computer = db.prepare("SELECT id FROM computers WHERE connection_id=? AND user_id=?").get(id, userId) as { id: string } | undefined;
  if (computer) return removeComputer(userId, computer.id);
  const result = db.transaction(() => { rememberRemoved(userId, id); return db.prepare("DELETE FROM mcp_connections WHERE id=? AND user_id=?").run(id, userId); })();
  if (!result.changes) throw new AuthError("MCP 연결을 찾을 수 없습니다.", 404);
}

function requestSignal(signal?: AbortSignal, timeoutMs = CONNECTION_TIMEOUT_MS) {
  return signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
}

/** Our own message for an address the account may not reach. */
function networkRefusal(error: unknown): unknown {
  if (!(error instanceof OutboundError)) return error;
  if (error.reason === "blocked") return new AuthError("링크 로컬 또는 예약 주소에는 MCP를 연결할 수 없습니다.", 403);
  if (error.reason === "private") return new AuthError("내부 네트워크 MCP 연결은 관리자 계정에서만 사용할 수 있습니다.", 403);
  if (error.reason === "unresolved") return new AuthError("MCP 서버 주소를 확인할 수 없습니다.", 400);
  return error.reason === "scheme" ? new AuthError("안전하지 않은 MCP URL입니다.", 400) : error;
}
async function assertNetworkTarget(userId: string, rawUrl: string) {
  try { await assertOutboundHost(rawUrl, mayReachPrivateNetwork(userId)); } catch (error) { throw networkRefusal(error); }
}

/** The bearer token for a connection: OAuth connections signed in through NeuralNetUI renew theirs before it expires. */
function connectionToken(row: McpRow): Promise<string | undefined> {
  if (row.auth_type === "none") return Promise.resolve(undefined);
  return row.auth_type === "oauth" && row.oauth && row.id !== "test" ? oauthAccessToken(row.id) : Promise.resolve(row.credential || undefined);
}
function guardedFetchFor(userId: string, maxBytes?: number): typeof fetch {
  const send = outboundFetch({ allowPrivate: mayReachPrivateNetwork(userId), maxBytes });
  return async (input, init) => { try { return await send(input, init); } catch (error) { throw networkRefusal(error); } };
}
configureOAuthNetwork(userId => guardedFetchFor(userId, 1024 * 1024));

/**
 * What each connection offered last, so that a reply does not ask its servers again every time. The key changes with the
 * connection (its address, key or sign-in). A server that kept us waiting for nothing is remembered too, for a minute, or
 * each reply would wait for it again; one that refuses at once is simply asked again.
 */
type Listing = { updatedAt: string; until: number; tools?: Tool[]; failure?: unknown };
declare global { var neuralMcpListings: Map<string, Listing> | undefined; }
const listings = globalThis.neuralMcpListings ??= new Map<string, Listing>();
const LISTING_MS = 5 * 60_000, SLOW_FAILURE_MS = 5_000, FAILURE_MS = 60_000;

async function offeredTools(row: McpRow, signal?: AbortSignal): Promise<Tool[]> {
  // A linked computer says itself whether it is there.
  if (row.kind === "vm" && isLinked(row.url) && !computerOnline(new URL(row.url).hostname)) return listServerTools(row, signal);
  const known = listings.get(row.id), started = Date.now();
  if (known && known.updatedAt === row.updated_at && known.until > started) { if (known.tools) return known.tools; throw known.failure; }
  try { return await listServerTools(row, signal); }
  catch (failure) {
    if (!signal?.aborted && Date.now() - started > SLOW_FAILURE_MS) listings.set(row.id, { updatedAt: row.updated_at, until: Date.now() + FAILURE_MS, failure });
    throw failure;
  }
}

/** The server's tools, through the stateless transport (Google's Workspace servers) or an MCP session. */
async function listServerTools(row: McpRow, signal?: AbortSignal): Promise<Tool[]> {
  const tools = await askServerForTools(row, signal);
  // Listing may have renewed the sign-in, which changes the connection's record; a tested, unsaved address has none.
  const saved = db.prepare("SELECT url, credential, updated_at FROM mcp_connections WHERE id=?").get(row.id) as Pick<McpRow, "url" | "credential" | "updated_at"> | undefined;
  for (const [id, listing] of listings) if (listing.until <= Date.now()) listings.delete(id);
  if (saved && row.updated_at && saved.url === row.url) listings.set(row.id, { updatedAt: saved.updated_at, until: Date.now() + LISTING_MS, tools });
  return tools;
}

async function askServerForTools(row: McpRow, signal?: AbortSignal): Promise<Tool[]> {
  if (usesStatelessProtocol(row.url)) {
    await assertNetworkTarget(row.user_id, row.url);
    return await statelessListTools(row.url, await connectionToken(row), { fetch: guardedFetchFor(row.user_id), signal: requestSignal(signal) }) as unknown as Tool[];
  }
  const client = await connectedClient(row, signal);
  try { return (await client.listTools(undefined, { signal: requestSignal(signal), cacheMode: "bypass" })).tools; }
  finally { await client.close().catch(() => undefined); }
}

async function connectedClient(row: McpRow, signal?: AbortSignal) {
  const linked = row.kind === "vm" && isLinked(row.url);
  if (!linked) await assertNetworkTarget(row.user_id,row.url);
  const authProvider: AuthProvider | undefined = row.auth_type === "none" ? undefined : { token: () => connectionToken(row) };
  const guardedFetch = linked ? vmFetch({ url: row.url, userId: row.user_id }) : guardedFetchFor(row.user_id);
  // A virtual computer keeps one workspace per account, named by an opaque id.
  const requestInit = row.kind === "vm" ? { headers: { "X-NNUI-User": vmCallerId(row.user_id) } } : undefined;
  const transport = new StreamableHTTPClientTransport(new URL(row.url), { ...(authProvider ? { authProvider } : {}),fetch:guardedFetch, ...(requestInit ? { requestInit } : {}) });
  const client = new Client({ name: "NeuralNetUI", version: "3.0.0" }, { cachePartition: row.user_id });
  await client.connect(transport, { signal: requestSignal(signal) });
  return client;
}

/** Runs one exchange with an MCP server; its failures become a 400 with a readable message. Our own checks pass through. */
async function talkToServer<T>(endpoint: string, signal: AbortSignal | undefined, exchange: () => Promise<T>): Promise<T> {
  try { return await exchange(); }
  catch (error) {
    if (error instanceof McpOAuthError) throw new AuthError(error.message, error.status === 401 ? 400 : error.status);
    if (error instanceof ComputerError) throw new AuthError(error.message, error.status);
    if (error instanceof AuthError || signal?.aborted || (error as { name?: unknown })?.name === "AbortError") throw error;
    throw new AuthError(describeMcpFailure(error, endpoint), 400);
  }
}

export function toolPolicies(connectionId: string) {
  return new Map((db.prepare("SELECT tool_name,policy FROM mcp_tool_policies WHERE connection_id=?").all(connectionId) as Array<{tool_name:string;policy:McpToolPolicy}>).map(item=>[item.tool_name,item.policy]));
}

export async function listMcpTools(userId: string, connectionId: string, signal?: AbortSignal): Promise<McpToolInfo[]> {
  const row=ownedRow(userId,connectionId);
  if(row.kind!=="vm")assertEntitled(userId);
  if(!row.enabled)throw new AuthError("이 MCP 연결은 비활성화되어 있습니다.",403);
  const policies=toolPolicies(connectionId);
  return talkToServer(row.url,signal,async()=>{
    {
      const result={tools:await listServerTools(row,signal)};
      const browser=row.kind==="vm"?[...await vmBrowserToolList(userId).catch(()=>[]),...(await import("./secure-input")).SECURE_INPUT_SPECS]:[];
      return [...result.tools,...(row.kind==="vm"?VM_FILE_TOOLS:[]),...browser].map(tool=>({name:tool.name,description:tool.description,inputSchema:tool.inputSchema,policy:policies.get(tool.name)||(row.kind==="vm"?vmDefaultPolicy(tool.name):DEFAULT_TOOL_POLICY)}));
    }
  });
}

export function saveMcpToolPolicies(userId:string,connectionId:string,input:unknown){
  const owned=ownedRow(userId,connectionId);if(owned.kind!=="vm")assertEntitled(userId);
  const source=input&&typeof input==="object"?input as Record<string,unknown>:{};
  const entries=Array.isArray(source.tools)?source.tools:[];
  const parsed=entries.map(item=>{const value=item&&typeof item==="object"?item as Record<string,unknown>:{};const name=String(value.name||"").trim(),policy=String(value.policy||"") as McpToolPolicy;if(!name||name.length>200||!["blocked","always_ask","session_ask","always_allow"].includes(policy))throw new AuthError("올바르지 않은 MCP 도구 정책입니다.",400);return{name,policy};});
  const stamp=new Date().toISOString(),statement=db.prepare("INSERT INTO mcp_tool_policies(connection_id,tool_name,policy,updated_at) VALUES(?,?,?,?) ON CONFLICT(connection_id,tool_name) DO UPDATE SET policy=excluded.policy,updated_at=excluded.updated_at");
  db.transaction(()=>{for(const item of parsed)statement.run(connectionId,item.name,item.policy,stamp);})();
  return {saved:parsed.length};
}

export async function testMcpConnection(userId: string, input: unknown & { id?: string }, signal?: AbortSignal) {
  const source = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const previous = typeof source.id === "string" ? ownedRow(userId, source.id) : undefined;
  const value = connectionSchema.parse(source);
  if (value.kind !== "vm") assertEntitled(userId);
  if (value.authType === "oauth" && value.oauth) {
    if (!previous || previous.auth_type !== "oauth" || !readOAuthConfig(previous.oauth)) throw new AuthError("OAuth 연결은 저장한 뒤 로그인하고 나서 테스트할 수 있습니다.", 400);
    return talkToServer(previous.url, signal, async () => {
      const tools = await listServerTools(previous, signal);
      return { toolCount: tools.length, tools: tools.slice(0, 20).map(tool => tool.name) };
    });
  }
  const credential = value.authType === "none" ? "" : value.credential.trim() || (previous?.auth_type === value.authType ? savedCredential(previous, value.url) : "");
  if (value.authType !== "none" && !credential) throw new AuthError("연결 테스트에 사용할 토큰 또는 API 키를 입력해 주세요.", 400);
  const row: McpRow = { id: previous?.id || "test", user_id: userId, name: value.name, description: value.description, url: value.url, auth_type: value.authType, credential, enabled: 1, tool_timeout_seconds: value.toolTimeoutSeconds ?? VM_TOOL_TIMEOUT_SECONDS, kind: value.kind, created_at: "", updated_at: "" };
  return talkToServer(row.url, signal, async () => {
    const tools = await listServerTools(row, signal);
    return { toolCount: tools.length, tools: tools.slice(0, 20).map(tool => tool.name) };
  });
}

export type McpToolBinding = { advertisedName: string; connectionId: string; connectionName: string; toolName: string; tool: Tool; policy: McpToolPolicy };

/**
 * One enabled connection's tools as call bindings, blocked tools left out. Advertised names are namespaced by the
 * connection so two servers can offer tools with the same name.
 */
export async function mcpConnectionBindings(userId: string, connectionId: string, signal?: AbortSignal): Promise<McpToolBinding[]> {
  const row = ownedRow(userId, connectionId);
  if (row.kind !== "vm") assertEntitled(userId);
  if (row.enabled !== 1) return [];
  const tools = await talkToServer(row.url, signal, () => offeredTools(row, signal));
  const policies = toolPolicies(row.id);
  const bindings = new Map<string, McpToolBinding>();
  for (const tool of tools) {
    const policy = policies.get(tool.name) || (row.kind === "vm" ? vmDefaultPolicy(tool.name) : DEFAULT_TOOL_POLICY);
    if (policy === "blocked") continue;
    let advertisedName = mcpToolAlias(row.id, tool.name), suffix = 2;
    while (bindings.has(advertisedName)) advertisedName = `${mcpToolAlias(row.id, tool.name).slice(0, 60)}_${suffix++}`;
    bindings.set(advertisedName, { advertisedName, connectionId: row.id, connectionName: row.name, toolName: tool.name, tool, policy });
  }
  // The virtual computer also moves files to and from private storage; NeuralNetUI runs these itself.
  if (row.kind === "vm") for (const tool of VM_FILE_TOOLS) {
    const policy = policies.get(tool.name) || vmDefaultPolicy(tool.name);
    if (policy !== "blocked") bindings.set(mcpToolAlias(row.id, tool.name), { advertisedName: mcpToolAlias(row.id, tool.name), connectionId: row.id, connectionName: row.name, toolName: tool.name, tool, policy });
  }
  return [...bindings.values()];
}


export type McpToolProgress = { stage: "tool" | "storage"; progress: number; total?: number; message?: string; name?: string };

/** What the chat behind a call allows: the storage folder it was given, and the chat itself (its attachments). */
export type ToolSession = { folder?: FolderScope; conversationId?: string };

/**
 * Runs one MCP tool call. The connection's timeout is a limit on silence, not on total time: every progress
 * notification from the server restarts it, so a long download that keeps reporting is never cut off. Files the
 * server marks for saving (see mcpStorageLink) are then streamed into the caller's private storage the same way.
 */
export async function executeMcpTool(userId: string, binding: McpToolBinding, args: unknown, signal?: AbortSignal, onProgress?: (update: McpToolProgress) => void, elicit?: (request: ElicitationRequest) => Promise<ElicitationAnswer>, session: ToolSession = {}): Promise<{ result: unknown; content?: ModelContentPart[] }> {
  const row = ownedRow(userId, binding.connectionId);
  if (row.kind !== "vm") assertEntitled(userId);
  if (!row.enabled) throw new AuthError("이 MCP 연결은 비활성화되어 있습니다.", 403);
  if (row.kind === "vm") return recordedCall(row.id, binding.toolName, () => runMcpTool(row, userId, binding, args, signal, onProgress, elicit, session), output => (output.result as { isError?: unknown } | undefined)?.isError === true);
  return runMcpTool(row, userId, binding, args, signal, onProgress, elicit, session);
}

async function runMcpTool(row: McpRow, userId: string, binding: McpToolBinding, args: unknown, signal?: AbortSignal, onProgress?: (update: McpToolProgress) => void, elicit?: (request: ElicitationRequest) => Promise<ElicitationAnswer>, session: ToolSession = {}): Promise<{ result: unknown; content?: ModelContentPart[] }> {
  if (row.kind === "vm" && isVmFileTool(binding.toolName)) return runVmFileTool(userId, binding.toolName, (args && typeof args === "object" ? args : {}) as Record<string, unknown>, signal ?? AbortSignal.timeout(row.tool_timeout_seconds * 1000), message => onProgress?.({ stage: "storage", progress: 0, message }), session);
  const timeoutMs = (row.tool_timeout_seconds || DEFAULT_MCP_TOOL_TIMEOUT_SECONDS) * 1000;
  const response = await talkToServer(row.url, signal, async () => {
    // Google's Workspace servers: stateless calls, with the person approving data access when the server asks.
    if (usesStatelessProtocol(row.url)) {
      await assertNetworkTarget(row.user_id, row.url);
      return await statelessToolCall(row.url, () => connectionToken(row), binding.toolName, args && typeof args === "object" ? args as Record<string, unknown> : {}, { fetch: guardedFetchFor(row.user_id), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(Math.max(timeoutMs, 30_000) + 600_000)]) : AbortSignal.timeout(timeoutMs + 600_000), elicit }) as Awaited<ReturnType<Client["callTool"]>>;
    }
    const client = await connectedClient(row, signal);
    const quiet = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restart = () => { clearTimeout(timer); timer = setTimeout(() => quiet.abort(new Error(`The MCP tool reported nothing for ${row.tool_timeout_seconds || DEFAULT_MCP_TOOL_TIMEOUT_SECONDS} seconds.`)), timeoutMs); };
    restart();
    try {
      return await client.callTool({ name: binding.toolName, arguments: args && typeof args === "object" ? args as Record<string, unknown> : {} }, {
        signal: signal ? AbortSignal.any([signal, quiet.signal]) : quiet.signal,
        timeout: timeoutMs, resetTimeoutOnProgress: true, toolDefinition: binding.tool,
        onprogress: progress => { restart(); onProgress?.({ stage: "tool", progress: progress.progress, ...(progress.total !== undefined ? { total: progress.total } : {}), ...(progress.message ? { message: progress.message } : {}) }); },
      });
    } catch (error) {
      if (quiet.signal.aborted && !signal?.aborted) throw new AuthError(`MCP 도구가 ${row.tool_timeout_seconds || DEFAULT_MCP_TOOL_TIMEOUT_SECONDS}초 동안 결과도 진행 상황도 보내지 않아 중단했습니다. 오래 걸리는 도구라면 서버가 진행 상황을 보내도록 하거나 연결의 도구 실행 타임아웃을 늘려 주세요.`, 400);
      throw error;
    } finally { clearTimeout(timer); await client.close().catch(() => undefined); }
  });
  const content: ModelContentPart[] = [];
  const summaries: unknown[] = [];
  const bounded = resultBudget();
  // Servers that return structuredContent also put the same JSON in a text part (the spec asks them to): send it once.
  const structured = response.structuredContent !== undefined;
  for (const part of response.content || []) {
    const link = mcpStorageLink(part, row.url);
    if (link) {
      const saved = await saveLinkToStorage(row, userId, link, timeoutMs, signal, onProgress, session.folder);
      content.push({ type: "text", text: saved.text }); summaries.push(saved.summary);
    }
    else if (part.type === "text") {
      if (structured && parseJsonText(part.text)) continue;
      const text = bounded(slimText(part.text)); content.push({ type: "text", text }); summaries.push({ type: "text", text });
    }
    else if (part.type === "image") { content.push({ type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } }); summaries.push({ type: "image", mimeType: part.mimeType, bytes: Math.ceil(part.data.length * .75) }); }
    else if (part.type === "resource" && "text" in part.resource) { const text = bounded(slimText(part.resource.text)); content.push({ type: "text", text }); summaries.push({ type: "resource", uri: part.resource.uri, text }); }
    else summaries.push({ type: part.type });
  }
  if (structured) {
    const text = bounded(JSON.stringify(slimJson(response.structuredContent)));
    content.push({ type: "text", text });
    summaries.push({ type: "structured", text });
  }
  return { result: { connection: row.name, tool: binding.toolName, isError: response.isError === true, content: summaries }, ...(content.length ? { content } : {}) };
}

function formatBytes(bytes: number) {
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * Streams a server file into the caller's private storage. The transfer has no total time limit; it fails only when
 * no data arrives for the connection's timeout (at least a minute). A failed transfer leaves nothing in storage. The
 * server's copy is deleted after a successful save.
 */
async function saveLinkToStorage(row: McpRow, userId: string, link: McpStorageLink, toolTimeoutMs: number, signal: AbortSignal | undefined, onProgress?: (update: McpToolProgress) => void, scope?: FolderScope) {
  // Asked for each request: the tool may have run for longer than the token it started with was valid.
  const authorized = async (): Promise<Record<string, string>> => { const token = await connectionToken(row); return token ? { authorization: `Bearer ${token}` } : {}; };
  try {
    const folder = saveTarget(userId, scope);
    const send = guardedFetchFor(userId, Infinity);
    const response = await send(link.url, { headers: await authorized(), ...(signal ? { signal } : {}) });
    if (!response.ok || !response.body) { await response.body?.cancel().catch(() => undefined); throw new Error(`The MCP server answered ${response.status} for the file.`); }
    let reported = 0;
    const stored = await importStreamToStorage({
      userId, name: link.name, size: link.size, ...(folder ? { folder } : {}), ...(link.sha256 ? { sha256: link.sha256 } : {}), body: response.body,
      idleTimeoutMs: Math.max(60_000, toolTimeoutMs), ...(signal ? { signal } : {}),
      onProgress: received => { const now = Date.now(); if (now - reported < 1000 && received < link.size) return; reported = now; onProgress?.({ stage: "storage", progress: received, total: link.size, name: link.name }); },
    });
    void authorized().then(headers => send(link.url, { method: "DELETE", headers })).catch(() => undefined);
    const escaped = stored.name.replace(/([\\\]])/g, "\\$1");
    const markdown = `[${escaped}](${stored.url}?download=1)`;
    return {
      text: `Saved "${stored.name}" (${formatBytes(stored.size)}) to the user's private storage. Link for the user: ${markdown}`,
      summary: { type: "saved_to_storage", id: stored.id, name: stored.name, size: stored.size, mimeType: stored.mimeType, url: stored.url, markdown },
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    return {
      text: `Saving "${link.name}" to the user's private storage failed: ${message} Nothing was kept in storage.`,
      summary: { type: "storage_save_failed", name: link.name, size: link.size, error: message },
    };
  }
}

/** The browser tools a virtual computer carries (Obscura's, run by NeuralNetUI's browser broker), for its permission list. */
async function vmBrowserToolList(userId: string): Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>> {
  const [{ readConfig }, { browserToolSpecs }] = await Promise.all([import("./config"), import("./tools/builtin")]);
  return (await browserToolSpecs({ userId, conversationId: "vm-tool-list", config: await readConfig() })).map(spec => ({ name: spec.name, description: spec.description, inputSchema: spec.inputSchema }));
}
