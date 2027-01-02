import assert from "node:assert/strict";
import test from "node:test";
import { connectionStates } from "./connection-status.ts";
import { draftKeys } from "./draft-keys.ts";

const saved = { driver: "openai" as const, baseUrl: "https://models.example.com/v1", backupUrls: ["http://10.0.0.2:8888/v1"], apiKey: "stored" };

test("a stored key goes only to the servers it was saved for", () => {
  const keyFor = draftKeys({ driver: "openai" }, saved);
  assert.equal(keyFor("https://models.example.com/v2").key, "stored"); assert.equal(keyFor("http://10.0.0.2:8888/other").key, "stored");
  for (const url of ["https://models.example.co", "http://models.example.com/v1", "https://models.example.com:8443/v1", "http://10.0.0.2/v1", "nonsense"]) assert.deepEqual(keyFor(url), { key: "", withheld: true });
  assert.equal(draftKeys({ driver: "openai", apiKey: "typed" }, saved)("https://new.example").key, "typed");
  assert.deepEqual(draftKeys({ driver: "openai", clearApiKey: true }, saved)(saved.baseUrl), { key: "", withheld: false });
});

test("a key from the environment goes to saved servers and the driver's own service", () => {
  const before = process.env.OPENAI_API_KEY; process.env.OPENAI_API_KEY = "environment";
  try {
    const keyless = { ...saved, apiKey: "" };
    assert.equal(draftKeys({ driver: "openai" }, keyless)(saved.baseUrl).key, "environment");
    assert.deepEqual(draftKeys({ driver: "openai" }, keyless)("https://elsewhere.example/v1"), { key: "", withheld: true });
    assert.equal(draftKeys({ driver: "openai" })("https://elsewhere.example/v1").key, "");
  } finally { if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before; }
});

test("checking a draft sends each address its own key", async () => {
  const sent: Record<string, string> = {};
  const fetcher = (async (url: string, init: RequestInit) => { sent[new URL(url).host] = new Headers(init.headers).get("authorization") || ""; return Response.json({ data: [] }); }) as typeof fetch;
  const keyFor = draftKeys({ driver: "openai" }, saved);
  await connectionStates([{ id: "draft-keys", driver: "openai", baseUrl: "https://models.example.com/v1", backupUrls: ["https://half-typed.example/v1"], apiKey: "", keyFor: url => keyFor(url).key }], "environment", fetcher, []);
  assert.deepEqual(sent, { "models.example.com": "Bearer stored", "half-typed.example": "" });
});
