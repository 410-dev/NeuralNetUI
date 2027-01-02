import assert from "node:assert/strict";
import test from "node:test";
import { request } from "./testing/app-loader.ts";

const auth = await import("./auth.ts");
const detect = await import("../app/api/models/detect/route.ts");
const status = await import("../app/api/models/status/route.ts");
const { CONNECTION_DRIVERS, DRIVER_DEFAULT_URLS } = await import("./connection-drivers.ts");

const cookie = auth.createSession(await auth.createFirstUser({ username: "root", password: "Correct-Horse-1" }), request("/")).split(";")[0];
const variables = { openai: "OPENAI_API_KEY", google: "GEMINI_API_KEY", anthropic: "ANTHROPIC_API_KEY", lmf: "LMF_API_KEY", basalt: "BASALT_API_KEY", strata: "STRATA_API_KEY" };
for (const [driver, name] of Object.entries(variables)) process.env[name] = `key-of-${driver}`;

test("every kind of server gets its own key from the environment, never another's", async () => {
  assert.deepEqual([...CONNECTION_DRIVERS].sort(), Object.keys(DRIVER_DEFAULT_URLS).sort());
  const real = globalThis.fetch, seen: string[] = [];
  globalThis.fetch = async (_url, init) => { const headers = new Headers(init?.headers); seen.push(headers.get("authorization") || headers.get("x-api-key") || ""); return Response.json({ data: [{ id: "auto" }], models: [] }); };
  try {
    for (const driver of Object.keys(variables)) {
      const baseUrl = DRIVER_DEFAULT_URLS[driver as keyof typeof DRIVER_DEFAULT_URLS]; seen.length = 0;
      const answer = await (await detect.POST(request("/", { method: "POST", cookie, body: { id: driver, driver, baseUrl } }))).json();
      await status.POST(request("/", { method: "POST", cookie, body: { connections: [{ id: driver, driver, baseUrl }] } }));
      assert.ok(seen.length >= 2 && seen.every(key => key.endsWith(`key-of-${driver}`)), `${driver}: ${seen}`);
      assert.equal(answer.models[0].routerModel, driver === "lmf" ? true : undefined);
    }
    // An address that is only being typed may be somebody else's server: it gets no key, and the page can say why.
    seen.length = 0;
    const draft = { id: "new", driver: "openai", baseUrl: "http://half-typed.invalid/v1" };
    await detect.POST(request("/", { method: "POST", cookie, body: draft })); await status.POST(request("/", { method: "POST", cookie, body: { connections: [{ ...draft, backupUrls: ["http://other.invalid/v1"] }] } }));
    assert.ok(seen.length >= 3); assert.deepEqual([...new Set(seen)], [""]);
    seen.length = 0;
    for (const body of [{ driver: "nonsense", baseUrl: "http://x.invalid" }, { baseUrl: "http://x.invalid" }]) assert.equal((await detect.POST(request("/", { method: "POST", cookie, body }))).status, 400);
    assert.equal((await status.POST(request("/", { method: "POST", cookie, body: { connections: [{ id: "x", driver: "nonsense", baseUrl: "http://x.invalid" }] } }))).status, 400);
    assert.deepEqual(seen, []);
  } finally { globalThis.fetch = real; }
});
