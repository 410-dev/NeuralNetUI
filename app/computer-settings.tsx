"use client";

import { AppWindow, Check, ChevronDown, Cookie, Copy, Link2, LoaderCircle, Monitor, Pencil, PlugZap, Save, ShieldCheck, Terminal, Trash2, TriangleAlert, Unplug, X } from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { McpConnection, McpEntitlement } from "@/lib/types";
import type { Computer, ComputerInfo, ComputerKind } from "@/lib/computers";
import { readApiResponse } from "@/lib/client-response";
import { useModalFocus } from "@/lib/use-modal-focus";
import { McpToolPolicyDialog } from "./mcp-settings";
import { useMessageDialog } from "./message-dialog";
import { Collapse } from "./motion";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";
import { TextDialog } from "./text-dialog";
import { loadToolbox, ReplaceChoice, usedBy, useToolbox } from "./toolbox-settings";
import type { Replacement } from "@/lib/toolbox";

type ConnectedApp = { id: string; name: string; createdAt: string; lastUsedAt?: string };
type OwnComputer = Computer & { apps: ConnectedApp[]; calls: Array<{ app: string; tool: string; at: string }> };
type Unclaimed = { id: string; name: string; kind: ComputerKind; online: boolean; createdAt: string; inviteExpiresAt?: string };
type Setup = { id: string; stage?: string; forOther: boolean; expiresAt: string };
type Overview = { computers: OwnComputer[]; unclaimed: Unclaimed[]; setups: Setup[] };
type Definitions = "full" | "trimmed" | "on_demand";

const send = async <T,>(ko: boolean, url: string, method: string, body?: unknown) => readApiResponse<T>(await fetch(url, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), ko ? "ko" : "en");
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Copies text, also on plain-HTTP addresses where browsers hide the clipboard API. */
export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return; } catch { /* below */ }
  const area = document.createElement("textarea");
  area.value = text; area.style.cssText = "position:fixed;opacity:0"; document.body.append(area); area.select(); document.execCommand("copy"); area.remove();
}
function CopyButton({ ko, text, label, primary }: { ko: boolean; text: string | (() => Promise<string>); label: string; primary?: boolean }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  return <button type="button" className={primary ? "save-button" : "subtle-action"} disabled={state === "busy" || text === ""} onClick={async () => {
    setState("busy");
    try { await copyText(typeof text === "string" ? text : await text()); setState("done"); setTimeout(() => setState("idle"), 1800); } catch { setState("idle"); }
  }}>{state === "done" ? <Check size={14} /> : state === "busy" ? <LoaderCircle size={14} className="spin" /> : <Copy size={14} />}{state === "done" ? (ko ? "복사됨" : "Copied") : label}</button>;
}

const kindName = (kind: ComputerKind, ko: boolean) => kind === "full" ? "Full Computer" : kind === "light" ? (ko ? "가벼운 모드" : "Light") : (ko ? "기존 컴퓨터" : "Existing computer");
export function whenText(ko: boolean, value?: string) {
  if (!value) return ko ? "아직 없음" : "never";
  const minutes = Math.floor((Date.now() - Date.parse(value)) / 60_000);
  if (minutes < 1) return ko ? "방금 전" : "just now";
  if (minutes < 60) return ko ? `${minutes}분 전` : `${minutes} min ago`;
  if (minutes < 1440) return ko ? `${Math.floor(minutes / 60)}시간 전` : `${Math.floor(minutes / 60)} h ago`;
  return new Date(value).toLocaleDateString(ko ? "ko-KR" : undefined);
}

// ---- setting a computer up

const kindHelp = (kind: ComputerKind, ko: boolean) => ({
  full: ko ? "데스크톱 화면과 Google Chrome이 있는 AI 전용 컴퓨터를 만듭니다. 화면을 보며 함께 쓰고, 사이트 로그인도 직접 할 수 있어요. 리눅스 컴퓨터나 서버에서 실행하세요. 8GB 이상의 빈 공간이 필요하고 5~15분 걸립니다." : "Makes a computer just for the AI, with a desktop and Google Chrome. You can watch and use its screen, and sign in to sites yourself. Run it on a Linux computer or server with 8 GB of free space; it takes 5 to 15 minutes.",
  light: ko ? "화면 없이 셸, 파일, 숨은 브라우저만 쓰는 작은 구성입니다. 리눅스 컴퓨터나 서버에서 실행하세요. 1~2분이면 끝납니다." : "Shell, files and a hidden browser, without a screen. Run it on a Linux computer or server; it takes a minute or two.",
  host: ko ? "지금 쓰는 Mac이나 데스크톱이 있는 리눅스를 연결합니다. AI가 그 컴퓨터의 화면, 마우스, 파일에 접근하므로 중요한 자료가 있는 컴퓨터에는 Full Computer를 권합니다." : "Connects a Mac or a Linux desktop you already use. The AI can reach its screen, mouse and files, so prefer Full Computer when the machine holds anything important.",
})[kind];

function SetupCard({ ko, forOther, setups, onNeedRefresh }: { ko: boolean; forOther: boolean; setups: Setup[]; onNeedRefresh: () => void }) {
  const [kind, setKind] = useState<ComputerKind>("full");
  const [setup, setSetup] = useState<{ id: string; code: string; expiresAt: string }>(), [error, setError] = useState("");
  const { toolbox } = useToolbox(ko), removed = forOther ? [] : (toolbox?.removed ?? []).filter(item => item.kind !== "user");
  // undefined: not answered yet; the command appears once it is (or when there is nothing to replace).
  const [choice, setChoice] = useState<Replacement | null>(), answered = forOther || (toolbox !== undefined && (!removed.length || choice !== undefined));
  const replaces = removed.length && choice ? choice : undefined, answer = JSON.stringify(replaces ?? null);
  const requested = useRef("");
  const renew = useCallback(async () => {
    setError("");
    try { setSetup(await send<{ id: string; code: string; expiresAt: string }>(ko, "/api/computers/setups", "POST", { forOther, ...(answer === "null" ? {} : { replaces: JSON.parse(answer) }) })); onNeedRefresh(); }
    catch (problem) { setError(messageOf(problem)); }
  }, [ko, forOther, answer, onNeedRefresh]);
  useEffect(() => { if (!answered || requested.current === answer) return; requested.current = answer; setSetup(undefined); void renew(); }, [answered, answer, renew]);
  // The command always holds a code that still works: a new one is taken shortly before it runs out.
  const current = setups.find(item => item.id === setup?.id), installing = current?.stage === "installing";
  useEffect(() => {
    if (!setup || installing) return;
    const timer = window.setTimeout(() => void renew(), Math.max(1000, Date.parse(setup.expiresAt) - Date.now() - 60_000));
    return () => window.clearTimeout(timer);
  }, [setup, installing, renew]);
  const origin = window.location.origin;
  const command = setup ? `curl -fsSL ${origin}/api/vm/install | bash -s -- ${kind === "full" ? "--full" : kind === "light" ? "--light" : "--gui"} --code ${setup.code}` : "";
  const options: Array<{ id: ComputerKind; label: string }> = [{ id: "full", label: ko ? "Full Computer (권장)" : "Full Computer (recommended)" }, { id: "light", label: ko ? "가벼운 모드" : "Light" }, { id: "host", label: ko ? "Mac·기존 컴퓨터" : "Mac or existing" }];
  return <div className="computer-setup">
    <ol className="computer-steps">
      <li><strong>{ko ? "종류를 고릅니다" : "Choose a kind"}</strong>
        <div className="segmented-control" role="radiogroup" aria-label={ko ? "컴퓨터 종류" : "Kind of computer"}>{options.map(option => <button key={option.id} type="button" role="radio" aria-checked={kind === option.id} className={kind === option.id ? "active" : ""} onClick={() => setKind(option.id)}>{option.label}</button>)}</div>
        <small>{kindHelp(kind, ko)}</small></li>
      {removed.length > 0 && <li><ReplaceChoice ko={ko} removed={removed} value={choice} onChange={setChoice} /></li>}
      <li><strong>{ko ? "명령어를 복사해 그 컴퓨터의 터미널에 붙여 넣습니다" : "Copy the command into that computer's terminal"}</strong>
        <code className="computer-command">{command || (error ? "—" : !answered && removed.length ? (ko ? "위에서 대체 여부를 먼저 골라 주세요." : "Answer the question above first.") : ko ? "명령어를 만드는 중…" : "Preparing the command…")}</code>
        <span className="computer-row"><CopyButton ko={ko} text={command} label={ko ? "명령어 복사" : "Copy command"} primary /><small>{ko ? "한 번만 쓸 수 있는 명령어입니다. 다른 사람에게 보내지 마세요." : "It works once. Do not share it."}</small></span></li>
      <li><strong>{ko ? "기다리면 자동으로 연결됩니다" : "Wait; it connects by itself"}</strong>
        <span className={`computer-wait ${installing ? "installing" : ""}`} role="status"><LoaderCircle size={14} className="spin" />{installing ? (ko ? "설치하고 있습니다. 이 화면을 닫아도 계속 진행됩니다." : "Installing. It goes on even if you close this.") : (ko ? "명령어가 실행되기를 기다리는 중" : "Waiting for the command to run")}</span></li>
    </ol>
    {error && <p className="settings-notice" role="alert">{error}</p>}
  </div>;
}

// ---- a connected computer

/**
 * The account browser's cookies, as cookies.txt. They are kept on the computer only: the dialog loads them from there
 * and saves the edited text back; NeuralNetUI stores nothing.
 */
function VmCookiesDialog({ ko, onClose }: { ko: boolean; onClose: () => void }) {
  const ref = useModalFocus(onClose);
  const [text, setText] = useState(""), [loaded, setLoaded] = useState(false), [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(""), [count, setCount] = useState<number>();
  useEffect(() => {
    let live = true;
    void fetch("/api/vm/cookies", { cache: "no-store" }).then(response => readApiResponse<{ cookiesTxt: string; count: number }>(response, ko ? "ko" : "en"))
      .then(body => { if (live) { setText(body.cookiesTxt); setCount(body.count); setLoaded(true); } })
      .catch(error => live && setNotice(error instanceof Error ? error.message : String(error)));
    return () => { live = false; };
  }, [ko]);
  async function save() {
    setSaving(true); setNotice("");
    try {
      const body = await readApiResponse<{ cookiesTxt: string; count: number; problems?: string[] }>(await fetch("/api/vm/cookies", { method: "PUT", headers: { "Content-Type": "text/plain; charset=utf-8" }, body: text }), ko ? "ko" : "en");
      setText(body.cookiesTxt); setCount(body.count);
      setNotice(body.problems?.length ? (ko ? `쿠키 ${body.count}개를 적용했습니다. 읽지 못한 줄: ${body.problems.join(", ")}` : `Applied ${body.count} cookies. Lines skipped: ${body.problems.join(", ")}`) : (ko ? `쿠키 ${body.count}개를 가상 컴퓨터에 적용했습니다.` : `Applied ${body.count} cookies on the virtual computer.`));
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); } finally { setSaving(false); }
  }
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer mcp-modal-layer" role="dialog" aria-modal="true" aria-label={ko ? "브라우저 쿠키" : "Browser cookies"}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose} />
    <section className="harness-dialog vm-cookies-dialog">
      <header><div><h2>{ko ? "브라우저 쿠키" : "Browser cookies"}</h2><p>{ko ? "이 계정의 모든 채팅과 에이전트가 가상 컴퓨터에서 함께 쓰는 쿠키입니다. cookies.txt(Netscape 형식)를 붙여 넣고 적용하면 전체가 이 내용으로 바뀌며, 실행 중인 브라우저는 닫혔다가 다음 사용 때 새 쿠키로 열립니다. 쿠키는 가상 컴퓨터에만 저장되고 NeuralNetUI에는 남지 않습니다." : "Cookies every chat and the agent share in the virtual computer's browser. Paste a cookies.txt (Netscape format) and apply: it replaces the whole jar, and running browsers close and reopen with it next time. They are stored on the virtual computer only, never in NeuralNetUI."}</p></div><button onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      {!loaded && !notice ? <div className="mcp-tool-loading"><LoaderCircle className="spin" size={20} />{ko ? "가상 컴퓨터에서 불러오는 중" : "Loading from the virtual computer"}</div>
        : <textarea className="vm-cookies-text" spellCheck={false} value={text} disabled={!loaded || saving} onChange={event => setText(event.target.value)} placeholder={"# Netscape HTTP Cookie File\n.example.com\tTRUE\t/\tTRUE\t1830000000\tname\tvalue"} aria-label="cookies.txt" />}
      {loaded && count !== undefined && <small className="vm-cookies-count">{ko ? `저장된 쿠키 ${count}개` : `${count} cookies stored`}</small>}
      {notice && <p className="settings-notice" role="alert">{notice}</p>}
      <footer className="mcp-dialog-actions"><button className="secondary-button" onClick={onClose}>{ko ? "닫기" : "Close"}</button><button className="save-button" disabled={!loaded || saving} onClick={() => void save()}>{saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />} {ko ? "가상 컴퓨터에 적용" : "Apply on the virtual computer"}</button></footer>
    </section>
  </div>, document.body);
}

export function describe(info: ComputerInfo | undefined, ko: boolean) {
  if (!info) return [];
  const browser = info.browser?.engine === "chrome" ? `Google Chrome${info.browser.online ? "" : ko ? " (연결 안 됨)" : " (not connected)"}` : info.browser?.version ? "Obscura" : "";
  return [info.distribution || info.os, info.gui?.available ? (info.gui.control ? (ko ? "화면·마우스·키보드" : "screen, mouse, keyboard") : (ko ? "화면 보기만" : "screen only")) : (ko ? "화면 없음" : "no screen"), browser].filter(Boolean) as string[];
}

function DefinitionsField({ ko, value, onChange }: { ko: boolean; value: Definitions; onChange: (value: Definitions) => void }) {
  return <label className="field"><span>{ko ? "도구 정의 전달 방식" : "Tool definitions sent to the model"}</span><SelectMenu label={ko ? "도구 정의 전달 방식" : "Tool definitions"} value={value} options={[{ value: "on_demand", label: ko ? "필요할 때만 (기본)" : "On demand (default)" }, { value: "trimmed", label: ko ? "길이 제한" : "Length-capped" }, { value: "full", label: ko ? "전체" : "Full" }]} onChange={next => onChange(next as Definitions)} /><small>{value === "on_demand" ? (ko ? "이름과 한 줄 설명만 보내고, 모델이 쓰려는 도구의 정의를 그때 받습니다." : "Names and one-line summaries go first; the model fetches the definitions it needs.") : value === "full" ? (ko ? "모든 도구의 설명과 입력 형식을 그대로 보냅니다." : "Every tool's description and argument schema goes as is.") : (ko ? "도구 설명은 1,000자, 입력 항목 설명은 300자에서 자릅니다." : "Descriptions are cut at 1,000 characters and field descriptions at 300.")}</small></label>;
}

function AppsSection({ ko, computer, change, act }: { ko: boolean; computer: OwnComputer; change: (value: Record<string, unknown>) => void; act: (work: () => Promise<unknown>) => void }) {
  const address = `${window.location.origin}/userapi/vm/${computer.id}/mcp`, secure = window.location.protocol === "https:";
  return <div className="computer-apps">
    <div className="computer-apps-head"><div><strong>{ko ? "Claude·ChatGPT에서 사용" : "Use from Claude and ChatGPT"}</strong><small>{ko ? "다른 AI 서비스에서도 이 컴퓨터를 쓸 수 있게 합니다." : "Lets other AI services use this computer too."}</small></div>
      <button type="button" role="switch" aria-checked={computer.shared} aria-label={ko ? "Claude·ChatGPT에서 사용" : "Use from Claude and ChatGPT"} className={`toggle ${computer.shared ? "on" : ""}`} onClick={() => change({ shared: !computer.shared })}><i /></button></div>
    <Collapse open={computer.shared} lazy><div className="computer-apps-body">
      {!secure && <p className="settings-notice">{ko ? "지금 주소는 HTTPS가 아니라서 Claude와 ChatGPT가 접속할 수 없습니다. 공개 HTTPS 주소로 NeuralNetUI를 열어 주세요." : "This address is not HTTPS, so Claude and ChatGPT cannot reach it. Open NeuralNetUI at its public HTTPS address."}</p>}
      <code className="computer-command">{address}</code>
      <span className="computer-row"><CopyButton ko={ko} text={address} label={ko ? "주소 복사" : "Copy address"} /></span>
      <small>{ko ? <>Claude: 설정 → 커넥터 → 사용자 지정 커넥터 추가<br />ChatGPT: 설정 → 앱 및 커넥터 → 커넥터 만들기 (개발자 모드 필요)<br />주소를 붙여 넣으면 이 NeuralNetUI의 확인 화면이 열립니다. 비밀번호를 넣고 허용하세요.</> : <>Claude: Settings → Connectors → Add custom connector<br />ChatGPT: Settings → Apps &amp; Connectors → Create (needs developer mode)<br />Paste the address; this NeuralNetUI then asks for your password and your permission.</>}</small>
      <small>{ko ? "도구 권한에서 차단한 도구는 이 앱들도 쓸 수 없습니다. '항상 묻기'는 각 앱의 확인 기능을 따릅니다." : "Tools you block under Tool permissions are blocked for these apps too. For 'Always ask', each app asks in its own way."}</small>
      {computer.apps.length > 0 && <ul className="computer-app-list">{computer.apps.map(app => <li key={app.id}><div><strong>{app.name}</strong><small>{ko ? `마지막 사용: ${whenText(ko, app.lastUsedAt)}` : `Last used: ${whenText(ko, app.lastUsedAt)}`}</small></div><button type="button" className="subtle-action danger" onClick={() => act(() => send(ko, `/api/computers/${computer.id}/apps/${app.id}`, "DELETE"))}><Unplug size={14} />{ko ? "접근 끊기" : "Revoke"}</button></li>)}</ul>}
      {computer.calls.length > 0 && <details className="computer-calls"><summary>{ko ? "최근 사용 기록" : "Recent activity"}</summary><ul>{computer.calls.map((call, index) => <li key={index}><time>{new Date(call.at).toLocaleString(ko ? "ko-KR" : undefined)}</time><span>{call.app}</span><code>{call.tool}</code></li>)}</ul></details>}
    </div></Collapse>
  </div>;
}

function ComputerCard({ ko, computer, connection, onChanged }: { ko: boolean; computer: OwnComputer; connection?: McpConnection; onChanged: () => Promise<void> }) {
  const { dialog, confirm } = useMessageDialog(ko);
  const [notice, setNotice] = useState(""), [renaming, setRenaming] = useState(false), [permissions, setPermissions] = useState(false), [cookies, setCookies] = useState(false), [advanced, setAdvanced] = useState(false);
  const act = (work: () => Promise<unknown>) => { setNotice(""); void work().then(onChanged).catch(error => setNotice(messageOf(error))); };
  const change = (value: Record<string, unknown>) => act(() => send(ko, `/api/computers/${computer.id}`, "PATCH", value));
  async function remove() {
    const names = usedBy((await loadToolbox(ko).catch(() => undefined))?.connected.find(item => item.id === `mcp:${computer.connectionId}`)?.use ?? { agent: false, tasks: [] }, ko);
    if (!await confirm({ tone: "danger", title: ko ? "컴퓨터 연결 해제" : "Disconnect computer", message: ko ? `${computer.name}의 연결을 해제할까요?` : `Disconnect ${computer.name}?`, detail: `${ko ? "컴퓨터의 파일과 프로그램은 그대로 남습니다. 연결된 앱은 지워집니다. 다시 연결할 때 이 컴퓨터를 대체하도록 고르면 쓰던 곳과 권한을 이어받을 수 있습니다." : "Files and programs on the computer stay. Connected apps are removed. When you connect again, you can let the new one take this computer's place and permissions."}${names.length ? ` ${ko ? "지금 쓰는 곳:" : "In use by:"} ${names.join(", ")}` : ""}`, confirmLabel: ko ? "연결 해제" : "Disconnect" })) return;
    act(() => send(ko, `/api/computers/${computer.id}`, "DELETE"));
  }
  return <section className={`vm-card computer-card ${computer.enabled ? "" : "disabled"}`}>
    <header><span className="mcp-connection-mark"><Monitor size={18} /></span>
      <div><strong>{computer.name}<button type="button" className="computer-rename" aria-label={ko ? "이름 바꾸기" : "Rename"} onClick={() => setRenaming(true)}><Pencil size={12} /></button></strong>
        <small><i className={`computer-dot ${computer.online ? "on" : ""}`} />{computer.online ? (ko ? "연결됨" : "Connected") : (ko ? `꺼져 있음 · 마지막 연결 ${whenText(ko, computer.lastSeenAt)}` : `Offline · last seen ${whenText(ko, computer.lastSeenAt)}`)} · {kindName(computer.kind, ko)}</small>
        {computer.info && <small>{describe(computer.info, ko).join(" · ")}</small>}</div>
      <button type="button" role="switch" aria-checked={computer.enabled} aria-label={ko ? "AI가 이 컴퓨터 사용" : "Let the AI use this computer"} className={`toggle ${computer.enabled ? "on" : ""}`} onClick={() => change({ enabled: !computer.enabled })}><i /></button></header>
    {!computer.online && <p className="computer-offline">{ko ? "컴퓨터가 켜져 있고 인터넷에 연결되어 있는지 확인해 주세요. 켜지면 자동으로 다시 연결됩니다." : "Check that the computer is on and online. It reconnects by itself."}</p>}
    <span className="vm-actions computer-actions">
      {computer.info?.desktop && <a className={`save-button ${computer.online ? "" : "unavailable"}`} aria-disabled={!computer.online} href={computer.online ? `/computer?id=${computer.id}` : undefined} target="_blank" rel="noreferrer"><AppWindow size={14} />{ko ? "화면 열기" : "Open screen"}</a>}
      <button type="button" className="subtle-action" disabled={!connection || !computer.enabled || !computer.online} onClick={() => setPermissions(true)}><ShieldCheck size={14} />{ko ? "도구 권한" : "Tool permissions"}</button>
      {computer.info?.browser?.engine === "obscura" && <button type="button" className="subtle-action" disabled={!computer.online} onClick={() => setCookies(true)}><Cookie size={14} />{ko ? "브라우저 쿠키" : "Browser cookies"}</button>}
      <button type="button" className="subtle-action" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}><ChevronDown size={14} className={advanced ? "turned" : ""} />{ko ? "고급" : "Advanced"}</button>
      <button type="button" className="subtle-action danger" onClick={() => void remove()}><Trash2 size={14} />{ko ? "연결 해제" : "Disconnect"}</button></span>
    <Collapse open={advanced} lazy><DefinitionsField ko={ko} value={computer.toolDefinitions as Definitions} onChange={toolDefinitions => change({ toolDefinitions })} /></Collapse>
    <AppsSection ko={ko} computer={computer} change={change} act={act} />
    {notice && <p className="settings-notice" role="alert">{notice}</p>}
    {renaming && <TextDialog ko={ko} title={ko ? "컴퓨터 이름" : "Computer name"} value={computer.name} saveLabel={ko ? "저장" : "Save"} cancelLabel={ko ? "취소" : "Cancel"} onClose={() => setRenaming(false)} onSave={value => { setRenaming(false); change({ name: value }); }} />}
    {permissions && connection && <McpToolPolicyDialog ko={ko} connection={connection} onClose={() => setPermissions(false)} />}
    {cookies && <VmCookiesDialog ko={ko} onClose={() => setCookies(false)} />}
    {dialog}
  </section>;
}

// ---- a computer registered by address and key

/** The URL people paste may be the server root or its /mcp endpoint; the connection stores the endpoint. */
const endpointOf = (value: string) => { const trimmed = value.trim().replace(/\/+$/, ""); return !trimmed ? "" : /\/mcp$/.test(trimmed) ? trimmed : `${trimmed}/mcp`; };
/** A Full Computer reached at its own address serves its web desktop next to it. */
const desktopUrl = (endpoint: string) => /\/vm\/mcp\/?$/.test(endpoint) ? endpoint.replace(/\/vm\/mcp\/?$/, "/desktop/") : "";

function DirectForm({ ko, connection, onDone, onCancel }: { ko: boolean; connection?: McpConnection; onDone: () => Promise<void>; onCancel?: () => void }) {
  const [url, setUrl] = useState(connection?.url || ""), [key, setKey] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [definitions, setDefinitions] = useState<Definitions>(connection?.toolDefinitions || "on_demand");
  const ready = Boolean(url.trim() && (key.trim() || connection?.hasCredential)) && !busy;
  const payload = () => ({ ...(connection ? { id: connection.id, toolTimeoutSeconds: connection.toolTimeoutSeconds } : {}), kind: "vm", name: connection?.name || (ko ? "가상 컴퓨터" : "Virtual computer"), description: "", url: endpointOf(url), authType: "api_key", credential: key.trim(), enabled: connection?.enabled ?? true, toolDefinitions: definitions });
  async function run(work: () => Promise<void>) { setBusy(true); setNotice(""); try { await work(); } catch (error) { setNotice(messageOf(error)); } finally { setBusy(false); } }
  const test = () => run(async () => { const body = await send<{ toolCount: number }>(ko, "/api/mcp-connections/test", "POST", payload()); setNotice(ko ? `연결됨 · 도구 ${body.toolCount}개` : `Connected · ${body.toolCount} tools`); });
  const save = (event: FormEvent) => { event.preventDefault(); void run(async () => { await send(ko, connection ? `/api/mcp-connections/${connection.id}` : "/api/mcp-connections", connection ? "PUT" : "POST", payload()); await onDone(); }); };
  return <form className="vm-form" onSubmit={save}>
    <label className="field"><span>{ko ? "주소" : "Address"}</span><input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://vm.example.com/mcp" /></label>
    <label className="field"><span>{ko ? "키" : "Key"}</span><input type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} placeholder={connection?.hasCredential ? (ko ? "저장된 키 유지" : "Keep the saved key") : ""} /></label>
    <DefinitionsField ko={ko} value={definitions} onChange={setDefinitions} />
    <span className="vm-actions">{onCancel && <button type="button" className="secondary-button" onClick={onCancel}>{ko ? "취소" : "Cancel"}</button>}<button type="button" className="secondary-button" disabled={!ready} onClick={() => void test()}><PlugZap size={14} />{ko ? "연결 확인" : "Test"}</button><button type="submit" className="save-button" disabled={!ready}>{busy ? <LoaderCircle size={14} className="spin" /> : null}{connection ? (ko ? "저장" : "Save") : (ko ? "등록" : "Register")}</button></span>
    {notice && <p className="settings-notice" role="status">{notice}</p>}
  </form>;
}

function DirectCard({ ko, connection, onChanged }: { ko: boolean; connection: McpConnection; onChanged: () => Promise<void> }) {
  const { dialog, confirm } = useMessageDialog(ko);
  const [editing, setEditing] = useState(false), [permissions, setPermissions] = useState(false), [cookies, setCookies] = useState(false), [notice, setNotice] = useState("");
  const [state, setState] = useState<{ info: ComputerInfo | null; error?: string }>();
  useEffect(() => { let live = true; setState(undefined); void fetch("/api/vm/info", { cache: "no-store" }).then(response => response.json()).then(value => live && setState(value)).catch(error => live && setState({ info: null, error: messageOf(error) })); return () => { live = false; }; }, [connection]);
  const act = (work: () => Promise<unknown>) => { setNotice(""); void work().then(onChanged).catch(error => setNotice(messageOf(error))); };
  async function remove() {
    if (await confirm({ tone: "danger", title: ko ? "컴퓨터 연결 삭제" : "Delete computer", message: ko ? "이 컴퓨터의 연결을 삭제할까요?" : "Delete this computer's connection?", detail: ko ? "저장된 키와 도구 권한도 함께 삭제됩니다." : "Its saved key and tool permissions are deleted too.", confirmLabel: ko ? "삭제" : "Delete" })) act(() => send(ko, `/api/mcp-connections/${connection.id}`, "DELETE"));
  }
  const toggle = () => act(() => send(ko, `/api/mcp-connections/${connection.id}`, "PUT", { kind: "vm", name: connection.name, description: "", url: connection.url, authType: "api_key", credential: "", enabled: !connection.enabled, toolDefinitions: connection.toolDefinitions, toolTimeoutSeconds: connection.toolTimeoutSeconds }));
  return <section className={`vm-card computer-card ${connection.enabled ? "" : "disabled"}`}>
    <header><span className="mcp-connection-mark"><Monitor size={18} /></span><div><strong>{connection.name}</strong>
      <small><i className={`computer-dot ${state?.info ? "on" : ""}`} />{!state ? (ko ? "확인 중" : "Checking") : state.info ? describe(state.info, ko).join(" · ") : state.error || (ko ? "연결할 수 없습니다." : "Not reachable.")}</small><small>{ko ? "주소와 키로 연결" : "By address and key"} · {connection.url}</small></div>
      <button type="button" role="switch" aria-checked={connection.enabled} aria-label={ko ? "AI가 이 컴퓨터 사용" : "Let the AI use this computer"} className={`toggle ${connection.enabled ? "on" : ""}`} onClick={toggle}><i /></button></header>
    {editing ? <DirectForm ko={ko} connection={connection} onCancel={() => setEditing(false)} onDone={async () => { setEditing(false); await onChanged(); }} /> : <span className="vm-actions computer-actions">
      {state?.info?.browser?.engine === "chrome" && desktopUrl(connection.url) && <a className="subtle-action" href={desktopUrl(connection.url)} target="_blank" rel="noreferrer"><AppWindow size={14} />{ko ? "화면 열기" : "Open screen"}</a>}
      <button type="button" className="subtle-action" disabled={!connection.enabled} onClick={() => setPermissions(true)}><ShieldCheck size={14} />{ko ? "도구 권한" : "Tool permissions"}</button>
      {state?.info?.browser?.engine === "obscura" && <button type="button" className="subtle-action" onClick={() => setCookies(true)}><Cookie size={14} />{ko ? "브라우저 쿠키" : "Browser cookies"}</button>}
      <button type="button" className="subtle-action" onClick={() => setEditing(true)}><Pencil size={14} />{ko ? "수정" : "Edit"}</button>
      <button type="button" className="subtle-action danger" onClick={() => void remove()}><Trash2 size={14} />{ko ? "삭제" : "Delete"}</button></span>}
    {notice && <p className="settings-notice" role="alert">{notice}</p>}
    {permissions && <McpToolPolicyDialog ko={ko} connection={connection} onClose={() => setPermissions(false)} />}
    {cookies && <VmCookiesDialog ko={ko} onClose={() => setCookies(false)} />}
    {dialog}
  </section>;
}

// ---- a computer someone else installed for this account

type InviteInfo = { name: string; kind: ComputerKind; online: boolean; info?: ComputerInfo; installedBy?: { username: string; displayName: string } };
function InviteCard({ ko, invite, onDone }: { ko: boolean; invite: string; onDone: (connected: boolean) => void }) {
  const [computer, setComputer] = useState<InviteInfo>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => { void send<{ computer: InviteInfo }>(ko, "/api/computers/invite", "POST", { invite }).then(body => setComputer(body.computer)).catch(problem => setError(messageOf(problem))); }, [ko, invite]);
  const { toolbox } = useToolbox(ko), removed = (toolbox?.removed ?? []).filter(item => item.kind !== "user"), [choice, setChoice] = useState<Replacement | null>();
  async function accept() { setBusy(true); setError(""); try { await send(ko, "/api/computers/invite", "POST", { invite, accept: true, ...(choice ? { replaces: choice } : {}) }); onDone(true); } catch (problem) { setError(messageOf(problem)); setBusy(false); } }
  return <section className="vm-card computer-invite">
    <header><span className="mcp-connection-mark"><Link2 size={18} /></span><div><strong>{computer ? (ko ? "이 컴퓨터를 내 계정에 연결할까요?" : "Connect this computer to your account?") : error ? (ko ? "연결할 수 없습니다" : "This cannot be connected") : (ko ? "연결 링크를 확인하는 중" : "Checking the link")}</strong>
      {computer && <small><i className={`computer-dot ${computer.online ? "on" : ""}`} />{computer.name} · {kindName(computer.kind, ko)}{computer.info ? ` · ${describe(computer.info, ko).join(" · ")}` : ""}</small>}
      {computer && <small>{computer.installedBy ? (ko ? `설치한 사람: ${computer.installedBy.displayName} (@${computer.installedBy.username}). ` : `Installed by ${computer.installedBy.displayName} (@${computer.installedBy.username}). `) : ""}{ko ? "연결하면 내 채팅과 에이전트가 이 컴퓨터를 쓸 수 있습니다." : "Your chats and agent can then use this computer."}</small>}
      {computer && <small className="computer-invite-warning"><TriangleAlert size={13} />{ko ? "설치한 사람은 이 컴퓨터에서 하는 모든 일과 입력한 비밀번호를 계속 볼 수 있습니다. 믿는 사람이 보낸 링크일 때만 연결하세요." : "Whoever installed it may still see everything done on it, including passwords you enter. Connect it only if you trust the person who sent the link."}</small>}</div></header>
    {computer && <ReplaceChoice ko={ko} removed={removed} value={choice} onChange={setChoice} />}
    {error && <p className="settings-notice" role="alert">{error}</p>}
    <span className="vm-actions"><button type="button" className="secondary-button" onClick={() => onDone(false)}>{error ? (ko ? "닫기" : "Close") : (ko ? "나중에" : "Not now")}</button>{computer && <button type="button" className="save-button" disabled={busy || (removed.length > 0 && choice === undefined)} onClick={() => void accept()}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}{ko ? "연결" : "Connect"}</button>}</span>
  </section>;
}

export function ComputerSettings({ ko, connections, invite, onInviteDone, onChanged }: { ko: boolean; connections: McpConnection[]; invite?: string; onInviteDone: () => void; onChanged: (connections: McpConnection[], entitlement: McpEntitlement) => void }) {
  const [overview, setOverview] = useState<Overview>(), [error, setError] = useState(""), [direct, setDirect] = useState(false), [others, setOthers] = useState(false);
  const { dialog, confirm } = useMessageDialog(ko);
  const load = useCallback(async () => {
    try { setOverview(await readApiResponse<Overview>(await fetch("/api/computers", { cache: "no-store" }), ko ? "ko" : "en")); setError(""); } catch (problem) { setError(messageOf(problem)); }
  }, [ko]);
  const changed = useRef(onChanged); changed.current = onChanged;
  const refresh = useCallback(async () => {
    await load();
    const body = await readApiResponse<{ connections: McpConnection[]; entitlement: McpEntitlement }>(await fetch("/api/mcp-connections", { cache: "no-store" }), ko ? "ko" : "en");
    changed.current(body.connections, body.entitlement);
  }, [ko, load]);
  const computer = overview?.computers[0], settled = Boolean(computer?.online && computer.info) && !overview?.unclaimed.length && !others;
  useEffect(() => { void load(); }, [load]);
  // While something is expected to appear (a computer being installed, one coming back) look often; otherwise rarely.
  useEffect(() => { const timer = window.setInterval(() => { if (!document.hidden) void load(); }, settled ? 15_000 : 3000); return () => window.clearInterval(timer); }, [load, settled]);
  // A computer that connected on its own brings a new tool connection with it.
  const known = connections.some(item => item.id === computer?.connectionId);
  useEffect(() => { if (computer && !known) void refresh().catch(() => undefined); }, [computer, known, refresh]);
  const directConnection = connections.find(item => item.kind === "vm" && !item.url.startsWith("nnui-link:"));
  async function discard(item: Unclaimed) { if (await confirm({ tone: "danger", title: ko ? "컴퓨터 삭제" : "Remove computer", message: ko ? `${item.name}을(를) 목록에서 삭제할까요?` : `Remove ${item.name}?`, confirmLabel: ko ? "삭제" : "Remove" })) { await send(ko, `/api/computers/${item.id}`, "DELETE").catch(problem => setError(messageOf(problem))); await load(); } }
  const inviteLink = async (item: Unclaimed) => `${window.location.origin}/#computer=${(await send<{ invite: string }>(ko, `/api/computers/${item.id}/invite`, "POST")).invite}`;
  return <div className="settings-section computer-settings"><SectionTitle icon={<Monitor size={19} />} title={ko ? "컴퓨터" : "Computer"} description={ko ? "AI가 명령을 실행하고, 파일을 다루고, 브라우저와 화면을 쓸 수 있는 내 컴퓨터를 연결합니다." : "Connect a computer where the AI can run commands, work with files and use a browser and a screen."} />
    {invite && <InviteCard ko={ko} invite={invite} onDone={connected => { onInviteDone(); if (connected) void refresh().catch(problem => setError(messageOf(problem))); }} />}
    {!overview ? !error && <div className="mcp-tool-loading"><LoaderCircle className="spin" size={20} />{ko ? "불러오는 중" : "Loading"}</div>
      : computer ? <ComputerCard ko={ko} computer={computer} connection={connections.find(item => item.id === computer.connectionId)} onChanged={refresh} />
      : directConnection ? <DirectCard ko={ko} connection={directConnection} onChanged={refresh} />
      : !invite && <section className="vm-card"><header><span className="mcp-connection-mark"><Terminal size={18} /></span><div><strong>{ko ? "새 컴퓨터 연결" : "Connect a computer"}</strong><small>{ko ? "누군가에게 연결 링크를 받았다면 설치할 필요 없이 그 링크를 열면 됩니다." : "If someone sent you a connection link, just open it; there is nothing to install."}</small></div></header>
        <SetupCard ko={ko} forOther={false} setups={overview.setups} onNeedRefresh={load} />
        <button type="button" className="computer-more" aria-expanded={direct} onClick={() => setDirect(value => !value)}><ChevronDown size={14} className={direct ? "turned" : ""} />{ko ? "고급: 주소와 키로 연결" : "Advanced: connect by address and key"}</button>
        <Collapse open={direct} lazy><DirectForm ko={ko} onDone={refresh} /></Collapse></section>}
    {overview && <section className="vm-card computer-others"><button type="button" className="computer-more" aria-expanded={others || overview.unclaimed.length > 0} onClick={() => setOthers(value => !value)}><ChevronDown size={14} className={others ? "turned" : ""} />{ko ? "다른 사람이 쓸 컴퓨터 설치하기" : "Install a computer for someone else"}</button>
      {overview.unclaimed.map(item => <div key={item.id} className="computer-unclaimed"><div><strong>{item.name}</strong><small><i className={`computer-dot ${item.online ? "on" : ""}`} />{ko ? "사용할 사람을 기다리는 중" : "Waiting for its owner"} · {kindName(item.kind, ko)}</small></div><span className="vm-actions"><CopyButton ko={ko} text={() => inviteLink(item)} label={ko ? "새 연결 링크 복사" : "Copy a new link"} /><button type="button" className="subtle-action danger" onClick={() => void discard(item)}><Trash2 size={14} />{ko ? "삭제" : "Remove"}</button></span></div>)}
      <Collapse open={others} lazy><><p className="computer-note">{ko ? "설치가 끝나면 연결 링크가 나옵니다. 쓸 사람에게 보내면 그 사람이 자기 계정에 연결합니다. 링크는 7일 동안 한 번만 쓸 수 있습니다." : "When the installation finishes you get a link. Send it to the person who will use the computer; they connect it to their own account. It works once, for 7 days."}</p><SetupCard ko={ko} forOther setups={overview.setups} onNeedRefresh={load} /></></Collapse></section>}
    {error && <p className="settings-notice" role="alert">{error}</p>}
    {dialog}
  </div>;
}
