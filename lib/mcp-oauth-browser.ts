import { randomBytes } from "node:crypto";
import { cookieValue } from "./auth";
import { OAUTH_SIGN_IN_MS } from "./mcp-oauth";
import { seal, unseal } from "./sso-provider";

/**
 * Which browser started an MCP sign-in, as for SSO (lib/sso.ts): a sealed, short-lived cookie. SameSite=Lax, because the
 * provider sends the person back from another site. Sign-ins started side by side share it.
 */
const COOKIE = "nnui_mcp_oauth", PURPOSE = "mcp-oauth";
type Sealed = { secret: string; expires: number };

export function returningBrowser(request: Request): string | null {
  const value = unseal<Sealed>(cookieValue(request, COOKIE), PURPOSE);
  return value && value.expires > Date.now() ? value.secret : null;
}

export function signInBrowser(request: Request, redirectUri: string) {
  const secret = returningBrowser(request) || randomBytes(32).toString("base64url");
  const sealed = seal({ secret, expires: Date.now() + OAUTH_SIGN_IN_MS } satisfies Sealed, PURPOSE);
  return { secret, cookie: `${COOKIE}=${sealed}; Path=/api/mcp-connections; HttpOnly; SameSite=Lax; Max-Age=${OAUTH_SIGN_IN_MS / 1000}${redirectUri.startsWith("https:") ? "; Secure" : ""}` };
}
