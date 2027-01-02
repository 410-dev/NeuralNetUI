import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { getUser } from "./auth.ts";
import { ComputerLink, type LinkStream } from "./computer-link.ts";
import { guardRequest } from "./server-gate.ts";
import { computerByToken, computerLinks, ownedComputer, saveComputerInfo, touchComputer } from "./computers.ts";

/**
 * WebSockets of the computer feature, on NeuralNetUI's own port (Next.js has no WebSocket routes):
 *   /api/computers/link           a computer's permanent connection, with its secret
 *   /api/computers/<id>/desktop   the web desktop in a signed-in browser, passed through to that computer's screen
 */
const LINK_PATH = "/api/computers/link", DESKTOP_PATH = /^\/api\/computers\/(pc-[a-z0-9]{10})\/desktop$/;
// Cloudflare closes connections that stay silent for about 100 seconds.
const PING_MS = 25_000;
/** How much may wait in a viewer's socket before the computer's screen is held back. */
const VIEWER_BUFFER = 4 * 1024 * 1024;
/** How much may wait in a computer's socket before it counts as not reading at all. */
const LINK_BUFFER = 64 * 1024 * 1024;

declare global { var neuralComputerUpgrade: ((request: IncomingMessage, socket: Duplex, head: Buffer) => boolean) | undefined; var neuralUpgradePatched: boolean | undefined; }

const refuse = (socket: Duplex, status: number, text: string) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };

function keepAlive(socket: WebSocket, onBeat?: () => void) {
  let alive = true;
  socket.on("pong", () => { alive = true; });
  const timer = setInterval(() => {
    if (!alive) { socket.terminate(); return; }
    alive = false; socket.ping(); onBeat?.();
  }, PING_MS);
  timer.unref?.();
  socket.on("close", () => clearInterval(timer));
}

function acceptComputer(socket: WebSocket, id: string) {
  const link = new ComputerLink(frame => {
    if (socket.readyState !== socket.OPEN) return;
    if (socket.bufferedAmount > LINK_BUFFER) { socket.terminate(); return; }
    socket.send(frame);
  }, info => saveComputerInfo(id, info));
  const entry = { link, close: (reason: string) => { link.close(reason); socket.close(4000, reason.slice(0, 100)); } };
  // The newest connection counts: after a network change the old one can take a while to notice it is dead.
  computerLinks().get(id)?.close("Replaced by a newer connection.");
  computerLinks().set(id, entry);
  touchComputer(id);
  socket.on("message", (data, binary) => {
    if (!binary) return;
    try { link.receive(data as Buffer); } catch (error) { console.error(`Computer ${id}: bad frame`, error); socket.terminate(); }
  });
  socket.on("error", () => undefined);
  let beats = 0;
  keepAlive(socket, () => { if (++beats % 12 === 0) touchComputer(id); });
  socket.on("close", () => { link.close(); if (computerLinks().get(id) === entry) computerLinks().delete(id); touchComputer(id); });
}

function acceptViewer(socket: WebSocket, id: string, stillAllowed: () => boolean) {
  const link = computerLinks().get(id)?.link;
  if (!link || link.closed) { socket.close(4004, "offline"); return; }
  let stream: LinkStream;
  try {
    stream = link.open({ kind: "tcp", target: "desktop" }, {
      head: ({ status }) => { if (status !== 200) { stream.cancel(); socket.close(4005, "no desktop"); } },
      data: chunk => socket.send(chunk, () => stream.consume(chunk.length)),
      end: () => socket.close(1000),
      error: () => socket.close(4006, "desktop closed"),
    });
  } catch { socket.close(4004, "offline"); return; }
  let writing = Promise.resolve();
  let waiting = 0;
  socket.on("message", data => {
    const chunk = data as Buffer;
    waiting += chunk.length;
    if (waiting > VIEWER_BUFFER) { socket.terminate(); return; }
    writing = writing.then(() => stream.write(chunk)).then(() => { waiting -= chunk.length; }, () => socket.close(4006, "desktop closed"));
  });
  socket.on("error", () => undefined);
  socket.on("close", () => stream.cancel());
  // A desktop left open must not outlive the sign-in or the computer's ownership.
  keepAlive(socket, () => { if (!stillAllowed()) socket.close(4001, "signed out"); });
}

/** Cookies are sent with WebSockets from any site, so the page asking must be one of ours. */
function sameOrigin(request: IncomingMessage) {
  const origin = request.headers.origin;
  const host = String(request.headers["x-forwarded-host"] || request.headers.host || "").split(",")[0].trim();
  try { return Boolean(origin && host) && new URL(origin!).host === host; } catch { return false; }
}

function createHandler() {
  const server = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 * 1024 });
  // Next.js waits for every connection before it exits; ours never end by themselves. Computers reconnect at once.
  const shutDown = (signal: NodeJS.Signals) => {
    for (const client of server.clients) client.close(1001, "restarting");
    setTimeout(() => { for (const client of server.clients) client.terminate(); if (!process.listenerCount(signal)) process.exit(0); }, 300);
  };
  if (!globalThis.neuralUpgradePatched) for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => shutDown(signal));
  return (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (request.url || "").split("?")[0];
    if (path === LINK_PATH) {
      const token = /^Bearer (.+)$/.exec(request.headers.authorization || "")?.[1] || "";
      const computer = computerByToken(token);
      if (!computer) { refuse(socket, 401, "Unauthorized"); return true; }
      server.handleUpgrade(request, socket, head, client => acceptComputer(client, computer.id));
      return true;
    }
    const desktop = DESKTOP_PATH.exec(path);
    if (!desktop) return false;
    const id = desktop[1];
    const allowed = () => {
      try { const user = getUser(new Request("http://localhost/", { headers: { cookie: request.headers.cookie || "" } })); return Boolean(user && ownedComputer(user.id, id)); }
      catch { return false; }
    };
    if (!sameOrigin(request) || !allowed()) { refuse(socket, 403, "Forbidden"); return true; }
    server.handleUpgrade(request, socket, head, client => acceptViewer(client, id, allowed));
    return true;
  };
}

/**
 * Takes our WebSocket paths before Next.js sees them. Next.js creates the HTTP server itself, whichever way it is
 * started (server.js in Docker, start-server.mjs, next dev), so the "upgrade" event is picked up
 * where every server passes: http.Server's emit. Ordinary requests pass lib/server-gate.ts there. Other upgrades (hot reload in development) go on as before.
 */
export function installComputerHub() {
  globalThis.neuralComputerUpgrade = createHandler();
  if (globalThis.neuralUpgradePatched) return;
  globalThis.neuralUpgradePatched = true;
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (this: http.Server, event: string | symbol, ...args: unknown[]) {
    if (event === "request") {
      const [request, response] = args as [IncomingMessage, ServerResponse];
      if (guardRequest(request, response)) return true;
    }
    if (event === "upgrade") {
      const [request, socket, head] = args as [IncomingMessage, Duplex, Buffer];
      try { if (globalThis.neuralComputerUpgrade?.(request, socket, head)) return true; }
      catch (error) { console.error("WebSocket request failed", error); refuse(socket, 500, "Internal Server Error"); return true; }
    }
    return Reflect.apply(emit, this, [event, ...args]);
  } as typeof http.Server.prototype.emit;
}
