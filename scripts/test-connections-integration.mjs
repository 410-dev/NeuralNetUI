// The state of model servers: online, answering badly, unreachable or switched off; what the settings say when a
// server's models cannot be read; and the page, which does not offer a model nobody serves.
import assert from "node:assert/strict";
import { connection, delay, done, modelServer, openPage, startApp } from "./lib/app.mjs";

/** Answers as `mode` says. */
const unreliable = async id => {
  const server = await modelServer({
    models: [id], answer: () => `answer from ${id}`,
    route(request, body, response) {
      if (server.mode === "down") request.socket.destroy();
      else if (server.mode === "unauthorized") response.writeHead(401).end(JSON.stringify({ error: "Invalid API key" }));
      else if (server.mode === "html") response.writeHead(200, { "Content-Type": "text/html" }).end("<!doctype html><html><body>Login</body></html>");
      return server.mode !== "ok";
    },
  });
  server.mode = "ok";
  return server;
};
const alpha = await unreliable("alpha-model"), beta = await unreliable("beta-model"), app = await startApp();
const connections = [connection("alpha", alpha.url, ["alpha-model"]), connection("beta", beta.url, ["beta-model"])];
await app.connect(connections, value => { value.preferences.defaultModelId = "alpha-model"; });
const member = await app.addUser("member");
const states = async options => (await app.json("/api/models/status", "GET", undefined, options)).statuses;
// A state is remembered for five seconds.
const change = async (server, mode) => { server.mode = mode; await delay(5200); };
assert.deepEqual(await states(), { alpha: "online", beta: "online" }); assert.deepEqual(await states(member.options), { alpha: "online", beta: "online" });

// ---- switched off: not asked, and it gets no chats
const switchOff = disabled => app.config(value => { value.connections[1].disabled = disabled; });
await switchOff(true);
const asked = beta.requests.length;
assert.deepEqual(await states(), { alpha: "online", beta: "disabled" });
assert.match((await app.ask("disabled", "beta-model", "hello", { expected: "error" })).error, /disabled/);
assert.equal(beta.requests.length, asked);
await switchOff(false);

// ---- administrators check addresses they have not saved yet
const drafts = [{ ...connections[0] }, { ...connections[1], disabled: true }, { id: "new", driver: "lmstudio", baseUrl: "not a url" }];
assert.deepEqual((await app.json("/api/models/status", "POST", { connections: drafts })).statuses, { alpha: "online", beta: "disabled", new: "offline" });
assert.equal(await app.status("/api/models/status", "POST", { connections: [] }, member.options), 403);

// ---- what is wrong with a server, as a state and as a reason
for (const [mode, state, code] of [["unauthorized", "error", "unauthorized"], ["html", "error", "invalid-json"], ["down", "offline", "unreachable"]]) {
  await change(beta, mode);
  assert.equal((await states()).beta, state, mode);
  const detected = await app.request("/api/models/detect", "POST", connections[1]);
  assert.equal(detected.status, 502); assert.equal((await detected.json()).code, code, mode);
}

// ---- the page goes to a model that is served and does not offer the other one
const page = await openPage(app);
if (page) {
  await change(alpha, "down"); await change(beta, "ok");
  assert.deepEqual(await states(), { alpha: "offline", beta: "online" });
  await page.goto(app.root);
  const trigger = page.getByRole("button", { name: "beta-model", exact: true });
  await trigger.click();
  await page.getByRole("button", { name: "beta-model", pressed: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "alpha-model" }).count(), 0);
  assert.deepEqual(page.errors, []);
}
done("states of servers and their reasons, servers switched off, unsaved addresses, the page's model");
