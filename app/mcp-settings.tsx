"use client";

import { Cable, CirclePlus, Copy, LogIn, Info, LoaderCircle, Pencil, PlugZap, Save, Settings, ShieldCheck, Trash2, X } from "lucide-react";
import { FormEvent, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { McpAuthType, McpConnection, McpEntitlement, McpToolInfo, McpToolPolicy } from "@/lib/types";
import { useModalFocus } from "@/lib/use-modal-focus";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";
import { loadToolbox, ReplaceChoice, usedBy, useToolbox } from "./toolbox-settings";
import type { Replacement } from "@/lib/toolbox";
import { useMessageDialog } from "./message-dialog";
import { readApiResponse } from "@/lib/client-response";
import { MCP_OAUTH_CALLBACK_PATH, mcpOAuthPreset } from "@/lib/mcp-oauth-presets";

type McpDraft = { id?: string; name: string; description: string; url: string; authType: McpAuthType; credential: string; enabled: boolean; toolTimeoutSeconds: string; hasCredential?: boolean;
  /** auto: discover and register (standard MCP); client: a client typed in; token: a pasted access token. */
  oauthMode: "auto" | "client" | "token";
  oauthClientId: string; oauthClientSecret: string; oauthAuthorizationUrl: string; oauthTokenUrl: string; oauthScopes: string; toolDefinitions: "full" | "trimmed" | "on_demand" };
const MIN_TOOL_TIMEOUT = 5, MAX_TOOL_TIMEOUT = 600, DEFAULT_TOOL_TIMEOUT = 20;
const emptyDraft = (): McpDraft => ({ name: "", description: "", url: "", authType: "none", credential: "", enabled: true, toolTimeoutSeconds: String(DEFAULT_TOOL_TIMEOUT), oauthMode: "auto", oauthClientId: "", oauthClientSecret: "", oauthAuthorizationUrl: "", oauthTokenUrl: "", oauthScopes: "", toolDefinitions: "trimmed" });
const draftFrom = (connection: McpConnection): McpDraft => ({ ...emptyDraft(), ...connection, description: connection.description || "", credential: "", toolTimeoutSeconds: String(connection.toolTimeoutSeconds ?? DEFAULT_TOOL_TIMEOUT),
  oauthMode: connection.oauth ? connection.oauth.mode : connection.authType === "oauth" ? "token" : "auto",
  oauthClientId: connection.oauth?.clientId || "", oauthAuthorizationUrl: connection.oauth?.authorizationUrl || "", oauthTokenUrl: connection.oauth?.tokenUrl || "", oauthScopes: (connection.oauth?.scopes || []).join("\n") });
/** A known server (Google's Workspace MCP servers) fills the OAuth endpoints and scopes left blank. */
function withPreset(draft: McpDraft): McpDraft {
  // Google's Workspace servers describe every field at length: their definitions go on demand unless changed.
  if (!draft.id && mcpOAuthPreset(draft.url)?.scopes.length && draft.toolDefinitions === "trimmed") draft = { ...draft, toolDefinitions: "on_demand" };
  const preset = draft.authType === "oauth" ? mcpOAuthPreset(draft.url) : undefined;
  if (!preset) return draft;
  // Google has no client registration: its servers need a client of the person's own.
  return { ...draft, oauthMode: draft.oauthMode === "auto" ? "client" : draft.oauthMode, oauthAuthorizationUrl: draft.oauthAuthorizationUrl || preset.authorizationUrl, oauthTokenUrl: draft.oauthTokenUrl || preset.tokenUrl, oauthScopes: draft.oauthScopes || preset.scopes.join("\n") };
}

const policies:McpToolPolicy[]=["blocked","always_ask","session_ask","always_allow"];
function policyLabel(policy:McpToolPolicy,ko:boolean){return ({blocked:ko?"차단":"Block",always_ask:ko?"항상 묻기":"Always ask",session_ask:ko?"세션마다 묻기":"Ask per session",always_allow:ko?"항상 허용":"Always allow"})[policy];}

export function McpToolPolicyDialog({ko,connection,onClose}:{ko:boolean;connection:McpConnection;onClose:()=>void}){
  const ref=useModalFocus(onClose),[tools,setTools]=useState<McpToolInfo[]>([]),[busy,setBusy]=useState(true),[saving,setSaving]=useState(false),[notice,setNotice]=useState(""),[details,setDetails]=useState<string>();
  useEffect(()=>{let live=true;void fetch(`/api/mcp-connections/${connection.id}/tools`,{cache:"no-store"}).then(async response=>{const body=await readApiResponse<{tools:McpToolInfo[]}>(response,ko?"ko":"en");if(live)setTools(body.tools);}).catch(error=>live&&setNotice(error instanceof Error?error.message:String(error))).finally(()=>live&&setBusy(false));return()=>{live=false};},[connection.id]);
  async function save(){setSaving(true);setNotice("");try{const response=await fetch(`/api/mcp-connections/${connection.id}/tools`,{method:"PUT",headers:{"Content-Type":"application/json"},body:JSON.stringify({tools:tools.map(({name,policy})=>({name,policy}))})});await readApiResponse(response,ko?"ko":"en");onClose();}catch(error){setNotice(error instanceof Error?error.message:String(error));}finally{setSaving(false);}}
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer mcp-modal-layer" role="dialog" aria-modal="true" aria-label={ko?`${connection.name} 도구 권한`:`${connection.name} tool permissions`}><button className="settings-backdrop" tabIndex={-1} onClick={onClose}/><section className="harness-dialog mcp-tool-policy-dialog"><header><div><h2>{ko?"MCP 도구 권한":"MCP tool permissions"}</h2><p>{connection.name} · {ko?"각 도구가 모델에 노출되고 실행되는 방식을 정합니다.":"Choose how each tool is exposed and authorized."}</p></div><button onClick={onClose} aria-label={ko?"닫기":"Close"}><X size={20}/></button></header><div className="mcp-tool-policy-list">{busy?<div className="mcp-tool-loading"><LoaderCircle className="spin" size={20}/>{ko?"도구 목록을 불러오는 중":"Loading tools"}</div>:tools.map(tool=><article key={tool.name}><div className="mcp-tool-policy-heading"><div><strong>{tool.name}</strong><small>{tool.description||(ko?"설명이 제공되지 않았습니다.":"No description provided.")}</small></div><button className="mcp-tool-info" aria-label={ko?`${tool.name} 정보`:`About ${tool.name}`} aria-expanded={details===tool.name} onClick={()=>setDetails(current=>current===tool.name?undefined:tool.name)}><Info size={16}/></button></div>{details===tool.name&&<div className="mcp-tool-detail"><p>{tool.description||(ko?"이 MCP 서버가 상세 설명을 제공하지 않았습니다.":"This MCP server did not provide a detailed description.")}</p><pre>{JSON.stringify(tool.inputSchema||{},null,2)}</pre></div>}<div className="mcp-policy-segments" role="radiogroup" aria-label={ko?`${tool.name} 권한`:`${tool.name} permission`}>{policies.map(policy=><button key={policy} role="radio" aria-checked={tool.policy===policy} className={tool.policy===policy?"active":""} onClick={()=>setTools(current=>current.map(item=>item.name===tool.name?{...item,policy}:item))}>{policyLabel(policy,ko)}</button>)}</div></article>)}</div>{notice&&<p className="settings-notice" role="alert">{notice}</p>}<footer className="mcp-dialog-actions"><button className="secondary-button" onClick={onClose}>{ko?"취소":"Cancel"}</button><button className="save-button" disabled={busy||saving} onClick={()=>void save()}>{saving?<LoaderCircle className="spin" size={15}/>:<ShieldCheck size={15}/>} {ko?"권한 저장":"Save permissions"}</button></footer></section></div>,document.body);
}

function McpConnectionDialog({ ko, initial, onClose, onSaved }: { ko: boolean; initial?: McpConnection; onClose: () => void; onSaved: () => void }) {
  const ref = useModalFocus(onClose);
  const [saved, setSaved] = useState<McpConnection | undefined>(initial);
  const [draft, setDraft] = useState<McpDraft>(() => initial ? draftFrom(initial) : emptyDraft());
  const [notice, setNotice] = useState(""), [busy, setBusy] = useState(false), [testing, setTesting] = useState(false), [signingIn, setSigningIn] = useState(false);
  const { toolbox } = useToolbox(ko), removed = saved ? [] : (toolbox?.removed ?? []).filter(item => item.kind !== "vm"), [choice, setChoice] = useState<Replacement | null>();
  const toolTimeoutSeconds = Number(draft.toolTimeoutSeconds);
  const timeoutValid = Number.isInteger(toolTimeoutSeconds) && toolTimeoutSeconds >= MIN_TOOL_TIMEOUT && toolTimeoutSeconds <= MAX_TOOL_TIMEOUT;
  // OAuth with a client signs in through NeuralNetUI; OAuth without one takes a pasted access token, as before.
  const oauthAuto = draft.authType === "oauth" && draft.oauthMode === "auto";
  const oauthClient = draft.authType === "oauth" && draft.oauthMode === "client";
  const oauthSignIn = oauthAuto || oauthClient;
  const { oauthMode: _mode, oauthClientId, oauthClientSecret, oauthAuthorizationUrl, oauthTokenUrl, oauthScopes, ...base } = draft;
  const payload = { ...base, ...(!saved && choice ? { replaces: choice } : {}), credential: oauthSignIn ? "" : draft.credential.trim(), toolTimeoutSeconds,
    ...(oauthAuto ? { oauth: { mode: "auto" } } : {}),
    ...(oauthClient ? { oauth: { mode: "client", clientId: oauthClientId.trim(), clientSecret: oauthClientSecret.trim(), authorizationUrl: oauthAuthorizationUrl.trim(), tokenUrl: oauthTokenUrl.trim(), scopes: oauthScopes.split(/[\s,]+/).map(item => item.trim()).filter(Boolean) } } : {}) };
  const credentialNeeded = draft.authType !== "none" && !oauthSignIn && !draft.credential.trim() && !(draft.hasCredential && !saved?.oauth);
  const redirectUri = typeof window === "undefined" ? "" : `${window.location.origin}${MCP_OAUTH_CALLBACK_PATH}`;
  async function persist() {
    const response = await fetch(saved ? `/api/mcp-connections/${saved.id}` : "/api/mcp-connections", { method: saved ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const body = await readApiResponse<{ connection: McpConnection }>(response, ko ? "ko" : "en");
    setSaved(body.connection); setDraft(current => ({ ...current, id: body.connection.id, hasCredential: body.connection.hasCredential, oauthClientSecret: "" }));
    return body.connection;
  }
  const [windowClosed, setWindowClosed] = useState(false);
  /** The sign-in being waited for: cancelling, starting over or closing the dialog ends the wait. */
  const waiting = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => waiting.current?.abort(), []);
  /** Saves, then opens the provider's sign-in in a new window and waits until the connection reports it is signed in. */
  async function signIn() {
    if (!valid) return;
    waiting.current?.abort();
    const wait = waiting.current = new AbortController(), { signal } = wait;
    const popup = window.open("about:blank", "nnui-mcp-oauth", "width=520,height=720");
    // The page the provider returns to tells its opener how it went; the list is still asked, as not every provider keeps the opener.
    let nudge = () => {}, refused = false;
    window.addEventListener("message", event => { if (event.origin === window.location.origin && event.data?.type === "nnui-mcp-oauth") { refused = event.data.ok !== true; nudge(); } }, { signal });
    const pause = () => new Promise<void>(resolve => { const timer = setTimeout(resolve, 2000); nudge = () => { clearTimeout(timer); resolve(); }; signal.addEventListener("abort", nudge, { once: true }); });
    setSigningIn(true); setWindowClosed(false); setNotice("");
    try {
      const connection = await persist();
      onSaved();
      const started = await readApiResponse<{ url: string; redirectUri: string }>(await fetch(`/api/mcp-connections/${connection.id}/oauth`, { method: "POST" }), ko ? "ko" : "en");
      if (signal.aborted) { popup?.close(); return; }
      if (popup && !popup.closed) popup.location.href = started.url; else window.open(started.url, "_blank");
      setNotice(ko ? `새 창에서 로그인하고 권한을 허용해 주세요. (리디렉션 URI: ${started.redirectUri})` : `Sign in and allow access in the new window. (Redirect URI: ${started.redirectUri})`);
      const before = connection.updatedAt;
      const deadline = Date.now() + 10 * 60_000;
      while (Date.now() < deadline) {
        await pause();
        if (signal.aborted) return;
        if (refused) throw new Error(ko ? "로그인하지 못했습니다. 다시 시도해 주세요." : "The sign-in did not succeed. Try again.");
        const list = await fetch("/api/mcp-connections", { cache: "no-store", signal }).then(response => readApiResponse<{ connections: McpConnection[] }>(response)).catch(() => undefined);
        if (signal.aborted) return;
        const current = list?.connections.find(item => item.id === connection.id);
        if (current?.oauth?.signedIn && current.updatedAt !== before) {
          setSaved(current); setNotice(ko ? "로그인했습니다. 연결 테스트로 도구를 확인해 보세요." : "Signed in. Use Test connection to check the tools."); onSaved(); return;
        }
        // Some providers cut the window off from this page, which then looks closed while the person is still signing in:
        // the wait goes on, but the button works again.
        if (popup?.closed) setWindowClosed(true);
      }
      setNotice(ko ? "로그인이 확인되지 않았습니다. 다시 시도해 주세요." : "The sign-in was not confirmed. Try again.");
    } catch (error) { if (signal.aborted) return; if (popup && !popup.closed) popup.close(); setNotice(error instanceof Error ? error.message : String(error)); }
    finally { if (waiting.current === wait) { wait.abort(); setSigningIn(false); } }
  }
  function cancelSignIn() { waiting.current?.abort(); setSigningIn(false); setNotice(ko ? "로그인을 취소했습니다. 연결은 저장되어 있습니다." : "Sign-in cancelled. The connection is saved."); }
  const valid = Boolean((!removed.length || choice !== undefined) && draft.name.trim() && draft.url.trim() && !credentialNeeded && timeoutValid && (!oauthClient || (draft.oauthClientId.trim() && draft.oauthAuthorizationUrl.trim() && draft.oauthTokenUrl.trim())));
  async function test() {
    if (!valid) return;
    setTesting(true); setNotice("");
    try {
      const response = await fetch("/api/mcp-connections/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, ...(saved ? { id: saved.id } : {}) }) });
      const body = await readApiResponse<{ toolCount: number }>(response, ko ? "ko" : "en");
      setNotice(ko ? `연결됨: 도구 ${body.toolCount}개를 확인했습니다.` : `Connected: found ${body.toolCount} tools.`);
    } catch (error) { setNotice(error instanceof Error ? error.message : (ko ? "연결 테스트에 실패했습니다." : "Connection test failed.")); }
    finally { setTesting(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault(); if (!valid) return;
    setBusy(true); setNotice("");
    try {
      await persist();
      onSaved(); onClose();
    } catch (error) { setNotice(error instanceof Error ? error.message : (ko ? "MCP 연결을 저장하지 못했습니다." : "Unable to save the MCP connection.")); }
    finally { setBusy(false); }
  }
  const credentialLabel = draft.authType === "oauth" ? (ko ? "OAuth 액세스 토큰" : "OAuth access token") : (ko ? "API 키" : "API key");
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer mcp-modal-layer" role="dialog" aria-modal="true" aria-label={ko ? "MCP 연결 등록" : "Add MCP connection"}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose}/>
    <form className="harness-dialog mcp-connection-dialog" onSubmit={save}>
      <header><div><h2>{initial ? (ko ? "MCP 연결 수정" : "Edit MCP connection") : (ko ? "MCP 연결 등록" : "Add MCP connection")}</h2><p>{ko ? "원격 MCP 서버의 기본 정보와 인증 방식을 설정합니다." : "Configure the remote MCP server and its authentication."}</p></div><button type="button" onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20}/></button></header>
      <div className="form-grid"><label className="field"><span>{ko ? "MCP 이름" : "MCP name"}</span><input required maxLength={80} value={draft.name} onChange={event=>setDraft(current=>({...current,name:event.target.value}))} placeholder={ko ? "예: 사내 문서 검색" : "e.g. Internal docs"}/></label><label className="field"><span>{ko ? "설명 (선택)" : "Description (optional)"}</span><input maxLength={500} value={draft.description} onChange={event=>setDraft(current=>({...current,description:event.target.value}))}/></label></div>
      <label className="field"><span>{ko ? "연결 URL" : "Connection URL"}</span><input required type="url" value={draft.url} onChange={event=>setDraft(current=>withPreset({...current,url:event.target.value}))} placeholder="https://example.com/mcp"/><small>{ko ? "Streamable HTTP를 지원하는 MCP 엔드포인트를 입력하세요." : "Enter an MCP endpoint that supports Streamable HTTP."}</small></label>
      <label className="field"><span>{ko ? "인증" : "Authentication"}</span><SelectMenu label={ko ? "인증" : "Authentication"} value={draft.authType} options={[{value:"oauth",label:"OAuth"},{value:"api_key",label:ko?"API Key":"API key"},{value:"none",label:ko?"인증 없음":"No authentication"}]} onChange={value=>setDraft(current=>withPreset({...current,authType:value as McpAuthType,credential:value==="none"?"":current.credential}))}/></label>
      {draft.authType==="oauth"&&<div className="mcp-oauth-box">
        <div className="mcp-oauth-modes" role="radiogroup" aria-label={ko?"OAuth 방식":"OAuth method"}>{([["auto",ko?"자동 등록 (권장)":"Automatic (recommended)"],["client",ko?"클라이언트 직접 입력":"Own client"],["token",ko?"토큰 붙여넣기":"Paste a token"]] as const).map(([mode,label])=><button key={mode} type="button" role="radio" aria-checked={draft.oauthMode===mode} className={draft.oauthMode===mode?"active":""} onClick={()=>setDraft(current=>({...current,oauthMode:mode}))}>{label}</button>)}</div>
        {oauthAuto&&<p className="mcp-oauth-help">{ko?"MCP 서버가 알려 주는 인증 서버를 찾아 NeuralNetUI를 클라이언트로 등록한 뒤 로그인합니다. 클라이언트 ID나 토큰을 넣을 필요가 없고, 토큰은 자동으로 갱신됩니다. 표준 MCP 인증(동적 클라이언트 등록)을 지원하는 서버에서 쓸 수 있습니다.":"Finds the authorization server the MCP server names, registers NeuralNetUI as a client and signs in. No client ID or token to enter, and tokens renew themselves. Works with servers that support standard MCP authorization (dynamic client registration)."}{saved?.oauth?.mode==="auto"&&saved.oauth.issuer?<><br/>{ko?"인증 서버":"Authorization server"}: <code>{saved.oauth.issuer}</code></>:null}</p>}
        {oauthClient&&<><div className="form-grid"><label className="field"><span>{ko?"클라이언트 ID":"Client ID"}</span><input autoComplete="off" value={draft.oauthClientId} onChange={event=>setDraft(current=>({...current,oauthClientId:event.target.value}))} placeholder="1234-abc.apps.googleusercontent.com"/></label>
          <label className="field"><span>{ko?"클라이언트 시크릿 (선택)":"Client secret (optional)"}</span><input type="password" autoComplete="off" value={draft.oauthClientSecret} onChange={event=>setDraft(current=>({...current,oauthClientSecret:event.target.value}))} placeholder={saved?.oauth?.hasClientSecret?(ko?"저장된 값 유지":"Keep saved value"):"••••••••"}/></label></div>
          <div className="form-grid"><label className="field"><span>{ko?"인증 주소":"Authorization URL"}</span><input value={draft.oauthAuthorizationUrl} onChange={event=>setDraft(current=>({...current,oauthAuthorizationUrl:event.target.value}))} placeholder="https://…/authorize"/></label>
          <label className="field"><span>{ko?"토큰 주소":"Token URL"}</span><input value={draft.oauthTokenUrl} onChange={event=>setDraft(current=>({...current,oauthTokenUrl:event.target.value}))} placeholder="https://…/token"/></label></div>
        <label className="field"><span>{ko?"권한 범위 (scope)":"Scopes"}</span><textarea rows={3} spellCheck={false} value={draft.oauthScopes} onChange={event=>setDraft(current=>({...current,oauthScopes:event.target.value}))}/><small>{ko?"한 줄에 하나씩. Google Gmail·Calendar MCP 주소를 넣으면 인증·토큰 주소와 권한이 자동으로 채워집니다.":"One per line. Google's Gmail and Calendar MCP URLs fill in the endpoints and scopes."}</small></label>
        <div className="field"><span>{ko?"리디렉션 URI (OAuth 클라이언트에 등록)":"Redirect URI (register it on the OAuth client)"}</span><div className="mcp-oauth-redirect"><code>{redirectUri}</code><button type="button" className="subtle-action" onClick={()=>void navigator.clipboard?.writeText(redirectUri)}><Copy size={13}/>{ko?"복사":"Copy"}</button></div></div></>}
        {oauthSignIn&&<div className="mcp-oauth-status"><span>{saved?.oauth?.signedIn&&saved.oauth.mode===draft.oauthMode?(ko?`로그인됨${saved.oauth.canRefresh?" · 자동 갱신":" · 갱신 토큰 없음(만료되면 다시 로그인)"}`:`Signed in${saved.oauth.canRefresh?" · renews itself":" · no refresh token (sign in again when it expires)"}`):(ko?"로그인 필요":"Not signed in")}</span>
          <button type="button" className="secondary-button" disabled={!valid||signingIn&&!windowClosed||busy} onClick={()=>void signIn()}>{signingIn&&!windowClosed?<LoaderCircle className="spin" size={15}/>:<LogIn size={15}/>} {saved?.oauth?.signedIn&&saved.oauth.mode===draft.oauthMode?(ko?"다시 로그인":"Sign in again"):(ko?"저장하고 로그인":"Save and sign in")}</button>
          {signingIn&&<button type="button" className="subtle-action" onClick={cancelSignIn}>{ko?"로그인 취소":"Cancel sign-in"}</button>}</div>}
      </div>}
      {draft.authType!=="none"&&!oauthSignIn&&<label className="field"><span>{credentialLabel}</span><input type="password" autoComplete="off" required={!draft.hasCredential} value={draft.credential} onChange={event=>setDraft(current=>({...current,credential:event.target.value}))} placeholder={draft.hasCredential?(ko?"저장된 값 유지":"Keep saved value"):"••••••••"}/><small>{draft.authType==="oauth"?(ko?"이미 발급받은 OAuth 액세스 토큰을 Bearer 인증으로 보냅니다. 만료되면 직접 바꿔 넣어야 합니다. 보통은 자동 등록을 쓰세요.":"Sends an access token you already have as Bearer authentication; replace it yourself when it expires. Automatic registration is usually better."):(ko?"API 키를 Bearer 인증으로 전송합니다.":"The API key is sent as Bearer authentication.")}</small></label>}
      <label className="field"><span>{ko?"도구 정의 전달 방식":"Tool definitions sent to the model"}</span><SelectMenu label={ko?"도구 정의 전달 방식":"Tool definitions"} value={draft.toolDefinitions} options={[{value:"trimmed",label:ko?"길이 제한 (기본)":"Length-capped (default)"},{value:"on_demand",label:ko?"필요할 때만":"On demand"},{value:"full",label:ko?"전체":"Full"}]} onChange={value=>setDraft(current=>({...current,toolDefinitions:value as McpDraft["toolDefinitions"]}))}/><small>{draft.toolDefinitions==="on_demand"
        ?(ko?"요청마다 도구 이름과 한 줄 설명만 보냅니다. 모델이 쓰려는 도구의 전체 설명과 입력 형식은 get_tool_details로 그때 받아 봅니다(처음 쓰는 도구마다 한 번 더 왕복). 도구가 많고 설명이 긴 서버(Google Gmail·Calendar 등)에 알맞습니다.":"Only names and one-line summaries go with each request; the model reads a tool's full description and arguments with get_tool_details when it needs them (one extra round trip per tool). Suits servers with many, long tools such as Google Gmail and Calendar.")
        :draft.toolDefinitions==="full"?(ko?"서버가 보낸 설명과 입력 형식을 그대로 보냅니다.":"Descriptions and argument schemas go as the server sends them.")
        :(ko?"도구 설명은 1,000자, 입력 항목 설명은 300자에서 자릅니다. 형식·필수 항목·선택지는 그대로입니다.":"Tool descriptions are cut at 1,000 characters and field descriptions at 300; types, required fields and choices stay.")}</small></label>
      <label className="field"><span>{ko?"도구 실행 타임아웃 (초)":"Tool timeout (seconds)"}</span><input required type="number" inputMode="numeric" min={MIN_TOOL_TIMEOUT} max={MAX_TOOL_TIMEOUT} step={1} value={draft.toolTimeoutSeconds} aria-invalid={!timeoutValid} onChange={event=>setDraft(current=>({...current,toolTimeoutSeconds:event.target.value}))}/><small>{ko?`도구 한 번 호출의 최대 대기 시간입니다. ${MIN_TOOL_TIMEOUT}~${MAX_TOOL_TIMEOUT}초, 기본값 ${DEFAULT_TOOL_TIMEOUT}초.`:`Maximum wait for a single tool call. ${MIN_TOOL_TIMEOUT}–${MAX_TOOL_TIMEOUT} seconds, default ${DEFAULT_TOOL_TIMEOUT}.`}</small></label>
      <div className="general-setting-card general-toggle-card"><div><strong>{ko?"이 연결 사용":"Use this connection"}</strong><small>{ko?"끄면 등록 정보는 유지되지만 채팅 도구에 나타나지 않습니다.":"When off, the record stays saved but is hidden from chat tools."}</small></div><button type="button" role="switch" aria-label={ko?"이 연결 사용":"Use this connection"} aria-checked={draft.enabled} className={`toggle ${draft.enabled?"on":""}`} onClick={()=>setDraft(current=>({...current,enabled:!current.enabled}))}><i/></button></div>
      {notice&&<p className="settings-notice" role="status">{notice}</p>}
      <ReplaceChoice ko={ko} removed={removed} value={choice} onChange={setChoice}/>
      <footer className="mcp-dialog-actions"><button type="button" className="secondary-button" disabled={!valid||testing||busy} onClick={()=>void test()}>{testing?<LoaderCircle className="spin" size={15}/>:<PlugZap size={15}/>} {ko?"연결 테스트":"Test connection"}</button><button className="save-button" disabled={!valid||busy||testing}>{busy?<LoaderCircle className="spin" size={15}/>:<ShieldCheck size={15}/>} {initial?(ko?"변경 저장":"Save changes"):(ko?"등록":"Add connection")}</button></footer>
    </form>
  </div>,document.body);
}

export function McpSettings({ ko, connections: initialConnections, entitlement: initialEntitlement, onChanged }: { ko: boolean; connections: McpConnection[]; entitlement: McpEntitlement; onChanged: (connections: McpConnection[], entitlement: McpEntitlement) => void }) {
  const [connections,setConnections]=useState(initialConnections),[entitlement,setEntitlement]=useState(initialEntitlement),[editing,setEditing]=useState<McpConnection|"new">(),[permissions,setPermissions]=useState<McpConnection>(),[notice,setNotice]=useState("");
  const {dialog,confirm}=useMessageDialog(ko);
  async function refresh(){const response=await fetch("/api/mcp-connections",{cache:"no-store"}),body=await readApiResponse<{connections:McpConnection[];entitlement:McpEntitlement}>(response,ko?"ko":"en");setConnections(body.connections);setEntitlement(body.entitlement);onChanged(body.connections,body.entitlement);}
  async function remove(connection:McpConnection){const names=usedBy((await loadToolbox(ko).catch(()=>undefined))?.connected.find(item=>item.id===`mcp:${connection.id}`)?.use??{agent:false,tasks:[]},ko);if(!await confirm({tone:"danger",title:ko?"MCP 연결 삭제":"Delete MCP connection",message:ko?`${connection.name} 연결을 삭제할까요?`:`Delete ${connection.name}?`,detail:`${ko?"저장된 인증 정보도 함께 삭제되며 되돌릴 수 없습니다.":"Its saved credential will also be deleted. This cannot be undone."}${names.length?` ${ko?"지금 쓰는 곳:":"In use by:"} ${names.join(", ")}`:""}`,confirmLabel:ko?"삭제":"Delete"}))return;const response=await fetch(`/api/mcp-connections/${connection.id}`,{method:"DELETE"});try{await readApiResponse(response,ko?"ko":"en");await refresh();}catch(error){setNotice(error instanceof Error?error.message:String(error));}}
  const canAdd=entitlement.enabled&&entitlement.usedConnections<entitlement.maxConnections;
  // The account's computer has its own settings section (computer-settings.tsx).
  const userConnections=connections.filter(connection=>connection.kind!=="vm");
  return <div className="settings-section mcp-settings"><SectionTitle icon={<Cable size={19}/>} title={ko?"MCP 연결":"MCP connections"} description={ko?"계정에 연결할 원격 MCP 서버를 등록하고 채팅에서 사용할 도구를 관리합니다.":"Register remote MCP servers for your account and control the tools available in chat."} action={<button className="subtle-action" disabled={!canAdd} onClick={()=>setEditing("new")}><CirclePlus size={15}/>{ko?"MCP 추가":"Add MCP"}</button>}/>
    <div className={`mcp-plan-summary ${entitlement.enabled?"":"disabled"}`}><div><strong>{entitlement.enabled?(ko?"MCP 사용 가능":"MCP available"):(ko?"현재 플랜에서 사용할 수 없음":"Not available on this plan")}</strong><small>{ko?`${entitlement.usedConnections} / ${entitlement.maxConnections}개 등록됨`:`${entitlement.usedConnections} of ${entitlement.maxConnections} registered`}</small></div></div>
    {userConnections.length?<div className="mcp-connection-list">{userConnections.map(connection=><article key={connection.id} className={connection.enabled?"":"disabled"}><span className="mcp-connection-mark"><Cable size={18}/></span><div><strong>{connection.name}</strong><small>{connection.description||connection.url}</small><em>{connection.authType==="none"?(ko?"인증 없음":"No auth"):connection.authType==="oauth"?(connection.oauth&&!connection.oauth.signedIn?(ko?"OAuth · 로그인 필요":"OAuth · sign-in needed"):"OAuth"):"API Key"}</em></div><span className="mcp-row-actions"><button disabled={!connection.enabled} aria-label={ko?`${connection.name} 도구 권한`:`${connection.name} tool permissions`} onClick={()=>setPermissions(connection)}><Settings size={16}/></button><button aria-label={ko?`${connection.name} 수정`:`Edit ${connection.name}`} onClick={()=>setEditing(connection)}><Pencil size={16}/></button><button className="danger" aria-label={ko?`${connection.name} 삭제`:`Delete ${connection.name}`} onClick={()=>void remove(connection)}><Trash2 size={16}/></button></span></article>)}</div>:<div className="mcp-empty"><Cable size={25}/><strong>{ko?"등록된 MCP 연결이 없습니다.":"No MCP connections yet."}</strong><small>{entitlement.enabled?(ko?"MCP를 추가하면 채팅의 도구 메뉴에 표시됩니다.":"Add one to show it in the chat tools menu."):(ko?"관리자가 플랜에서 MCP 사용을 활성화해야 합니다.":"An administrator must enable MCP for your plan.")}</small></div>}
    {notice&&<p className="settings-notice" role="alert">{notice}</p>}
    {editing&&<McpConnectionDialog ko={ko} initial={editing==="new"?undefined:editing} onClose={()=>setEditing(undefined)} onSaved={()=>void refresh().catch(error=>setNotice(error.message))}/>} {permissions&&<McpToolPolicyDialog ko={ko} connection={permissions} onClose={()=>setPermissions(undefined)}/>} {dialog}
  </div>;
}
