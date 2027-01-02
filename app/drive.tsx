"use client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowDown, ArrowUp, Check, ChevronRight, Download, File, FileArchive, FileCode, FileSpreadsheet, FileText, Folder, FolderInput, FolderPlus, HardDrive, Image, LayoutGrid, List, LoaderCircle, MessageSquare, MoreVertical, Music, Pencil, Search, Trash2, Upload, Video, X, type LucideIcon } from "lucide-react";
import { deletionDetail, driveRequest, DriveRequestError, loadListing, skippedText, splitInUse, uploadFiles, type UploadProgress } from "@/lib/client-drive";
import { useUserPolicies } from "@/lib/client-policies";
import type { DriveFile, DriveFolderItem, DriveListing } from "@/lib/types";
import { useModalTransition } from "@/lib/use-modal-focus";
import { StorageFileDialog } from "./artifact-viewer";
import { sizeText } from "@/lib/size-text";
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

const SORTS = ["name_asc", "name_desc", "created_desc", "created_asc", "size_desc", "size_asc"] as const;
type Sort = typeof SORTS[number];
const VIEW_KEY = "neural-drive-view";

const CODE = /\.(?:html?|css|jsx?|tsx?|mjs|cjs|py|sh|ps1|sql|json|xml|ya?ml|toml|ini|rs|go|java|c|cpp|h)$/i;
function fileIcon(file: DriveFile): LucideIcon {
  const type = file.mimeType;
  if (type.startsWith("image/")) return Image;
  if (type.startsWith("video/")) return Video;
  if (type.startsWith("audio/")) return Music;
  if (/spreadsheet|csv|tab-separated/.test(type)) return FileSpreadsheet;
  if (/zip|gzip|x-tar|7z|compressed/.test(type)) return FileArchive;
  if (CODE.test(file.name)) return FileCode;
  return type.startsWith("text/") || type === "application/pdf" || /document|presentation/.test(type) ? FileText : File;
}
/** The small picture (never the original) where the storage made one, else an icon for the kind of file. */
function FileMark({ file, size }: { file: DriveFile; size: number }) {
  const [broken, setBroken] = useState(false), Icon = fileIcon(file);
  return file.thumbnailUrl && !broken ? <img src={file.thumbnailUrl} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setBroken(true)} /> : <Icon size={size} />;
}

type MenuState = { item?: Item; list: Item[]; x: number; y: number; from: HTMLElement | null };
/** Actions for an item, a selection or the open folder, at the button or the pointer that asked for them. */
function DriveMenu({ state, label, children, onClose }: { state: MenuState; label: string; children: ReactNode; onClose: (returnFocus: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null), close = useRef(onClose); close.current = onClose;
  useLayoutEffect(() => {
    const box = ref.current!, left = Math.max(8, Math.min(state.x, window.innerWidth - box.offsetWidth - 8)), over = state.y + box.offsetHeight > window.innerHeight - 8;
    box.style.left = `${left}px`; box.style.top = `${Math.max(8, over ? window.innerHeight - box.offsetHeight - 8 : state.y)}px`;
    box.querySelector<HTMLElement>("[role=menuitem]")?.focus({ preventScroll: true });
  }, [state]);
  useEffect(() => {
    const outside = (event: Event) => { if (!ref.current?.contains(event.target as Node)) close.current(false); }, moved = () => close.current(false);
    document.addEventListener("pointerdown", outside); document.addEventListener("scroll", outside, true); window.addEventListener("resize", moved);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("scroll", outside, true); window.removeEventListener("resize", moved); };
  }, []);
  function keyDown(event: KeyboardEvent) {
    if (event.key === "Escape" || event.key === "Tab") { event.preventDefault(); event.stopPropagation(); onClose(true); return; }
    const rows = [...ref.current!.querySelectorAll<HTMLElement>("[role=menuitem]")], at = rows.indexOf(document.activeElement as HTMLElement);
    const next = event.key === "ArrowDown" ? at + 1 : event.key === "ArrowUp" ? at - 1 + rows.length : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : undefined;
    if (next !== undefined) { event.preventDefault(); rows[next % rows.length]?.focus(); }
  }
  return createPortal(<div ref={ref} className="drive-menu" role="menu" aria-label={label} onKeyDown={keyDown} onContextMenu={event => event.preventDefault()}>{children}</div>, document.body);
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

/**
 * The private storage as folders, as a view of its own in the main area. The open folder comes from the page's address
 * (`folderId`, changed through `onFolder`), so Back, Forward and reload work on folders like on chats.
 */
export function DriveView({ ko, folderId, onFolder, refreshKey, onConversationsChanged, onOpenConversation, onUseInChat }: {
  ko: boolean; folderId: string | null; onFolder: (id: string | null, replace?: boolean) => void;
  /** A change means that files may have changed elsewhere: the folder is read again. */
  refreshKey?: string; onConversationsChanged?: () => void; onOpenConversation?: (id: string) => void; onUseInChat?: (folder: { id: string; name: string }) => void;
}) {
  const policies = useUserPolicies(), { dialog: messageDialog, confirm } = useMessageDialog(ko);
  const [listing, setListing] = useState<DriveListing>(), [shown, setShown] = useState<{ folder: string | null; search: string }>({ folder: null, search: "" }), [loading, setLoading] = useState(true), [unread, setUnread] = useState(false), [revision, setRevision] = useState(0);
  const [view, setView] = useState<"grid" | "list">("grid"), [sort, setSort] = useState<Sort>("name_asc");
  const [query, setQuery] = useState(""), [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Record<string, Item>>({}), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState<MenuState>(), [moving, setMoving] = useState<Item[]>(), [renaming, setRenaming] = useState<Item>(), [naming, setNaming] = useState(false);
  const [viewing, setViewing] = useState<DriveFile>(), [references, setReferences] = useState<DriveFile>(), [trashOpen, setTrashOpen] = useState(false);
  const [progress, setProgress] = useState<UploadProgress>();
  const [dropKey, setDropKey] = useState<string>(), [fileDrag, setFileDrag] = useState(false);
  /** The item the keyboard is on: the only one in the tab order, as in any list moved through with the arrow keys. */
  const [current, setCurrent] = useState<string>();
  const dragged = useRef<Item[]>([]), lastPicked = useRef<string | undefined>(undefined), fileInput = useRef<HTMLInputElement>(null), ghost = useRef<HTMLDivElement>(null), listRef = useRef<HTMLDivElement>(null);
  const problem = useRef(false), unreadable = useRef(false);
  /** What the list on screen was read from, and how many files of it. */
  const listed = useRef<{ url: (offset: number) => string; count: number } | undefined>(undefined);
  const refresh = () => setRevision(value => value + 1);
  const fail = (error: unknown) => { if ((error as Error)?.name === "AbortError") return; problem.current = true; setNotice(error instanceof Error ? error.message : String(error)); };

  useEffect(() => { try { if (localStorage.getItem(VIEW_KEY) === "list") setView("list"); } catch { /* the default */ } }, []);
  function changeView(next: "grid" | "list") { setView(next); try { localStorage.setItem(VIEW_KEY, next); } catch { /* not remembered */ } }

  const url = useCallback((offset: number) => `/api/drive?folder=${encodeURIComponent(folderId ?? "")}&q=${encodeURIComponent(search)}&sort=${sort}&offset=${offset}`, [folderId, search, sort]);
  useEffect(() => { const timer = window.setTimeout(() => setSearch(query.trim()), 180); return () => window.clearTimeout(timer); }, [query]);
  // Another folder, however it was reached (a click, Back, a link), starts clean.
  useEffect(() => { setQuery(""); setSearch(""); setSelected({}); setMenu(undefined); setCurrent(undefined); lastPicked.current = undefined; if (!problem.current) setNotice(""); }, [folderId]);
  useEffect(() => {
    const controller = new AbortController(), again = listed.current?.url === url; setLoading(true);
    // Read again (the window got the focus, something changed): as many files as are shown, so no row or selection is lost.
    loadListing(ko, url, again ? listed.current!.count : 0, controller.signal).then(next => {
      listed.current = { url, count: next.files.length };
      if (unreadable.current) { unreadable.current = problem.current = false; setNotice(""); }
      setListing(next); setShown({ folder: folderId, search }); setLoading(false); setUnread(false);
      const here = new Set([...next.folders.map(item => `folder:${item.id}`), ...next.files.map(item => `file:${item.id}`)]);
      setSelected(chosen => Object.fromEntries(Object.entries(chosen).filter(([key]) => here.has(key))));
    }).catch(error => {
      if (error?.name === "AbortError") return;
      setLoading(false); fail(error); unreadable.current = true;
      // Only a folder that is gone leads to the top; a connection that failed leaves the person where they are.
      if (folderId && error instanceof DriveRequestError && error.code === "not_found") onFolder(null, true);
      else if (!again) { listed.current = undefined; setListing(undefined); setUnread(true); }
    });
    return () => controller.abort();
  }, [url, revision, refreshKey]);
  useEffect(() => { const again = () => refresh(); window.addEventListener("focus", again); return () => window.removeEventListener("focus", again); }, []);
  useEffect(() => { if (!notice || problem.current) return; const timer = window.setTimeout(() => setNotice(""), 4000); return () => window.clearTimeout(timer); }, [notice]);

  function go(id: string | null) { problem.current = false; setNotice(""); if (id === folderId) { setQuery(""); setSearch(""); } else onFolder(id); }
  async function more() {
    if (!listing) return;
    const asked = url; setBusy(true);
    try {
      const next = await driveRequest<DriveListing>(ko, asked(listing.files.length));
      // The person may have opened another folder meanwhile: these files are not in it.
      if (listed.current?.url !== asked) return;
      const files = [...listing.files, ...next.files.filter(file => !listing.files.some(item => item.id === file.id))];
      listed.current.count = Math.max(listed.current.count, files.length);
      setListing(now => now && { ...now, total: next.total, files: [...now.files, ...next.files.filter(file => !now.files.some(item => item.id === file.id))] });
    } catch (error) { if (listed.current?.url === asked) fail(error); } finally { setBusy(false); }
  }

  const folders = useMemo((): Item[] => {
    const list = [...(listing?.folders ?? [])], by = sort.startsWith("created") ? (left: DriveFolderItem, right: DriveFolderItem) => left.createdAt.localeCompare(right.createdAt) : undefined;
    // Folders have no size: sorted by size they keep their order by name.
    if (by) list.sort(by); if (sort === "name_desc" || sort === "created_desc") list.reverse();
    return list.map(folder => ({ kind: "folder" as const, id: folder.id, name: folder.name, folder }));
  }, [listing, sort]);
  const files: Item[] = (listing?.files ?? []).map(file => ({ kind: "file" as const, id: file.id, name: file.name, file }));
  const items = [...folders, ...files], tabKey = items.some(item => keyOf(item) === current) ? current : items[0] && keyOf(items[0]);
  const chosen = Object.values(selected), ids = (list: Item[]) => ({ fileIds: list.filter(item => item.kind === "file").map(item => item.id), folderIds: list.filter(item => item.kind === "folder").map(item => item.id) });
  const selectAll = () => setSelected(Object.fromEntries(items.map(item => [keyOf(item), item])));

  function pick(item: Item, range: boolean) {
    const key = keyOf(item), keys = items.map(keyOf), start = lastPicked.current ? keys.indexOf(lastPicked.current) : -1, end = keys.indexOf(key);
    if (range && start >= 0) setSelected(now => ({ ...now, ...Object.fromEntries(items.slice(Math.min(start, end), Math.max(start, end) + 1).map(entry => [keyOf(entry), entry])) }));
    else setSelected(now => { const next = { ...now }; if (next[key]) delete next[key]; else next[key] = item; return next; });
    lastPicked.current = key; setCurrent(key);
  }
  function open(item: Item, event?: MouseEvent) {
    if (event && (event.shiftKey || event.ctrlKey || event.metaKey)) { event.preventDefault(); pick(item, event.shiftKey); return; }
    setCurrent(keyOf(item));
    if (item.kind === "folder") go(item.id); else setViewing(item.file);
  }
  /** An item of the selection stands for all of it. */
  const standsFor = (item: Item) => selected[keyOf(item)] ? chosen : [item];
  function openMenu(item: Item | undefined, x: number, y: number, from: HTMLElement | null) { if (item) setCurrent(keyOf(item)); setMenu({ item, list: item ? standsFor(item) : [], x, y, from }); }
  function closeMenu(returnFocus: boolean) { if (returnFocus) menu?.from?.focus({ preventScroll: true }); setMenu(undefined); }

  const openers = () => [...listRef.current?.querySelectorAll<HTMLElement>(".drive-open") ?? []];
  /** Arrow keys go to the nearest item in that direction, so the same code serves rows, tiles and cards. */
  function keyDown(event: KeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement, element = target.closest<HTMLElement>(".drive-item"), item = element ? items.find(entry => keyOf(entry) === element.dataset.key) : undefined;
    if (event.key === "Escape" && chosen.length) { event.preventDefault(); setSelected({}); return; }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a" && target.tagName !== "INPUT") { event.preventDefault(); selectAll(); return; }
    if (!item || !element) return;
    if (event.key === "Delete") { event.preventDefault(); void remove(standsFor(item)); return; }
    if (event.key === "F2") { event.preventDefault(); setRenaming(item); return; }
    if (!target.classList.contains("drive-open")) return;
    if (event.key === "Enter") { event.preventDefault(); open(item); return; }
    if (event.key === " ") { event.preventDefault(); pick(item, event.shiftKey); return; }
    const list = openers(), at = list.indexOf(target); let next: HTMLElement | undefined;
    if (event.key === "Home") next = list[0]; else if (event.key === "End") next = list.at(-1);
    else if (event.key === "ArrowRight" || event.key === "ArrowLeft") { if (view === "list") return; next = list[at + (event.key === "ArrowRight" ? 1 : -1)]; }
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const here = element.getBoundingClientRect(), down = event.key === "ArrowDown";
      const ahead = list.map(entry => ({ entry, box: entry.closest(".drive-item")!.getBoundingClientRect() })).filter(({ box }) => down ? box.top >= here.bottom - 2 : box.bottom <= here.top + 2);
      const row = down ? Math.min(...ahead.map(({ box }) => box.top)) : Math.max(...ahead.map(({ box }) => box.top));
      next = ahead.filter(({ box }) => Math.abs(box.top - row) < 4).sort((left, right) => Math.abs(left.box.left - here.left) - Math.abs(right.box.left - here.left))[0]?.entry;
    } else return;
    event.preventDefault(); next?.focus(); next?.closest(".drive-item")?.scrollIntoView({ block: "nearest" });
  }

  async function act(work: () => Promise<string>) { if (busy) return; setBusy(true); setNotice(""); try { const done = await work(); problem.current = false; setNotice(done); refresh(); } catch (error) { fail(error); refresh(); } finally { setBusy(false); } }
  const move = (list: Item[], target: string | null) => act(async () => {
    const { moved } = await driveRequest<{ moved: number }>(ko, "/api/drive/move", { method: "POST", body: { ...ids(list), target } });
    setSelected({}); return moved ? (ko ? `${moved}개 항목을 옮겼습니다.` : `Moved ${moved} item(s).`) : "";
  });
  async function remove(list: Item[]) {
    const only = list.length === 1 ? list[0] : undefined;
    if (only?.kind === "file" && only.file.referenceCount > 0) { setReferences(only.file); return; }
    const { inUse } = splitInUse(list.flatMap(item => item.kind === "file" ? [item.file] : [])), skipped = new Set(inUse.map(file => file.id));
    const going = list.filter(item => item.kind === "folder" || !skipped.has(item.id)), folders = going.some(item => item.kind === "folder");
    if (!going.length) { problem.current = true; setNotice(ko ? "선택한 파일이 모두 채팅에서 사용 중입니다. 하나씩 삭제하면 어떤 채팅인지 볼 수 있습니다." : "Every selected file is used in a chat. Delete one at a time to see which chats."); return; }
    const message = only ? (ko ? `“${only.name}”을(를) 삭제할까요?` : `Delete “${only.name}”?`) : (ko ? `선택한 ${going.length}개 항목을 삭제할까요?` : `Delete ${going.length} selected items?`);
    if (!await confirm({ tone: "danger", title: policies.showTrash ? (ko ? "휴지통으로 이동" : "Move to trash") : (ko ? "항목 삭제" : "Delete items"), message: `${message}${skipped.size ? (ko ? ` 채팅에서 사용 중인 ${skipped.size}개 파일은 건너뜁니다.` : ` ${skipped.size} file(s) used in chats are skipped.`) : ""}`, detail: deletionDetail(ko, policies.showTrash, folders), confirmLabel: ko ? "삭제" : "Delete" })) return;
    await act(async () => {
      const done = await driveRequest<{ files: number; folders: number }>(ko, "/api/drive/delete", { method: "POST", body: ids(going) }); setSelected({});
      return (ko ? `파일 ${done.files}개${done.folders ? `, 폴더 ${done.folders}개` : ""}를 삭제했습니다.` : `Deleted ${done.files} file(s)${done.folders ? ` and ${done.folders} folder(s)` : ""}.`) + skippedText(ko, skipped.size);
    });
  }
  const rename = (item: Item, name: string) => act(async () => { await driveRequest(ko, item.kind === "folder" ? `/api/drive/folders/${item.id}` : `/api/uploads/${item.id}`, { method: "PATCH", body: { name } }); return ko ? "이름을 바꿨습니다." : "Renamed."; });
  const create = (name: string) => act(async () => { await driveRequest(ko, "/api/drive/folders", { method: "POST", body: { name, parentId: folderId } }); return ko ? "폴더를 만들었습니다." : "Folder created."; });
  async function upload(files: File[], target: string | null) {
    if (!files.length || progress) return;
    setNotice("");
    const { failed, notice } = await uploadFiles(ko, files, target, setProgress);
    setProgress(undefined); if (fileInput.current) fileInput.current.value = ""; refresh();
    problem.current = failed > 0; setNotice(notice);
  }

  // ---- drag and drop: items within the drive, and files from the desktop
  function dragStart(item: Item, event: DragEvent) {
    const list = standsFor(item);
    dragged.current = list; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(DRAG_TYPE, String(list.length));
    if (ghost.current) { ghost.current.textContent = list.length === 1 ? item.name : (ko ? `${list.length}개 항목` : `${list.length} items`); event.dataTransfer.setDragImage(ghost.current, 14, 14); }
  }
  const inner = (event: DragEvent) => event.dataTransfer.types.includes(DRAG_TYPE), outer = (event: DragEvent) => event.dataTransfer.types.includes("Files") && !inner(event);
  const accepts = (key: string, target: string | null) => key !== "list" && !dragged.current.some(item => item.kind === "folder" && item.id === target);
  /** Handlers of a folder, a breadcrumb or the whole list as a place to drop on. The list takes only files from outside: what is dragged is already in it. */
  const dropOn = (key: string, target: string | null) => ({
    onDragOver: (event: DragEvent) => { if (!(outer(event) || inner(event) && accepts(key, target))) return; event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = inner(event) ? "move" : "copy"; if (dropKey !== key) setDropKey(key); if (outer(event) !== fileDrag) setFileDrag(outer(event)); },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) { setDropKey(current => current === key ? undefined : current); setFileDrag(false); } },
    onDrop: (event: DragEvent) => {
      if (!(outer(event) || inner(event) && accepts(key, target))) return;
      event.preventDefault(); event.stopPropagation(); setDropKey(undefined); setFileDrag(false);
      if (inner(event)) { const list = dragged.current; dragged.current = []; if (list.length && !list.every(item => (item.kind === "folder" ? item.folder.parentId : item.file.folderId) === target)) void move(list, target); return; }
      const entries = [...event.dataTransfer.items].filter(entry => entry.kind === "file"), files = entries.filter(entry => !entry.webkitGetAsEntry?.()?.isDirectory).map(entry => entry.getAsFile()).filter((file): file is File => Boolean(file));
      if (files.length < entries.length) setNotice(ko ? "폴더는 끌어서 올릴 수 없습니다. 파일만 올립니다." : "Folders cannot be uploaded by dragging; only files are.");
      void upload(files, target);
    },
  });
  const dragEnd = () => { dragged.current = []; setDropKey(undefined); setFileDrag(false); };

  const crumb = (id: string | null, label: ReactNode, name: string, last: boolean) => <button key={id ?? ROOT} type="button" className={dropKey === `crumb:${id}` ? "drop" : ""} aria-current={last ? "page" : undefined} title={name} onClick={() => go(id)} {...dropOn(`crumb:${id}`, id)}>{label}</button>;
  const path = listing?.path ?? [], root = ko ? "드라이브" : "Drive", here = shown.folder;
  const date = (value: string) => new Date(value).toLocaleDateString(ko ? "ko-KR" : "en-US", { year: "numeric", month: "short", day: "numeric" });
  const menuAction = (icon: ReactNode, label: string, run: () => void, danger = false) => <button type="button" role="menuitem" tabIndex={-1} className={danger ? "danger" : ""} onClick={() => { closeMenu(true); run(); }}>{icon}{label}</button>;

  function entry(item: Item) {
    const key = keyOf(item), active = Boolean(selected[key]), location = item.kind === "folder" ? item.folder.location : item.file.location, tab = key === tabKey ? 0 : -1;
    const created = date(item.kind === "folder" ? item.folder.createdAt : item.file.createdAt);
    const count = item.kind === "folder" ? (ko ? `항목 ${item.folder.items}개` : `${item.folder.items} ${item.folder.items === 1 ? "item" : "items"}`) : "", size = item.kind === "file" ? sizeText(item.file.size) : "";
    const used = item.kind === "file" && item.file.referenceCount > 0 ? (ko ? "채팅에서 사용 중" : "Used in a chat") : "", where = location ? [root, ...location].join(" / ") : "";
    return <li key={key} data-key={key} className={`drive-item ${item.kind} ${active ? "selected" : ""} ${dropKey === key ? "drop" : ""}`} draggable onDragStart={event => dragStart(item, event)} onDragEnd={dragEnd} {...(item.kind === "folder" ? dropOn(key, item.id) : {})}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); const box = event.currentTarget.getBoundingClientRect(), opener = event.currentTarget.querySelector<HTMLElement>(".drive-open"); const keyboard = event.clientX === 0 && event.clientY === 0; openMenu(item, keyboard ? box.left + 24 : event.clientX, keyboard ? box.top + 24 : event.clientY, opener); }}>
      <button type="button" className={`circle-check ${active ? "selected" : ""}`} role="checkbox" aria-checked={active} tabIndex={tab} aria-label={`${ko ? "선택" : "Select"}: ${item.name}`} onClick={event => pick(item, event.shiftKey)}>{active && <Check size={14} />}</button>
      {/* Not a <button>: Firefox does not start a drag from one. */}
      <div role="button" tabIndex={tab} className="drive-open" aria-label={[item.name, count, size, used].filter(Boolean).join(", ")} onFocus={() => setCurrent(key)} onClick={event => open(item, event)}>
        <span className="drive-mark">{item.kind === "folder" ? <Folder size={20} /> : <FileMark file={item.file} size={view === "grid" ? 40 : 19} />}</span>
        <span className="drive-name">{view === "grid" && item.kind === "file" && (() => { const Icon = fileIcon(item.file); return <Icon size={16} />; })()}<span><strong title={item.name}>{item.name}</strong>{(where || view === "grid" || used) && <small>{view === "grid" ? [where, count || `${size} · ${created}`, used].filter(Boolean).join(" · ") : [where, used].filter(Boolean).join(" · ")}</small>}{view === "list" && <small className="drive-compact">{[where, count || size, created, used].filter(Boolean).join(" · ")}</small>}</span></span>
        {view === "list" && <><span className="drive-date">{created}</span><span className="drive-size">{count || size}</span></>}
      </div>
      <button type="button" className="drive-more" tabIndex={tab} aria-haspopup="menu" aria-expanded={menu?.item !== undefined && keyOf(menu.item) === key} aria-label={`${ko ? "더보기" : "More"}: ${item.name}`} onClick={event => { const box = event.currentTarget.getBoundingClientRect(); openMenu(item, box.right - 190, box.bottom + 4, event.currentTarget); }}><MoreVertical size={17} /></button>
    </li>;
  }
  const column = (by: "name" | "created" | "size", label: string, className: string) => {
    const active = sort.startsWith(by), down = sort.endsWith("_desc"), first = by === "name" ? "asc" : "desc";
    return <button type="button" className={`${className} ${active ? "active" : ""}`} aria-label={`${label}${active ? `, ${down ? (ko ? "내림차순" : "descending") : (ko ? "오름차순" : "ascending")}` : ""}`} title={ko ? `${label}(으)로 정렬` : `Sort by ${label.toLowerCase()}`} onClick={() => setSort((active ? `${by}_${down ? "asc" : "desc"}` : `${by}_${first}`) as Sort)}>{label}{active && (down ? <ArrowDown size={13} /> : <ArrowUp size={13} />)}</button>;
  };

  return <section className="drive-view" aria-label={root} onKeyDown={keyDown}>
    <div className="drive-path"><nav aria-label={ko ? "현재 위치" : "Location"}>{crumb(null, <span>{root}</span>, root, !path.length)}{path.map((folder, index) => <span key={folder.id}><ChevronRight size={17} />{crumb(folder.id, <span>{folder.name}</span>, folder.name, index === path.length - 1)}</span>)}</nav>
      {here && onUseInChat && path.length > 0 && <button type="button" className="drive-use" title={ko ? "이 폴더로 채팅" : "Chat with this folder"} onClick={() => onUseInChat({ id: here, name: path.at(-1)!.name })}><MessageSquare size={15} /><span>{ko ? "이 폴더로 채팅" : "Chat with this folder"}</span></button>}</div>
    <div className="drive-bar">
      <label className="drive-search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder={folderId ? (ko ? "이 폴더에서 검색" : "Search this folder") : (ko ? "드라이브에서 검색" : "Search the drive")} aria-label={ko ? "검색" : "Search"} />{query && <button type="button" aria-label={ko ? "검색 지우기" : "Clear the search"} onClick={() => setQuery("")}><X size={14} /></button>}</label>
      <div className={`drive-sort ${view}`}><SelectMenu compact label={ko ? "정렬" : "Sort"} value={sort} onChange={value => setSort(value as Sort)} options={[{ value: "name_asc", label: ko ? "이름 오름차순" : "Name A–Z" }, { value: "name_desc", label: ko ? "이름 내림차순" : "Name Z–A" }, { value: "created_desc", label: ko ? "최신순" : "Newest" }, { value: "created_asc", label: ko ? "오래된순" : "Oldest" }, { value: "size_desc", label: ko ? "큰 파일순" : "Largest" }, { value: "size_asc", label: ko ? "작은 파일순" : "Smallest" }]} /></div>
      <div className="drive-views" role="group" aria-label={ko ? "보기 방식" : "View"}>{([["list", List, ko ? "목록으로 보기" : "List view"], ["grid", LayoutGrid, ko ? "격자로 보기" : "Grid view"]] as const).map(([id, Icon, label]) => <button key={id} type="button" aria-pressed={view === id} aria-label={label} title={label} onClick={() => changeView(id)}><Icon size={16} /></button>)}</div>
      <input ref={fileInput} type="file" multiple hidden onChange={event => void upload([...event.target.files ?? []], folderId)} />
      <button type="button" className="storage-action-button drive-action" disabled={busy} aria-label={ko ? "새 폴더" : "New folder"} onClick={() => setNaming(true)}><FolderPlus size={16} /><span>{ko ? "새 폴더" : "New folder"}</span></button>
      <button type="button" className="storage-action-button primary drive-action" disabled={Boolean(progress)} aria-label={ko ? "업로드" : "Upload"} onClick={() => fileInput.current?.click()}><Upload size={16} /><span>{ko ? "업로드" : "Upload"}</span></button>
    </div>
    <div ref={listRef} className={`drive-list ${dropKey === "list" && fileDrag ? "drop" : ""} ${loading && listing ? "loading" : ""}`} {...dropOn("list", folderId)} onContextMenu={event => { if ((event.target as Element).closest("button, input, a")) return; event.preventDefault(); openMenu(undefined, event.clientX, event.clientY, null); }} onClick={event => { if (chosen.length && !(event.target as Element).closest(".drive-item, button")) setSelected({}); }}>
      {unread ? <div className="drive-empty"><Folder size={38} /><p>{ko ? "폴더를 불러오지 못했습니다." : "The folder could not be loaded."}</p><button type="button" className="secondary-button" disabled={loading} onClick={() => { problem.current = false; setNotice(""); refresh(); }}>{ko ? "다시 시도" : "Try again"}</button></div>
      : !listing ? <div className="storage-loading"><LoaderCircle className="spin" size={22} /></div> : <div key={`${view}:${shown.folder ?? ROOT}:${shown.search}`} className={`drive-items ${view}`}>
        {view === "list" ? items.length > 0 && <><div className="drive-columns">{column("name", ko ? "이름" : "Name", "drive-name")}{column("created", ko ? "추가한 날짜" : "Date added", "drive-date")}{column("size", ko ? "크기" : "Size", "drive-size")}</div><ul>{items.map(entry)}</ul></>
          : <>{folders.length > 0 && <><h3>{ko ? "폴더" : "Folders"}</h3><ul className="drive-tiles">{folders.map(entry)}</ul></>}{files.length > 0 && <><h3>{ko ? "파일" : "Files"}</h3><ul className="drive-cards">{files.map(entry)}</ul></>}</>}
      </div>}
      {listing && !items.length && <div className="drive-empty"><Folder size={38} /><p>{shown.search ? (ko ? "검색 결과가 없습니다." : "Nothing matches.") : (ko ? "비어 있습니다. 파일을 여기로 끌어다 놓거나 업로드하세요." : "Empty. Drop files here or upload them.")}</p></div>}
      {listing && listing.files.length < listing.total && <button type="button" className="secondary-button drive-rest" disabled={busy} onClick={() => void more()}>{ko ? `더 보기 (${listing.files.length} / ${listing.total})` : `Show more (${listing.files.length} / ${listing.total})`}</button>}
      {fileDrag && dropKey && <div className="drive-drop-hint"><Upload size={16} />{ko ? "놓으면 올립니다" : "Drop to upload"}</div>}
    </div>
    {/* Nothing above or in the list may move when a message or the selection appears: the next drag starts there. */}
    {notice && <p className="drive-notice" role="status"><span>{notice}</span><button type="button" aria-label={ko ? "닫기" : "Close"} onClick={() => { problem.current = false; setNotice(""); }}><X size={14} /></button></p>}
    {progress && <div className="storage-upload-progress" role="status"><div><span>{progress.index} / {progress.count} · {progress.name}</span><strong>{progress.percent.toFixed(0)}%</strong></div><i><span style={{ width: `${progress.percent}%` }} /></i></div>}
    <div className="drive-bottom">
      <div className={`drive-selection ${chosen.length ? "open" : ""}`} inert={!chosen.length} role="toolbar" aria-label={ko ? "선택한 항목" : "Selected items"}><div><strong>{ko ? `${chosen.length}개 선택` : `${chosen.length} selected`}</strong><button type="button" onClick={() => chosen.length === items.length ? setSelected({}) : selectAll()}>{chosen.length === items.length ? (ko ? "전체 해제" : "Clear") : (ko ? "전체 선택" : "Select all")}</button><button type="button" disabled={busy} onClick={() => setMoving(chosen)}><FolderInput size={15} />{ko ? "이동" : "Move"}</button><button type="button" className="danger" disabled={busy} onClick={() => void remove(chosen)}><Trash2 size={15} />{ko ? "삭제" : "Delete"}</button><button type="button" aria-label={ko ? "선택 취소" : "Cancel selection"} onClick={() => setSelected({})}><X size={15} /></button></div></div>
      {listing && <footer className={`drive-foot ${chosen.length ? "covered" : ""}`} inert={chosen.length > 0}><HardDrive size={15} /><span>{sizeText(listing.usedBytes)} / {sizeText(listing.quotaBytes)}</span><StorageUsageMeter used={listing.usedBytes} total={listing.quotaBytes} label={ko ? "개인 저장소" : "Personal storage"} ko={ko} />{policies.showTrash && <button type="button" onClick={() => setTrashOpen(true)}><Trash2 size={14} />{ko ? "휴지통" : "Trash"}</button>}</footer>}
    </div>
    {createPortal(<div ref={ghost} className="drive-ghost" aria-hidden="true" />, document.body)}
    {menu && <DriveMenu key={`${menu.item ? keyOf(menu.item) : ROOT}:${menu.x}:${menu.y}`} state={menu} label={menu.item?.name ?? root} onClose={closeMenu}>
      {!menu.item ? <>{menuAction(<FolderPlus size={15} />, ko ? "새 폴더" : "New folder", () => setNaming(true))}{menuAction(<Upload size={15} />, ko ? "파일 업로드" : "Upload files", () => fileInput.current?.click())}</>
        : <>
          {menu.list.length === 1 && menu.item.kind === "folder" && onUseInChat && menuAction(<MessageSquare size={15} />, ko ? "이 폴더로 채팅" : "Chat with this folder", () => onUseInChat({ id: menu.item!.id, name: menu.item!.name }))}
          {!selected[keyOf(menu.item)] && menuAction(<Check size={15} />, ko ? "선택" : "Select", () => pick(menu.item!, false))}
          {menu.list.length === 1 && menuAction(<Pencil size={15} />, ko ? "이름 바꾸기" : "Rename", () => setRenaming(menu.item))}
          {menuAction(<FolderInput size={15} />, menu.list.length === 1 ? (ko ? "이동" : "Move") : (ko ? `${menu.list.length}개 이동` : `Move ${menu.list.length}`), () => setMoving(menu.list))}
          {menu.list.length === 1 && menu.item.kind === "file" && policies.allowStorageDownload && <a role="menuitem" tabIndex={-1} href={`${menu.item.file.url}?download=1`} onClick={() => closeMenu(true)}><Download size={15} />{ko ? "다운로드" : "Download"}</a>}
          {menuAction(<Trash2 size={15} />, menu.list.length === 1 ? (ko ? "삭제" : "Delete") : (ko ? `${menu.list.length}개 삭제` : `Delete ${menu.list.length}`), () => void remove(menu.list), true)}
        </>}
    </DriveMenu>}
    {messageDialog}
    {naming && <TextDialog layerClassName="drive-top-layer" ko={ko} title={ko ? "새 폴더" : "New folder"} value="" maxLength={120} placeholder={ko ? "폴더 이름" : "Folder name"} saveLabel={ko ? "만들기" : "Create"} onSave={name => void create(name)} onClose={() => setNaming(false)} />}
    {renaming && <TextDialog layerClassName="drive-top-layer" ko={ko} title={ko ? "이름 바꾸기" : "Rename"} value={renaming.name} maxLength={renaming.kind === "folder" ? 120 : 240} onSave={name => void rename(renaming, name)} onClose={() => setRenaming(undefined)} />}
    {moving && <MoveDialog ko={ko} items={moving} from={search ? null : folderId} onMove={target => void move(moving, target)} onClose={() => setMoving(undefined)} />}
    {viewing && <StorageFileDialog file={viewing} locale={ko ? "ko" : "en"} onUpdated={file => { setViewing({ ...viewing, ...file }); refresh(); }} onClose={() => setViewing(undefined)} />}
    {references && <FileReferencesDialog ko={ko} file={references} onOpenConversation={id => { setReferences(undefined); onOpenConversation?.(id); }} onConversationsChanged={() => onConversationsChanged?.()} onFileDeleted={() => { setReferences(undefined); refresh(); }} onClose={() => { setReferences(undefined); refresh(); }} />}
    {trashOpen && <TrashDialog ko={ko} onClose={() => setTrashOpen(false)} onRestored={kind => { refresh(); if (kind === "chats") onConversationsChanged?.(); }} />}
  </section>;
}
