/** What the person reads after coming back from the SSO server. The codes come from lib/sso.ts. */
const TEXT: Record<string, [string, string]> = {
  linked: ["SSO 계정을 연결했습니다. 다음부터 SSO로 로그인할 수 있습니다.", "Your SSO account is connected. You can sign in with it from now on."],
  confirmed: ["SSO로 확인했습니다. 새 비밀번호를 입력해 주세요.", "Confirmed with SSO. Enter your new password."],
  unlinked: ["이 SSO 계정에 연결된 계정이 없습니다. 사용자 이름과 비밀번호로 로그인한 뒤 설정 > 계정에서 SSO를 연결해 주세요. 계정이 없다면 관리자에게 문의해 주세요.", "No account here is connected to this SSO account. Sign in with your username and password, then connect SSO in Settings > Account. If you have no account, ask an administrator."],
  requested: ["가입을 신청했습니다. 관리자가 허용하면 SSO로 로그인할 수 있습니다.", "Your request was sent. Once an administrator accepts it, you can sign in with SSO."],
  waiting: ["가입 신청을 확인하는 중입니다. 관리자가 허용하면 로그인할 수 있습니다.", "Your sign-up is waiting for an administrator."],
  full: ["가입 신청이 너무 많이 쌓여 있습니다. 관리자에게 문의해 주세요.", "Too many sign-ups are waiting. Ask an administrator."],
  taken: ["이 SSO 계정은 이미 다른 계정에 연결되어 있습니다.", "This SSO account is already connected to another account."],
  "other-account": ["지금 로그인한 계정에 연결된 SSO 계정이 아닙니다.", "This is not the SSO account connected to your account."],
  stale: ["SSO에서 비밀번호를 다시 입력해야 합니다. 다시 시도해 주세요.", "The SSO server did not ask you to sign in again. Please try once more."],
  denied: ["SSO 로그인이 취소되었거나 이 앱을 쓸 권한이 없습니다.", "The SSO sign-in was cancelled, or you have no access to this app."],
  expired: ["로그인 시간이 지났습니다. 다시 시도해 주세요.", "The sign-in took too long. Please try again."],
  busy: ["로그인 시도가 너무 많습니다. 잠시 뒤에 다시 시도해 주세요.", "Too many sign-ins are open. Try again in a moment."],
  unavailable: ["SSO 서버에 연결할 수 없습니다. 잠시 뒤에 다시 시도하거나 비밀번호로 로그인해 주세요.", "The SSO server cannot be reached. Try again later or use your password."],
  off: ["SSO 로그인이 꺼져 있습니다.", "Signing in with SSO is switched off."],
  failed: ["SSO 로그인을 마치지 못했습니다. 다시 시도해 주세요.", "The SSO sign-in could not be completed. Please try again."],
  connected: ["SSO 서버에 연결하고 SSO 로그인을 켰습니다.", "Connected to the SSO server. Signing in with SSO is on."],
  "connect-denied": ["SSO에서 연결을 취소했습니다.", "The connection was cancelled at the SSO server."],
  "connect-expired": ["연결 시간이 지났습니다. 다시 시도해 주세요.", "The connection took too long. Please try again."],
  "connect-failed": ["SSO 서버에 연결하지 못했습니다. 주소를 확인하고 다시 시도해 주세요.", "Could not connect to the SSO server. Check the address and try again."],
};
export const ssoMessage = (code: string, ko: boolean) => (TEXT[code] || TEXT.failed)[ko ? 0 : 1];
/** Results that belong to a settings page rather than the sign-in screen. */
export const ssoResultPlace = (code: string): "policies" | "account" => code.startsWith("connect") ? "policies" : "account";
export const isGoodSsoResult = (code: string) => ["linked", "confirmed", "connected", "requested"].includes(code);
