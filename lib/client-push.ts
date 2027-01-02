import { isNativeShell, nativePush } from "./native-bridge";

/** What the server knows this browser or app by for notifications, as far as it has any. */
export async function pushDevice(): Promise<{ nativeToken?: string; subscription?: PushSubscription }> {
  try {
    if (isNativeShell()) return { nativeToken: (await nativePush("status", 3000)).token };
    const registration = await navigator.serviceWorker?.getRegistration();
    return { subscription: await registration?.pushManager?.getSubscription() ?? undefined };
  } catch { return {}; }
}
