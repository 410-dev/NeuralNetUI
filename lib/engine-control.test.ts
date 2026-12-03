import assert from "node:assert/strict";
import test from "node:test";
import { engineEndpoint, engineLoadBody, engineResidents, isEngineDriver, strataStatusModel } from "./engine-control.ts";
import { createResidencyAdapter } from "./residency-adapter.ts";
import { discoverModelRecords } from "./model-discovery.ts";
import { ModelBusyError, ModelResidencyManager } from "./model-residency.ts";
import { DRIVER_DEFAULT_URLS, hasModelResidency, hasNativeModelControl, isCloudDriver } from "./connection-drivers.ts";
import { driverCapabilities } from "./driver-capabilities.ts";

const basalt = { id: "b", name: "Basalt", driver: "basalt" as const, baseUrl: "https://basalt.example.test/v1", apiKey: "", models: [] };
const strata = { id: "s", name: "Strata", driver: "strata" as const, baseUrl: "http://localhost:8095/v1", apiKey: "", models: [] };
const signal = () => new AbortController().signal;

test("Basalt and Strata are local engines with their own model control", () => {
  for (const driver of ["basalt", "strata"] as const) {
    assert.ok(isEngineDriver(driver)); assert.ok(hasModelResidency(driver)); assert.ok(hasNativeModelControl(driver)); assert.ok(!isCloudDriver(driver));
    assert.match(DRIVER_DEFAULT_URLS[driver], /^http:\/\/localhost:\d+\/v1$/);
    assert.equal(driverCapabilities(driver, "en").find(row => row.id === "management")?.state, "yes");
  }
  assert.ok(!isEngineDriver("openai"));
  assert.equal(engineEndpoint("https://basalt.example.test/v1/", "unload"), "https://basalt.example.test/v1/unload");
  assert.equal(engineEndpoint("http://localhost:8080", "models"), "http://localhost:8080/v1/models");
  assert.deepEqual(engineLoadBody("basalt", "Qwen3.8-27B"), { model: "Qwen3.8-27B" });
  assert.deepEqual(engineLoadBody("strata", "alias"), {});
});

test("engine residents: loaded and loading models, aliases folded, image model skipped", () => {
  const residents = engineResidents({ data: [
    { id: "A", status: { value: "loaded" } },
    { id: "B", status: { value: "unloaded" } },
    { id: "C", status: { value: "loading" } },
    { id: "D", status: { value: "failed", error: "x" } },
    { id: "S", status: { value: "loaded" }, aliases: ["s-alias"] },
    { id: "s-alias", alias_of: "S", status: { value: "loaded" } },
    { id: "img", status: { value: "loaded" }, architecture: { output_modalities: ["image"] } },
  ] });
  assert.deepEqual(residents.map(item => item.id), ["A", "C", "S"]);
  assert.equal(residents[1].busy, true);
  assert.deepEqual(residents[2].identifiers, ["S", "s-alias"]);
  assert.deepEqual(residents[2].instanceIds, ["S"]);
  assert.throws(() => engineResidents({ models: [] }), /invalid model list/);
  assert.deepEqual(strataStatusModel({ service: "strata", model: "Qwen", loaded: false }), { id: "Qwen", object: "model", owned_by: "strata", status: { value: "unloaded" } });
  assert.equal(strataStatusModel({}), undefined);
});

test("Basalt adapter lists, loads and unloads by model name", async () => {
  const calls: Array<{ url: string; body?: unknown }> = [];
  const request: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (String(input).endsWith("/v1/models")) return Response.json({ data: [{ id: "A", status: { value: "loaded" } }, { id: "B", status: { value: "unloaded" } }] });
    return Response.json({ status: "ok" });
  };
  const adapter = createResidencyAdapter(basalt, { Authorization: "Bearer k" }, 8192, () => {}, request);
  assert.deepEqual((await adapter.list(signal())).map(item => item.id), ["A"]);
  await adapter.load("B", signal());
  await adapter.unload({ id: "A", identifiers: ["A"], instanceIds: ["A"] }, signal());
  assert.deepEqual(calls.map(call => call.url.replace("https://basalt.example.test", "")), ["/v1/models", "/v1/load", "/v1/unload"]);
  assert.deepEqual(calls[1].body, { model: "B" });
  assert.deepEqual(calls[2].body, { model: "A" });
});

test("engine adapter: a busy unload waits, a busy load is accepted, other failures are fatal", async () => {
  const busy: typeof fetch = async () => Response.json({ error: { message: "a request is running or queued" } }, { status: 409 });
  const adapter = createResidencyAdapter(strata, {}, undefined, () => {}, busy);
  await assert.rejects(adapter.unload({ id: "S", identifiers: ["S"], instanceIds: ["S"] }, signal()), ModelBusyError);
  await adapter.load("S", signal());
  const broken: typeof fetch = async () => new Response("nope", { status: 500 });
  await assert.rejects(createResidencyAdapter(strata, {}, undefined, () => {}, broken).list(signal()), /500/);
});

test("residency manager evicts the idle Basalt model before loading another", async () => {
  let loaded = ["A"]; const log: string[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = String(input); const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (url.endsWith("/v1/models")) return Response.json({ data: ["A", "B"].map(id => ({ id, status: { value: loaded.includes(id) ? "loaded" : "unloaded" } })) });
    if (url.endsWith("/v1/unload")) { log.push(`unload ${body.model}`); loaded = loaded.filter(id => id !== body.model); }
    if (url.endsWith("/v1/load")) { log.push(`load ${body.model}`); loaded = [...loaded, body.model]; }
    return Response.json({ status: "ok" });
  };
  const manager = new ModelResidencyManager({ get: () => ({ count: 0, lastUsed: 0 }), record: () => undefined });
  const adapter = createResidencyAdapter(basalt, {}, undefined, () => {}, request);
  const release = await manager.acquire({ server: "basalt", model: "B", limit: 1, policy: "capacity", adapter, signal: signal() });
  release();
  assert.deepEqual(log, ["unload A", "load B"]);
  assert.deepEqual(loaded, ["B"]);
});

test("Strata discovery falls back to /v1/status while its model is unloaded", async () => {
  const request: typeof fetch = async input => String(input).endsWith("/v1/models")
    ? Response.json({ object: "list", data: [] })
    : Response.json({ service: "strata", model: "Qwen3.8-Flash-Next", loaded: false });
  const records = await discoverModelRecords("strata", strata.baseUrl, "", request);
  assert.deepEqual(records.map(item => item.id), ["Qwen3.8-Flash-Next"]);
  const listed: typeof fetch = async () => Response.json({ data: [{ id: "M", status: { value: "loaded" } }, { id: "m2", alias_of: "M" }, { id: "img", architecture: { output_modalities: ["image"] } }] });
  assert.deepEqual((await discoverModelRecords("basalt", basalt.baseUrl, "", listed)).map(item => item.id), ["M"]);
});
