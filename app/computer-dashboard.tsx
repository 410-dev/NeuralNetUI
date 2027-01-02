"use client";

import { AppWindow, CircleAlert, CircleCheck, Copy, Check, LoaderCircle, Monitor, RefreshCw, Settings, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ComputerCall } from "@/lib/computer-calls";
import type { Computer, ComputerUsage } from "@/lib/computers";
import { readApiResponse } from "@/lib/client-response";
import { useModalFocus } from "@/lib/use-modal-focus";
import { ScreenMessage, useComputerScreen } from "./computer-screen";
import { copyText, describe, whenText } from "./computer-settings";
import { sizeText } from "@/lib/size-text";

type Dashboard = { connected: boolean; name?: string; enabled?: boolean; online?: boolean; outdated?: boolean; error?: string; computer?: Computer; usage?: ComputerUsage; calls?: ComputerCall[]; callsToday?: number };
const REFRESH_MS = 5000;

const durationText = (ms: number, ko: boolean) => ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)}${ko ? "초" : " s"}` : ko ? `${Math.floor(ms / 60_000)}분 ${Math.round(ms % 60_000 / 1000)}초` : `${Math.floor(ms / 60_000)} min ${Math.round(ms % 60_000 / 1000)} s`;

/** One figure; with `percent` also a bar. The level is said in words too, not by colour alone. */
function Tile({ label, value, detail, percent, ko }: { label: string; value: string; detail?: string; percent?: number; ko: boolean }) {
  const level = percent === undefined ? "" : percent >= 90 ? "danger" : percent >= 75 ? "warning" : "";
  return <div className={`pc-tile ${level}`}>
    <span className="pc-tile-label">{label}{level && <em>{level === "danger" ? (ko ? "거의 가득 참" : "Almost full") : (ko ? "높음" : "High")}</em>}</span>
    <strong>{value}</strong>
    {percent !== undefined && <i className="pc-meter" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><b style={{ width: `${Math.max(1, Math.min(100, percent))}%` }} /></i>}
    <small>{detail || "\u00a0"}</small>
  </div>;
}

function LiveScreen({ ko, id }: { ko: boolean; id: string }) {
  const { box, state, retry } = useComputerScreen(id, true);
  return <div className="pc-screen-view"><div className="screen-canvas" ref={box} />{state !== "open" && <ScreenMessage ko={ko} connecting={state === "connecting"} onRetry={retry} />}</div>;
}

function UpdateNotice({ ko, kind }: { ko: boolean; kind?: Computer["kind"] }) {
  const [copied, setCopied] = useState(false);
  const command = `curl -fsSL ${window.location.origin}/api/vm/install | bash -s -- ${kind === "light" ? "--light" : kind === "host" ? "--gui" : "--full"}`;
  return <section className="pc-update"><CircleAlert size={17} /><div><strong>{ko ? "이 컴퓨터를 업데이트해 주세요" : "Update this computer"}</strong>
    <p>{ko ? "컴퓨터의 프로그램이 오래되어 사용량을 볼 수 없고, 화면이 열리지 않을 수 있습니다. 그 컴퓨터의 터미널에서 아래 명령어를 실행하세요. 파일과 연결은 그대로 유지되고, 실행 중인 프로그램은 다시 시작됩니다." : "Its software is too old to report usage, and its screen may not open. Run this command in that computer's terminal. Files and the connection stay; running programs restart."}</p>
    {kind ? <><code className="computer-command">{command}</code><button type="button" className="subtle-action" onClick={() => void copyText(command).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1800); })}>{copied ? <Check size={14} /> : <Copy size={14} />}{copied ? (ko ? "복사됨" : "Copied") : (ko ? "명령어 복사" : "Copy command")}</button></> : <p>{ko ? "주소와 키로 연결한 컴퓨터는 설치할 때 쓴 명령어를 다시 실행하면 됩니다." : "For a computer connected by address and key, run its original install command again."}</p>}</div></section>;
}

export function ComputerDashboard({ ko, onClose, onSettings }: { ko: boolean; onClose: () => void; onSettings: () => void }) {
  const ref = useModalFocus(onClose);
  const [data, setData] = useState<Dashboard>(), [problem, setProblem] = useState(""), [refreshing, setRefreshing] = useState(false);
  const load = useCallback(async () => {
    try { setData(await readApiResponse<Dashboard>(await fetch("/api/vm/usage", { cache: "no-store" }), ko ? "ko" : "en")); setProblem(""); }
    catch (error) { setProblem(error instanceof Error ? error.message : String(error)); }
  }, [ko]);
  // The next question waits for the answer to the last one, so a slow computer is not asked twice at once.
  useEffect(() => {
    let timer = 0, live = true;
    const round = async () => { if (!document.hidden) await load(); if (live) timer = window.setTimeout(() => void round(), REFRESH_MS); };
    void round();
    return () => { live = false; window.clearTimeout(timer); };
  }, [load]);
  const { computer, usage, calls = [] } = data || {};
  const share = (value?: { used: number; total: number }) => value?.total ? value.used / value.total * 100 : undefined;
  const of = (value?: { used: number; total: number }) => value ? `${sizeText(value.used)} / ${sizeText(value.total)}` : undefined;
  const percent = (value?: number | null) => value === undefined || value === null ? "—" : `${Math.round(value)}%`;
  const sessions = usage?.tab_kind === "sessions";
  const error = problem || data?.error;
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer sched-layer" role="dialog" aria-modal="true" aria-label={ko ? "컴퓨터" : "Computer"}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-hidden="true" />
    <section className="harness-dialog sched-dialog pc-dialog">
      <header>
        <div><h2>{data?.name || (ko ? "컴퓨터" : "Computer")}</h2>
          {data?.connected && <p><i className={`computer-dot ${data.online ? "on" : ""}`} />{[data.online ? (ko ? "연결됨" : "Connected") : computer ? (ko ? `꺼져 있음 · 마지막 연결 ${whenText(ko, computer.lastSeenAt)}` : `Offline · last seen ${whenText(ko, computer.lastSeenAt)}`) : (ko ? "연결할 수 없음" : "Not reachable"), ...(data.enabled ? [] : [ko ? "AI 사용 꺼짐" : "Switched off for the AI"]), ...describe(computer?.info, ko)].join(" · ")}</p>}</div>
        <div className="sched-head-actions">
          <button type="button" disabled={refreshing} title={ko ? "새로 고침" : "Refresh"} aria-label={ko ? "새로 고침" : "Refresh"} onClick={() => { setRefreshing(true); void load().finally(() => setRefreshing(false)); }}><RefreshCw size={17} className={refreshing ? "spin" : ""} /></button>
          <button type="button" title={ko ? "컴퓨터 설정" : "Computer settings"} aria-label={ko ? "컴퓨터 설정" : "Computer settings"} onClick={onSettings}><Settings size={18} /></button>
          <button type="button" onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button>
        </div>
      </header>
      {error && <p className="sched-status error" role="alert">{error}</p>}
      {!data ? !error && <p className="sched-empty"><LoaderCircle size={18} className="spin" /></p>
        : !data.connected ? <div className="sched-empty-state"><Monitor size={28} /><p>{ko ? "연결된 컴퓨터가 없습니다. 설정 > 컴퓨터에서 연결해 주세요." : "No computer is connected. Connect one in Settings > Computer."}</p></div>
        : <div className="pc-body">
          {data.outdated && <UpdateNotice ko={ko} kind={computer?.kind} />}
          <div className="pc-tiles">
            <Tile ko={ko} label="CPU" value={percent(usage?.cpu.percent)} percent={usage?.cpu.percent ?? undefined} detail={usage && (ko ? `코어 ${usage.cpu.cores}개` : `${usage.cpu.cores} cores`)} />
            <Tile ko={ko} label={ko ? "메모리" : "Memory"} value={percent(share(usage?.memory))} percent={share(usage?.memory)} detail={of(usage?.memory)} />
            <Tile ko={ko} label={ko ? "디스크" : "Disk"} value={percent(share(usage?.disk))} percent={share(usage?.disk)} detail={of(usage?.disk)} />
            <Tile ko={ko} label={sessions ? (ko ? "브라우저 세션" : "Browser sessions") : (ko ? "열린 탭" : "Open tabs")} value={usage?.tabs === undefined || usage.tabs === null ? "—" : String(usage.tabs)} detail={usage && usage.tabs === null ? (ko ? "브라우저가 응답하지 않음" : "The browser does not answer") : undefined} />
            <Tile ko={ko} label={ko ? "24시간 요청" : "Requests, 24 h"} value={String(data.callsToday ?? 0)} />
          </div>
          <div className={`pc-columns ${computer?.info?.desktop ? "" : "single"}`}>
            {computer?.info?.desktop && <section className="pc-panel pc-screen"><header><h3>{ko ? "화면" : "Screen"}</h3>{data.online && <a className="subtle-action" href={`/computer?id=${computer.id}`} target="_blank" rel="noreferrer"><AppWindow size={14} />{ko ? "열어서 조작하기" : "Open and control"}</a>}</header>
              {data.online ? <LiveScreen ko={ko} id={computer.id} /> : <div className="pc-screen-view"><ScreenMessage ko={ko} connecting={false}>{ko ? "컴퓨터가 켜지면 화면이 나옵니다." : "The screen appears when the computer is on."}</ScreenMessage></div>}</section>}
            <section className="pc-panel pc-calls"><header><h3>{ko ? "들어온 요청" : "Requests"}</h3><small>{ko ? "보낸 내용은 저장하지 않습니다" : "Contents are not kept"}</small></header>
              {calls.length ? <ul>{calls.map(call => <li key={call.id}>
                {call.ok ? <CircleCheck size={14} aria-label={ko ? "성공" : "Succeeded"} /> : <CircleAlert size={14} className="failed" aria-label={ko ? "실패" : "Failed"} />}
                <div><code>{call.tool}</code><small>{call.source || "NeuralNetUI"}{call.ok ? "" : ko ? " · 실패" : " · failed"}</small></div>
                <span><time dateTime={call.at} title={new Date(call.at).toLocaleString(ko ? "ko-KR" : undefined)}>{whenText(ko, call.at)}</time><small>{durationText(call.durationMs, ko)}</small></span></li>)}</ul>
                : <p className="pc-empty">{ko ? "아직 요청이 없습니다. AI가 이 컴퓨터를 쓰면 여기에 표시됩니다." : "No requests yet. They appear here when an AI uses this computer."}</p>}</section>
          </div>
        </div>}
    </section>
  </div>, document.body);
}
