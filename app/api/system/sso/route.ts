import { AuthError, authErrorResponse, logAdminAudit, requireAdmin, sessionIdOf, type AuthUser } from "@/lib/auth";
import { db } from "@/lib/database";
import { flowCookie } from "@/lib/sso";
import { endIssuerSessions, identityOf } from "@/lib/sso-identity";
import { beginConnect, CALLBACK_PATH, checkProvider, connectTo, isBroken, isConnected, LOGOUT_PATH, NO_SSO, originList, readSso, reason, seal, SsoError, webAddress, writeSso, type SsoSettings } from "@/lib/sso-provider";
import { publicOrigin } from "@/lib/vm-installer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function view(actor: AuthUser, request: Request) {
  const { clientSecret: _secret, ...settings } = readSso(), all = readSso(), mine = identityOf(actor.id);
  const count = (sql: string) => (db.prepare(sql).get(all.issuer) as { count: number }).count;
  return {
    ...settings, connected: isConnected(all), broken: isBroken(all), canEdit: actor.role === "superadmin", origin: publicOrigin(request),
    linked: count("SELECT COUNT(*) AS count FROM sso_identities WHERE issuer = ?"),
    ssoOnly: count("SELECT COUNT(*) AS count FROM sso_identities i JOIN users u ON u.id = i.user_id WHERE i.issuer = ? AND u.password_hash NOT LIKE 'scrypt$%'"),
    myTenant: mine?.issuer === all.issuer && mine.tenant_id ? { id: mine.tenant_id, name: mine.tenant_name } : null,
    paths: { callback: CALLBACK_PATH, logout: LOGOUT_PATH },
  };
}
export type SsoAdminView = ReturnType<typeof view>;

export async function GET(request: Request) {
  try { return Response.json(view(requireAdmin(request), request), { headers: { "Cache-Control": "no-store" } }); } catch (error) { return authErrorResponse(error); }
}

/** Only the super administrator: whoever chooses the SSO server decides who can be whom here. */
export async function POST(request: Request) {
  try {
    const actor = requireAdmin(request);
    if (actor.role !== "superadmin") throw new AuthError("최고 관리자만 SSO 연동을 바꿀 수 있습니다.", 403);
    const before = readSso().issuer, body = await request.json() as Record<string, unknown>, headers = new Headers({ "Cache-Control": "no-store" });
    const address = () => ({ issuer: webAddress(body.issuer, "SSO"), internalUrl: body.internalUrl ? webAddress(body.internalUrl, "SSO 내부", { anyHttp: true }) : "", origins: originList(body.origins) });
    if (body.action === "connect") {
      const origin = publicOrigin(request), input = address();
      if (!input.origins.includes(origin)) throw new AuthError(`지금 접속한 주소(${origin})도 NeuralNetUI 주소에 넣어 주세요. 승인한 뒤 이 주소로 돌아옵니다.`, 400);
      const { url, request: started } = beginConnect({ ...input, origin });
      headers.append("Set-Cookie", flowCookie({ ...started, connecting: true, sessionId: sessionIdOf(request) }, origin));
      return Response.json({ url }, { headers });
    }
    if (body.action === "manual") {
      const clientId = String(body.clientId || "").trim(), secret = String(body.clientSecret || "").trim(), input = address();
      if (!clientId || !secret || clientId.length > 300 || secret.length > 1000) throw new AuthError("클라이언트 ID와 비밀값을 입력해 주세요.", 400);
      const server = { ...input, clientId, clientSecret: seal(secret, "client-secret"), status: "active" as const };
      await checkProvider({ ...readSso(), ...server }).catch(error => { throw new AuthError(`SSO 서버의 정보를 읽지 못했습니다. 주소를 확인해 주세요. (${reason(error)})`, 400); });
      connectTo(server);
    } else if (body.action === "update") {
      const patch: Partial<SsoSettings> = {};
      if (typeof body.enabled === "boolean") { if (body.enabled && (!isConnected(readSso()) || isBroken(readSso()))) throw new AuthError("먼저 SSO 서버에 연결해 주세요.", 409); patch.enabled = body.enabled; }
      if (["blocked", "request", "open"].includes(String(body.newcomers))) patch.newcomers = body.newcomers as SsoSettings["newcomers"];
      if (typeof body.adminGroup === "string") {
        const group = body.adminGroup.trim().slice(0, 200), mine = identityOf(actor.id);
        if (group && (mine?.issuer !== readSso().issuer || !mine.tenant_id)) throw new AuthError("먼저 설정 > 계정에서 내 계정을 SSO에 연결해 주세요. 그 계정이 속한 테넌시의 그룹만 인정합니다.", 409);
        Object.assign(patch, group ? { adminGroup: group, adminTenantId: mine!.tenant_id, adminTenantName: mine!.tenant_name } : { adminGroup: "", adminTenantId: "", adminTenantName: "" });
      }
      writeSso(patch);
    } else if (body.action === "disconnect") writeSso(NO_SSO);
    else throw new AuthError("지원하지 않는 작업입니다.", 400);
    if (before && readSso().issuer !== before) endIssuerSessions(before, sessionIdOf(request));
    const { action, enabled, newcomers, adminGroup, issuer } = body;
    logAdminAudit(actor.id, actor.id, `sso.${String(action)}`, JSON.stringify({ enabled, newcomers, adminGroup, issuer }));
    return Response.json(view(actor, request), { headers });
  } catch (error) {
    if (error instanceof SsoError) return Response.json({ error: error.message }, { status: 400 });
    return authErrorResponse(error);
  }
}
