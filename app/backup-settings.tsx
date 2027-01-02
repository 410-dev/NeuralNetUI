"use client";
import { ChevronRight, Download, DatabaseBackup, LoaderCircle, RotateCcw, TriangleAlert, Users, X } from "lucide-react";
import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";
import { useModalFocus } from "@/lib/use-modal-focus";
import { useMessageDialog } from "./message-dialog";
import { PushServiceCard } from "./push-service-settings";
import { DiskUsageSection } from "./disk-usage";
import { AuditLogLauncher } from "./audit-log";
import { cancelUpload, uploadBackupImage } from "@/lib/client-drive";
import { useUserPolicies } from "@/lib/client-policies";
import { readApiResponse } from "@/lib/client-response";
import { roleLabel, UserDirectoryPager, UserDirectoryStatus, UserDirectoryToolbar, useUserDirectory } from "./user-directory";

type RestoreOutcome={modelSettings?:ModelSettingsOutcome};
type Scope="personal"|"global"|"accounts"|"user";type Mode="merge"|"replace";
const copy={ko:{backup:"백업 이미지 만들기",restore:"이미지 복원",merge:"병합",replace:"대체",working:"처리 중…",done:"복원이 완료되었습니다. 화면을 새로고침해 변경 내용을 반영합니다.",personal:"개인 백업 및 복원",personalDesc:"내 채팅, 미디어, 계정 설정과 모델 설정(커스텀 모델·추론 템플릿)을 로그인 정보로 암호화된 고압축 이미지로 보관합니다.",data:"데이터 관리",dataDesc:"전역 설정, 계정 인증 정보와 사용자별 이미지를 별도로 관리합니다.",global:"전역 설정",accounts:"모든 사용자 계정 인증 정보",users:"사용자 개별 이미지",open:"사용자 개별 이미지 관리 열기"},en:{backup:"Create backup image",restore:"Restore image",merge:"Merge",replace:"Replace",working:"Working…",done:"Restore completed. Reload to apply the changes.",personal:"Personal backup and restore",personalDesc:"Keep your chats, media, account settings, and model settings (custom models and reasoning templates) in one encrypted, highly compressed image protected by your login credentials.",data:"Data management",dataDesc:"Manage global settings, account credentials, and per-user images separately.",global:"Global settings",accounts:"All user account credentials",users:"Individual user images",open:"Open per-user image manager"}};

type ModelSettingsOutcome={status:"restored"|"absent"|"invalid"|"failed";aliases?:number;presets?:number;servedModels?:number;skipped?:number};
function modelSettingsNotice(outcome:ModelSettingsOutcome|undefined,ko:boolean){if(!outcome||outcome.status==="absent")return"";if(outcome.status==="invalid")return ko?"이미지의 모델 설정을 읽을 수 없어 건너뛰었습니다.":"The image's model settings could not be read and were skipped.";if(outcome.status==="failed")return ko?"모델 설정은 복원하지 못했습니다. 나머지 데이터는 복원되었습니다.":"Model settings could not be restored; the rest of the data was restored.";const{aliases=0,presets=0,servedModels=0,skipped=0}=outcome;const parts=ko?[`모델 설정: 커스텀 모델 ${aliases}개`,`추론 템플릿 ${presets}개`,...(servedModels?[`서빙 모델 ${servedModels}개`]:[])]:[`Model settings: ${aliases} custom model(s)`,`${presets} reasoning template(s)`,...(servedModels?[`${servedModels} served model(s)`]:[])];return`${parts.join(", ")}${ko?"를 복원했습니다.":" restored."}${skipped?(ko?` 이 워크스페이스에서 쓸 수 없는 ${skipped}개 항목은 건너뛰었습니다.`:` ${skipped} item(s) unavailable here were skipped.`):""}`;}
/** Restoring an administrator's image reaches further than that account: said before the image is chosen and again before it is used. */
const servedModelsNote=(ko:boolean)=>ko?"관리자 계정의 이미지를 복원하면 서빙 모델의 이름, 설명, 시스템 프롬프트와 순서도 이미지의 값으로 돌아가며 모든 사용자에게 적용됩니다.":"Restoring an administrator's image also puts names, descriptions, system prompts and the order of served models back to the image's values, for everyone.";

function CredentialDialog({ko,busy,restoring,note,error,percent,onClose,onSubmit}:{ko:boolean;busy:boolean;restoring:boolean;note?:string;error:string;percent?:number;onClose:()=>void;onSubmit:(username:string,password:string)=>void}) {
  const ref=useModalFocus(()=>{if(!busy)onClose();});const[username,setUsername]=useState("");const[password,setPassword]=useState("");
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer directory-layer" role="dialog" aria-modal="true" aria-label={ko?"백업 소유자 확인":"Backup owner credentials"}>
    <button className="settings-backdrop" tabIndex={-1} disabled={busy} onClick={onClose} aria-label={ko?"닫기":"Close"}/>
    <section className="harness-dialog backup-credentials-dialog"><header><h2>{ko?"백업 소유자 확인":"Backup owner credentials"}</h2><button disabled={busy} onClick={onClose} aria-label={ko?"닫기":"Close"}><X size={20}/></button></header>
      <form onSubmit={event=>{event.preventDefault();onSubmit(username,password);}}>
        <p>{ko?(restoring?"백업 당시 소유자의 아이디와 비밀번호를 입력하세요. 다른 인스턴스에서도 복원할 수 있습니다.":"개인·사용자별 백업은 해당 사용자의 로그인 정보, 전역·전체 계정 백업은 실행하는 관리자의 로그인 정보로 암호화합니다."):(restoring?"Enter the owner's username and password from when the backup was created. You can restore on another instance.":"Personal and per-user backups use that user's credentials. Global and account backups use the administrator's credentials.")}</p>
        <label>{ko?"아이디":"Username"}<input autoComplete="off" required disabled={busy} value={username} onChange={event=>setUsername(event.target.value)}/></label>
        <label>{ko?"비밀번호":"Password"}<input type="password" autoComplete="off" required maxLength={200} disabled={busy} value={password} onChange={event=>setPassword(event.target.value)}/></label>
        <p>{ko?"복원에는 백업 당시의 비밀번호가 필요합니다. 로그인 비밀번호를 바꾸더라도 기존 백업의 암호는 바뀌지 않습니다.":"Keep the password used at backup time. Changing your login password does not change existing backups."}</p>
        {note&&<p className="backup-warning"><TriangleAlert size={14}/>{note}</p>}
        {percent!==undefined&&<div className="storage-upload-progress" role="status"><div><span>{percent<100?(ko?"이미지를 올리는 중":"Uploading the image"):(ko?"복원하는 중":"Restoring")}</span><strong>{percent.toFixed(0)}%</strong></div><i><span style={{width:`${percent}%`}}/></i></div>}
        {error&&<p className="settings-notice" role="alert">{error}</p>}
        <footer><button type="button" className="secondary-button" disabled={busy} onClick={onClose}>{ko?"취소":"Cancel"}</button><button className="save-button" disabled={busy}>{busy?<LoaderCircle className="spin" size={15}/>:null}{busy?(ko?"처리 중…":"Working…"):(restoring?(ko?"복원":"Restore"):(ko?"암호화 백업":"Encrypted backup"))}</button></footer>
      </form>
    </section>
  </div>,document.body);
}
function BackupCard({scope,title,description,ko,userId,administrator=false,onNotice}:{scope:Scope;title:string;description:string;ko:boolean;userId?:string;/** The image's account is an administrator's. */administrator?:boolean;onNotice:(value:string)=>void}) {
  const c=ko?copy.ko:copy.en,lang=ko?"ko":"en",input=useRef<HTMLInputElement>(null),{dialog,confirm}=useMessageDialog(ko);
  const[mode,setMode]=useState<Mode>("merge"),[busy,setBusy]=useState(false),[error,setError]=useState(""),[percent,setPercent]=useState<number>();
  const[action,setAction]=useState<{file?:File}|null>(null),uploaded=useRef<string|undefined>(undefined);
  const policies=useUserPolicies(),exportBlocked=scope==="personal"&&!(policies.allowChatExport&&policies.allowStorageExport);
  const note=administrator&&(scope==="personal"||scope==="user")?servedModelsNote(ko):undefined;
  function begin(next:{file?:File}|null){if(uploaded.current)cancelUpload(uploaded.current);uploaded.current=undefined;setError("");setPercent(undefined);setAction(next);}
  async function download(headers:Record<string,string>){
    const response=await fetch(`/api/backup?${new URLSearchParams({scope,...(userId?{userId}:{})})}`,{headers});
    if(!response.ok)await readApiResponse(response,lang);
    const url=URL.createObjectURL(await response.blob()),link=document.createElement("a");link.href=url;
    link.download=response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1]||"NeuralNetUI.nnbak";link.click();setTimeout(()=>URL.revokeObjectURL(url),60_000);
    onNotice(ko?"암호화된 백업을 저장했습니다.":"Encrypted backup downloaded.");
  }
  async function restore(file:File,headers:Record<string,string>){
    // Sent in parts, as a proxy limits the size of one request. The upload outlives a mistyped password.
    if(!uploaded.current){let sent=0;setPercent(0);uploaded.current=await uploadBackupImage(ko,file,bytes=>{sent+=bytes;setPercent(Math.min(99,sent/(file.size||1)*100));});}
    setPercent(100);
    const result=await readApiResponse<RestoreOutcome>(await fetch("/api/backup",{method:"POST",headers:{...headers,"X-Restore-Upload":uploaded.current}}),lang);
    uploaded.current=undefined;onNotice([c.done,modelSettingsNotice(result.modelSettings,ko)].filter(Boolean).join(" "));
  }
  async function run(username:string,password:string){
    if(!action||busy)return;const file=action.file;
    if(file&&mode==="replace"&&!await confirm({tone:"danger",title:ko?"대체 복원":"Replace restore",message:ko?"기존 데이터를 삭제하고 이미지로 대체할까요?":"Delete existing data and replace it with this image?",detail:[scope==="accounts"?(ko?"지금 작업 중인 최고 관리자 계정은 유지됩니다.":"The superadmin account performing this stays."):"",note].filter(Boolean).join(" ")||undefined,confirmLabel:ko?"삭제 후 복원":"Delete and restore"}))return;
    setBusy(true);setError("");onNotice("");
    try{
      const headers={"X-Backup-Credentials":encodeURIComponent(JSON.stringify({username,password})),"X-Backup-Scope":scope,"X-Restore-Mode":mode,...(userId?{"X-Target-User-Id":userId}:{})};
      if(file)await restore(file,headers);else await download(headers);
      setAction(null);setPercent(undefined);
    }catch(problem){
      // An upload is kept for a day; one that is gone is sent again.
      if(/Upload session not found/.test(String(problem)))uploaded.current=undefined;
      setPercent(undefined);setError(problem instanceof Error?problem.message:(ko?"처리하지 못했습니다.":"Operation failed."));}finally{setBusy(false);}
  }
  return <article className="backup-card"><div><strong>{title}</strong><small>{exportBlocked?(ko?"관리자가 개인 데이터 내보내기를 허용하지 않아 백업을 만들 수 없습니다.":"Your administrator does not allow exporting personal data, so backups are off."):description}</small>{note&&scope==="personal"&&<small className="backup-warning"><TriangleAlert size={13}/>{note}</small>}</div><div className="backup-card-actions"><button className="secondary-button" disabled={busy||exportBlocked} title={exportBlocked?(ko?"관리자가 개인 데이터 내보내기를 허용하지 않았습니다.":"Your administrator does not allow exporting personal data."):undefined} onClick={()=>begin({})}><Download size={15}/>{c.backup}</button><div className="backup-restore-control"><SelectMenu label={ko?"복원 방식":"Restore mode"} value={mode} options={[{value:"merge",label:c.merge},{value:"replace",label:c.replace}]} onChange={value=>setMode(value as Mode)}/><button className={mode==="replace"?"danger-button":"secondary-button"} disabled={busy} onClick={()=>input.current?.click()}><RotateCcw size={15}/>{c.restore}</button><input ref={input} hidden type="file" accept=".nnbak" onChange={event=>{const file=event.target.files?.[0];event.target.value="";if(file)begin({file});}}/></div></div>{action&&<CredentialDialog ko={ko} busy={busy} restoring={Boolean(action.file)} note={action.file?note:undefined} error={error} percent={percent} onClose={()=>begin(null)} onSubmit={(username,password)=>void run(username,password)}/>} {dialog}</article>;
}

function UserImagesDialog({ko,onClose}:{ko:boolean;onClose:()=>void}){const c=ko?copy.ko:copy.en;const ref=useModalFocus(onClose);const directory=useUserDirectory();const[notice,setNotice]=useState("");return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer directory-layer" role="dialog" aria-modal="true" aria-label={c.users}><button className="settings-backdrop" tabIndex={-1} onClick={onClose} aria-label={ko?"닫기":"Close"}/><section className="harness-dialog directory-dialog backup-users-dialog"><header><div><h2>{c.users}</h2><p>{ko?"사용자마다 독립된 전체 데이터 이미지를 백업하거나 복원합니다.":"Back up or restore a complete, isolated image for each user."}</p></div><button title={ko?"닫기":"Close"} aria-label={ko?"닫기":"Close"} onClick={onClose}><X size={20}/></button></header><UserDirectoryToolbar directory={directory} ko={ko}/>{notice&&<p className="settings-notice" role="status">{notice}</p>}<div className="directory-list backup-user-list">{directory.users.map(user=><BackupCard key={user.id} scope="user" userId={user.id} administrator={user.role!=="user"} ko={ko} title={user.displayName} description={`@${user.username} · ${roleLabel(user.role,ko)}`} onNotice={setNotice}/>)}</div><UserDirectoryStatus directory={directory} ko={ko}/><UserDirectoryPager directory={directory} ko={ko}/></section></div>,document.body);}

export function AccountBackupSettings({ko,admin=false}:{ko:boolean;admin?:boolean}){
  const c=ko?copy.ko:copy.en,[notice,setNotice]=useState("");
  return <section className="settings-section backup-settings"><SectionTitle icon={<DatabaseBackup size={19}/>} title={c.personal} description={c.personalDesc}/>
    <BackupCard scope="personal" administrator={admin} title={c.personal} description={ko?"에이전트의 기억·일정·작업, 임시 채팅, 링크로 연결한 컴퓨터는 이미지에 들어가지 않습니다. 이전 버전에서 만든 이미지도 복원할 수 있습니다.":"The agent's memories, schedules and tasks, temporary chats and computers connected by link are not included. Images from earlier versions can be restored too."} ko={ko} onNotice={setNotice}/>
    {notice&&<p className="settings-notice" role="status">{notice}</p>}</section>;
}
export function DataManagementSettings({ko,superadmin=false}:{ko:boolean;superadmin?:boolean}){
  const c=ko?copy.ko:copy.en,[notice,setNotice]=useState(""),[users,setUsers]=useState(false);
  return <section className="settings-section backup-settings"><SectionTitle icon={<DatabaseBackup size={19}/>} title={c.data} description={superadmin?c.dataDesc:(ko?"디스크 사용량과 사용자별 이미지를 관리합니다.":"Disk usage and per-user images.")}/>
    <DiskUsageSection ko={ko} detail title={ko?"저장소 사용량":"Storage usage"} description={ko?"무엇이 디스크를 얼마나 차지하는지 보여 줍니다.":"What takes how much of the disk."}/>
    {/* These hold connection keys and every password hash: the superadmin's alone, as on the server. */}
    {superadmin&&<><BackupCard scope="global" title={c.global} description={ko?"서버 연결, 모델, 도구 및 워크스페이스 설정":"Connections, models, tools, and workspace configuration"} ko={ko} onNotice={setNotice}/>
      <BackupCard scope="accounts" title={c.accounts} description={ko?"비밀번호 해시, 역할, 플랜 연결 및 계정 설정":"Password hashes, roles, plan assignments, and account settings"} ko={ko} onNotice={setNotice}/></>}
    <button className="user-manager-launch" onClick={()=>setUsers(true)}><Users size={17}/><span>{c.open}</span><ChevronRight size={17}/></button>
    {superadmin&&<AuditLogLauncher ko={ko}/>}
    {notice&&<p className="settings-notice" role="status">{notice}</p>}<PushServiceCard ko={ko} superadmin={superadmin}/>{users&&<UserImagesDialog ko={ko} onClose={()=>setUsers(false)}/>}</section>;
}
