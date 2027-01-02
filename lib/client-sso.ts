import { isNativeShell } from "./native-bridge";
import { ssoMessage } from "./sso-messages";

/** Starts SSO from the page: a normal move to the SSO server, or for the mobile app a sign-in in the system browser. */
export type SsoStart = { kind: "login" | "link" | "confirm"; back?: string; query?: string };

/** The short code both the app and the browser show, so that nobody approves somebody else's sign-in. */
export const handoffCode = (app: string) => { const text = app.replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 6); return `${text.slice(0, 3)} ${text.slice(3)}`; };

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** `ready` is the prepared secret: the browser window must open while the tap is still being handled. */
export type Handoff = { secret: string; app: string };
export async function prepareHandoff(): Promise<Handoff | undefined> {
  if (!isNativeShell() || !crypto.subtle) return undefined;
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  return { secret, app: base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)))) };
}
export const openHandoff = (handoff: Handoff, kind: SsoStart["kind"]) => { window.open(`/api/auth/sso/start?app=${handoff.app}&kind=${kind}`, "_blank"); };
/** Waits for the approval in the browser. Resolves with the result's code, or rejects with an error code as message. */
export async function awaitHandoff(handoff: Handoff, signal: AbortSignal): Promise<string> {
  // The server knows the sign-in from the moment the browser opened its page. If it stops knowing it (it was restarted),
  // no answer will come any more.
  let known = false;
  for (const until = Date.now() + 15 * 60_000; Date.now() < until;) {
    await new Promise(resolve => setTimeout(resolve, 2000));
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
    // While the browser is in front, the app may be asleep and a request may fail: that is no answer.
    const response = await fetch("/api/auth/sso/app", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret: handoff.secret }), signal }).catch(() => undefined);
    if (signal.aborted) throw new DOMException("Stopped", "AbortError");
    if (!response || response.status >= 500) continue;
    const body = await response.json().catch(() => ({})) as { code?: string; error?: string; known?: boolean };
    if (response.status === 202) { if (known && body.known === false) throw new Error("expired"); known ||= body.known === true; continue; }
    if (!response.ok) throw new Error(body.error || "failed");
    return body.code || "";
  }
  throw new Error("expired");
}

export async function goToSso({ kind, back, query }: SsoStart, ko: boolean) {
  if (kind === "login") { window.location.assign(`/api/auth/sso/start?return=${encodeURIComponent(back || "/")}`); return; }
  const response = await fetch("/api/auth/sso/start", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, query }) }), body = await response.json();
  if (!response.ok) throw new Error(body.code === "address" ? (ko ? body.error : `SSO works at ${body.address}. Open NeuralNetUI there.`) : body.code ? ssoMessage(body.code, ko) : body.error);
  window.location.assign(body.url);
}
