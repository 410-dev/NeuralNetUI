import { db } from "./database.ts";

/** What an account without a password has in its place: nothing that any password matches. */
export const NO_PASSWORD = "none";
export const hasPassword = (userId: string) => Boolean(db.prepare("SELECT 1 FROM users WHERE id = ? AND password_hash LIKE 'scrypt$%'").get(userId));

/**
 * Whether an account's own work must stand still: it signs in through SSO only, and the SSO server no longer lets the
 * person in. Their agent and the apps they connected to a computer stop until they can sign in again.
 */
export const accountPaused = (userId: string) => Boolean(db.prepare("SELECT 1 FROM sso_identities i JOIN users u ON u.id = i.user_id WHERE i.user_id = ? AND i.active = 0 AND u.password_hash NOT LIKE 'scrypt$%'").get(userId));
