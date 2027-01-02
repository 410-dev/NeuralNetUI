/**
 * The link between NeuralNetUI and a computer: one WebSocket the computer opens to us, carrying many streams.
 * A stream is either one HTTP exchange with the computer's own server (neuralnetui_vm.py) or one raw connection to
 * its desktop. This file knows only frames and streams; who may connect is decided in computer-hub.ts.
 *
 * Frame: 1 byte type, 4 bytes stream id (big endian), payload.
 *   OPEN   (to the computer)   JSON {kind:"http",method,path,headers} | {kind:"tcp",target:"desktop"}
 *   HEAD   (from the computer) JSON {status,headers}; for tcp, status 200 once connected
 *   DATA   (both)              bytes, at most MAX_DATA
 *   END    (both)              this side sends no more
 *   RESET  (both)              JSON {message}; the stream is over
 *   WINDOW (both)              4 bytes: how many more bytes the other side may send
 *   INFO   (from the computer) JSON about the computer, stream 0
 *
 * Every stream direction starts with WINDOW_BYTES of credit, so one slow download cannot fill the memory or hold up
 * the other streams on the same connection. Any account can connect a program of its own as its computer, so the credit
 * is checked here, not trusted: a frame beyond it throws, and the hub ends that connection.
 */
export const FRAME = { OPEN: 1, HEAD: 2, DATA: 3, END: 4, RESET: 5, WINDOW: 6, INFO: 7 } as const;
export const MAX_DATA = 64 * 1024;
export const WINDOW_BYTES = 1024 * 1024;
/** Credit a computer can pile up by giving it before it was used. */
const MAX_CREDIT = 4 * WINDOW_BYTES;
/** What the computer says about itself: it sends it when something changed, every 20 seconds at most. */
const INFO_BYTES = 16_000, INFO_PAUSE_MS = 5_000;
/** Requests without a known length are collected first: the computer's server reads by Content-Length. */
const MAX_BUFFERED_BODY = 32 * 1024 * 1024;

export function encodeFrame(type: number, stream: number, payload: Uint8Array = new Uint8Array(0)) {
  const frame = Buffer.allocUnsafe(5 + payload.length);
  frame[0] = type; frame.writeUInt32BE(stream, 1); frame.set(payload, 5);
  return frame;
}
export function decodeFrame(data: Buffer) {
  if (data.length < 5) throw new Error("Short frame.");
  return { type: data[0], stream: data.readUInt32BE(1), payload: data.subarray(5) };
}
const json = (value: unknown) => Buffer.from(JSON.stringify(value));
const windowFrame = (stream: number, bytes: number) => { const payload = Buffer.allocUnsafe(4); payload.writeUInt32BE(bytes); return encodeFrame(FRAME.WINDOW, stream, payload); };

/** Received bytes waiting for their reader. Small pieces share a block, so a million tiny frames cost what their bytes do. */
class ByteQueue {
  private blocks: Array<{ data: Buffer; used: number }> = [];
  get length() { return this.blocks.length; }
  push(chunk: Buffer) {
    const last = this.blocks[this.blocks.length - 1];
    if (last && last.data.length - last.used >= chunk.length) { chunk.copy(last.data, last.used); last.used += chunk.length; return; }
    const data = Buffer.allocUnsafeSlow(Math.max(chunk.length, 16 * 1024));
    chunk.copy(data); this.blocks.push({ data, used: chunk.length });
  }
  shift() { const block = this.blocks.shift(); return block && block.data.subarray(0, block.used); }
}

/** What a stream's reader does with what arrives. `data` returns when the bytes are consumed; credit follows then. */
type StreamEvents = { head: (head: { status: number; headers: Record<string, string> }) => void; data: (chunk: Buffer) => void; end: () => void; error: (error: Error) => void };

export class LinkStream {
  private credit = WINDOW_BYTES;
  private waiting: Array<() => void> = [];
  private consumed = 0;
  /** How many more bytes the computer may send before we give it credit again. */
  private allowance = WINDOW_BYTES;
  closed = false;
  private readonly link: ComputerLink;
  readonly id: number;
  readonly events: StreamEvents;
  constructor(link: ComputerLink, id: number, events: StreamEvents) { this.link = link; this.id = id; this.events = events; }

  /** Sends bytes, waiting whenever the computer has not yet taken what was sent before. */
  async write(data: Uint8Array) {
    for (let offset = 0; offset < data.length;) {
      while (this.credit <= 0 && !this.closed) await new Promise<void>(resolve => this.waiting.push(resolve));
      if (this.closed) throw new Error("The connection to the computer was closed.");
      const size = Math.min(MAX_DATA, this.credit, data.length - offset);
      this.credit -= size;
      this.link.send(encodeFrame(FRAME.DATA, this.id, data.subarray(offset, offset + size)));
      offset += size;
    }
  }
  end() { if (!this.closed) this.link.send(encodeFrame(FRAME.END, this.id)); }
  /** The reader took these bytes: give the computer credit for as many again (in larger steps, not per chunk). */
  consume(bytes: number) {
    this.consumed += bytes;
    if (this.closed || this.consumed < WINDOW_BYTES / 4) return;
    this.link.send(windowFrame(this.id, this.consumed)); this.allowance += this.consumed; this.consumed = 0;
  }
  /** Bytes from the computer, within the credit it was given. */
  receive(chunk: Buffer) {
    this.allowance -= chunk.length;
    if (this.allowance < 0) throw new Error("The computer sent more than it was allowed to.");
    if (chunk.length) this.events.data(chunk);
  }
  grant(bytes: number) { this.credit = Math.min(MAX_CREDIT, this.credit + bytes); this.wake(); }
  /** Gives the stream up from our side (the reader went away, a timeout, an abort). */
  cancel(message = "cancelled") { if (this.closed) return; this.link.send(encodeFrame(FRAME.RESET, this.id, json({ message }))); this.finish(); }
  finish() { this.closed = true; this.link.streams.delete(this.id); this.wake(); }
  private wake() { const waiting = this.waiting; this.waiting = []; for (const resume of waiting) resume(); }
}

export class ComputerLink {
  readonly streams = new Map<number, LinkStream>();
  private next = 1;
  private infoAt = -Infinity;
  closed = false;
  private readonly transmit: (frame: Buffer) => void;
  private readonly onInfo: (info: unknown) => void;
  constructor(transmit: (frame: Buffer) => void, onInfo: (info: unknown) => void = () => undefined) { this.transmit = transmit; this.onInfo = onInfo; }

  send(frame: Buffer) { if (!this.closed) this.transmit(frame); }

  open(request: Record<string, unknown>, events: StreamEvents) {
    if (this.closed) throw new Error("The computer is not connected.");
    const id = this.next; this.next = this.next >= 0xfffffffe ? 1 : this.next + 1;
    const stream = new LinkStream(this, id, events);
    this.streams.set(id, stream);
    this.send(encodeFrame(FRAME.OPEN, id, json(request)));
    return stream;
  }

  receive(data: Buffer) {
    const { type, stream: id, payload } = decodeFrame(data);
    if (type === FRAME.INFO) {
      // Each one is written to the database, so more often than an honest computer sends them they are dropped unread.
      const now = performance.now();
      if (payload.length > INFO_BYTES || now - this.infoAt < INFO_PAUSE_MS) return;
      this.infoAt = now; this.onInfo(JSON.parse(payload.toString("utf8"))); return;
    }
    const stream = this.streams.get(id);
    if (!stream) return; // a stream we gave up on; its last frames are still arriving
    if (type === FRAME.HEAD) stream.events.head(JSON.parse(payload.toString("utf8")));
    else if (type === FRAME.DATA) stream.receive(payload);
    else if (type === FRAME.WINDOW) stream.grant(payload.readUInt32BE(0));
    else if (type === FRAME.END) { stream.finish(); stream.events.end(); }
    else if (type === FRAME.RESET) { stream.finish(); let message = ""; try { message = String(JSON.parse(payload.toString("utf8")).message || ""); } catch { /* no reason given */ } stream.events.error(new Error(message || "The computer ended the connection.")); }
  }

  close(reason = "The connection to the computer was lost.") {
    if (this.closed) return;
    this.closed = true;
    for (const stream of [...this.streams.values()]) { stream.finish(); stream.events.error(new Error(reason)); }
  }

  /** fetch() against the computer's own server. `target` is a path with its query. */
  async fetch(target: string, init: RequestInit & { duplex?: string } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    // These belong to the hop between us and the computer; its own server gets its key from the computer's side.
    for (const name of ["authorization", "cookie", "host", "connection"]) headers.delete(name);
    const method = (init.method || "GET").toUpperCase();
    let body: Uint8Array | undefined, source: ReadableStream<Uint8Array> | undefined;
    if (init.body !== undefined && init.body !== null) {
      if (typeof init.body === "string") body = Buffer.from(init.body);
      else if (init.body instanceof Uint8Array) body = init.body;
      else if (headers.has("content-length")) source = new Response(init.body).body as ReadableStream<Uint8Array>;
      else {
        body = new Uint8Array(await new Response(init.body).arrayBuffer());
        if (body.length > MAX_BUFFERED_BODY) throw new Error("The request body is too large.");
      }
      if (body) headers.set("content-length", String(body.length));
    }
    const signal = init.signal || undefined;
    signal?.throwIfAborted();
    return await new Promise<Response>((resolve, reject) => {
      const queue = new ByteQueue();
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined, wanted: (() => void) | undefined, over = false, answered = false;
      const abort = () => { stream.cancel("aborted"); fail(signal?.reason instanceof Error ? signal.reason : new DOMException("This operation was aborted", "AbortError")); };
      const done = () => signal?.removeEventListener("abort", abort);
      const fail = (error: Error) => {
        done();
        if (!answered) { answered = true; reject(error); return; }
        over = true;
        try { controller?.error(error); } catch { /* already closed */ }
        wanted?.();
      };
      const stream = this.open({ kind: "http", method, path: target, headers: Object.fromEntries(headers) }, {
        head: ({ status, headers: answer }) => {
          if (answered) return;
          // A status or header that cannot be one makes this throw: that is an answer too, not a reason to wait for ever.
          try { resolve(answerWith(status, answer)); answered = true; }
          catch (error) { stream.cancel("unusable answer"); fail(new Error(`The computer's answer could not be used: ${error instanceof Error ? error.message : String(error)}`)); }
        },
        data: chunk => { queue.push(chunk); wanted?.(); },
        end: () => { done(); over = true; if (!answered) { answered = true; reject(new Error("The computer closed the connection without an answer.")); } wanted?.(); },
        error: fail,
      });
      const answerWith = (status: number, answer: Record<string, string>) => status === 204 || status === 205 || status === 304
        ? new Response(null, { status, headers: answer })
        : new Response(new ReadableStream<Uint8Array>({
            start: value => { controller = value; },
            pull: async value => {
              while (!queue.length && !over) await new Promise<void>(next => { wanted = next; });
              const chunk = queue.shift();
              if (chunk) { value.enqueue(chunk); stream.consume(chunk.length); }
              else try { value.close(); } catch { /* it failed meanwhile */ }
            },
            cancel: () => { done(); stream.cancel("not needed any more"); },
          }, { highWaterMark: 0 }), { status, headers: answer });
      signal?.addEventListener("abort", abort, { once: true });
      void (async () => {
        try {
          if (body) await stream.write(body);
          else if (source) for (const reader = source.getReader();;) { const { value, done: last } = await reader.read(); if (last) break; await stream.write(value); }
          stream.end();
        } catch (error) {
          // The computer may answer (say, "no room") before it has read everything; then the answer is what counts.
          if (!answered && !stream.closed) { stream.cancel("the request body failed"); fail(error instanceof Error ? error : new Error(String(error))); }
        }
      })();
    });
  }
}
