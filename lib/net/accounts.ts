import { db } from "../database.ts";

/** Administrators may reach their own network through NeuralNetUI; nobody else may. Read each time, so a change of role counts at once. */
export function mayReachPrivateNetwork(userId: string) {
  const role = (db.prepare("SELECT role FROM users WHERE id = ?").get(userId) as { role: string } | undefined)?.role;
  return role === "admin" || role === "superadmin";
}
