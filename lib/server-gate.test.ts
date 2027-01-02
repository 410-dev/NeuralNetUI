import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { BlockList, type AddressInfo } from "node:net";
import test, { after } from "node:test";
import { clientAddress } from "./login-limit.ts";
import { bodyLimit, clientAddressOf, foreignChange, guardRequest } from "./server-gate.ts";

let received = 0;
const server = http.createServer();
server.on("request", (request, response) => { if (guardRequest(request, response)) return; let size = 0; request.on("data", chunk => { size += chunk.length; }).on("end", () => { received = size; response.end(String(request.headers["x-nnui-client-address"])); }).on("error", () => undefined); });
server.listen(0, "127.0.0.1"); await once(server, "listening");
const port = (server.address() as AddressInfo).port, root = `http://127.0.0.1:${port}`;
after(() => { server.closeAllConnections(); server.close(); });

test("bodies are limited, tightest where nobody is signed in", async () => {
  assert.equal(bodyLimit("/api/auth/login"), 64 * 1024); assert.equal(bodyLimit("/api/computers/join"), 64 * 1024);
  assert.equal(bodyLimit("/api/conversations/x"), 64 * 1024 * 1024); assert.equal(bodyLimit("/api/config"), 8 * 1024 * 1024);
  assert.equal(bodyLimit("/api/backup"), undefined); assert.equal(bodyLimit("/api/storage/uploads/a/chunks/0"), undefined);
  const post = (path: string, body: BodyInit, more: RequestInit = {}) => fetch(root + path, { method: "POST", body, ...more });
  assert.equal((await post("/api/auth/login", "x".repeat(1000))).status, 200); assert.equal(received, 1000);
  assert.equal((await post("/api/auth/login", "x".repeat(100_000))).status, 413);
});

test("a body without a length is counted while it arrives", async () => {
  const request = http.request({ port, host: "127.0.0.1", method: "POST", path: "/api/oauth/token" });
  const outcome = new Promise<number | string>(resolve => { request.on("response", response => { response.resume(); resolve(response.statusCode!); }); request.on("error", error => resolve((error as NodeJS.ErrnoException).code || "error")); });
  for (let index = 0; index < 20; index++) request.write(Buffer.alloc(10_000, 65));
  request.end();
  assert.ok([413, "ECONNRESET", "EPIPE"].includes(await outcome));
});

test("another site or port may not change anything with our cookie", () => {
  const cookie = "neural_chat_session=x", host = "chat.example.com";
  assert.equal(foreignChange("POST", { cookie, host, "sec-fetch-site": "same-origin" }), false);
  assert.equal(foreignChange("POST", { cookie, host, "sec-fetch-site": "same-site" }), true);
  assert.equal(foreignChange("POST", { cookie, host, "sec-fetch-site": "cross-site" }), true);
  assert.equal(foreignChange("DELETE", { cookie, host, origin: "https://evil.example.com" }), true);
  assert.equal(foreignChange("POST", { cookie, host, origin: "http://chat.example.com:8080" }), true);
  assert.equal(foreignChange("POST", { cookie, host, origin: "null" }), true);
  assert.equal(foreignChange("POST", { cookie, host: "127.0.0.1:3000", "x-forwarded-host": host, origin: "https://chat.example.com" }), false);
  assert.equal(foreignChange("GET", { cookie, host, "sec-fetch-site": "cross-site" }), false);
  assert.equal(foreignChange("POST", { host, origin: "https://claude.ai" }), false, "no cookie: a token request of an app");
  assert.equal(foreignChange("POST", { cookie, host }), false, "a script, not a browser");
});

test("only a trusted proxy may say who the client is", async () => {
  const trusted = new BlockList(); trusted.addSubnet("127.0.0.0", 8, "ipv4");
  assert.equal(clientAddressOf("192.168.0.9", { "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "2.2.2.2" }, trusted), "192.168.0.9");
  assert.equal(clientAddressOf("::ffff:127.0.0.1", { "cf-connecting-ip": "1.1.1.1" }, trusted), "1.1.1.1");
  assert.equal(clientAddressOf("127.0.0.1", { "x-forwarded-for": "9.9.9.9, 3.3.3.3" }, trusted), "3.3.3.3");
  assert.equal(clientAddressOf("127.0.0.1", { "x-forwarded-for": "nonsense" }, trusted), "127.0.0.1");
  assert.equal(await (await fetch(root, { headers: { "x-nnui-client-address": "6.6.6.6" } })).text(), "127.0.0.1", "a client cannot set the header itself");
  const from = (address: string) => clientAddress(new Request("http://x/", { headers: { "x-nnui-client-address": address } }));
  assert.equal(from("2001:db8:1:2:3:4:5:6"), from("2001:db8:1:2::9")); assert.notEqual(from("2001:db8:1:2::9"), from("2001:db8:1:3::9"));
});
