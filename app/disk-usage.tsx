"use client";

import { AlertTriangle, HardDrive, LoaderCircle } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { DiskInfo, DiskSegments, StorageOverview } from "@/lib/disks";
import { readApiResponse } from "@/lib/client-response";

export const sizeText = (bytes: number) => bytes >= 1024 ** 4 ? `${(bytes / 1024 ** 4).toFixed(2)} TB` : bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useStorageOverview(ko: boolean) {
  const [overview, setOverview] = useState<StorageOverview>(), [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setOverview(await readApiResponse<StorageOverview>(await fetch("/api/system/storage", { cache: "no-store" }), ko ? "ko" : "en")); setError(""); } catch (problem) { setError(messageOf(problem)); }
  }, [ko]);
  useEffect(() => { void load(); }, [load]);
  return { overview, setOverview, error, load };
}

export const diskName = (disk: DiskInfo, ko: boolean) => disk.holds.includes("app") ? (ko ? "기본 디스크" : "Main disk") : disk.name;
const holdNames = (disk: DiskInfo, ko: boolean) => disk.holds.map(hold => hold === "database" ? (ko ? "데이터베이스" : "database") : hold === "uploads" ? (ko ? "업로드 파일" : "uploaded files") : (ko ? "프로그램 데이터" : "app data")).join(" · ");
type Segment = { key: keyof DiskSegments; ko: string; en: string };
const DETAIL: Segment[] = [{ key: "chats", ko: "채팅", en: "Chats" }, { key: "files", ko: "저장소", en: "Storage" }, { key: "trash", ko: "휴지통", en: "Trash" }, { key: "app", ko: "NeuralNetUI 기타", en: "Other NeuralNetUI data" }, { key: "other", ko: "이 서버의 다른 데이터", en: "Everything else on this server" }];

/** One disk as a bar. `detail` splits it by what takes the space; otherwise NeuralNetUI's part and the rest. */
export function DiskBar({ disk, ko, detail = false }: { disk: DiskInfo; ko: boolean; detail?: boolean }) {
  if (disk.error) return <div className="disk-bar missing"><div className="disk-bar-head"><strong>{diskName(disk, ko)}</strong><span>{disk.error === "missing" ? (ko ? "연결되어 있지 않음" : "Not attached") : disk.error}</span></div><small>{disk.path}</small></div>;
  const percent = disk.total ? disk.used / disk.total * 100 : 0, own = disk.segments.chats + disk.segments.files + disk.segments.trash + disk.segments.app;
  const parts = detail ? DETAIL.map(item => ({ key: item.key as string, label: ko ? item.ko : item.en, bytes: disk.segments[item.key] })) : [{ key: "own", label: "NeuralNetUI", bytes: own }, { key: "other", label: ko ? "이 서버의 다른 데이터" : "Everything else on this server", bytes: disk.segments.other }];
  const level = percent >= 90 ? "danger" : percent >= 75 ? "warning" : "";
  return <div className="disk-bar">
    <div className="disk-bar-head"><strong>{diskName(disk, ko)}</strong><span className={level}>{ko ? `${sizeText(disk.free)} 남음` : `${sizeText(disk.free)} free`}<em> / {sizeText(disk.total)}</em></span></div>
    <i role="img" aria-label={`${diskName(disk, ko)}: ${parts.map(part => `${part.label} ${sizeText(part.bytes)}`).join(", ")}, ${ko ? "남음" : "free"} ${sizeText(disk.free)}`}>{parts.filter(part => part.bytes > 0).map(part => <b key={part.key} className={`segment-${part.key}`} style={{ width: `${Math.max(.4, part.bytes / disk.total * 100)}%` }} title={`${part.label} · ${sizeText(part.bytes)}`} />)}</i>
    <ul>{parts.map(part => <li key={part.key}><b className={`segment-${part.key}`} />{part.label}<span>{sizeText(part.bytes)}</span></li>)}<li><b className="segment-free" />{ko ? "남은 공간" : "Free"}<span>{sizeText(disk.free)}</span></li></ul>
    {disk.holds.length > 0 && !detail && <small>{holdNames(disk, ko)}</small>}
  </div>;
}

export function ReservationNotice({ overview, ko }: { overview: StorageOverview; ko: boolean }) {
  const { promised, used, outstanding, free, over, accounts } = overview.reservation, scale = Math.max(outstanding, free, 1);
  return <div className={`reservation ${over ? "over" : ""}`}>
    <div className="disk-bar-head"><strong>{ko ? "예약 용량" : "Reserved for accounts"}</strong><span className={over ? "danger" : ""}>{sizeText(promised)}<em>{ko ? ` · 계정 ${accounts}개` : ` · ${accounts} accounts`}</em></span></div>
    <div className="reservation-lines"><div><span>{ko ? "아직 안 쓴 예약" : "Promised, not used yet"}</span><i><b className={over ? "segment-danger" : "segment-files"} style={{ width: `${outstanding / scale * 100}%` }} /></i><em>{sizeText(outstanding)}</em></div><div><span>{ko ? "디스크에 남은 공간" : "Free on the disk"}</span><i><b className="segment-chats" style={{ width: `${free / scale * 100}%` }} /></i><em>{sizeText(free)}</em></div></div>
    {over ? <p role="alert"><AlertTriangle size={15} />{ko ? `사용자에게 약속한 용량이 실제 남은 공간보다 ${sizeText(outstanding - free)} 많습니다. 모두가 할당량을 채우면 디스크가 가득 차 서비스가 멈출 수 있습니다. 할당량을 줄이거나 디스크를 추가해 주세요.` : `Accounts are promised ${sizeText(outstanding - free)} more than the disk has left. If everyone fills their quota the disk runs full and the service can stop. Lower the quotas or add a disk.`}</p>
      : <small>{ko ? `이미 쓴 ${sizeText(used)}를 뺀 나머지가 남은 공간 안에 들어갑니다.` : `What is left after the ${sizeText(used)} already used fits on the disk.`}</small>}
  </div>;
}

/** Disks as bars, for the user, storage and data pages. */
export function DiskUsageSection({ ko, title, description, detail = false, reservation = false }: { ko: boolean; title: string; description?: string; detail?: boolean; reservation?: boolean }) {
  const { overview, error } = useStorageOverview(ko);
  return <section className="disk-usage"><header><HardDrive size={17} /><div><h4>{title}</h4>{description && <p>{description}</p>}</div></header>
    {error ? <p className="settings-notice" role="alert">{error}</p> : !overview ? <div className="mcp-tool-loading"><LoaderCircle className="spin" size={18} />{ko ? "디스크를 확인하는 중" : "Checking the disks"}</div>
      : <>{overview.disks.filter(disk => !detail || disk.holds.length).map(disk => <DiskBar key={disk.id} disk={disk} ko={ko} detail={detail} />)}{reservation && <ReservationNotice overview={overview} ko={ko} />}</>}
  </section>;
}
