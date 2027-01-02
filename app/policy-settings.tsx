"use client";

import { Building2, HardDrive, KeyRound, ScrollText, Share2, UserPlus } from "lucide-react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { DEFAULT_POLICIES, effectivePolicies, type SignupMode, type WorkspacePolicies } from "@/lib/policies";
import type { PublicConfig } from "@/lib/types";
import { SectionTitle } from "./section-title";
import { SsoSettings } from "./sso-settings";

export function Rule({ title, help, on, note, disabled = false, onChange }: { title: string; help: string; on: boolean; note?: ReactNode; disabled?: boolean; onChange: (value: boolean) => void }) {
  return <div className="general-setting-card general-toggle-card"><div><strong>{title}</strong><small>{help}</small>{note}</div><button type="button" role="switch" aria-checked={on} aria-label={title} disabled={disabled} className={`toggle ${on ? "on" : ""}`} onClick={() => onChange(!on)}><i /></button></div>;
}
const Group = ({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) => <div className="settings-group policy-group" data-subpage={title}><h4>{icon}{title}</h4>{children}</div>;

/** Workspace rules that hold for every account. */
export function PolicySettings({ ko, draft, setDraft, ssoResult }: { ssoResult: string; ko: boolean; draft: PublicConfig; setDraft: Dispatch<SetStateAction<PublicConfig>> }) {
  const policies = { ...DEFAULT_POLICIES, ...draft.policies }, effective = effectivePolicies(draft);
  const patch = (value: Partial<WorkspacePolicies>) => setDraft(current => ({ ...current, policies: { ...DEFAULT_POLICIES, ...current.policies, ...value } }));
  /** A rule that follows organization mode until it is set by hand. */
  const following = (key: "allowChatExport" | "allowStorageExport" | "allowStorageDownload", title: string, help: string) => <Rule title={title} help={help} on={effective[key]} onChange={value => patch({ [key]: value })}
    note={policies[key] === null ? <small className="policy-note">{draft.organizationMode ? (ko ? "조직 모드의 기본값(꺼짐)을 따르는 중" : "Following organization mode's default (off)") : (ko ? "기본값(켜짐)을 따르는 중. 조직 모드를 켜면 꺼집니다." : "Following the default (on). Organization mode turns it off.")}</small> : <button type="button" className="policy-reset" onClick={() => patch({ [key]: null })}>{ko ? "기본값 따르기" : "Follow the default"}</button>} />;
  const signups: Array<{ id: SignupMode; label: string; help: string }> = [
    { id: "blocked", label: ko ? "차단" : "Closed", help: ko ? "관리자가 계정을 만들어 줘야 합니다. 로그인 화면에 가입 버튼이 없습니다." : "An administrator creates every account. The sign-in page has no sign-up button." },
    { id: "request", label: ko ? "신청 후 승인" : "By request", help: ko ? "누구나 신청할 수 있고, 관리자가 사용자 설정에서 허용해야 로그인할 수 있습니다." : "Anyone may ask; an administrator accepts them in the user settings before they can sign in." },
    { id: "open", label: ko ? "자동 허용" : "Open", help: ko ? "주소를 아는 사람은 누구나 바로 가입해 첫 번째 플랜으로 사용할 수 있습니다. 공개 주소에서는 주의하세요." : "Anyone who knows the address can sign up and start on the first plan at once. Be careful on a public address." }];
  return <div className="settings-section policy-settings"><SectionTitle icon={<ScrollText size={19} />} title={ko ? "정책" : "Policies"} description={ko ? "모든 사용자에게 적용되는 규칙입니다. 내보내기와 다운로드 제한은 관리자 계정에는 적용되지 않습니다." : "Rules for every account. Limits on exporting and downloading do not apply to administrators."} />
    <Group icon={<Building2 size={15} />} title={ko ? "조직" : "Organization"}><Rule title={ko ? "조직 모드" : "Organization mode"} help={ko ? "입력창 아래에 조직 관리자가 대화를 볼 수 있다는 안내를 표시하고, 감사 권한이 있는 관리자가 사유 없이 기록을 열람할 수 있습니다. 아래 내보내기와 다운로드의 기본값도 꺼집니다." : "Tells people under the composer that administrators can see conversations, and lets auditors open records without giving a reason. Exporting and downloading below are off by default."} on={draft.organizationMode === true} disabled={draft.account?.role !== "superadmin"}
      note={draft.account?.role !== "superadmin" ? <small className="policy-note">{ko ? "최고 관리자만 바꿀 수 있습니다." : "Only the superadmin can change this."}</small> : undefined} onChange={value => setDraft(current => ({ ...current, organizationMode: value }))} /></Group>
    <Group icon={<HardDrive size={15} />} title={ko ? "저장소" : "Storage"}>
      <Rule title={ko ? "채팅도 저장소 용량에 포함" : "Count chats toward storage"} help={ko ? "채팅이 차지하는 크기도 사용자의 저장소 할당량에서 뺍니다. 할당량이 가득 차면 파일이나 채팅을 지울 때까지 새 메시지를 보낼 수 없습니다." : "The size of chats counts toward each account's quota. When it is full, new messages wait until files or chats are deleted."} on={policies.chatsCountTowardStorage} onChange={value => patch({ chatsCountTowardStorage: value })} />
      <Rule title={ko ? "휴지통 보기 허용" : "Let people see their trash"} help={ko ? "사용자가 저장소 관리에서 삭제한 파일과 채팅을 보고 복원할 수 있습니다. 보존 기간이 지나면 사라집니다." : "People can see and restore files and chats they deleted, from the storage manager, until the retention period ends."} on={policies.showTrash} onChange={value => patch({ showTrash: value })} /></Group>
    <Group icon={<Share2 size={15} />} title={ko ? "내보내기와 다운로드" : "Exports and downloads"}>
      {following("allowChatExport", ko ? "채팅 내보내기 허용" : "Allow exporting chats", ko ? "사용자가 자기 채팅을 파일로 내보낼 수 있습니다." : "People can export their own chats as files.")}
      {following("allowStorageExport", ko ? "개인 저장소 내보내기 허용" : "Allow exporting storage", ko ? "사용자가 개인 백업으로 저장소를 통째로 내보낼 수 있습니다. 개인 백업에는 채팅도 들어 있어 채팅 내보내기도 허용해야 만들 수 있습니다." : "People can export their whole storage with a personal backup. It contains chats too, so exporting chats must also be allowed.")}
      {following("allowStorageDownload", ko ? "저장소 파일 다운로드 허용" : "Allow downloading stored files", ko ? "사용자가 저장소의 파일을 내려받을 수 있습니다. 끄면 앱 안에서 보기만 할 수 있습니다." : "People can download files from their storage. When off, they can only view them in the app.")}</Group>
    <Group icon={<UserPlus size={15} />} title={ko ? "가입" : "Sign-up"}><div className="general-setting-card segmented-setting"><div><strong>{ko ? "가입 방식" : "Who can sign up"}</strong><small>{signups.find(item => item.id === policies.signup)?.help}</small></div><div className="segmented-control" role="radiogroup" aria-label={ko ? "가입 방식" : "Who can sign up"}>{signups.map(item => <button key={item.id} type="button" role="radio" aria-checked={policies.signup === item.id} className={policies.signup === item.id ? "active" : ""} onClick={() => patch({ signup: item.id })}>{item.label}</button>)}</div></div></Group>
    <Group icon={<KeyRound size={15} />} title={ko ? "SSO 로그인" : "Single sign-on"}><SsoSettings ko={ko} result={ssoResult} /></Group>
  </div>;
}
