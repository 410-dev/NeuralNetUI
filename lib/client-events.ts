/** Reads a stream of server-sent events as they arrive, until it ends. */
export async function* readServerEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
  const reader = body.getReader(), decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { value, done } = await reader.read(); if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const records = buffer.split(/\r?\n\r?\n/); buffer = records.pop() || "";
      for (const record of records) {
        const lines = record.split(/\r?\n/), of = (name: string) => lines.filter(line => line.startsWith(`${name}:`)).map(line => line.slice(name.length + 1).replace(/^ /, ""));
        const data = of("data").join("\n");
        if (data) yield { event: of("event")[0] || "message", data };
      }
    }
  } finally { void reader.cancel().catch(() => undefined); }
}
