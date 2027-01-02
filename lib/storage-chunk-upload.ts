import { createReadStream, createWriteStream } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { createHash, randomUUID } from "node:crypto";
import type { StoredAttachment } from "./types.ts";
import { dataDir, db } from "./database.ts";
import { assertRoom, storageQuotaBytes, trashQuotaBytes } from "./storage-usage.ts";
import { readUpload, saveStagedUpload } from "./uploads.ts";
import { getFolder, requireFolder, type FolderTarget } from "./drive-tree.ts";

export const STORAGE_UPLOAD_CHUNK_BYTES=8*1024*1024;
const SESSION_TTL_MS=24*60*60*1000;
const stagingRoot=path.join(dataDir,"storage-upload-staging");

type UploadManifest={id:string;userId:string;name:string;size:number;chunkSize:number;totalChunks:number;createdAt:string;completedUploadId?:string;folderId?:string};
const expectedBytes=(manifest:UploadManifest,index:number)=>index===manifest.totalChunks-1?manifest.size-index*manifest.chunkSize:manifest.chunkSize;

function assertSessionId(id:string){if(!/^[0-9a-f-]{36}$/i.test(id))throw Object.assign(new Error("Upload session not found."),{code:"ENOENT"});}
const sessionDir=(id:string)=>{assertSessionId(id);return path.join(stagingRoot,id);};
const manifestPath=(id:string)=>path.join(sessionDir(id),"manifest.json");
const chunkPath=(id:string,index:number)=>path.join(sessionDir(id),`chunk-${index}.part`);

async function readManifest(id:string,userId:string,purpose?:"file"|"backup"){
  let manifest:UploadManifest;try{manifest=JSON.parse(await fs.readFile(manifestPath(id),"utf8")) as UploadManifest;}catch{throw Object.assign(new Error("Upload session not found."),{code:"ENOENT"});}
  const session=db.prepare("SELECT size,purpose,completed_upload_id AS completedUploadId FROM storage_upload_sessions WHERE id=? AND user_id=?").get(id,userId) as {size:number;purpose:string;completedUploadId:string|null}|undefined;
  if(manifest.id!==id||purpose&&session?.purpose!==purpose||manifest.userId!==userId||!session||session.size!==manifest.size)throw Object.assign(new Error("Upload session not found."),{code:"ENOENT"});return{...manifest,...(session.completedUploadId?{completedUploadId:session.completedUploadId}:{})};
}

async function writeManifest(manifest:UploadManifest){const target=manifestPath(manifest.id),temporary=`${target}.${randomUUID()}.tmp`;await fs.writeFile(temporary,JSON.stringify(manifest),{encoding:"utf8",mode:0o600,flag:"wx"});await fs.rename(temporary,target);}

export async function cleanupStorageUploadSessions(now=Date.now()){
  await fs.mkdir(stagingRoot,{recursive:true});let entries:string[]=[];try{entries=await fs.readdir(stagingRoot);}catch{return;}
  await Promise.all(entries.filter(id=>/^[0-9a-f-]{36}$/i.test(id)).map(async id=>{try{const manifest=JSON.parse(await fs.readFile(manifestPath(id),"utf8")) as UploadManifest;if(now-new Date(manifest.createdAt).getTime()>SESSION_TTL_MS)await fs.rm(sessionDir(id),{recursive:true,force:true});}catch{const stat=await fs.stat(sessionDir(id)).catch(()=>undefined);if(stat&&now-stat.mtimeMs>SESSION_TTL_MS)await fs.rm(sessionDir(id),{recursive:true,force:true});}}));
  db.prepare("DELETE FROM storage_upload_sessions WHERE created_at<?").run(new Date(now-SESSION_TTL_MS).toISOString());
}

/** The largest backup image an account may bring back: room for everything it may hold, twice over. */
const MAX_IMAGE_BYTES=20*1024**3;
export function backupImageLimit(user:{id:string;role:string}){
  return user.role==="user"?Math.min(MAX_IMAGE_BYTES,2*(storageQuotaBytes(user.id)+trashQuotaBytes(user.id))+64*1024**2):MAX_IMAGE_BYTES;
}

type UploadInput={name?:unknown;size?:unknown;folderId?:unknown;purpose?:unknown};
/**
 * Opens an upload in parts. `purpose: "backup"` is an image to restore (POST /api/backup names the session): it is not
 * a file of the account and does not count toward its quota, and an account has one at a time.
 */
export async function beginStorageUpload(input:UploadInput,userId:string){
  const purpose=input.purpose==="backup"?"backup":"file";
  const folderId=input.folderId&&purpose==="file"?requireFolder(userId,String(input.folderId)).id:undefined;
  await cleanupStorageUploadSessions();
  const name=String(input.name||"").normalize("NFC").replace(/[\u0000-\u001f\u007f]/g,"").replace(/[\\/]+/g,"-").trim().slice(0,240);const size=Number(input.size);
  if(!name||name==="."||name==="..")throw new Error("A valid file name is required.");
  if(!Number.isSafeInteger(size)||size<0)throw new Error("The file size is not supported.");
  const id=randomUUID(),totalChunks=Math.ceil(size/STORAGE_UPLOAD_CHUNK_BYTES),createdAt=new Date().toISOString();
  if(purpose==="backup"){
    const role=(db.prepare("SELECT role FROM users WHERE id=?").get(userId) as {role:string}|undefined)?.role??"user",disk=await fs.statfs(stagingRoot);
    if(size>backupImageLimit({id:userId,role})||size>disk.bavail*disk.bsize*.8)throw Object.assign(new Error("백업 이미지가 허용 크기를 초과했습니다."),{status:413});
    for(const{id:earlier}of db.prepare("SELECT id FROM storage_upload_sessions WHERE user_id=? AND purpose='backup'").all(userId) as Array<{id:string}>)await removeSession(earlier,userId);
  }
  db.transaction(()=>{
    if(purpose==="file")assertRoom(userId,size);
    db.prepare("INSERT INTO storage_upload_sessions(id,user_id,size,created_at,purpose) VALUES(?,?,?,?,?)").run(id,userId,size,createdAt,purpose);
  })();
  const manifest:UploadManifest={id,userId,name,size,chunkSize:STORAGE_UPLOAD_CHUNK_BYTES,totalChunks,createdAt,...(folderId?{folderId}:{})};
  try{await fs.mkdir(sessionDir(id),{recursive:false,mode:0o700});await writeManifest(manifest);return{id,chunkSize:manifest.chunkSize,totalChunks};}
  catch(error){await removeSession(id,userId);throw error;}
}

export async function writeStorageUploadChunk(id:string,index:number,userId:string,data:Buffer){
  const manifest=await readManifest(id,userId);if(manifest.completedUploadId)throw new Error("Upload is already complete.");if(!Number.isSafeInteger(index)||index<0||index>=manifest.totalChunks)throw new Error("Invalid upload chunk index.");
  if(data.length!==expectedBytes(manifest,index))throw new Error(`Upload chunk ${index+1} has an invalid size.`);
  const target=chunkPath(id,index);const existing=await fs.stat(target).catch(()=>undefined);if(existing?.isFile()&&existing.size===data.length)return{received:true,index};
  const temporary=`${target}.${randomUUID()}.tmp`;try{await fs.writeFile(temporary,data,{mode:0o600,flag:"wx"});await fs.rename(temporary,target);}finally{await fs.unlink(temporary).catch(()=>undefined);}return{received:true,index};
}

declare global{var neuralStorageUploadLocks:Map<string,Promise<StoredAttachment>>|undefined;}
const completionLocks=globalThis.neuralStorageUploadLocks??new Map<string,Promise<StoredAttachment>>();globalThis.neuralStorageUploadLocks=completionLocks;

/** Joins the parts into one file; they stay until the session ends. */
async function assemble(manifest:UploadManifest,target:string){
  const{id,totalChunks}=manifest;
  for(let index=0;index<totalChunks;index++){const stat=await fs.stat(chunkPath(id,index)).catch(()=>undefined);if(!stat?.isFile()||stat.size!==expectedBytes(manifest,index))throw Object.assign(new Error(`Upload chunk ${index+1} is missing.`),{status:400});}
  await fs.unlink(target).catch(()=>undefined);await fs.writeFile(target,new Uint8Array(),{mode:0o600,flag:"wx"});
  for(let index=0;index<totalChunks;index++)await pipeline(createReadStream(chunkPath(id,index)),createWriteStream(target,{flags:"a",mode:0o600}));
  if((await fs.stat(target)).size!==manifest.size)throw new Error("The assembled upload size does not match the source file.");
}

/** Puts an uploaded backup image together at `target`. The session stays, so a mistyped password costs no second upload. */
export async function assembleBackupUpload(id:string,userId:string,target:string){await assemble(await readManifest(id,userId,"backup"),target);}

export async function completeStorageUpload(id:string,userId:string){
  const existing=completionLocks.get(id);if(existing)return existing;
  const work=(async()=>{const manifest=await readManifest(id,userId,"file");if(manifest.completedUploadId)return(await readUpload(manifest.completedUploadId,userId)).metadata;
    const assembled=path.join(sessionDir(id),"assembled.tmp");
    try{await assemble(manifest,assembled);// The folder may have been deleted meanwhile; the finished upload then lands in the root instead of being lost.
      const attachment=await saveStagedUpload(assembled,manifest.name,userId,id,manifest.folderId&&getFolder(userId,manifest.folderId)?{folderId:manifest.folderId}:undefined);await Promise.all(Array.from({length:manifest.totalChunks},(_,index)=>fs.unlink(chunkPath(id,index)).catch(()=>undefined)));return attachment;}finally{await fs.unlink(assembled).catch(()=>undefined);}
  })();completionLocks.set(id,work);try{return await work;}finally{completionLocks.delete(id);}
}

async function removeSession(id:string,userId:string){db.prepare("DELETE FROM storage_upload_sessions WHERE id=? AND user_id=?").run(id,userId);await fs.rm(sessionDir(id),{recursive:true,force:true}).catch(()=>undefined);}
export async function cancelStorageUpload(id:string,userId:string){await readManifest(id,userId);await removeSession(id,userId);}

export type StreamImport = {
  userId: string;
  name: string;
  folder?: FolderTarget;
  /** Exact size announced by the sender; the transfer must deliver exactly this many bytes. */
  size: number;
  /** Optional hex SHA-256 of the whole file, checked before the file is stored. */
  sha256?: string;
  body: ReadableStream<Uint8Array>;
  /** Longest wait for the next piece of data. There is no limit on the total time while data keeps arriving. */
  idleTimeoutMs: number;
  signal?: AbortSignal;
  onProgress?: (received: number, total: number) => void;
};

function nextChunk<T>(read: Promise<T>, idleTimeoutMs: number, signal: AbortSignal | undefined, onStall: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => { onStall(); reject(new Error(`The transfer stalled: no data for ${Math.round(idleTimeoutMs / 1000)} seconds.`)); }, idleTimeoutMs);
    const abort = () => { clearTimeout(timer); onStall(); reject(signal?.reason instanceof Error ? signal.reason : new DOMException("Stopped", "AbortError")); };
    if (signal?.aborted) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    read.then(value => { clearTimeout(timer); signal?.removeEventListener("abort", abort); resolve(value); },
      error => { clearTimeout(timer); signal?.removeEventListener("abort", abort); reject(error); });
  });
}

/**
 * Streams a file from another server into the owner's private storage. The size is reserved against the quota first,
 * the data goes to one staging file on the storage volume, and the file is stored (renamed in) only after the size and
 * checksum match. Any failure on the way cancels the reservation and removes the staged data, so a broken transfer
 * never leaves a file in storage.
 */
export async function importStreamToStorage(input: StreamImport): Promise<StoredAttachment> {
  if (!Number.isSafeInteger(input.size) || input.size <= 0) throw new Error("The file size was not announced.");
  const session = await beginStorageUpload({ name: input.name, size: input.size }, input.userId);
  const staged = path.join(sessionDir(session.id), "assembled.tmp");
  try {
    const reader = input.body.getReader();
    const file = await fs.open(staged, "wx", 0o600);
    const hash = createHash("sha256");
    let received = 0;
    try {
      while (true) {
        const { done, value } = await nextChunk(reader.read(), input.idleTimeoutMs, input.signal, () => { void reader.cancel().catch(() => undefined); });
        if (done) break;
        received += value.byteLength;
        if (received > input.size) throw new Error("The server sent more data than it announced.");
        hash.update(value);
        await file.write(value);
        input.onProgress?.(received, input.size);
      }
    } finally { await file.close(); }
    if (received !== input.size) throw new Error(`The transfer ended early (${received} of ${input.size} bytes).`);
    if (input.sha256 && hash.digest("hex") !== input.sha256.trim().toLowerCase()) throw new Error("The file checksum does not match.");
    const stored = await saveStagedUpload(staged, input.name, input.userId, session.id, input.folder);
    await fs.rm(sessionDir(session.id), { recursive: true, force: true }).catch(() => undefined);
    return stored;
  } catch (error) {
    await cancelStorageUpload(session.id, input.userId).catch(() => undefined);
    throw error;
  }
}
