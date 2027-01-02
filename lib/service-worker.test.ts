import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

type Shown = { title: string; tag: string; silent?: boolean; requireInteraction?: boolean; close(): void };
/** Runs public/sw.js with a stand-in for the browser. */
function worker(windowUrls: string[] = []) {
  const shown: Shown[] = [], opened: string[] = [], messages: Array<{ url: string; message: unknown }> = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const origin = "https://nnui.example";
  const self = {
    location: { origin }, skipWaiting: () => undefined,
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
    registration: {
      async showNotification(title: string, options: { tag: string }) {
        const earlier = shown.findIndex(item => item.tag === options.tag); if (earlier >= 0) shown.splice(earlier, 1);
        const item: Shown = { title, ...options, close: () => { shown.splice(shown.indexOf(item), 1); } }; shown.push(item);
      },
      getNotifications: async () => [...shown],
    },
    clients: {
      claim: () => undefined, openWindow: async (url: string) => { opened.push(url); },
      matchAll: async () => windowUrls.map(path => { const url = origin + path; return { url, focus: async () => undefined, postMessage: (message: unknown) => messages.push({ url: path, message }) }; }),
    },
  };
  vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), { self, URL, Response, fetch });
  const fire = async (type: string, event: object) => { let work: Promise<unknown> | undefined; listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => { work = promise; } }); await work; };
  return { shown, opened, messages, push: (data: object) => fire("push", { data: { json: () => data } }), click: (url: string) => fire("notificationclick", { notification: { close: () => undefined, data: { url } } }) };
}

test("agent notifications stay side by side, and only urgent ones interrupt", async () => {
  const { shown, push } = worker();
  await push({ title: "Take your medicine", tag: "neuralnetui-agent", urgent: true });
  await push({ title: "Weekly digest", tag: "neuralnetui-agent", urgent: false });
  assert.deepEqual(shown.map(item => [item.title, item.silent, item.requireInteraction]), [["Take your medicine", false, true], ["Weekly digest", true, false]]);
});

test("looking at the agent anywhere closes its notifications and no others", async () => {
  const { shown, push } = worker();
  for (const title of ["a", "b"]) await push({ title, tag: "neuralnetui-agent" });
  await push({ title: "first run", tag: "schedule-1" });
  await push({ title: "second run", tag: "schedule-1" });
  await push({ title: "", tag: "neuralnetui-agent", close: true });
  assert.deepEqual(shown.map(item => item.title), ["second run"], "a task's newer result replaces its older one");
});

test("a tapped notification goes to a window of the app, not to an opened file", async () => {
  const both = worker(["/api/uploads/picture", "/chat/abc"]);
  await both.click("/?agent=1");
  assert.deepEqual(both.messages.map(item => [item.url, (item.message as { type: string }).type]), [["/chat/abc", "open-agent"]]);
  const fileOnly = worker(["/api/uploads/picture"]);
  await fileOnly.click("/chat/xyz");
  assert.deepEqual([fileOnly.messages.length, fileOnly.opened], [0, ["https://nnui.example/chat/xyz"]]);
});
