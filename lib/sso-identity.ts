import { db } from "./database.ts";
import { seal, SsoError, type SsoPerson, type SsoSettings } from "./sso-provider.ts";

/** Which SSO person an account belongs to. By (issuer, subject) only: names and addresses change hands. */
export type Identity = { user_id: string; issuer: string; subject: string; login_id: string; tenant_id: string; tenant_name: string; refresh_token: string | null; active: number; role_from_sso: number; linked_at: string; last_sign_in_at: string | null; checked_at: string | null };
/** What a waiting sign-up remembers of the person. */
export type LinkedPerson = Pick<SsoPerson, "issuer" | "subject" | "loginId" | "tenantId" | "tenantName">;

const now = () => new Date().toISOString();
export const identityOf = (userId: string) => db.prepare("SELECT * FROM sso_identities WHERE user_id = ?").get(userId) as Identity | undefined;
export const identityFor = (issuer: string, subject: string) => db.prepare("SELECT * FROM sso_identities WHERE issuer = ? AND subject = ?").get(issuer, subject) as Identity | undefined;
export const ssoLoginOf = (value: string | null | undefined) => { try { return value ? String((JSON.parse(value) as LinkedPerson).loginId) : undefined; } catch { return undefined; } };

export function linkIdentity(userId: string, person: LinkedPerson) {
  const owner = identityFor(person.issuer, person.subject);
  if (owner && owner.user_id !== userId) throw new SsoError("taken", "이 SSO 계정은 이미 다른 계정에 연결되어 있습니다.");
  // Another person than before: what the old one's SSO session opened, and a role it gave, end with the link.
  if (!owner && identityOf(userId)) unlinkIdentity(userId);
  db.prepare("INSERT INTO sso_identities(user_id, issuer, subject, login_id, tenant_id, tenant_name, linked_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET login_id = excluded.login_id, tenant_id = excluded.tenant_id, tenant_name = excluded.tenant_name")
    .run(userId, person.issuer, person.subject, person.loginId, person.tenantId, person.tenantName, now());
}

export function unlinkIdentity(userId: string) {
  db.transaction(() => {
    const identity = identityOf(userId);
    if (!identity) return;
    if (identity.role_from_sso) demote(userId);
    db.prepare("DELETE FROM sso_identities WHERE user_id = ?").run(userId);
  })();
}

/** Notes that the SSO server just vouched for this person. */
export function refreshIdentity(userId: string, person: SsoPerson, refreshToken: string, signedIn: boolean) {
  db.prepare("UPDATE sso_identities SET login_id = ?, tenant_id = ?, tenant_name = ?, refresh_token = COALESCE(?, refresh_token), active = 1, checked_at = ?, last_sign_in_at = CASE WHEN ? THEN ? ELSE last_sign_in_at END WHERE user_id = ?")
    .run(person.loginId, person.tenantId, person.tenantName, refreshToken ? seal(refreshToken, "refresh-token") : null, now(), signedIn ? 1 : 0, now(), userId);
}

const audit = (userId: string, action: string) => db.prepare("INSERT INTO admin_audit_log(actor_user_id, target_user_id, action, detail, created_at) VALUES (?, ?, ?, NULL, ?)").run(userId, userId, action, now());
function demote(userId: string) {
  if (db.prepare("UPDATE users SET role = 'user', audit_enabled = 0, updated_at = ? WHERE id = ? AND role = 'admin'").run(now(), userId).changes) audit(userId, "sso.role.user");
  db.prepare("UPDATE sso_identities SET role_from_sso = 0 WHERE user_id = ?").run(userId);
}
/**
 * The administrator group gives the role and takes back only what it gave: an administrator made here stays one, and
 * the super administrator is never touched.
 */
export function applyRole(userId: string, person: SsoPerson, settings: SsoSettings) {
  const member = Boolean(settings.adminGroup && settings.adminTenantId) && person.tenantId === settings.adminTenantId && person.groups.includes(settings.adminGroup);
  db.transaction(() => {
    const identity = identityOf(userId);
    if (!identity) return;
    if (!member && identity.role_from_sso) demote(userId);
    if (member && db.prepare("UPDATE users SET role = 'admin', updated_at = ? WHERE id = ? AND role = 'user'").run(now(), userId).changes) {
      db.prepare("UPDATE sso_identities SET role_from_sso = 1 WHERE user_id = ?").run(userId);
      audit(userId, "sso.role.admin");
    }
  })();
}

/** Everyone signed in through a server this workspace no longer trusts, except the session that is making the change. */
export const endIssuerSessions = (issuer: string, exceptSessionId = "") => db.prepare("DELETE FROM sessions WHERE id <> ? AND id IN (SELECT session_id FROM sso_sessions WHERE issuer = ?)").run(exceptSessionId, issuer).changes;
export const endSsoSessions = (issuer: string, { sid, subject }: { sid?: string; subject?: string }) => sid
  ? db.prepare("DELETE FROM sessions WHERE id IN (SELECT session_id FROM sso_sessions WHERE issuer = ? AND sid = ?)").run(issuer, sid).changes
  : db.prepare("DELETE FROM sessions WHERE id IN (SELECT session_id FROM sso_sessions WHERE issuer = ? AND subject = ?)").run(issuer, subject || "").changes;
