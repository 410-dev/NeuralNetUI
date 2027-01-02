import { test } from "node:test";
import assert from "node:assert/strict";
import { BASIC_CATALOG_ID } from "./catalog.ts";
import { a2uiSurfaces, callFunction, interpolate, resolveString, runChecks, setAt, getAt } from "./runtime.ts";
import { validateMessages } from "./validate.ts";
import type { ToolEvent } from "../types.ts";

const create = (components: unknown[], extra: Record<string, unknown> = {}) => [{ version: "1.0", createSurface: { surfaceId: "s1", catalogId: BASIC_CATALOG_ID, components, dataModel: { user: { name: "Ada" }, items: [{ n: "a" }, { n: "b" }] }, ...extra } }];

test("a complete A2UI v1.0 surface validates", () => {
  const outcome = validateMessages(create([
    { id: "root", component: "Card", child: "col" },
    { id: "col", component: "Column", children: ["hello", "list", "go"] },
    { id: "hello", component: "Text", text: { "@call": "formatString", args: { value: "Hi ${/user/name}" } } },
    { id: "list", component: "List", children: { componentId: "item", path: "/items" } },
    { id: "item", component: "Text", text: { "@path": "n" } },
    { id: "go_label", component: "Text", text: "Go" },
    { id: "go", component: "Button", child: "go_label", variant: "primary", action: { event: { name: "go", context: { who: { "@path": "/user/name" } } } } },
  ]), {});
  assert.deepEqual(outcome.errors, []);
  assert.deepEqual(outcome.touched, ["s1"]);
});

test("numbers asked for with an impossible count of decimals are still written", () => {
  const scope = { model: {}, scope: "", locale: "en-US" };
  assert.equal(callFunction("formatNumber", { value: 1.5, decimals: 101 }, scope), "1.50000000000000000000");
  assert.equal(callFunction("formatNumber", { value: 1.5, decimals: -3 }, scope), "2");
  assert.equal(callFunction("formatNumber", { value: 1.5, decimals: "many" }, scope), "1.5");
});

test("validation explains unknown components, missing roots, dangling ids and v0.9 bindings", () => {
  const outcome = validateMessages(create([
    { id: "top", component: "Column", children: ["x", "ghost"] },
    { id: "x", component: "Fancy" },
    { id: "t", component: "Text", text: { path: "/user/name" } },
  ]), {});
  const text = outcome.errors.join("\n");
  assert.match(text, /unknown component "Fancy"/);
  assert.match(text, /no component with id "root"/);
  assert.match(text, /\{"@path": "..."\} \(v1\.0\)/);
});

test("updates must target an existing surface; history from accepted calls counts", () => {
  assert.match(validateMessages([{ version: "1.0", updateDataModel: { surfaceId: "nope", path: "/a", value: 1 } }], {}).errors[0], /does not exist/);
  const events: ToolEvent[] = [{ id: "e1", name: "render_ui", status: "completed", startedAt: "", arguments: { messages: create([{ id: "root", component: "Text", text: "x" }]) }, result: { ok: true } }];
  const surfaces = a2uiSurfaces(events);
  assert.equal(surfaces.s1.createdBy, "e1");
  assert.deepEqual(validateMessages([{ version: "1.0", updateDataModel: { surfaceId: "s1", path: "/user/name", value: "Bo" } }], surfaces).errors, []);
  assert.match(validateMessages(create([{ id: "root", component: "Text", text: "again" }]), surfaces).errors[0], /already exists/);
});

test("expressions, bindings and checks evaluate", () => {
  const model = setAt({ user: { name: "Ada" }, total: 1234.5, email: "bad" }, "/user/age", 36);
  assert.equal(getAt(model, "/user/age"), 36);
  const scope = { model, scope: "", locale: "en-US" };
  assert.equal(interpolate("Hi ${/user/name} (${/user/age})", scope), "Hi Ada (36)");
  assert.equal(interpolate("${formatCurrency(value: ${/total}, currency: 'USD')}", scope), "$1,234.50");
  assert.equal(interpolate("escaped \\${x}", scope), "escaped ${x}");
  assert.equal(resolveString({ "@call": "pluralize", args: { value: 1, one: "one item", other: "many items" } }, scope), "one item");
  const failed = runChecks([{ condition: { "@call": "email", args: { value: { "@path": "/email" } } }, message: "Bad email" }], scope);
  assert.deepEqual(failed, { valid: false, message: "Bad email" });
  assert.equal(runChecks([{ condition: { "@call": "and", args: { values: [{ "@call": "required", args: { value: { "@path": "/user/name" } } }, true] } } }], scope).valid, true);
});

test("a list index far beyond the list is refused and never written", () => {
  const set = (path: string) => ({ version: "1.0", updateDataModel: { surfaceId: "s1", path, value: 1 } });
  const surface = create([{ id: "root", component: "Text", text: "x" }]);
  for (const index of ["4294967294", "10001", "-1", "1.5", "01"]) {
    const outcome = validateMessages([...surface, set(`/items/${index}`), set("/items/0")], {});
    assert.match(outcome.errors.join(), /not a list index/, index);
    assert.equal((outcome.surfaces.s1.dataModel as { items: unknown[] }).items.length, 2);
  }
  assert.match(validateMessages([...surface, set("/fresh/99999999")], {}).errors.join(), /not a list index/, "a list that does not exist yet");
  assert.deepEqual(validateMessages([...surface, set("/items/-"), set("/items/2"), set("/byId/x1")], {}).errors, []);
  // The renderer replays stored chats with the same function.
  assert.deepEqual(setAt({ items: [1] }, "/items/4294967294", 1), { items: [1] });
});

test("media addresses are fixed: no binding and no function call", () => {
  const media = (component: Record<string, unknown>) => validateMessages(create([{ id: "root", ...component }]), {}).errors;
  assert.deepEqual(media({ component: "Image", url: "https://example.com/a.png", description: { "@path": "/user/name" } }), []);
  const bound = { "@path": "/user/name" }, computed = { "@call": "formatString", args: { value: "https://x.example/?v=${/user/name}" } };
  for (const url of [bound, computed]) {
    for (const component of ["Image", "Video", "AudioPlayer"]) assert.match(media({ component, url })[0], /fixed address/);
    assert.match(media({ component: "Video", url: "https://example.com/v.mp4", posterUrl: url })[0], /fixed address/);
  }
});
