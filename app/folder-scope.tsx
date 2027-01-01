"use client";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Folder, FolderPlus, FolderX, HardDrive, LoaderCircle, X } from "lucide-react";
import { driveRequest, loadFolders, type FolderNode } from "@/lib/client-drive";
import type { StorageFolder } from "@/lib/tools/state";
import { useModalTransition } from "@/lib/use-modal-focus";
import { TextDialog } from "./text-dialog";
import "./drive.css";

/** The names from the top folder down to this one; undefined when the folder is gone. */
export function folderTrail(folders: FolderNode[], id: string): string[] | undefined {
  const byId = new Map(folders.map(folder => [folder.id, folder])), names: string[] = [];
  for (let current = byId.get(id), steps = 0; current && steps < 64; current = current.parentId ? byId.get(current.parentId) : undefined, steps++) names.unshift(current.name);
  return names.length ? names : undefined;
}

/** A folder tree to choose one from: for moving items and for the folder of an AI session. */
export function FolderTree({ ko, value, onChange, blocked, rootLabel, onFolders }: { ko: boolean; value: string | null | undefined; onChange: (id: string | null) => void; blocked?: ReadonlySet<string>; rootLabel?: string; onFolders?: (folders: FolderNode[]) => void }) {
  const [folders, setFolders] = useState<FolderNode[]>(), [error, setError] = useState(""), [open, setOpen] = useState<Record<string, boolean>>({}), [naming, setNaming] = useState(false);
  useEffect(() => { onFolders?.(folders ?? []); }, [folders]);
  useEffect(() => {
    const controller = new AbortController();
    loadFolders(ko, controller.signal).then(list => {
      setFolders(list);
      // The chosen folder is shown with what is in it: it and everything above it start open.
      const byId = new Map(list.map(folder => [folder.id, folder])), above: Record<string, boolean> = {};
      for (let current = value ?? null, steps = 0; current && steps < 64; current = byId.get(current)?.parentId ?? null, steps++) above[current] = true;
      setOpen(above);
    }).catch(caught => { if (caught?.name !== "AbortError") setError(caught instanceof Error ? caught.message : String(caught)); });
    return () => controller.abort();
  }, []);
  const children = useMemo(() => { const map = new Map<string | null, FolderNode[]>(); for (const folder of folders ?? []) map.set(folder.parentId, [...(map.get(folder.parentId) ?? []), folder]); return map; }, [folders]);
  async function create(name: string) {
    setError("");
    try {
      const { folder } = await driveRequest<{ folder: FolderNode }>(ko, "/api/drive/folders", { method: "POST", body: { name, parentId: value ?? null } });
      setFolders(current => [...(current ?? []), folder].sort((left, right) => left.name.localeCompare(right.name)));
      if (folder.parentId) setOpen(current => ({ ...current, [folder.parentId!]: true }));
      onChange(folder.id);
    } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
  }
  const row = (folder: FolderNode, depth: number): ReactNode => {
    const inner = children.get(folder.id) ?? [], off = blocked?.has(folder.id), expanded = open[folder.id] === true;
    return <li key={folder.id}>
      <div className={`folder-tree-row ${value === folder.id ? "active" : ""}`} style={{ paddingLeft: 6 + depth * 18 }}>
        {inner.length ? <button type="button" className="folder-tree-fold" aria-expanded={expanded} aria-label={`${folder.name} ${ko ? "펼치기" : "expand"}`} onClick={() => setOpen(current => ({ ...current, [folder.id]: !expanded }))}><ChevronRight size={14} /></button> : <i />}
        <button type="button" className="folder-tree-name" disabled={off} aria-pressed={value === folder.id} onClick={() => onChange(folder.id)}><Folder size={16} /><span>{folder.name}</span>{value === folder.id && <Check size={15} />}</button>
      </div>
      {expanded && !off && inner.length > 0 && <ul>{inner.map(item => row(item, depth + 1))}</ul>}
    </li>;
  };
  return <div className="folder-tree-box">
    {error && <p className="settings-notice" role="alert">{error}</p>}
    {!folders && !error ? <div className="storage-loading"><LoaderCircle className="spin" size={20} /></div> : <ul className="folder-tree">
      {rootLabel && <li><div className={`folder-tree-row ${value === null ? "active" : ""}`}><i /><button type="button" className="folder-tree-name" aria-pressed={value === null} onClick={() => onChange(null)}><HardDrive size={16} /><span>{rootLabel}</span>{value === null && <Check size={15} />}</button></div></li>}
      {(children.get(null) ?? []).map(folder => row(folder, 0))}
      {folders && !folders.length && <li className="folder-tree-empty">{ko ? "아직 폴더가 없습니다. 아래에서 새로 만들 수 있습니다." : "There are no folders yet. Create one below."}</li>}
    </ul>}
    <button type="button" className="folder-tree-new" onClick={() => setNaming(true)}><FolderPlus size={15} />{value ? (ko ? "선택한 폴더 안에 새 폴더" : "New folder inside the selected one") : (ko ? "새 폴더" : "New folder")}</button>
    {naming && <TextDialog layerClassName="drive-top-layer" ko={ko} title={ko ? "새 폴더" : "New folder"} value="" maxLength={120} placeholder={ko ? "폴더 이름" : "Folder name"} saveLabel={ko ? "만들기" : "Create"} onSave={name => void create(name)} onClose={() => setNaming(false)} />}
  </div>;
}

/** Chooses the folder an AI session works in and what it may do there. `undefined` is the whole storage. */
export function FolderScopeDialog({ ko, value, onChange, onClose }: { ko: boolean; value?: StorageFolder; onChange: (value: StorageFolder | undefined) => void; onClose: () => void }) {
  const { ref, close, closing } = useModalTransition(onClose);
  const [chosen, setChosen] = useState<string | null>(value?.id ?? null), [access, setAccess] = useState<StorageFolder["access"]>(value?.access ?? "write"), [folders, setFolders] = useState<FolderNode[]>([]);
  const known = chosen !== null && folders.some(folder => folder.id === chosen);
  return createPortal(<div ref={ref} tabIndex={-1} className={`harness-modal-layer drive-top-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={ko ? "AI가 쓸 폴더" : "Folder for the AI"}>
    <button className="settings-backdrop" tabIndex={-1} onClick={() => close()} aria-label={ko ? "닫기" : "Close"} />
    <section className="harness-dialog folder-dialog">
      <header><div><h2>{ko ? "AI가 쓸 폴더" : "Folder for the AI"}</h2><p>{ko ? "고른 폴더와 그 안의 폴더만 보이고, 내려받은 파일도 그 폴더에 저장됩니다." : "It sees only this folder and the folders inside it, and saves downloads there."}</p></div><button type="button" onClick={() => close()} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      <FolderTree ko={ko} value={chosen} onChange={setChosen} onFolders={setFolders} />
      <div className="segmented-control folder-access" role="radiogroup" aria-label={ko ? "권한" : "Access"}>{(["write", "read"] as const).map(item => <button key={item} type="button" role="radio" aria-checked={access === item} className={access === item ? "active" : ""} onClick={() => setAccess(item)}>{item === "write" ? (ko ? "읽기·쓰기" : "Read and write") : (ko ? "읽기만" : "Read only")}</button>)}</div>
      <p className="folder-hint">{access === "write" ? (ko ? "파일을 만들고 고치고 옮길 수 있습니다. 삭제한 파일은 휴지통으로 갑니다." : "It can create, edit and move files. Deleted files go to the trash.") : (ko ? "목록, 검색, 읽기만 할 수 있습니다." : "It can only list, search and read.")}</p>
      <footer>{value && <button type="button" className="secondary-button" onClick={() => close(() => onChange(undefined))}>{ko ? "폴더 제한 해제" : "Remove the folder"}</button>}<button type="button" className="save-button" disabled={!known} onClick={() => close(() => onChange({ id: chosen!, access }))}>{ko ? "이 폴더 사용" : "Use this folder"}</button></footer>
    </section>
  </div>, document.body);
}

/** The folder's name for showing it. `missing` when it was deleted; undefined while loading. */
export function useFolderName(ko: boolean, id: string | undefined): { name?: string; path?: string; missing?: boolean } {
  const [state, setState] = useState<{ id: string; name?: string; path?: string; missing?: boolean }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    loadFolders(ko, controller.signal).then(folders => { const trail = folderTrail(folders, id); setState(trail ? { id, name: trail.at(-1), path: trail.join(" / ") } : { id, missing: true }); }).catch(() => undefined);
    return () => controller.abort();
  }, [id]);
  return state?.id === id && state ? state : {};
}

/** One settings row: the folder an AI session works in, opening the chooser. For the agent settings and scheduled tasks. */
export function FolderScopePicker({ ko, value, onChange, disabled }: { ko: boolean; value?: StorageFolder; onChange: (value: StorageFolder | undefined) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    <FolderScopeRow ko={ko} value={value} disabled={disabled} onOpen={() => setOpen(true)} onClear={() => onChange(undefined)} />
    {open && <FolderScopeDialog ko={ko} value={value} onChange={onChange} onClose={() => setOpen(false)} />}
  </>;
}

/** The row alone, for menus that close when something outside them is pressed: the dialog then belongs to the page. */
export function FolderScopeRow({ ko, value, disabled, onOpen, onClear }: { ko: boolean; value?: StorageFolder; disabled?: boolean; onOpen: () => void; onClear: () => void }) {
  const folder = useFolderName(ko, value?.id);
  return <div className={`folder-scope-row ${folder.missing ? "missing" : ""}`}>
    <button type="button" disabled={disabled} onClick={onOpen}>{folder.missing ? <FolderX size={16} /> : value ? <Folder size={16} /> : <HardDrive size={16} />}<span><strong>{folder.missing ? (ko ? "삭제된 폴더" : "Deleted folder") : value ? folder.path ?? "…" : (ko ? "저장소 전체" : "Whole storage")}</strong><small>{folder.missing ? (ko ? "저장소에 접근할 수 없습니다. 다른 폴더를 고르세요." : "No access to storage. Choose another folder.") : value ? (value.access === "write" ? (ko ? "읽기·쓰기" : "Read and write") : (ko ? "읽기만" : "Read only")) : (ko ? "눌러서 한 폴더로 제한" : "Press to limit it to one folder")}</small></span><ChevronRight size={15} /></button>
    {value && <button type="button" className="folder-scope-clear" disabled={disabled} aria-label={ko ? "폴더 제한 해제" : "Remove the folder"} title={ko ? "폴더 제한 해제" : "Remove the folder"} onClick={onClear}><X size={14} /></button>}
  </div>;
}

/** The current chat's folder beside the composer's buttons. */
export function ChatFolderChip({ ko, value, onOpen, onClear }: { ko: boolean; value: StorageFolder; onOpen: () => void; onClear: () => void }) {
  const folder = useFolderName(ko, value.id);
  const label = folder.missing ? (ko ? "삭제된 폴더" : "Deleted folder") : folder.name ?? "…";
  return <span className={`chat-folder-chip ${folder.missing ? "missing" : ""}`}>
    <button type="button" onClick={onOpen} title={folder.missing ? (ko ? "폴더가 없어 저장소에 접근할 수 없습니다" : "The folder is gone, so storage cannot be used") : `${folder.path ?? ""} · ${value.access === "write" ? (ko ? "읽기·쓰기" : "read and write") : (ko ? "읽기만" : "read only")}`} aria-label={`${ko ? "이 채팅의 폴더" : "This chat's folder"}: ${label}`}>{folder.missing ? <FolderX size={12} /> : <Folder size={12} />}<span>{label}</span></button>
    <button type="button" aria-label={ko ? "폴더 제한 해제" : "Remove the folder"} onClick={onClear}><X size={11} /></button>
  </span>;
}
