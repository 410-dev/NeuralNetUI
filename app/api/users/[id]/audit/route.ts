import { createReadStream, existsSync, promises as fs } from "node:fs";
import { Readable } from "node:stream";
import { accountById, authErrorResponse, logAdminAudit, requireAuditor, userSummary } from "@/lib/auth";
import { listConversationsPage, listManagedConversationIds, permanentlyDeleteConversation, purgeTrash, readManagedConversation, restoreConversation } from "@/lib/conversations";
import { managedStorageFiles, permanentlyDeleteUpload, readManagedUpload, restoreUpload, storagePage, type StorageSort } from "@/lib/uploads";
import { readConfig } from "@/lib/config";
import { fileHeaders, showsInline } from "@/lib/served-files";
import { createZipArchive, type ZipEntry } from "@/lib/zip-archive";
import { activeAuditUnlock, createAuditUnlock } from "@/lib/audit-unlock";

export const runtime="nodejs";export const dynamic="force-dynamic";
type Context={params:Promise<{id:string}>};
const jsonEntry=(name:string,value:unknown):ZipEntry=>({name,data:Buffer.from(JSON.stringify(value,null,2),"utf8")});
const disposition=(name:string)=>`attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
const positive=(value:string|null,fallback:number)=>{const number=Number(value);return Number.isSafeInteger(number)&&number>0?number:fallback;};
const auditState=(value:string|null):"all"|"active"|"deleted"=>value==="active"||value==="deleted"?value:"all";

async function contextFor(request:Request,context:Context){
  const actor=requireAuditor(request);const{id}=await context.params;const target=accountById(id);if(!target)throw Object.assign(new Error("User not found."),{status:404});
  const config=await readConfig();
  // Organization mode discloses records to auditors up front; otherwise each auditor must unlock them with a stated reason.
  const organizationMode=config.organizationMode===true;const unlock=organizationMode?undefined:activeAuditUnlock(actor.id,id);
  return{actor,id,target,config,organizationMode,unlock,contentAllowed:organizationMode||Boolean(unlock)};
}
const locked=()=>Response.json({error:"This user's records are locked. Unlock them with a reason first.",locked:true},{status:423});

export async function GET(request:Request,context:Context){
  try{
    const{actor,id,target,config,organizationMode,unlock,contentAllowed}=await contextFor(request,context);const query=new URL(request.url).searchParams;const download=query.get("download");
    const view=query.get("view")||"summary";
    // Lists and archives show what is still kept; a single file, such as each thumbnail of a page, needs no clean-up.
    if(download!=="media-file")await purgeTrash(id,config.userStorageSettings.trashRetentionDays);
    if(!download&&view==="summary"){logAdminAudit(actor.id,id,"user.audit.inspect");return Response.json({user:userSummary(id),organizationMode,unlock:unlock?{expiresAt:unlock.expiresAt,reason:unlock.reason}:null});}
    if(!contentAllowed)return locked();
    if(!download){
      if(view==="conversations"){const result=await listConversationsPage(id,{page:positive(query.get("page"),1),pageSize:10,query:String(query.get("q")||""),state:auditState(query.get("state"))},request.signal);logAdminAudit(actor.id,id,"user.audit.conversations.inspect",JSON.stringify({page:result.page,query:result.query,state:result.state}));return Response.json(result);}
      if(view==="files"){const result=await storagePage(id,{page:positive(query.get("page"),1),pageSize:positive(query.get("pageSize"),24),sort:String(query.get("sort")||"created_desc") as StorageSort,query:String(query.get("q")||""),state:auditState(query.get("state"))});logAdminAudit(actor.id,id,"user.audit.files.inspect",JSON.stringify({page:result.page,query:result.query,state:result.state,sort:result.sort}));return Response.json(result);}
      if(view==="conversation"){const conversationId=String(query.get("conversationId")||"");const conversation=await readManagedConversation(conversationId,id);if(!conversation)return Response.json({error:"Conversation not found."},{status:404});logAdminAudit(actor.id,id,"user.audit.conversation.inspect",conversationId);return Response.json({conversation});}
      return Response.json({error:"Unsupported audit view."},{status:400});
    }
    if(download==="media-file"){
      const uploadId=String(query.get("uploadId")||"");const{metadata,paths}=await readManagedUpload(uploadId,id);
      const thumbnail=query.get("variant")==="thumbnail"&&metadata.mimeType.startsWith("image/")&&existsSync(paths.thumbnail);
      const inline=query.get("inline")==="1"&&(thumbnail||showsInline(metadata.mimeType));
      if(!inline)logAdminAudit(actor.id,id,"user.audit.media.download",uploadId);
      const stream=createReadStream(thumbnail&&inline?paths.thumbnail:paths.original);
      return new Response(Readable.toWeb(stream) as ReadableStream,{headers:fileHeaders(metadata,{thumbnail:thumbnail&&inline,download:!inline})});
    }
    let entries:Iterable<ZipEntry>|AsyncIterable<ZipEntry>=[];let filename="export.zip";
    if(download==="conversation"){
      const conversationId=String(query.get("conversationId")||"");const conversation=await readManagedConversation(conversationId,id);if(!conversation)return Response.json({error:"Conversation not found."},{status:404});entries=[jsonEntry(`${conversation.title}-${conversation.id}.json`,conversation)];filename=`conversation-${conversation.id}.zip`;logAdminAudit(actor.id,id,"user.audit.conversation.export",conversationId);
    }else if(download==="conversations"){
      const ids=await listManagedConversationIds(id);
      entries=(async function*(){for(const conversationId of ids){const item=await readManagedConversation(conversationId,id);if(item)yield jsonEntry(`conversations/${item.id}.json`,item);}})();
      filename=`${target.username}-conversations.zip`;logAdminAudit(actor.id,id,"user.audit.conversations.export",String(ids.length));
    }else if(download==="media"){
      const files=await managedStorageFiles(id);const media:ZipEntry[]=[];for(const file of files){const{paths}=await readManagedUpload(file.id,id);media.push({name:`media/${file.id}-${file.name}`,path:paths.original});}entries=media;filename=`${target.username}-media.zip`;logAdminAudit(actor.id,id,"user.audit.media.export",String(media.length));
    }else return Response.json({error:"Unsupported export."},{status:400});
    const archive=await createZipArchive(entries);const stream=createReadStream(archive.path);stream.once("close",()=>void fs.rm(archive.directory,{recursive:true,force:true}));return new Response(Readable.toWeb(stream) as ReadableStream,{headers:{"Content-Type":"application/zip","Content-Length":String(archive.size),"Content-Disposition":disposition(filename),"X-Content-Type-Options":"nosniff","Cache-Control":"no-store"}});
  }catch(error){if((error as {status?:number}).status===404)return Response.json({error:"User not found."},{status:404});return authErrorResponse(error);}
}

export async function POST(request:Request,context:Context){
  try{const{actor,id,organizationMode}=await contextFor(request,context);const body=await request.json().catch(()=>({})) as {action?:unknown;reason?:unknown};if(body.action!=="unlock")return Response.json({error:"Unsupported audit action."},{status:400});if(organizationMode)return Response.json({organizationMode:true,unlock:null});const unlock=createAuditUnlock(actor.id,id,String(body.reason||""));return Response.json({organizationMode:false,unlock:{expiresAt:unlock.expiresAt,reason:unlock.reason}});}catch(error){return authErrorResponse(error);}
}

export async function PATCH(request:Request,context:Context){
  try{const{actor,id,contentAllowed}=await contextFor(request,context);if(!contentAllowed)return locked();const body=await request.json();const resource=String(body.resource||"");const resourceId=String(body.id||"");if(body.action!=="restore")return Response.json({error:"Unsupported audit action."},{status:400});if(resource==="conversation")await restoreConversation(resourceId,id);else if(resource==="file")await restoreUpload(resourceId,id);else return Response.json({error:"Unsupported audit resource."},{status:400});logAdminAudit(actor.id,id,`user.audit.${resource}.restore`,resourceId);return Response.json({restored:true});}catch(error){return authErrorResponse(error);}
}

export async function DELETE(request:Request,context:Context){
  try{const{actor,id,contentAllowed}=await contextFor(request,context);if(!contentAllowed)return locked();const body=await request.json();const resource=String(body.resource||"");const resourceId=String(body.id||"");if(resource==="conversation")await permanentlyDeleteConversation(resourceId,id);else if(resource==="file")await permanentlyDeleteUpload(resourceId,id);else return Response.json({error:"Unsupported audit resource."},{status:400});logAdminAudit(actor.id,id,`user.audit.${resource}.purge`,resourceId);return new Response(null,{status:204});}catch(error){return authErrorResponse(error);}
}
