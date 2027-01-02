import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";
import { classifyAddress } from "./addresses.ts";
import { assertOutboundHost, OutboundError, outboundFetch } from "./outbound.ts";

const server = http.createServer((request, response) => {
  if (request.url === "/redirect") { response.writeHead(307, { location: "http://127.0.0.1:1/" }); return response.end(); }
  if (request.url === "/bomb") { response.writeHead(200, { "content-encoding": "gzip" }); return response.end(gzipSync(Buffer.alloc(5_000_000))); }
  let body = ""; request.on("data", chunk => body += chunk).on("end", () => response.end(JSON.stringify({ method: request.method, body, token: request.headers["x-token"] })));
});
server.listen(0, "127.0.0.1"); await once(server, "listening");
const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, local = `http://localhost:${(server.address() as AddressInfo).port}`;
after(() => { server.closeAllConnections(); server.close(); });
const reason = (expected: string) => (error: unknown) => error instanceof OutboundError && error.reason === expected;

test("addresses are public, private or never reachable, in every spelling", () => {
  for (const address of ["8.8.8.8", "100.63.255.255", "100.128.0.1", "172.32.0.1", "2606:4700::1111"]) assert.equal(classifyAddress(address), "public", address);
  for (const address of ["127.0.0.1", "10.0.0.8", "172.16.0.1", "192.168.1.1", "100.64.0.1", "100.127.255.255", "::1", "fd7a:115c:a1e0::1"]) assert.equal(classifyAddress(address), "private", address);
  for (const address of ["0.0.0.0", "169.254.169.254", "224.0.0.1", "255.255.255.255", "198.18.0.1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:1", "::7f00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "fe80::1", "fe80::1%eth0", "ff02::1", "example.com", ""]) assert.equal(classifyAddress(address), "blocked", address);
});

test("a standard account cannot reach loopback by address or by name, an administrator can", async () => {
  const standard = outboundFetch({ allowPrivate: false }), admin = outboundFetch({ allowPrivate: true });
  await assert.rejects(standard(root), reason("private"));
  await assert.rejects(standard(local), reason("private"));
  // The URL parser turns these into 127.0.0.1 before anything is compared.
  for (const host of ["2130706433", "0x7f.1", "127.1"]) await assert.rejects(standard(`http://${host}/`), reason("private"));
  await assert.rejects(assertOutboundHost(local, false), reason("private"));
  await assert.rejects(standard("file:///etc/passwd"), reason("scheme"));
  await assert.rejects(admin("http://user:pass@127.0.0.1/"), reason("scheme"));
  await assert.rejects(admin("http://169.254.169.254/latest"), reason("blocked"));
  const answer = await (await admin(local, { method: "POST", headers: { "x-token": "t" }, body: "hello" })).json();
  assert.deepEqual(answer, { method: "POST", body: "hello", token: "t" });
  const request = await (await admin(new Request(root, { method: "PUT", body: "stream", headers: { "x-token": "r" } }))).json();
  assert.deepEqual(request, { method: "PUT", body: "stream", token: "r" });
});

test("redirects are refused, or handed to the caller", async () => {
  await assert.rejects(outboundFetch({ allowPrivate: true })(`${root}/redirect`));
  const manual = await outboundFetch({ allowPrivate: true })(`${root}/redirect`, { redirect: "manual" });
  assert.equal(manual.status, 307); assert.equal(manual.headers.get("location"), "http://127.0.0.1:1/");
});

test("an answer is counted after decompression", async () => {
  const response = await outboundFetch({ allowPrivate: true, maxBytes: 1_000_000 })(`${root}/bomb`);
  await assert.rejects(response.arrayBuffer(), reason("too-large"));
  assert.equal((await (await outboundFetch({ allowPrivate: true, maxBytes: 6_000_000 })(`${root}/bomb`)).arrayBuffer()).byteLength, 5_000_000);
});
