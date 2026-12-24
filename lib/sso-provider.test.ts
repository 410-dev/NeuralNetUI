import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ssoMessage, ssoResultPlace } from "./sso-messages.ts";

const data = process.env.NEURAL_CHAT_DATA_DIR = await mkdtemp(path.join(os.tmpdir(), "neural-sso-provider-test-"));
const sso = await import("./sso-provider.ts");
const { db } = await import("./database.ts");
const { linkIdentity, applyRole, identityOf, unlinkIdentity } = await import("./sso-identity.ts");

test("sealed values open only for their purpose, unchanged, with this server's key", async () => {
  const sealed = sso.seal({ a: 1 }, "flow");
  assert.deepEqual(sso.unseal(sealed, "flow"), { a: 1 });
  assert.equal(sso.unseal(sealed, "proof"), undefined);
  assert.equal(sso.unseal(`${sealed.slice(0, -3)}AAA`, "flow"), undefined);
  assert.equal(sso.unseal("", "flow"), undefined);
  assert.equal((await stat(path.join(data, "sso.key"))).mode & 0o777, 0o600);
  assert.equal((await readFile(path.join(data, "sso.key"))).length, 32);
  await rm(path.join(data, "sso.key")); assert.equal(sso.unseal(sealed, "flow"), undefined);
});

test("addresses are normalized, and only HTTPS leaves this computer", () => {
  assert.equal(sso.webAddress(" auth.example.com/ ", "SSO"), "https://auth.example.com");
  assert.equal(sso.webAddress("http://localhost:3000/", "SSO"), "http://localhost:3000");
  assert.equal(sso.webAddress("http://10.0.0.5:8480", "SSO", { anyHttp: true }), "http://10.0.0.5:8480");
  for (const wrong of ["", "http://auth.example.com", "javascript:alert(1)", "https://user:pass@auth.example.com", "https://auth.example.com/?x=1"]) assert.throws(() => sso.webAddress(wrong, "SSO"), sso.SsoError, wrong);
  assert.deepEqual(sso.originList(["https://a.example/", "a.example", "https://b.example/path"]), ["https://a.example", "https://b.example"]);
  assert.throws(() => sso.originList([]), sso.SsoError);
});

test("the group takes back only the role it gave", () => {
  const stamp = new Date().toISOString(), person = (tenantId: string, groups: string[]) => ({ issuer: "https://i", subject: "s", sid: "", loginId: "l", username: "", name: "", tenantId, tenantName: "", groups, signedInAt: 0 }), role = () => (db.prepare("SELECT role FROM users WHERE id = 'u'").get() as { role: string }).role;
  db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, created_at, updated_at) VALUES ('u', 'u', 'x', 'u', 'user', ?, ?)").run(stamp, stamp);
  const settings = { ...sso.NO_SSO, adminGroup: "admins", adminTenantId: "t1" };
  linkIdentity("u", person("t1", []));
  applyRole("u", person("t2", ["admins"]), settings); assert.equal(role(), "user");
  applyRole("u", person("t1", ["admins"]), settings); assert.equal(role(), "admin");
  applyRole("u", person("t1", []), settings); assert.equal(role(), "user");
  db.prepare("UPDATE users SET role = 'admin' WHERE id = 'u'").run();
  applyRole("u", person("t1", ["admins"]), settings); applyRole("u", person("t1", []), settings); assert.equal(role(), "admin", "made one here");
  db.prepare("UPDATE users SET role = 'user' WHERE id = 'u'").run(); applyRole("u", person("t1", ["admins"]), settings); unlinkIdentity("u"); assert.deepEqual([role(), identityOf("u")], ["user", undefined]);
});

test("every result has a text and a place", () => {
  assert.notEqual(ssoMessage("unlinked", true), ssoMessage("failed", true)); assert.equal(ssoMessage("whatever", false), ssoMessage("failed", false));
  assert.deepEqual([ssoResultPlace("connect-failed"), ssoResultPlace("linked")], ["policies", "account"]);
});
