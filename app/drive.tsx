"use client";
import { useCallback, useEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronRight, Download, File, FileText, Folder, FolderInput, FolderPlus, HardDrive, Image, LoaderCircle, MessageSquare, MoreHorizontal, Pencil, Search, Trash2, Upload, X } from "lucide-react";
import { driveRequest, uploadToFolder } from "@/lib/client-drive";
import { useUserPolicies } from "@/lib/client-policies";
import type { DriveFile, DriveFolderItem, DriveListing } from "@/lib/types";
import { useModalFocus, useModalTransition } from "@/lib/use-modal-focus";
import { StorageFileDialog } from "./artifact-viewer";
import { sizeText } from "./disk-usage";
import { FolderTree } from "./folder-scope";
import { useMessageDialog } from "./message-dialog";
import { SelectMenu } from "./select-menu";
import { FileReferencesDialog } from "./storage-manager";
import { StorageUsageMeter } from "./storage-usage-meter";
import { TextDialog } from "./text-dialog";
import { TrashDialog } from "./trash-dialog";
import "./drive.css";

type Item = { kind: "folder"; id: string; name: string; folder: DriveFolderItem } | { kind: "file"; id: string; name: string; file: DriveFile };
const keyOf = (item: Item) => `${item.kind}:${item.id}`;
const DRAG_TYPE = "application/x-neural-drive";
const ROOT = "root";

function FileMark({ file }: { file: DriveFile }) {
  if (file.thumbnailUrl) return <img src={file.thumbnailUrl} alt="" loading="lazy" decoding="async" draggable={false} />;
  const Icon = file.mimeType.startsWith("image/") ? Image : file.mimeType.startsWith("text/") || file.mimeType === "application/pdf" ? FileText : File;
  return <Icon size={19} />;
}

/** The dialog that moves things without dragging: the way for touch screens and the keyboard. */
function MoveDialog({ ko, items, from, onMove, onClose }: { ko: boolean; items: Item[]; from: string | null; onMove: (target: string | null) => void; onClose: () => void }) {
  const { ref, close, closing } = useModalTransition(onClose), [target, setTarget] = useState<string | null>(from);
  const blocked = new Set(items.filter(item => item.kind === "folder").map(item => item.id));
  const title = items.length === 1 ? (ko ? `“${items[0].name}” 이동` : `Move “${items[0].name}”`) : (ko ? `${items.length}개 항목 이동` : `Move ${items.length} items`);
  return createPortal(<div ref={ref} tabIndex={-1} className={`harness-modal-layer drive-top-layer ${closing ? "modal-closing" : ""}`} role="dialog" aria-modal="true" aria-label={title}>
    <button className="settings-backdrop" tabIndex={-1} onClick={() => close()} aria-label={ko ? "닫기" : "Close"} />
    <section className="harness-dialog folder-dialog"><header><h2>{title}</h2><button type="button" onClick={() => close()} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      <FolderTree ko={ko} value={target} onChange={setTarget} blocked={blocked} rootLabel={ko ? "드라이브" : "Drive"} />
      <footer><button type="button" className="secondary-button" onClick={() => close()}>{ko ? "취소" : "Cancel"}</button><button type="button" className="save-button" disabled={target === from} onClick={() => close(() => onMove(target))}>{ko ? "여기로 이동" : "Move here"}</button></footer>
    </section></div>, document.body);
}

/** The private storage as folders: open, file, drag, upload, rename and delete. */
export function DriveExplorer({ ko, onClose, onConversationsChanged, onOpenConversation, onUseInChat }: { ko: boolean; onClose: () => void; onConversationsChanged?: () => void; onOpenConversation?: (id: string) => void; onUseInChat?: (folder: { id: string; name: string }) => void }) {
  const policies = useUserPolicies(), { dialog: messageDialog, confirm } = useMessageDialog(ko);
  const [folderId, setFolderId] = useState<string | null>(null), [listing, setListing] = useState<DriveListing>(), [loading, setLoading] = useState(true), [revision, setRevision] = useState(0);
  const [query, setQuery] = useState(""), [search, setSearch] = useState(""), [sort, setSort] = useState("name_asc");
  const [selected, setSelected] = useState<Record<string, Item>>({}), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<{ item: Item; top: number; right: number }>(), [moving, setMoving] = useState<Item[]>(), [renaming, setRenaming] = useState<Item>(), [naming, setNaming] = useState(false);
  const [viewing, setViewing] = useState<DriveFile>(), [references, setReferences] = useState<DriveFile>(), [trashOpen, setTrashOpen] = useState(false);
  const [progress, setProgress] = useState<{ name: string; index: number; count: number; percent: number }>();
  const [dropKey, setDropKey] = useState<string>(), [fileDrag, setFileDrag] = useState(false);
  const dragged = useRef<Item[]>([]), lastPicked = useRef<string | undefined>(undefined), fileInput = useRef<HTMLInputElement>(null), ghost = useRef<HTMLDivElement>(null);
  const ref = useModalFocus(() => { if (menu) setMenu(undefined); else onClose(); });
  const problem = useRef(false);
  const refresh = () => setRevision(value => value + 1);
  const fail = (error: unknown) => { if ((error as Error)?.name === "AbortError") return; problem.current = true; setNotice(error instanceof Error ? error.message : String(error)); };

  const url = useCallback((offset: number) => `/api/drive?folder=${encodeURIComponent(folderId ?? "")}&q=${encodeURIComponent(search)}&sort=${sort}&offset=${offset}`, [folderId, search, sort]);
  useEffect(() => { const timer = window.setTimeout(() => setSearch(query.trim()), 180); return () => window.clearTimeout(timer); }, [query]);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true);
    driveRequest<DriveListing>(ko, url(0), { signal: controller.signal }).then(next => { setListing(next); setLoading(false); setSelected(current => { const here = new Set([...next.folders.map(item => `folder:${item.id}`), ...next.files.map(item => `file:${item.id}`)]); return Object.fromEntries(Object.entries(current).filter(([key]) => here.has(key))); }); })
      .catch(error => { if (error?.name === "AbortError") return; setLoading(false); fail(error); if (folderId) setFolderId(null); });
    return () => controller.abort();
  }, [url, revision]);
  useEffect(() => { if (!menu) return; const dismiss = (event: PointerEvent) => { if (!(event.target as Element).closest?.(".drive-menu, .drive-more")) setMenu(undefined); }; document.addEventListener("pointerdown", dismiss); return () => document.removeEventListener("pointerdown", dismiss); }, [menu]);

  useEffect(() => { if (!notice || problem.current) return; const timer = window.setTimeout(() => setNotice(""), 4000); return () => window.clearTimeout(timer); }, [notice]);

  function go(id: string | null) { setFolderId(id); setQuery(""); setSearch(""); setSelected({}); setNotice(""); setMenu(undefined); lastPicked.current = undefined; }
  async function more() { if (!listing) return; setBusy(true); try { const next = await driveRequest<DriveListing>(ko, url(listing.files.length)); setListing(current => current && { ...current, total: next.total, files: [...current.files, ...next.files.filter(file => !current.files.some(item => item.id === file.id))] }); } catch (error) { fail(error); } finally { setBusy(false); } }

  const items: Item[] = [...(listing?.folders ?? []).map(folder => ({ kind: "folder" as const, id: folder.id, name: folder.name, folder })), ...(listing?.files ?? []).map(file => ({ kind: "file" as const, id: file.id, name: file.name, file }))];
  const chosen = Object.values(selected), ids = (list: Item[]) => ({ fileIds: list.filter(item => item.kind === "file").map(item => item.id), folderIds: list.filter(item => item.kind === "folder").map(item => item.id) });

  function pick(item: Item, range: boolean) {
    const key = keyOf(item), keys = items.map(keyOf), start = lastPicked.current ? keys.indexOf(lastPicked.current) : -1, end = keys.indexOf(key);
    if (range && start >= 0) setSelected(current => ({ ...current, ...Object.fromEntries(items.slice(Math.min(start, end), Math.max(start, end) + 1).map(entry => [keyOf(entry), entry])) }));
    else setSelected(current => { const next = { ...current }; if (next[key]) delete next[key]; else next[key] = item; return next; });
    lastPicked.current = key;
  }
  function open(item: Item, event: MouseEvent) {
    if (event.shiftKey || event.ctrlKey || event.metaKey) { event.preventDefault(); pick(item, event.shiftKey); return; }
    if (item.kind === "folder") go(item.id); else setViewing(item.file);
  }

  async function act(work: () => Promise<string>) { if (busy) return; setBusy(true); setNotice(""); try { const done = await work(); problem.current = false; setNotice(done); refresh(); } catch (error) { fail(error); refresh(); } finally { setBusy(false); } }
  const move = (list: Item[], target: string | null) => act(async () => {
    const { moved } = await driveRequest<{ moved: number }>(ko, "/api/drive/move", { method: "POST", body: { ...ids(list), target } });
    setSelected({}); return moved ? (ko ? `${moved}개 항목을 옮겼습니다.` : `Moved ${moved} item(s).`) : "";
  });
  async function remove(list: Item[]) {
    const only = list.length === 1 ? list[0] : undefined;
    if (only?.kind === "file" && only.file.referenceCount > 0) { setReferences(only.file); return; }
    const folders = list.some(item => item.kind === "folder");
    if (!await confirm({ tone: "danger", title: ko ? "휴지통으로 이동" : "Move to trash", message: only ? (ko ? `“${only.name}”을(를) 삭제할까요?` : `Delete “${only.name}”?`) : (ko ? `선택한 ${list.length}개 항목을 삭제할까요?` : `Delete ${list.length} selected items?`), detail: folders ? (ko ? "폴더 안의 파일도 모두 휴지통으로 갑니다. 나중에 복원한 파일은 드라이브 맨 위에 나타납니다." : "Every file inside goes to the trash too. Files restored later appear at the top of the drive.") : (ko ? "파일은 휴지통에 보관 기간 동안 남습니다." : "Files stay in the trash until its retention ends."), confirmLabel: ko ? "삭제" : "Delete" })) return;
    await act(async () => { const done = await driveRequest<{ files: number; folders: number }>(ko, "/api/drive/delete", { method: "POST", body: ids(list) }); setSelected({}); return ko ? `파일 ${done.files}개${done.folders ? `, 폴더 ${done.folders}개` : ""}를 삭제했습니다.` : `Deleted ${done.files} file(s)${done.folders ? ` and ${done.folders} folder(s)` : ""}.`; });
  }
  const rename = (item: Item, name: string) => act(async () => { await driveRequest(ko, item.kind === "folder" ? `/api/drive/folders/${item.id}` : `/api/uploads/${item.id}`, { method: "PATCH", body: { name } }); return ko ? "이름을 바꿨습니다." : "Renamed."; });
  const create = (name: string) => act(async () => { await driveRequest(ko, "/api/drive/folders", { method: "POST", body: { name, parentId: folderId } }); return ko ? "폴더를 만들었습니다." : "Folder created."; });
  async function upload(files: File[], target: string | null) {
    if (!files.length || progress) return;
    const total = files.reduce((sum, file) => sum + file.size, 0) || 1, failures: string[] = []; let sent = 0; setNotice("");
    for (const [index, file] of files.entries()) {
      const show = () => setProgress({ name: file.name, index: index + 1, count: files.length, percent: Math.min(100, sent / total * 100) }); show();
      const before = sent;
      try { await uploadToFolder(ko, file, target, bytes => { sent += bytes; show(); }); } catch (error) { sent = before + file.size; failures.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    setProgress(undefined); if (fileInput.current) fileInput.current.value = ""; refresh();
    problem.current = failures.length > 0;
    setNotice(failures.length ? (ko ? `${files.length - failures.length}개 저장, ${failures.length}개 실패 · ${failures.join(" · ")}` : `${files.length - failures.length} saved, ${failures.length} failed · ${failures.join(" · ")}`) : (ko ? `${files.length}개 파일을 올렸습니다.` : `Uploaded ${files.length} file(s).`));
  }

  // ---- drag and drop: items within the drive, and files from the desktop
  function dragStart(item: Item, event: DragEvent) {
    const list = selected[keyOf(item)] ? chosen : [item];
    dragged.current = list; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(DRAG_TYPE, String(list.length));
    if (ghost.current) { ghost.current.textContent = list.length === 1 ? item.name : (ko ? `${list.length}개 항목` : `${list.length} items`); event.dataTransfer.setDragImage(ghost.current, 14, 14); }
  }
  const inner = (event: DragEvent) => event.dataTransfer.types.includes(DRAG_TYPE), outer = (event: DragEvent) => event.dataTransfer.types.includes("Files") && !inner(event);
  const accepts = (target: string | null) => !dragged.current.some(item => item.kind === "folder" && item.id === target);
  /** Handlers of a folder, a breadcrumb or the whole list as a place to drop on. */
  const dropOn = (key: string, target: string | null) => ({
    onDragOver: (event: DragEvent) => { if (!(outer(event) || inner(event) && accepts(target))) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = inner(event) ? "move" : "copy"; if (dropKey !== key) setDropKey(key); if (outer(event) !== fileDrag) setFileDrag(outer(event)); },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) { setDropKey(current => current === key ? undefined : current); setFileDrag(false); } },
    onDrop: (event: DragEvent) => {
      if (!(outer(event) || inner(event))) return;
      event.preventDefault(); event.stopPropagation(); setDropKey(undefined); setFileDrag(false);
      if (inner(event)) { const list = dragged.current; dragged.current = []; if (list.length && !list.every(item => (item.kind === "folder" ? item.folder.parentId : item.file.folderId) === target)) void move(list, target); return; }
      const entries = [...event.dataTransfer.items].filter(entry => entry.kind === "file"), files = entries.filter(entry => !entry.webkitGetAsEntry?.()?.isDirectory).map(entry => entry.getAsFile()).filter((file): file is File => Boolean(file));
      if (files.length < entries.length) setNotice(ko ? "폴더는 끌어서 올릴 수 없습니다. 파일만 올립니다." : "Folders cannot be uploaded by dragging; only files are.");
      void upload(files, target);
    },
  });
  const dragEnd = () => { dragged.current = []; setDropKey(undefined); setFileDrag(false); };

  const crumb = (id: string | null, label: ReactNode, name: string, last: boolean) => <button key={id ?? ROOT} type="button" className={dropKey === `crumb:${id}` ? "drop" : ""} aria-current={last ? "page" : undefined} title={name} onClick={() => go(id)} {...dropOn(`crumb:${id}`, id)}>{label}</button>;
  const path = listing?.path ?? [], empty = listing && !items.length;
  const date = (value: string) => new Date(value).toLocaleDateString(ko ? "ko-KR" : "en-US");
  const menuAction = (icon: ReactNode, label: string, run: () => void, danger = false) => <button type="button" role="menuitem" className={danger ? "danger" : ""} onClick={() => { setMenu(undefined); run(); }}>{icon}{label}</button>;

  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer drive-layer" role="dialog" aria-modal="true" aria-label={ko ? "드라이브" : "Drive"}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-label={ko ? "닫기" : "Close"} />
    <section className="harness-dialog drive-dialog">
      <header><div><h2>{ko ? "드라이브" : "Drive"}</h2><p>{ko ? "파일을 폴더로 정리하고, 폴더를 골라 AI에게 맡길 수 있습니다." : "Sort files into folders, and hand a folder to the AI."}</p></div><button onClick={onClose} aria-label={ko ? "닫기" : "Close"}><X size={20} /></button></header>
      <div className="drive-bar">
        <label className="drive-search"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={folderId ? (ko ? "이 폴더에서 검색" : "Search this folder") : (ko ? "드라이브에서 검색" : "Search the drive")} aria-label={ko ? "검색" : "Search"} /></label>
        <SelectMenu compact label={ko ? "정렬" : "Sort"} value={sort} onChange={setSort} options={[{ value: "name_asc", label: ko ? "이름 오름차순" : "Name A–Z" }, { value: "name_desc", label: ko ? "이름 내림차순" : "Name Z–A" }, { value: "created_desc", label: ko ? "최신순" : "Newest" }, { value: "created_asc", label: ko ? "오래된순" : "Oldest" }, { value: "size_desc", label: ko ? "큰 파일순" : "Largest" }, { value: "size_asc", label: ko ? "작은 파일순" : "Smallest" }]} />
        <input ref={fileInput} type="file" multiple hidden onChange={event => void upload([...event.target.files ?? []], folderId)} />
        <button type="button" className="storage-action-button" disabled={busy} onClick={() => setNaming(true)}><FolderPlus size={16} /><span>{ko ? "새 폴더" : "New folder"}</span></button>
        <button type="button" className="storage-action-button primary" disabled={Boolean(progress)} onClick={() => fileInput.current?.click()}><Upload size={16} /><span>{ko ? "업로드" : "Upload"}</span></button>
      </div>
      <div className="drive-path"><nav aria-label={ko ? "현재 위치" : "Location"}>{crumb(null, <><HardDrive size={15} /><span>{ko ? "드라이브" : "Drive"}</span></>, ko ? "드라이브" : "Drive", !path.length)}{path.map((folder, index) => <span key={folder.id}><ChevronRight size={14} />{crumb(folder.id, <span>{folder.name}</span>, folder.name, index === path.length - 1)}</span>)}</nav>
        {folderId && onUseInChat && path.length > 0 && <button type="button" className="drive-use" onClick={() => onUseInChat({ id: folderId, name: path.at(-1)!.name })}><MessageSquare size={14} /><span>{ko ? "이 폴더로 채팅" : "Chat with this folder"}</span></button>}</div>
      <div className={`drive-list ${dropKey === "list" && fileDrag ? "drop" : ""} ${loading && listing ? "loading" : ""}`} {...dropOn("list", folderId)}>
        {!listing ? <div className="storage-loading"><LoaderCircle className="spin" size={20} /></div> : <ul key={`${folderId ?? ROOT}:${search}`}>{items.map(item => {
          const key = keyOf(item), active = Boolean(selected[key]), location = item.kind === "folder" ? item.folder.location : item.file.location;
          return <li key={key} className={`drive-row ${item.kind} ${active ? "selected" : ""} ${dropKey === key ? "drop" : ""}`} draggable onDragStart={event => dragStart(item, event)} onDragEnd={dragEnd} {...(item.kind === "folder" ? dropOn(key, item.id) : {})}>
            <button type="button" className={`circle-check ${active ? "selected" : ""}`} role="checkbox" aria-checked={active} aria-label={`${ko ? "선택" : "Select"}: ${item.name}`} onClick={event => pick(item, event.shiftKey)}>{active && <Check size={14} />}</button>
            <button type="button" className="drive-open" onClick={event => open(item, event)}><span className="drive-mark">{item.kind === "folder" ? <Folder size={20} /> : <FileMark file={item.file} />}</span><span className="drive-name"><strong title={item.name}>{item.name}</strong><small>{location ? `${[ko ? "드라이브" : "Drive", ...location].join(" / ")} · ` : ""}{item.kind === "folder" ? (ko ? `항목 ${item.folder.items}개` : `${item.folder.items} item(s)`) : <>{sizeText(item.file.size)}<i> · {date(item.file.createdAt)}</i>{item.file.referenceCount > 0 && (ko ? " · 채팅에서 사용 중" : " · used in a chat")}</>}</small></span></button>
            <button type="button" className="drive-more" aria-haspopup="menu" aria-expanded={menu?.item.id === item.id} aria-label={`${ko ? "더보기" : "More"}: ${item.name}`} onClick={event => { const box = event.currentTarget.getBoundingClientRect(); setMenu(menu?.item.id === item.id ? undefined : { item, top: Math.min(box.bottom + 4, window.innerHeight - 230), right: Math.max(8, window.innerWidth - box.right) }); }}><MoreHorizontal size={17} /></button>
          </li>;
        })}</ul>}
        {empty && <div className="drive-empty"><Folder size={30} /><p>{search ? (ko ? "검색 결과가 없습니다." : "Nothing matches.") : (ko ? "비어 있습니다. 파일을 여기로 끌어다 놓거나 업로드하세요." : "Empty. Drop files here or upload them.")}</p></div>}
        {listing && listing.files.length < listing.total && <button type="button" className="secondary-button drive-rest" disabled={busy} onClick={() => void more()}>{ko ? `더 보기 (${listing.files.length} / ${listing.total})` : `Show more (${listing.files.length} / ${listing.total})`}</button>}
        {fileDrag && dropKey && <div className="drive-drop-hint"><Upload size={16} />{ko ? "놓으면 올립니다" : "Drop to upload"}</div>}
      </div>
      {/* Nothing above or in the list may move when a message or the selection appears: the next drag starts there. */}
      {notice && <p className="drive-notice" role="status"><span>{notice}</span><button type="button" aria-label={ko ? "닫기" : "Close"} onClick={() => setNotice("")}><X size={14} /></button></p>}
      {progress && <div className="storage-upload-progress" role="status"><div><span>{progress.index} / {progress.count} · {progress.name}</span><strong>{progress.percent.toFixed(0)}%</strong></div><i><span style={{ width: `${progress.percent}%` }} /></i></div>}
      <div className="drive-bottom">
      <div className={`drive-selection ${chosen.length ? "open" : ""}`} inert={!chosen.length} role="toolbar" aria-label={ko ? "선택한 항목" : "Selected items"}><div><strong>{ko ? `${chosen.length}개 선택` : `${chosen.length} selected`}</strong><button type="button" onClick={() => setSelected(chosen.length === items.length ? {} : Object.fromEntries(items.map(item => [keyOf(item), item])))}>{chosen.length === items.length ? (ko ? "전체 해제" : "Clear") : (ko ? "전체 선택" : "Select all")}</button><button type="button" disabled={busy} onClick={() => setMoving(chosen)}><FolderInput size={15} />{ko ? "이동" : "Move"}</button><button type="button" className="danger" disabled={busy} onClick={() => void remove(chosen)}><Trash2 size={15} />{ko ? "삭제" : "Delete"}</button><button type="button" aria-label={ko ? "선택 취소" : "Cancel selection"} onClick={() => setSelected({})}><X size={15} /></button></div></div>
      {listing && <footer className={`drive-foot ${chosen.length ? "covered" : ""}`} inert={chosen.length > 0}><span>{sizeText(listing.usedBytes)} / {sizeText(listing.quotaBytes)}</span><StorageUsageMeter used={listing.usedBytes} total={listing.quotaBytes} label={ko ? "개인 저장소" : "Personal storage"} ko={ko} />{policies.showTrash && <button type="button" onClick={() => setTrashOpen(true)}><Trash2 size={14} />{ko ? "휴지통" : "Trash"}</button>}</footer>}
      </div>
    </section>
    <div ref={ghost} className="drive-ghost" aria-hidden="true" />
    {menu && <div className="drive-menu" role="menu" aria-label={menu.item.name} style={{ top: menu.top, right: menu.right }}>
      {menu.item.kind === "folder" && onUseInChat && menuAction(<MessageSquare size={15} />, ko ? "이 폴더로 채팅" : "Chat with this folder", () => onUseInChat({ id: menu.item.id, name: menu.item.name }))}
      {menuAction(<Pencil size={15} />, ko ? "이름 바꾸기" : "Rename", () => setRenaming(menu.item))}
      {menuAction(<FolderInput size={15} />, ko ? "이동" : "Move", () => setMoving([menu.item]))}
      {menu.item.kind === "file" && policies.allowStorageDownload && <a role="menuitem" href={`${menu.item.file.url}?download=1`} onClick={() => setMenu(undefined)}><Download size={15} />{ko ? "다운로드" : "Download"}</a>}
      {menuAction(<Trash2 size={15} />, ko ? "삭제" : "Delete", () => void remove([menu.item]), true)}
    </div>}
    {messageDialog}
    {naming && <TextDialog layerClassName="drive-top-layer" ko={ko} title={ko ? "새 폴더" : "New folder"} value="" maxLength={120} placeholder={ko ? "폴더 이름" : "Folder name"} saveLabel={ko ? "만들기" : "Create"} onSave={name => void create(name)} onClose={() => setNaming(false)} />}
    {renaming && <TextDialog layerClassName="drive-top-layer" ko={ko} title={ko ? "이름 바꾸기" : "Rename"} value={renaming.name} maxLength={renaming.kind === "folder" ? 120 : 240} onSave={name => void rename(renaming, name)} onClose={() => setRenaming(undefined)} />}
    {moving && <MoveDialog ko={ko} items={moving} from={search ? null : folderId} onMove={target => void move(moving, target)} onClose={() => setMoving(undefined)} />}
    {viewing && <StorageFileDialog file={viewing} locale={ko ? "ko" : "en"} onUpdated={file => { setViewing({ ...viewing, ...file }); refresh(); }} onClose={() => setViewing(undefined)} />}
    {references && <FileReferencesDialog ko={ko} file={references} onOpenConversation={id => { onClose(); onOpenConversation?.(id); }} onConversationsChanged={() => onConversationsChanged?.()} onFileDeleted={() => { setReferences(undefined); refresh(); }} onClose={() => { setReferences(undefined); refresh(); }} />}
    {trashOpen && <TrashDialog ko={ko} onClose={() => setTrashOpen(false)} onRestored={kind => { refresh(); if (kind === "chats") onConversationsChanged?.(); }} />}
  </div>, document.body);
}
