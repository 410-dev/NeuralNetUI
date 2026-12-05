/**
 * Timing of one model response stream, logged when the stream fails so a cut-off connection (Node's fetch reports
 * it only as "terminated") can be traced: how long it ran, when bytes last arrived, whether keep-alives kept coming.
 */
export type StreamStats = {
  startedAt: number;
  headersAt?: number;
  firstPayloadAt?: number;
  lastByteAt?: number;
  bytes: number;
  chunks: number;
  keepAlives: number;
  payloads: number;
  maxGapMs: number;
};

export function createStreamStats(now = Date.now()): StreamStats {
  return { startedAt: now, bytes: 0, chunks: 0, keepAlives: 0, payloads: 0, maxGapMs: 0 };
}

/** Records one chunk read from the response body. */
export function noteChunk(stats: StreamStats, size: number, now = Date.now()) {
  const previous = stats.lastByteAt ?? stats.headersAt ?? stats.startedAt;
  stats.maxGapMs = Math.max(stats.maxGapMs, now - previous);
  stats.lastByteAt = now;
  stats.bytes += size;
  stats.chunks += 1;
}

/** Records one SSE record: a comment line (": keep-alive") or a data payload. */
export function noteRecord(stats: StreamStats, record: string, now = Date.now()) {
  const lines = record.split(/\r?\n/).filter(line => line.trim());
  if (!lines.length) return;
  if (lines.every(line => line.startsWith(":"))) { stats.keepAlives += 1; return; }
  if (lines.some(line => line.startsWith("data:"))) { stats.payloads += 1; stats.firstPayloadAt ??= now; }
}

/** The error and its `cause` chain as `name: message [code]` parts, e.g. undici's "terminated" ← "other side closed [UND_ERR_SOCKET]". */
export function errorChain(error: unknown, depth = 5): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let i = 0; i < depth && current != null; i += 1) {
    if (current instanceof Error || typeof current === "object") {
      const item = current as { name?: unknown; message?: unknown; code?: unknown; cause?: unknown };
      const code = typeof item.code === "string" || typeof item.code === "number" ? ` [${item.code}]` : "";
      parts.push(`${String(item.name ?? "Error")}: ${String(item.message ?? "")}${code}`);
      current = item.cause;
    } else { parts.push(String(current)); break; }
  }
  return parts.join(" <- ");
}

const seconds = (ms: number | undefined) => ms === undefined ? "-" : `${(ms / 1000).toFixed(1)}s`;

/** One log line describing a failed stream. */
export function describeStreamFailure(stats: StreamStats, error: unknown, context: Record<string, string | number | boolean | undefined>, now = Date.now()): string {
  const fields = Object.entries(context).filter(([, value]) => value !== undefined && value !== "").map(([key, value]) => `${key}=${value}`);
  const since = (at: number | undefined) => at === undefined ? undefined : at - stats.startedAt;
  return [
    "Model stream failed:", ...fields,
    `elapsed=${seconds(now - stats.startedAt)}`,
    `headers=${seconds(since(stats.headersAt))}`,
    `firstPayload=${seconds(since(stats.firstPayloadAt))}`,
    `sinceLastByte=${seconds(stats.lastByteAt === undefined ? undefined : now - stats.lastByteAt)}`,
    `maxGap=${seconds(stats.maxGapMs)}`,
    `bytes=${stats.bytes}`, `chunks=${stats.chunks}`, `payloads=${stats.payloads}`, `keepAlives=${stats.keepAlives}`,
    `error=${JSON.stringify(errorChain(error))}`,
  ].join(" ");
}
