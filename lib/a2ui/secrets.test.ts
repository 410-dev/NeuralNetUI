import assert from "node:assert/strict";
import test from "node:test";
import { emptySurface, type SurfaceState } from "./runtime.ts";
import { withoutSecrets, withSurfaceSecrets } from "./secrets.ts";

const field = (id: string, path: string, variant = "obscured") => ({ id, component: "TextField", label: id, variant, value: { "@path": path } });
const surface = (components: ReturnType<typeof field>[], dataModel: SurfaceState["dataModel"] = {}): SurfaceState => ({ ...emptySurface("s"), components: Object.fromEntries(components.map(item => [item.id, item])), dataModel });

test("what a password field holds is left out of the copy kept in the browser", () => {
  const login = surface([field("user", "/login/user", "shortText"), field("pw", "/login/pw")]);
  const kept = withoutSecrets(login, { login: { user: "me", pw: "hunter2" } });
  assert.ok(!JSON.stringify(kept).includes("hunter2"));
  assert.deepEqual(withSurfaceSecrets(login, kept), { login: { user: "me", pw: "" } });
});

test("password fields in a list template are left out of every row, and rows keep their place", () => {
  const rows = surface([field("pin", "pin"), field("name", "name", "shortText")], { cards: [{ name: "", pin: "given" }, { name: "" }] });
  const kept = withoutSecrets(rows, { cards: [{ name: "a", pin: "1111" }, { name: "b", pin: "2222" }] });
  assert.ok(!/1111|2222/.test(JSON.stringify(kept)));
  assert.deepEqual(withSurfaceSecrets(rows, kept), { cards: [{ name: "a", pin: "given" }, { name: "b", pin: "" }] });
});

test("a password field bound to the whole model keeps nothing", () => {
  assert.equal(withoutSecrets(surface([field("all", "/")]), "hunter2"), null);
});
