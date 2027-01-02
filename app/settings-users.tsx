"use client";

import { useMessageDialog } from "./message-dialog";
import { AdminConversationsDialog, AdminFilesDialog } from "./admin-user-audit";
import { StorageUsageMeter } from "./storage-usage-meter";
import { AccountSso, type SsoAccount } from "./account-sso";
import { SsoButton } from "./sso-button";
import type { UsagePlan, PublicConfig, AccountInfo, UserSummary } from "@/lib/types";
import { DiskUsageSection } from "./disk-usage";
import { ResetCreditForm } from "./reset-credit-form";
import { SignOutEverywhere } from "./account-sessions";
import { PlanUsersDialog, UserDirectoryPager, UserDirectoryStatus, useUserDirectory, type UserTotals } from "./user-directory";
import { SectionTitle } from "./section-title";
import { SelectMenu } from "./select-menu";
import {
  UserPlus, ChevronDown, ChevronRight, Plus, Search, SlidersHorizontal, Trash2, UserRound, X, LogOut, Users,
  HardDrive, MessageSquareDashed, Gauge, Unlock, LockKeyhole, ShieldAlert,
} from "lucide-react";
import { FormEvent, ReactNode, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocus } from "@/lib/use-modal-focus";
import { localeOf, type CopySet } from "./chat-copy";
import { readApiResponse } from "@/lib/client-response";

const storageBytesLabel=(bytes:number)=>bytes>=1024**3?`${(bytes/1024**3).toFixed(2)} GB`:`${(bytes/1024**2).toFixed(1)} MB`;
const quotaParts=(bytes:number):{value:number;unit:"MB"|"GB"}=>bytes>=1024**3&&bytes%1024**3===0?{value:bytes/1024**3,unit:"GB"}:{value:Math.max(1,bytes/1024**2),unit:"MB"};
/** What the user and plan routes answer, as far as these screens read it. */
type Answer={organizationMode?:boolean;unlock?:{expiresAt:string;reason:string}|null;released?:boolean;users?:UserSummary[];total?:number;page?:number;pageCount?:number;currentUserId?:string;currentUserCanAudit?:boolean;currentUserRole?:string;totals?:UserTotals;plans?:UsagePlan[]};

function ManagedUserFrame({c,user,onClose,children,footer}:{c:CopySet;user:UserSummary;onClose:()=>void;children:ReactNode;footer:ReactNode}){
  const ref=useModalFocus(onClose);return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer managed-user-layer" role="dialog" aria-modal="true" aria-label={`${user.displayName} ${c.userManagement}`}><button className="settings-backdrop" tabIndex={-1} onClick={onClose}/><section className="harness-dialog managed-user-dialog"><header><div><h2>{user.displayName}</h2><p>@{user.username} · {user.role}</p></div><button onClick={onClose} aria-label={c.close}><X size={20}/></button></header>{children}{footer}</section></div>,document.body);
}

function ManagedUserDialog({c,user,currentUserId,currentUserCanAudit,currentUserRole,onChanged,onDeleted,onClose}:{c:CopySet;user:UserSummary;currentUserId:string;currentUserCanAudit:boolean;currentUserRole:string;onChanged:()=>void;onDeleted:()=>void;onClose:()=>void}){
  const ko=localeOf(c)==="ko";const initialQuota=quotaParts(user.storageQuotaBytes),initialTrashQuota=quotaParts(user.trashQuotaBytes);const[name,setName]=useState(user.displayName);const[role,setRole]=useState(user.role);const[auditEnabled,setAuditEnabled]=useState(user.auditEnabled);const[quota,setQuota]=useState(user.storageQuotaUsesDefault?0:initialQuota.value);const[unit,setUnit]=useState<"MB"|"GB">(initialQuota.unit);const[trashQuota,setTrashQuota]=useState(user.trashQuotaUsesDefault?0:initialTrashQuota.value);const[trashUnit,setTrashUnit]=useState<"MB"|"GB">(initialTrashQuota.unit);const[notice,setNotice]=useState("");const[busy,setBusy]=useState(false);const[auditView,setAuditView]=useState<"conversations"|"files">();
  const{dialog:messageDialog,confirm:askConfirm,prompt:askPrompt}=useMessageDialog(ko);
  // Outside organization mode a user's records stay locked until this auditor states a reason, which the user is later shown.
  const[auditAccess,setAuditAccess]=useState<{organizationMode:boolean;unlock:{expiresAt:string;reason:string}|null}>();
  useEffect(()=>{if(!currentUserCanAudit)return;const controller=new AbortController();fetch(`/api/users/${encodeURIComponent(user.id)}/audit?view=summary`,{signal:controller.signal}).then(response=>response.ok?response.json():undefined).then(body=>{if(body)setAuditAccess({organizationMode:body.organizationMode===true,unlock:body.unlock||null});}).catch(()=>undefined);return()=>controller.abort();},[currentUserCanAudit,user.id]);
  const auditUnlocked=Boolean(auditAccess&&(auditAccess.organizationMode||(auditAccess.unlock&&Date.parse(auditAccess.unlock.expiresAt)>Date.now())));
  async function unlockAudit(){const reason=await askPrompt({tone:"warning",title:ko?"사용자 사용 내역 잠금 해제":"Unlock user activity",message:ko?`${user.displayName} (@${user.username}) 님의 채팅 기록과 파일을 열람합니다. 입력한 사유는 감사 로그에 남고, 사용자가 다음에 접속할 때 "관리자가 감사를 진행했습니다"라는 안내와 함께 그대로 표시됩니다.`:`You are about to view the chat records and files of ${user.displayName} (@${user.username}). The reason is written to the audit log and shown to the user on their next visit, together with a notice that an administrator audited their account.`,input:{label:ko?"감사 사유":"Audit reason",placeholder:ko?"예: 신고된 대화 확인":"e.g. Reviewing a reported conversation",maxLength:1000},confirmLabel:ko?"잠금 해제":"Unlock"});if(!reason)return;setBusy(true);setNotice("");try{const body=await readApiResponse<Answer>(await fetch(`/api/users/${encodeURIComponent(user.id)}/audit`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"unlock",reason})}),localeOf(c));setAuditAccess({organizationMode:body.organizationMode===true,unlock:body.unlock||null});}catch(error){setNotice(error instanceof Error?error.message:"Unable to unlock the records.");}finally{setBusy(false);}}
  async function save(){setBusy(true);setNotice("");try{const storageQuotaBytes=quota===0?0:Math.round(quota*(unit==="GB"?1024**3:1024**2)),trashQuotaBytes=trashQuota===0?0:Math.round(trashQuota*(trashUnit==="GB"?1024**3:1024**2));const payload=user.id===currentUserId?{storageQuotaBytes,trashQuotaBytes}:{displayName:name,role:user.role==="superadmin"?undefined:role,storageQuotaBytes,trashQuotaBytes,...(currentUserRole==="superadmin"?{auditEnabled:role==="admin"&&auditEnabled}:{})};const body=await readApiResponse<Answer>(await fetch(`/api/users/${encodeURIComponent(user.id)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)}),localeOf(c));onChanged();setNotice(c.saved);}catch(error){setNotice(error instanceof Error?error.message:"Unable to update user.");}finally{setBusy(false);}}
  async function releaseResponseAdmission(){setBusy(true);setNotice("");try{const body=await readApiResponse<Answer>(await fetch(`/api/users/${encodeURIComponent(user.id)}/response-admission`,{method:"POST"}),localeOf(c));setNotice(ko?(body.released?"응답 잠금을 해제했습니다.":"해제할 응답 잠금이 없습니다."):(body.released?"Response lock released.":"No response lock to release."));}catch(error){setNotice(error instanceof Error?error.message:"Unable to release the response lock.");}finally{setBusy(false);}}
  async function remove(){if(!await askConfirm({tone:"danger",title:c.deleteUser,message:c.confirmDeleteUser,detail:`${user.displayName} (@${user.username})`,confirmLabel:c.confirmDelete}))return;setBusy(true);try{const body=await readApiResponse<Answer>(await fetch(`/api/users/${encodeURIComponent(user.id)}`,{method:"DELETE"}),localeOf(c));onDeleted();}catch(error){setNotice(error instanceof Error?error.message:"Unable to delete user.");setBusy(false);}}
  const[plans,setPlans]=useState<UsagePlan[]>([]);const[planId,setPlanId]=useState(user.planId||"");
  useEffect(()=>{const controller=new AbortController();fetch("/api/plans",{cache:"no-store",signal:controller.signal}).then(response=>response.ok?response.json():undefined).then(body=>body&&setPlans(body.plans)).catch(()=>undefined);return()=>controller.abort();},[]);
  async function changePlan(next:string){const previous=planId;setPlanId(next);setBusy(true);setNotice("");try{const body=await readApiResponse<Answer>(await fetch(`/api/users/${encodeURIComponent(user.id)}`,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({planId:next})}),localeOf(c));const plan=plans.find(item=>item.id===next);if(plan){const storage=quotaParts(plan.storageQuotaBytes),trash=quotaParts(plan.trashQuotaBytes);setQuota(storage.value);setUnit(storage.unit);setTrashQuota(trash.value);setTrashUnit(trash.unit);}onChanged();setNotice(ko?`플랜을 ${plan?.name}(으)로 바꿨습니다. 저장소와 휴지통 용량도 이 플랜에 맞춰졌습니다.`:`Moved to ${plan?.name}. Storage and trash capacity follow the plan.`);}catch(error){setPlanId(previous);setNotice(error instanceof Error?error.message:"Unable to change the plan.");}finally{setBusy(false);}}
  const auditUser={id:user.id,username:user.username,displayName:user.displayName};
  if(auditView==="conversations")return <AdminConversationsDialog user={auditUser} ko={ko} onBack={()=>setAuditView(undefined)} onClose={onClose}/>;
  if(auditView==="files")return <AdminFilesDialog user={auditUser} ko={ko} onBack={()=>setAuditView(undefined)} onClose={onClose}/>;
  return <ManagedUserFrame c={c} user={user} onClose={onClose} footer={<>{messageDialog}{notice&&<p className="settings-notice" role="status">{notice}</p>}<footer><button className="secondary-button" onClick={onClose}>{c.close}</button>{user.role!=="superadmin"&&user.id!==currentUserId&&<button className="danger-button" disabled={busy} onClick={()=>void remove()}><Trash2 size={14}/>{c.deleteUser}</button>}</footer></>}>
    <div className="managed-user-scroll"><section className="managed-user-section"><h3>{ko?"계정 및 저장소":"Account and storage"}</h3><div className="form-grid"><label className="field"><span>{c.displayName}</span><input disabled={user.id===currentUserId} value={name} onChange={event=>setName(event.target.value)}/></label><div className="field"><span>{c.role}</span><div className="role-audit-controls">{user.role==="superadmin"||user.id===currentUserId?<input disabled value={user.role}/>:<SelectMenu label={c.role} value={role} options={[{value:"user",label:c.standardUser},{value:"admin",label:c.administrator}]} onChange={value=>{setRole(value as "user"|"admin");if(value!=="admin")setAuditEnabled(false);}}/>}{currentUserRole==="superadmin"&&<label className="audit-permission-toggle"><span>{ko?"감사":"Audit"}</span><button type="button" role="switch" aria-checked={user.role==="superadmin"||auditEnabled} disabled={user.role==="superadmin"||role!=="admin"} className={`toggle ${user.role==="superadmin"||auditEnabled?"on":""}`} onClick={()=>setAuditEnabled(value=>!value)}><i/></button></label>}</div></div></div><div className="quota-editor"><label className="field"><span>{ko?"저장소 할당량":"Storage quota"}</span><input type="number" min={0} step={unit==="GB"?.25:1} value={quota} onChange={event=>setQuota(Math.max(0,Number(event.target.value)))}/></label><label className="field quota-unit"><span>{ko?"단위":"Unit"}</span><SelectMenu label={ko?"용량 단위":"Quota unit"} value={unit} options={[{value:"MB",label:"MB"},{value:"GB",label:"GB"}]} onChange={value=>setUnit(value as "MB"|"GB")}/></label><small>{ko?`현재 ${storageBytesLabel(user.storageUsedBytes)} 사용 · 0은 기본값 (${storageBytesLabel(user.storageQuotaBytes)}) 사용`:`Currently using ${storageBytesLabel(user.storageUsedBytes)} · zero inherits the default (${storageBytesLabel(user.storageQuotaBytes)})`}</small></div><div className="quota-editor"><label className="field"><span>{ko?"휴지통 할당량":"Trash quota"}</span><input type="number" min={0} step={trashUnit==="GB"?.25:1} value={trashQuota} onChange={event=>setTrashQuota(Math.max(0,Number(event.target.value)))}/></label><label className="field quota-unit"><span>{ko?"단위":"Unit"}</span><SelectMenu label={ko?"휴지통 용량 단위":"Trash quota unit"} value={trashUnit} options={[{value:"MB",label:"MB"},{value:"GB",label:"GB"}]} onChange={value=>setTrashUnit(value as "MB"|"GB")}/></label><small>{ko?`현재 ${storageBytesLabel(user.trashUsedBytes)} 사용 · 0은 기본값 (${storageBytesLabel(user.trashQuotaBytes)}) 사용`:`Currently using ${storageBytesLabel(user.trashUsedBytes)} · zero inherits the default (${storageBytesLabel(user.trashQuotaBytes)})`}</small></div><div className="managed-user-editor-actions"><button className="save-button" disabled={busy||!name.trim()||quota<0||trashQuota<0} onClick={()=>void save()}>{busy?c.saving:c.saveChanges}</button><button className="danger-button" disabled={busy} title={ko?"응답을 실행 중인 것으로 표시하는 잠금 레코드를 강제로 삭제합니다.":"Force-remove the record that marks this account as having a response in progress."} onClick={()=>void releaseResponseAdmission()}><Unlock size={15}/>{ko?"응답 잠금 해제":"Release response lock"}</button></div></section>
    <section className="managed-user-section"><h3>{ko?"플랜과 리셋권":"Plan and reset credits"}</h3><div className="field"><span>{ko?"플랜":"Plan"}</span><SelectMenu label={ko?"플랜":"Plan"} value={planId} disabled={busy||!plans.length} options={plans.map(plan=>({value:plan.id,label:plan.name,detail:ko?`저장소 ${storageBytesLabel(plan.storageQuotaBytes)}`:`${storageBytesLabel(plan.storageQuotaBytes)} storage`}))} placeholder={ko?"플랜 없음":"No plan"} onChange={value=>{if(value!==planId)void changePlan(value);}}/><small>{ko?"고르는 즉시 적용됩니다.":"Applies as soon as you choose it."}</small></div><h4 className="managed-user-subtitle">{ko?"이 사용자에게만 리셋권 지급":"Reset credit for this account only"}</h4><ResetCreditForm ko={ko} compact target={{type:"user",id:user.id,name:user.displayName}}/></section>
    {currentUserCanAudit&&<section className="managed-user-section"><h3>{ko?"기록 및 파일":"Records and files"}</h3>{auditAccess&&!auditAccess.organizationMode&&<div className="audit-lock-card">{auditUnlocked?<ShieldAlert size={18}/>:<LockKeyhole size={18}/>}<div><strong>{auditUnlocked?(ko?`잠금 해제됨 · ${new Date(auditAccess.unlock!.expiresAt).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit"})}까지`:`Unlocked until ${new Date(auditAccess.unlock!.expiresAt).toLocaleTimeString([], {hour:"2-digit",minute:"2-digit"})}`):(ko?"사용 내역이 잠겨 있습니다":"Activity is locked")}</strong><small>{auditUnlocked?(ko?`사유: ${auditAccess.unlock!.reason}`:`Reason: ${auditAccess.unlock!.reason}`):(ko?"조직 모드가 꺼져 있어 사유를 입력해야 열람할 수 있습니다. 사유는 사용자에게 표시됩니다.":"Organization mode is off, so viewing requires a reason. The reason is shown to the user.")}</small></div>{!auditUnlocked&&<button className="subtle-action" disabled={busy} onClick={()=>void unlockAudit()}><Unlock size={15}/>{ko?"사용자 사용 내역 잠금 해제":"Unlock user activity"}</button>}</div>}<div className="managed-audit-links"><button disabled={!auditUnlocked} onClick={()=>setAuditView("conversations")}><MessageSquareDashed size={18}/><span><strong>{ko?"채팅 기록":"Chat records"}</strong><small>{ko?"검색, 삭제 기록, 모든 분기 웹 보기 및 압축":"Search, deleted records, all-branch review, and export"}</small></span><ChevronRight size={17}/></button><button disabled={!auditUnlocked} onClick={()=>setAuditView("files")}><HardDrive size={18}/><span><strong>{ko?"파일 저장소":"File storage"}</strong><small>{ko?"검색, 휴지통, 정렬 및 다운로드":"Search, trash, sorting, and downloads"}</small></span><ChevronRight size={17}/></button></div></section>}</div>
    {user.id!==currentUserId&&(user.role!=="superadmin"||currentUserRole==="superadmin")&&<section className="managed-user-section"><h3>{ko?"로그인":"Sign-ins"}</h3><SignOutEverywhere ko={ko} user={user}/></section>}
    </ManagedUserFrame>;
}

function UserManagerDialog({ c, onClose, onTotals }: { c: CopySet; onClose: () => void; onTotals: (totals: UserTotals) => void }) {
  const ko = localeOf(c) === "ko", ref = useModalFocus(onClose), directory = useUserDirectory(), { users, meta, reload } = directory;
  const [username, setUsername] = useState(""), [displayName, setDisplayName] = useState(""), [password, setPassword] = useState(""), [role, setRole] = useState<"user" | "admin">("user");
  const [notice, setNotice] = useState(""), [busy, setBusy] = useState(false), [createOpen, setCreateOpen] = useState(false), [opened, setOpened] = useState<UserSummary>();
  useEffect(() => { if (meta.totals) onTotals(meta.totals); }, [meta.totals, onTotals]);
  // The editor goes on with the fresh values after a change; one that left this page of the list keeps what it had.
  const managed = opened && (users.find(user => user.id === opened.id) || opened);
  async function add(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    try {
      await readApiResponse(await fetch("/api/users", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username, displayName: displayName || username, password, role }) }), localeOf(c));
      setUsername(""); setDisplayName(""); setPassword(""); setCreateOpen(false); setNotice(c.saved);
      directory.setPage(1); reload();
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }
  const usage = (label: string, used: number, quota: number, standard?: boolean) =>
    <span><b>{label}</b><strong>{storageBytesLabel(used)}</strong><small>/ {storageBytesLabel(quota)}{standard ? ` · ${ko ? "기본값" : "default"}` : ""}</small></span>;
  return createPortal(<div ref={ref} tabIndex={-1} className="harness-modal-layer managed-user-layer" role="dialog" aria-modal="true" aria-label={c.userManagement}>
    <button className="settings-backdrop" tabIndex={-1} onClick={onClose} />
    <section className="harness-dialog user-manager-dialog">
      <header><div><h2>{c.userManagement}</h2><p>{ko ? "사용자를 검색하고 계정별 설정을 관리합니다." : "Search users and manage account-specific settings."}</p></div><button onClick={onClose} aria-label={c.close}><X size={20} /></button></header>
      <form className={`user-create-card ${createOpen ? "open" : ""}`} onSubmit={add}>
        <button type="button" className="user-create-toggle" aria-expanded={createOpen} aria-controls="user-create-fields" onClick={() => setCreateOpen(value => !value)}><Plus size={16} /><span>{c.addUser}</span><ChevronDown size={16} /></button>
        <div id="user-create-fields" className="user-create-fields">
          <div className="form-grid">
            <label className="field"><span>{c.username}</span><input value={username} onChange={event => setUsername(event.target.value)} required /></label>
            <label className="field"><span>{c.displayName}</span><input value={displayName} onChange={event => setDisplayName(event.target.value)} /></label>
          </div>
          <div className="form-grid">
            <label className="field"><span>{c.password}</span><input type="password" minLength={8} value={password} onChange={event => setPassword(event.target.value)} required /></label>
            <label className="field"><span>{c.role}</span><SelectMenu label={c.role} value={role} options={[{ value: "user", label: c.standardUser }, { value: "admin", label: c.administrator }]} onChange={value => setRole(value as "user" | "admin")} /></label>
          </div>
          <button className="subtle-action" disabled={busy}><Plus size={16} />{c.addUser}</button>
        </div>
      </form>
      <label className="user-search-field"><Search size={16} /><input data-autofocus value={directory.query} onChange={event => directory.setQuery(event.target.value)} placeholder={ko ? "사용자 이름, 표시 이름 또는 ID 검색" : "Search username, display name, or ID"} /></label>
      {notice && <p className="settings-notice" role="status">{notice}</p>}
      <div className="user-list managed-user-list">{users.map(user => <div key={user.id}>
        <span className="avatar-mini">{user.displayName.charAt(0).toUpperCase()}</span>
        <span className="managed-user-name"><strong>{user.displayName}</strong><small>@{user.username} · {user.role}{user.canAudit ? ` · ${ko ? "감사" : "audit"}` : ""}</small></span>
        <span className="managed-user-storage">{usage(ko ? "저장소" : "Storage", user.storageUsedBytes, user.storageQuotaBytes, user.storageQuotaUsesDefault)}{usage(ko ? "휴지통" : "Trash", user.trashUsedBytes, user.trashQuotaBytes, user.trashQuotaUsesDefault)}</span>
        <button className="subtle-action" onClick={() => setOpened(user)}><SlidersHorizontal size={15} />{ko ? "관리" : "Manage"}</button>
      </div>)}</div>
      <UserDirectoryStatus directory={directory} ko={ko} />
      <UserDirectoryPager directory={directory} ko={ko} />
    </section>
    {managed && <ManagedUserDialog c={c} user={managed} currentUserId={meta.currentUserId || ""} currentUserCanAudit={meta.currentUserCanAudit === true} currentUserRole={meta.currentUserRole || ""} onChanged={reload} onDeleted={() => { setOpened(undefined); setNotice(c.userDeleted); reload(); }} onClose={() => setOpened(undefined)} />}
  </div>, document.body);
}

type SignupRequest = { id: string; username: string; displayName: string; createdAt: string; ssoLoginId?: string };
export function UsersSettings({ c }: { c: CopySet }) {
  const ko=localeOf(c)==="ko";const[totals,setTotals]=useState<UserTotals>({storageUsedBytes:0,storageQuotaBytes:0,trashUsedBytes:0,trashQuotaBytes:0});const[manager,setManager]=useState(false);const[planManager,setPlanManager]=useState(false);const[notice,setNotice]=useState("");
  const[plans,setPlans]=useState<UsagePlan[]>([]);const[requests,setRequests]=useState<SignupRequest[]>([]);const[deciding,setDeciding]=useState("");const[revision,setRevision]=useState(0);
  const loadPlans=useCallback(()=>{void fetch("/api/plans",{cache:"no-store"}).then(async response=>{const body=await readApiResponse<Answer>(response,localeOf(c));setPlans(body.plans||[]);}).catch(error=>setNotice(error instanceof Error?error.message:String(error)));},[]);
  useEffect(()=>{fetch("/api/users?page=1",{cache:"no-store"}).then(async response=>{const body=await readApiResponse<Answer>(response,localeOf(c));if(body.totals)setTotals(body.totals);}).catch(error=>setNotice(error instanceof Error?error.message:"Unable to load users."));loadPlans();void fetch("/api/users/signups",{cache:"no-store"}).then(response=>response.ok?response.json():undefined).then(body=>body&&setRequests(body.requests)).catch(()=>undefined);},[loadPlans,revision]);
  async function decide(request:SignupRequest,accept:boolean){setDeciding(request.id);setNotice("");try{const body=await readApiResponse<Answer>(await fetch("/api/users/signups",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:request.id,accept})}),localeOf(c));setNotice(accept?(ko?`${request.displayName} 님의 가입을 허용했습니다.`:`${request.displayName} can sign in now.`):(ko?"가입 신청을 거절했습니다.":"The request was declined."));setRevision(value=>value+1);}catch(error){setNotice(error instanceof Error?error.message:String(error));}finally{setDeciding("");}}
  return <div className="settings-section users-settings"><SectionTitle icon={<Users size={19}/>} title={c.userManagement} description={c.userManagementDesc}/>
    {requests.length>0&&<section className="signup-requests"><h4><UserPlus size={15}/>{ko?`가입 신청 ${requests.length}건`:`${requests.length} sign-up request(s)`}</h4>{requests.map(request=><div key={request.id}><span className="avatar-mini" aria-hidden="true">{request.displayName.charAt(0).toUpperCase()}</span><span className="directory-user-name"><strong>{request.displayName}</strong><small>@{request.username} · {request.ssoLoginId?`SSO ${request.ssoLoginId} · `:""}{new Date(request.createdAt).toLocaleString(ko?"ko-KR":"en-US")}</small></span><button type="button" className="subtle-action" disabled={Boolean(deciding)} onClick={()=>void decide(request,false)}>{ko?"거절":"Decline"}</button><button type="button" className="save-button" disabled={Boolean(deciding)} onClick={()=>void decide(request,true)}>{ko?"허용":"Accept"}</button></div>)}</section>}
    <div className="users-launchers"><button className="user-manager-launch" onClick={()=>setManager(true)}><Users size={17}/><span>{ko?"사용자 관리 열기":"Open user management"}</span><ChevronRight size={16}/></button><button className="user-manager-launch" disabled={!plans.length} onClick={()=>setPlanManager(true)}><Gauge size={17}/><span>{ko?"사용자별 플랜 관리 열기":"Open plan assignments"}</span><ChevronRight size={16}/></button></div>
    {notice&&<p className="settings-notice" role="status">{notice}</p>}
    <div className="user-storage-overview full"><div><small>{ko?"사용자가 쓴 용량 / 약속한 용량":"Used by accounts / promised to them"}</small><strong>{storageBytesLabel(totals.storageUsedBytes+totals.trashUsedBytes)} <span>/ {storageBytesLabel(totals.storageQuotaBytes+totals.trashQuotaBytes)}</span></strong><div className="aggregate-storage-bars"><StorageUsageMeter used={totals.storageUsedBytes} total={totals.storageQuotaBytes} label={ko?"실제 저장소":"Active storage"} ko={ko}/><StorageUsageMeter used={totals.trashUsedBytes} total={totals.trashQuotaBytes} label={ko?"휴지통 저장소":"Trash storage"} ko={ko}/></div></div></div>
    <DiskUsageSection key={revision} ko={ko} reservation title={ko?"서버 디스크":"Server disks"} description={ko?"실제 디스크의 사용량과, 사용자에게 약속한 용량이 그 안에 들어가는지 보여 줍니다.":"How full the real disks are, and whether what accounts were promised fits on them."}/>
    <details className="users-credit"><summary>{ko?"여러 사용자에게 리셋권 지급":"Grant a reset credit to several users"}</summary><ResetCreditForm ko={ko} compact target={{type:"pick"}}/></details>
    {manager&&<UserManagerDialog c={c} onClose={()=>{setManager(false);setRevision(value=>value+1);}} onTotals={setTotals}/>}{planManager&&<PlanUsersDialog ko={ko} plans={plans} onClose={()=>{setPlanManager(false);setRevision(value=>value+1);}} onChanged={loadPlans}/>}</div>;
}

export function AccountSettings({ c, account, draft, setDraft, onLogout, ssoResult }: { ssoResult: string; c: CopySet; account?: AccountInfo; draft: PublicConfig; setDraft: React.Dispatch<React.SetStateAction<PublicConfig>>; onLogout: () => Promise<void> }) {
  const [currentPassword, setCurrentPassword] = useState(""); const [newPassword, setNewPassword] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState(false);
  const ko = draft.preferences.language === "ko", [sso, setSso] = useState<SsoAccount>();
  const loadSso = useCallback(() => fetch("/api/auth/sso/account", { cache: "no-store" }).then(response => response.ok ? response.json() : undefined).then(body => { if (body) setSso(body); }).catch(() => undefined), []);
  useEffect(() => { void loadSso(); }, [loadSso]);
  // An account made through SSO has no password yet: the person confirms themselves there instead of typing the current one.
  const first = sso?.hasPassword === false;
  async function change(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    try {
      const body = await readApiResponse<{ first?: boolean }>(await fetch("/api/auth/password", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword, newPassword }) }), localeOf(c));
      if (body.first) { setNewPassword(""); setNotice(ko ? `비밀번호를 설정했습니다. 사용자 이름 ${account?.username}(으)로도 로그인할 수 있습니다.` : `Password set. You can also sign in as ${account?.username}.`); await loadSso(); }
      else { setNotice(c.passwordChanged); window.setTimeout(() => void onLogout(), 800); }
    }
    catch (error) { setNotice(error instanceof Error ? error.message : "Unable to change password."); }
    finally { setBusy(false); }
  }
  return <div className="settings-section"><SectionTitle icon={<UserRound size={19} />} title={account?.displayName || c.account} description={`@${account?.username || ""} · ${account?.role || ""}`} /><div className="account-card"><label className="field"><span>{c.displayName}</span><input value={draft.profile.name} onChange={(event) => setDraft((current) => ({ ...current, profile: { name: event.target.value } }))} /></label></div>
    {sso && <AccountSso ko={ko} sso={sso} result={ssoResult} onChanged={setSso} reload={loadSso} />}
    <form className="account-card" onSubmit={change}>{first ? <div className="account-sso-text"><strong>{ko ? "비밀번호 설정" : "Set a password"}</strong><small>{sso.confirmed ? (ko ? "SSO로 본인 확인을 마쳤습니다. 10분 안에 새 비밀번호를 정해 주세요." : "You are confirmed with SSO. Choose a new password within 10 minutes.") : (ko ? "SSO로만 로그인하는 계정입니다. 비밀번호를 정해 두면 SSO를 쓸 수 없을 때도 로그인할 수 있습니다." : "This account signs in with SSO only. With a password you can also sign in when SSO is not available.")}</small></div> : <label className="field"><span>{c.currentPassword}</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required /></label>}
      {first && !sso.confirmed ? sso.available && <SsoButton start={{ kind: "confirm" }} label={ko ? "SSO로 본인 확인" : "Confirm with SSO"} ko={ko} className="secondary-button sso-button" onDone={() => void loadSso()} onError={setNotice} /> : <><label className="field"><span>{c.newPassword}</span><input type="password" autoComplete="new-password" minLength={8} value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required /></label><button className="save-button" disabled={busy}>{first ? (ko ? "비밀번호 설정" : "Set password") : c.changePassword}</button></>}{notice && <small className="settings-notice">{notice}</small>}</form><button className="sign-out-button" onClick={() => void onLogout()}><LogOut size={16} />{c.signOut}</button></div>;
}
