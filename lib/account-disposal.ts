import { disposeObscuraAccount } from "./obscura";
import { disposeConversationTools } from "./tools";
import { removePersonalYoutubeCookies } from "./youtube";

/**
 * What a deleted account leaves on disk besides its uploads: browsers that still run for its chats, the site logins in
 * their profiles, and the cookie file earlier releases kept per account. Collect the chats before they are deleted.
 */
export async function releaseAccountFiles(userId: string, conversationIds: string[]) {
  await disposeConversationTools(userId, conversationIds);
  await Promise.all([disposeObscuraAccount(userId), removePersonalYoutubeCookies(userId)]);
}
