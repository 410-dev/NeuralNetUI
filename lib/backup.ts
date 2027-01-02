import { createWriteStream, readFileSync } from "node:fs";
import { mkdtemp, open, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { AuthError, type AuthUser, verifyPassword, logAdminAudit } from "./auth";
import { activeAuditUnlock } from "./audit-unlock";
import { encryptBackup, decryptBackup, validateCredentials, type BackupCredentials } from "./backup-crypto";
import { MAX_DATA_BYTES, packArchive, readImageData, unpackArchive, type CheckedImage } from "./backup-image";
import { addRows, restorePersonalImage, writeImageData, writePersonalImage, type RestoreMode } from "./backup-personal";
import { ACCOUNT_TABLES, backupColumns, PERSONAL_TABLES, type Row } from "./backup-tables";
import { db } from "./database";
import { limited } from "./login-limit";
import { modelsForAccount, readConfig, writeRestoredConfig, writeRestoredModels } from "./config";
import { removeOwnedConfigEntries } from "./custom-models";
import { releaseAccountFiles } from "./account-disposal";
import { presetVisibleTo } from "./reasoning-capabilities";
import { applyModelSettingsImage, modelSettingsImage, type ModelSettingsReport } from "./model-settings-backup";
import { discardChatJobs } from "./chat-disposal";
import { assembleBackupUpload, backupImageLimit, cancelStorageUpload } from "./storage-chunk-upload";
import { deleteUploadFiles } from "./uploads";

export const BACKUP_IMAGE_VERSION=1;
export type BackupScope="personal"|"global"|"accounts"|"user";
type ImageData={modelSettings?:unknown};
type Manifest={format:"neuralnetui-backup";imageVersion:number;appVersion:string;scope:BackupScope;createdAt:string;owner?:{id:string;username:string};skippedUploads?:string[];dataFile:"data.json"};
const manifestSchema=z.object({format:z.literal("neuralnetui-backup"),imageVersion:z.number().int().nonnegative(),appVersion:z.string(),scope:z.enum(["personal","global","accounts","user"]),createdAt:z.string(),owner:z.object({id:z.string(),username:z.string()}).optional(),skippedUploads:z.array(z.string()).optional(),dataFile:z.literal("data.json")});
function all(sql:string,...args:unknown[]){return db.prepare(sql).all(...args) as Row[];}
function placeholders(values:unknown[]){return values.map(()=>"?").join(",");}
function isAdminRole(role:unknown){return role==="admin"||role==="superadmin";}
function readPreferences(value:unknown){try{const parsed=JSON.parse(String(value||"{}"));return parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed as Record<string,unknown>:{};}catch{return{};}}
// The model settings download, stored beside the owner's data so a personal restore brings back their aliases and templates.
async function personalModelSettings(userId:string){const row=db.prepare("SELECT role,preferences FROM users WHERE id=?").get(userId) as {role:string;preferences:string};const preferences=readPreferences(row.preferences),config=await readConfig();const pick=(key:"defaultModelId"|"defaultReasoningPresetId")=>typeof preferences[key]==="string"?preferences[key] as string:config.preferences[key];return modelSettingsImage(await modelsForAccount(userId),{id:userId,admin:isAdminRole(row.role)},{modelId:pick("defaultModelId"),reasoningPresetId:pick("defaultReasoningPresetId")});}
// Model settings restore on a best-effort basis after the data itself: a model this workspace does not
// serve is skipped instead of failing the restore, and saved defaults that no longer resolve fall back
// to the workspace defaults.
type ModelSettingsOutcome=({status:"restored"}&ModelSettingsReport)|{status:"absent"|"invalid"|"failed"};
async function restorePersonalModelSettings(data:ImageData,userId:string,mode:RestoreMode):Promise<ModelSettingsOutcome>{const role=(db.prepare("SELECT role FROM users WHERE id=?").get(userId) as {role:string}).role;let outcome:ModelSettingsOutcome={status:"absent"};let idMap=new Map<string,string>();let config=await readConfig();if(data.modelSettings!==undefined){try{const result=applyModelSettingsImage(config.models,data.modelSettings,{id:userId,admin:isAdminRole(role)},mode);if(!result)outcome={status:"invalid"};else{config=await writeRestoredModels(result.models,{id:userId,admin:isAdminRole(role)});idMap=result.idMap;outcome={status:"restored",...result.report};}}catch(error){console.error("Unable to restore backup model settings",error);outcome={status:"failed"};}}
  const usable=config.models.filter(model=>!model.isAlias||!model.ownerId||model.ownerId===userId||model.isPublic===true);const preferences=readPreferences((db.prepare("SELECT preferences FROM users WHERE id=?").get(userId) as {preferences:string}).preferences);const next={...preferences};
  if(typeof next.defaultModelId==="string"){next.defaultModelId=idMap.get(next.defaultModelId)||next.defaultModelId;if(!usable.some(model=>model.id===next.defaultModelId))delete next.defaultModelId;}
  if(typeof next.defaultReasoningPresetId==="string"&&!usable.some(model=>model.reasoningPresets.some(preset=>preset.id===next.defaultReasoningPresetId&&presetVisibleTo(preset,userId))))delete next.defaultReasoningPresetId;
  if(JSON.stringify(next)!==JSON.stringify(preferences))db.prepare("UPDATE users SET preferences=?,updated_at=? WHERE id=?").run(JSON.stringify(next),new Date().toISOString(),userId);
  return outcome;}
// Aliases that must take a private identifier on this workspace keep their conversations pointing at them.
async function renamedAliases(data:ImageData,userId:string,mode:RestoreMode){if(data.modelSettings===undefined)return new Map<string,string>();const role=(db.prepare("SELECT role FROM users WHERE id=?").get(userId) as {role:string}).role;return applyModelSettingsImage((await readConfig()).models,data.modelSettings,{id:userId,admin:isAdminRole(role)},mode)?.idMap??new Map<string,string>();}

/**
 * Whose data an operation is about. Accounts and settings images hold password hashes and keys, so they are the
 * superadmin's. A single account's image is made with that account's password; putting one back needs no password of
 * the account it goes into, so there the actor must be entitled to its records.
 */
async function selectedUser(actor:AuthUser,scope:BackupScope,targetUserId:string|undefined,restoring:boolean){
  if(scope==="personal")return actor.id;
  if(scope!=="user"){if(actor.role!=="superadmin")throw new AuthError("Superadmin access required.",403);return undefined;}
  if(!isAdminRole(actor.role))throw new AuthError("Administrator access required.",403);
  const target=targetUserId?db.prepare("SELECT role FROM users WHERE id=?").get(targetUserId) as {role:string}|undefined:undefined;
  if(!targetUserId||!target)throw new AuthError("사용자를 찾을 수 없습니다.",404);
  if(!restoring||targetUserId===actor.id||actor.role==="superadmin")return targetUserId;
  if(target.role==="superadmin")throw new AuthError("최고 관리자 계정에는 복원할 수 없습니다.",403);
  if(!actor.canAudit)throw new AuthError("다른 사용자의 계정에 복원하려면 감사 권한이 필요합니다.",403);
  if((await readConfig()).organizationMode!==true&&!activeAuditUnlock(actor.id,targetUserId))throw new AuthError("먼저 이 사용자의 기록을 사유와 함께 잠금 해제해 주세요.",423);
  return targetUserId;
}

type BackupRequest={scope:BackupScope;targetUserId?:string;credentials?:BackupCredentials;request:Request};
export async function createBackupImage(actor:AuthUser,appVersion:string,{scope,targetUserId,credentials,request}:BackupRequest){
  const userId=await selectedUser(actor,scope,targetUserId,false),secret=validateCredentials(credentials),signal=request.signal;
  const owner=db.prepare("SELECT username,password_hash FROM users WHERE id=?").get(userId||actor.id) as {username:string;password_hash:string};
  // Counted with the wrong passwords of the sign-in, or this would be the place to guess one.
  await limited(owner.username,request,async()=>{if(secret.username!==owner.username.toLowerCase()||!await verifyPassword(secret.password,owner.password_hash))throw new AuthError("백업 소유자의 아이디 또는 비밀번호가 일치하지 않습니다.",403);},403);
  const temp=await mkdtemp(path.join(os.tmpdir(),"neural-backup-"));
  try{
    const content=path.join(temp,"content"),createdAt=new Date().toISOString(),name=`NeuralNetUI-${scope}-${createdAt.replace(/[:.]/g,"-")}`,data=path.join(content,"data.json");
    await mkdir(content,{recursive:true});
    let skippedUploads:string[]=[];
    if(userId)skippedUploads=await writePersonalImage(userId,content,await personalModelSettings(userId),signal);
    else if(scope==="global")await writeFile(data,JSON.stringify({config:await readConfig()}),{encoding:"utf8",mode:0o600});
    else{
      const only:Record<string,string>={mcp_connections:"WHERE url NOT LIKE 'nnui-link:%'",mcp_tool_policies:"WHERE connection_id IN (SELECT id FROM mcp_connections WHERE url NOT LIKE 'nnui-link:%')"};
      await writeImageData(data,{},ACCOUNT_TABLES.map(table=>[table,all(`SELECT ${backupColumns(table)} FROM ${table} ${only[table]??""}`)]),signal);
    }
    const manifest:Manifest={format:"neuralnetui-backup",imageVersion:BACKUP_IMAGE_VERSION,appVersion,scope,createdAt,...(userId?{owner:{id:userId,username:owner.username}}:{}),...(skippedUploads.length?{skippedUploads}:{}),dataFile:"data.json"};
    await writeFile(path.join(content,"manifest.json"),JSON.stringify(manifest,null,2),"utf8");
    const archive=path.join(temp,`${name}.7z`),encrypted=path.join(temp,`${name}.nnbak`);
    await packArchive(content,archive,signal);await rm(content,{recursive:true,force:true});
    if(scope!=="personal")logAdminAudit(actor.id,userId||actor.id,`backup.${scope}`);
    await encryptBackup(archive,encrypted,secret);await rm(archive);
    return{path:encrypted,name:path.basename(encrypted),cleanup:()=>rm(temp,{recursive:true,force:true})};
  }catch(error){await rm(temp,{recursive:true,force:true}).catch(()=>undefined);throw error;}
}

async function restoreAccounts(image:CheckedImage,actor:AuthUser,mode:RestoreMode){const tables={users:image.all("users"),plans:image.all("plans"),limits:image.all("plan_token_limits"),credits:image.all("reset_credits"),mcp:image.all("mcp_connections").filter(row=>!String(row.url).startsWith("nnui-link:")),mcpPolicies:image.all("mcp_tool_policies"),identities:image.all("sso_identities")};const remap=new Map<string,string>();for(const row of tables.users){const local=db.prepare("SELECT id FROM users WHERE username=? COLLATE NOCASE").get(row.username) as {id:string}|undefined;if(local)remap.set(String(row.id),local.id);}for(const row of tables.users){row.id=remap.get(String(row.id))||row.id;if(row.id===actor.id)row.role=actor.role;}for(const row of tables.credits){if(row.target_type==="user")row.target_id=remap.get(String(row.target_id))||row.target_id;row.created_by=remap.get(String(row.created_by))||row.created_by;}for(const row of [...tables.mcp,...tables.identities])row.user_id=remap.get(String(row.user_id))||row.user_id;
  // Retain the destination operator so an image from another installation cannot lock them out.
  if(!tables.users.some(row=>row.id===actor.id)){const local=db.prepare("SELECT * FROM users WHERE id=?").get(actor.id) as Row,known=Object.keys(tables.users[0]??local);tables.users.push({...Object.fromEntries(known.map(column=>[column,local[column]??null])),plan_id:null});}
  const userIds=new Set(tables.users.map(row=>String(row.id))),planIds=new Set(tables.plans.map(row=>String(row.id)));
  for(const row of tables.users){const clash=db.prepare("SELECT id FROM users WHERE username=? COLLATE NOCASE AND id<>?").get(row.username,row.id) as {id:string}|undefined;if(clash&&(mode==="merge"||userIds.has(clash.id)))throw new AuthError(`이미지의 사용자 이름 ${String(row.username)}이(가) 현재 다른 계정에서 사용 중입니다.`,409);if(row.plan_id&&!planIds.has(String(row.plan_id))&&(mode==="replace"||!db.prepare("SELECT 1 FROM plans WHERE id=?").get(row.plan_id)))row.plan_id=null;}
  for(const row of tables.plans){const clash=db.prepare("SELECT id FROM plans WHERE name=? COLLATE NOCASE AND id<>?").get(row.name,row.id) as {id:string}|undefined;if(clash&&(mode==="merge"||planIds.has(clash.id)))throw new AuthError(`이미지의 플랜 이름 ${String(row.name)}이(가) 현재 다른 플랜에서 사용 중입니다.`,409);}
  if(tables.limits.some(row=>!planIds.has(String(row.plan_id))))throw new AuthError("이미지의 토큰 한도가 없는 플랜을 가리킵니다.",400);
  if(tables.mcp.some(row=>!userIds.has(String(row.user_id))))throw new AuthError("이미지의 MCP 연결이 없는 사용자를 가리킵니다.",400);
  if(tables.identities.some(row=>!userIds.has(String(row.user_id))))throw new AuthError("이미지의 SSO 연결이 없는 사용자를 가리킵니다.",400);
  const mcpIds=new Set(tables.mcp.map(row=>String(row.id)));if(tables.mcpPolicies.some(row=>!mcpIds.has(String(row.connection_id))))throw new AuthError("이미지의 MCP 도구 정책이 없는 연결을 가리킵니다.",400);
  for(const row of tables.credits)if(row.created_by&&!userIds.has(String(row.created_by))&&!db.prepare("SELECT 1 FROM users WHERE id=?").get(row.created_by))row.created_by=null;
  const removedUsers=mode==="replace"?(db.prepare("SELECT id FROM users").all() as Array<{id:string}>).map(row=>row.id).filter(id=>!userIds.has(id)):[];
  const removedUploads=removedUsers.length?(all(`SELECT id FROM uploads WHERE user_id IN (${placeholders(removedUsers)})`,...removedUsers)).map(row=>String(row.id)):[];
  const removedChats=new Map(removedUsers.map(id=>[id,all("SELECT id FROM conversations WHERE user_id=?",id).map(row=>String(row.id))]));
  db.transaction(()=>{if(mode==="replace"){if(removedUsers.length){for(const id of removedUsers){discardChatJobs(id);removeOwnedConfigEntries(id);}
      // Messages hold RESTRICT references to uploads, so conversations must go before their owners.
      db.prepare(`DELETE FROM conversations WHERE user_id IN (${placeholders(removedUsers)})`).run(...removedUsers);db.prepare(`DELETE FROM users WHERE id IN (${placeholders(removedUsers)})`).run(...removedUsers);}
      db.prepare("DELETE FROM plan_token_limits").run();db.prepare("DELETE FROM mcp_connections WHERE url NOT LIKE 'nnui-link:%'").run();const keep=[...planIds];db.prepare(keep.length?`DELETE FROM plans WHERE id NOT IN (${placeholders(keep)})`:"DELETE FROM plans").run(...keep);const credits=tables.credits.map(row=>row.id);db.prepare(credits.length?`DELETE FROM reset_credits WHERE id NOT IN (${placeholders(credits)})`:"DELETE FROM reset_credits").run(...credits);}
    else if(planIds.size)db.prepare(`DELETE FROM plan_token_limits WHERE plan_id IN (${placeholders([...planIds])})`).run(...planIds);
    if(mode==="merge")for(const row of tables.mcp)db.prepare("DELETE FROM mcp_connections WHERE url NOT LIKE 'nnui-link:%' AND (id=? OR (user_id=? AND name=?))").run(row.id,row.user_id,row.name);addRows("plans",tables.plans,{update:["id"]});addRows("plan_token_limits",tables.limits,{update:["id"]});addRows("users",tables.users,{update:["id"]});addRows("reset_credits",tables.credits,{update:["id"]});
    // A linked computer stays with its blocked tools; a connection of the image that would take its place does not come back.
    const free=tables.mcp.filter(row=>!db.prepare("SELECT 1 FROM mcp_connections WHERE id=? OR (user_id=? AND (name=? OR (?='vm' AND kind='vm')))").get(row.id,row.user_id,row.name,row.kind??"user")),back=new Set(free.map(row=>row.id));
    addRows("mcp_connections",free);addRows("mcp_tool_policies",tables.mcpPolicies.filter(row=>back.has(row.connection_id)));
    // Without its link an account made through SSO could not be entered any more.
    for(const row of tables.identities)db.prepare("DELETE FROM sso_identities WHERE user_id=? OR (issuer=? AND subject=?)").run(row.user_id,row.issuer,row.subject);addRows("sso_identities",tables.identities);})();
  await deleteUploadFiles(removedUploads);
  for(const[id,chats]of removedChats)void releaseAccountFiles(id,chats).catch(error=>console.error("Unable to remove a deleted account's files",error));
  return{removedUsers:removedUsers.length};
}
// Merge keeps connections and models that the image does not mention; the image wins for every identifier it carries.
function mergedConfig(current:Record<string,unknown>,incoming:Record<string,unknown>){const byId=(base:unknown,overlay:unknown)=>{const result=new Map<string,unknown>();for(const list of [base,overlay])if(Array.isArray(list))for(const item of list)if(item&&typeof item==="object"&&typeof (item as {id?:unknown}).id==="string")result.set((item as {id:string}).id,item);return[...result.values()];};const merged:Record<string,unknown>={...current,...incoming,connections:byId(current.connections,incoming.connections),models:byId(current.models,incoming.models)};const connections=merged.connections as Array<Record<string,unknown>>;for(const connection of connections)if(Array.isArray(connection.models)){const previous=(Array.isArray((current.connections as Array<Record<string,unknown>>|undefined))?(current.connections as Array<Record<string,unknown>>).find(item=>item.id===connection.id):undefined)?.models;connection.models=byId(previous,connection.models);}return merged;}

/** The image of a restore: the parts uploaded before (`uploadId`), or the request's own body. */
async function receiveImage(actor:AuthUser,request:Request,uploadId:string|undefined,target:string){
  if(uploadId)return assembleBackupUpload(uploadId,actor.id,target);
  const limit=backupImageLimit(actor),tooLarge=()=>Object.assign(new Error("백업 이미지가 없거나 허용 크기를 초과했습니다."),{status:413});
  if(!request.body||Number(request.headers.get("content-length")||0)>limit)throw tooLarge();
  let received=0;const count=new Transform({transform(chunk,_encoding,callback){received+=chunk.length;callback(received>limit?tooLarge():null,chunk);}});
  await pipeline(Readable.fromWeb(request.body as never),count,createWriteStream(target,{flags:"wx",mode:0o600}));
}

/** `exclusive` runs the heavy part, alone on the server; receiving the image does not hold anybody up. */
export async function restoreBackupImage(actor:AuthUser,{scope,targetUserId,credentials,request,mode,uploadId}:BackupRequest&{mode:RestoreMode;uploadId?:string},exclusive:<T>(work:()=>Promise<T>)=>Promise<T>){
  const userId=await selectedUser(actor,scope,targetUserId,true),secret=validateCredentials(credentials),signal=request.signal;
  const temp=await mkdtemp(path.join(os.tmpdir(),"neural-restore-"));
  try{
    const received=path.join(temp,"restore.nnbak");await receiveImage(actor,request,uploadId,received);
    const result=await exclusive(async()=>{
      const archive=path.join(temp,"payload.7z"),content=path.join(temp,"content");
      await decryptBackup(received,archive,secret);await rm(received);await mkdir(content,{mode:0o700});
      const handle=await open(/* turbopackIgnore: true */ archive,"r"),header=Buffer.alloc(6);try{await handle.read(header,0,6,0);}finally{await handle.close();}
      if(header.toString("hex")!=="377abcaf271c")throw new AuthError("올바른 7z 백업 이미지가 아닙니다.",400);
      await unpackArchive(archive,content,actor.role==="user"?backupImageLimit(actor)+MAX_DATA_BYTES:10*1024**4,signal);await rm(archive);
      return applyImage(actor,content,scope,mode,userId,signal);
    });
    if(uploadId)await cancelStorageUpload(uploadId,actor.id).catch(()=>undefined);
    return result;
  }finally{await rm(temp,{recursive:true,force:true}).catch(()=>undefined);}
}

function readManifest(content:string){
  let text="";const file=path.join(content,"manifest.json");
  try{text=readFileSync(file,"utf8");if(text.length<16*1024**2)return manifestSchema.parse(JSON.parse(text));}catch{/* refused below */}
  throw new AuthError("올바른 백업 이미지가 아닙니다.",400);
}
async function applyImage(actor:AuthUser,content:string,scope:BackupScope,mode:RestoreMode,userId:string|undefined,signal:AbortSignal){
  const manifest=readManifest(content),{imageVersion}=manifest,single=(value:BackupScope)=>value==="personal"||value==="user";
  if(imageVersion>BACKUP_IMAGE_VERSION)throw new AuthError(`이미지 버전 ${imageVersion}은(는) 현재 시스템 버전 ${BACKUP_IMAGE_VERSION}보다 새 버전이라 복원할 수 없습니다.`,400);
  if(manifest.scope!==scope&&!(single(manifest.scope)&&single(scope)))throw new AuthError(`요청한 ${scope} 범위와 이미지의 ${manifest.scope} 범위가 다릅니다.`,400);
  let modelSettings:ModelSettingsOutcome|undefined;
  if(userId){
    const skipConversations=all("SELECT conversation_id FROM agent_conversations WHERE user_id=?",userId).map(row=>String(row.conversation_id));
    const image=await readImageData(content,imageVersion,PERSONAL_TABLES,{personal:{owner:manifest.owner?.id===userId?undefined:userId,skipConversations},signal}),data:ImageData=image.meta;
    const renamed=await renamedAliases(data,userId,mode);
    discardChatJobs(userId);
    const{removedUploads,restoredUploads}=await restorePersonalImage(image,userId,mode,path.join(content,"files"),renamed,signal);
    await deleteUploadFiles(removedUploads);await deleteUploadFiles(restoredUploads,{derivedOnly:true});
    modelSettings=await restorePersonalModelSettings(data,userId,mode);
  }else if(scope==="global"){
    const{meta:{config}}=await readImageData(content,imageVersion,[],{maxMetaBytes:64*1024**2,signal});
    if(!config||typeof config!=="object")throw new AuthError("전역 설정 데이터가 없습니다.",400);
    await writeRestoredConfig(mode==="merge"?mergedConfig({...await readConfig()},config):config,actor);
  }else await restoreAccounts(await readImageData(content,imageVersion,ACCOUNT_TABLES,{signal}),actor,mode);
  if(scope!=="personal")logAdminAudit(actor.id,userId||actor.id,`restore.${scope}`,JSON.stringify({mode,imageVersion}));
  return{restored:true,imageVersion,systemImageVersion:BACKUP_IMAGE_VERSION,...(modelSettings?{modelSettings}:{})};
}
