"use client";

import { ArrowRight, HardDrive, LoaderCircle, Plus, RotateCw, Trash2, X } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import type { StorageOverview } from "@/lib/disks";
import { readApiResponse } from "@/lib/client-response";
import { sizeText } from "@/lib/size-text";
import { DiskBar, diskName, useStorageOverview } from "./disk-usage";
import { useMessageDialog } from "./message-dialog";
import { SelectMenu } from "./select-menu";

/** Disks the server may use and which one holds the database and the uploaded files. */
export function StoragePlaces({ ko, superadmin }: { ko: boolean; superadmin: boolean }) {
  const { overview, setOverview, error, load } = useStorageOverview(ko);
  const { dialog, confirm } = useMessageDialog(ko);
  const [folder, setFolder] = useState(""), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false), [restarting, setRestarting] = useState(false);
  const copying = overview?.copy && !overview.copy.error;
  useEffect(() => { if (!copying) return; const timer = window.setInterval(() => void load(), 2000); return () => window.clearInterval(timer); }, [copying, load]);
  async function act(body: Record<string, unknown>) {
    setBusy(true); setNotice("");
    try { const result = await readApiResponse<{ overview?: StorageOverview; sameDisk?: boolean }>(await fetch("/api/system/storage", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }), ko ? "ko" : "en"); if (result.overview) setOverview(result.overview); if (result.sameDisk) setNotice(ko ? "추가했지만 기본 디스크와 같은 디스크입니다. 다른 디스크가 이 폴더에 연결되어 있는지 확인해 주세요." : "Added, but it is on the same disk as the main one. Check that another disk is attached there."); return true; }
    catch (problem) { setNotice(problem instanceof Error ? problem.message : String(problem)); return false; } finally { setBusy(false); }
  }
  async function add(event: FormEvent) { event.preventDefault(); if (await act({ action: "add", path: folder })) setFolder(""); }
  async function restart() {
    if (!await confirm({ tone: "warning", title: ko ? "서버 재시작" : "Restart the server", message: ko ? "지금 서버를 재시작해 데이터를 옮길까요?" : "Restart the server now and move the data?", detail: ko ? "진행 중인 응답이 끊기고, 옮기는 동안 모두가 접속할 수 없습니다. 끝나면 자동으로 다시 열립니다. 원래 데이터는 지우지 않습니다." : "Replies in progress are cut off and nobody can connect while the data moves. It comes back by itself. The original data is not deleted.", confirmLabel: ko ? "재시작" : "Restart" })) return;
    if (!await act({ action: "restart" })) return;
    setRestarting(true);
    const started = Date.now();
    const check = async () => { try { if (Date.now() - started > 4000 && (await fetch("/api/auth/status", { cache: "no-store" })).ok) { window.location.reload(); return; } } catch { /* still down */ } window.setTimeout(() => void check(), 2000); };
    window.setTimeout(() => void check(), 4000);
  }
  if (error) return <p className="settings-notice" role="alert">{error}</p>;
  if (!overview) return <div className="mcp-tool-loading"><LoaderCircle className="spin" size={18} />{ko ? "디스크를 확인하는 중" : "Checking the disks"}</div>;
  const { locations } = overview, pending = Object.keys(locations.pending).length > 0, usable = overview.disks.filter(disk => !disk.error);
  const placeOptions = usable.map(disk => ({ value: disk.holds.includes("app") ? overview.dataDir : disk.path, label: diskName(disk, ko), detail: ko ? `${sizeText(disk.free)} 남음` : `${sizeText(disk.free)} free` }));
  const placeOf = (part: "database" | "uploads") => { const disk = usable.find(item => item.holds.includes(part)); return disk ? disk.holds.includes("app") ? overview.dataDir : disk.path : ""; };
  const partName = (part: string) => part === "database" ? (ko ? "데이터베이스 (채팅·계정·설정)" : "Database (chats, accounts, settings)") : (ko ? "업로드 파일 (저장소·휴지통)" : "Uploaded files (storage, trash)");
  if (restarting) return <div className="mcp-tool-loading"><LoaderCircle className="spin" size={18} />{ko ? "서버를 재시작하고 데이터를 옮기는 중입니다. 끝나면 화면이 자동으로 새로 고쳐집니다. 몇 분이 지나도 열리지 않으면 서버에서 직접 시작해 주세요." : "Restarting and moving the data. This page reloads when it is done; if it does not after a few minutes, start the server by hand."}</div>;
  return <div className="storage-places">
    {overview.disks.map(disk => <div key={disk.id} className="storage-place"><DiskBar disk={disk} ko={ko} />{superadmin && disk.added && !disk.holds.length && <button type="button" className="subtle-action danger" disabled={busy} onClick={() => void act({ action: "remove", path: disk.path })}><X size={14} />{ko ? "목록에서 빼기" : "Remove from the list"}</button>}</div>)}
    {superadmin ? <>
      <form className="storage-place-add" onSubmit={add}><label className="field"><span>{ko ? "디스크 추가" : "Add a disk"}</span><span className="storage-place-input"><input value={folder} onChange={event => setFolder(event.target.value)} placeholder="/app/disks/data1" list="storage-place-candidates" /><button className="subtle-action" disabled={busy || !folder.trim()}><Plus size={14} />{ko ? "추가" : "Add"}</button></span><datalist id="storage-place-candidates">{overview.candidates.map(item => <option key={item} value={item} />)}</datalist>
        <small>{ko ? "Docker로 설치했다면 서버의 설치 폴더 안 disks/<이름>에 디스크를 마운트하고 NeuralNetUI를 다시 시작하세요. 그러면 여기서 /app/disks/<이름>으로 추가할 수 있습니다. 직접 설치했다면 마운트한 폴더의 경로를 그대로 넣으세요." : "With Docker, mount the disk on the server at disks/<name> inside the installation folder and restart NeuralNetUI; then add it here as /app/disks/<name>. Without Docker, enter the folder where the disk is mounted."}</small>
        {overview.candidates.length > 0 && <span className="storage-place-candidates">{ko ? "연결된 디스크:" : "Attached:"} {overview.candidates.map(item => <button type="button" key={item} className="recipient-chip" onClick={() => setFolder(item)}>{item}</button>)}</span>}</label></form>
      <div className="storage-place-parts">{(["database", "uploads"] as const).map(part => { const target = locations.pending[part], fixed = part === "database" && locations.databaseFixed; return <div key={part} className="storage-place-part"><HardDrive size={16} /><div><strong>{partName(part)}</strong><small>{part === "database" ? locations.database : locations.uploads}</small>{fixed && <small>{ko ? "서버 환경 변수로 정해져 있어 여기서 바꿀 수 없습니다." : "Set by the server's environment; it cannot be changed here."}</small>}{target && <small className="pending"><ArrowRight size={12} />{ko ? `재시작하면 ${target}(으)로 옮깁니다` : `Moves to ${target} at the next restart`}</small>}</div>
        {target ? <button type="button" className="subtle-action" disabled={busy} onClick={() => void act({ action: "cancel", part })}><X size={14} />{ko ? "취소" : "Cancel"}</button> : !fixed && usable.length > 1 && <SelectMenu label={ko ? `${partName(part)} 위치` : `Where to keep: ${partName(part)}`} value={placeOf(part)} disabled={busy || Boolean(copying)} options={placeOptions} onChange={path => { if (path !== placeOf(part)) void act({ action: "move", part, path }); }} />}</div>; })}</div>
      {overview.copy && (overview.copy.error ? <p className="settings-notice" role="alert">{ko ? "파일을 복사하지 못했습니다" : "The files could not be copied"}: {overview.copy.error} <button type="button" className="subtle-action" onClick={() => void act({ action: "cancel" })}>{ko ? "확인" : "OK"}</button></p>
        : <div className="storage-upload-progress" role="status"><div><span>{ko ? "파일을 새 디스크로 복사하는 중 (서비스는 계속 쓸 수 있습니다)" : "Copying files to the new disk (the service keeps running)"}</span><strong>{overview.copy.total ? Math.min(100, overview.copy.done / overview.copy.total * 100).toFixed(0) : 100}%</strong></div><i><span style={{ width: `${overview.copy.total ? Math.min(100, overview.copy.done / overview.copy.total * 100) : 100}%` }} /></i></div>)}
      {pending && !copying && <div className="storage-place-restart"><span>{ko ? "준비가 끝났습니다. 서버를 재시작하면 옮깁니다." : "Ready. The data moves when the server restarts."}</span><button type="button" className="save-button" disabled={busy} onClick={() => void restart()}><RotateCw size={14} />{ko ? "재시작하고 옮기기" : "Restart and move"}</button></div>}
      {locations.leftovers.map(item => <div key={item.path} className="storage-place-part"><Trash2 size={16} /><div><strong>{ko ? "옮기기 전 사본" : "Copy from before the move"} · {sizeText(item.bytes)}</strong><small>{item.path}</small><small>{ko ? "새 위치에서 문제가 없는지 확인한 뒤 지우세요." : "Delete it once everything works in the new place."}</small></div><button type="button" className="subtle-action danger" disabled={busy} onClick={async () => { if (await confirm({ tone: "danger", title: ko ? "이전 사본 삭제" : "Delete the old copy", message: ko ? "옮기기 전 사본을 지울까요?" : "Delete the copy from before the move?", detail: item.path, confirmLabel: ko ? "삭제" : "Delete" })) void act({ action: "delete-leftover", path: item.path }); }}><Trash2 size={14} />{ko ? "삭제" : "Delete"}</button></div>)}
    </> : <small className="computer-note">{ko ? "디스크 추가와 데이터 이동은 최고 관리자만 할 수 있습니다." : "Only the super admin can add disks and move data."}</small>}
    {locations.lastMove?.error && <p className="settings-notice" role="alert">{ko ? `지난번 옮기기에 실패해 데이터는 원래 자리에 있습니다: ${locations.lastMove.error}` : `The last move failed and the data stayed where it was: ${locations.lastMove.error}`}</p>}
    {notice && <p className="settings-notice" role="alert">{notice}</p>}{dialog}
  </div>;
}
