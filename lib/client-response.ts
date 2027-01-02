/** An answer that is not OK. `code` is the server's own word for some refusals ("stale", "replying", "setup-code"). */
export class ClientResponseError extends Error {
  readonly status: number; readonly code?: string;
  constructor(message: string, status: number, code?: string) { super(message); this.name = "ClientResponseError"; this.status = status; this.code = code; }
}

/** The chosen interface language, which the page's own language follows. */
const pageLanguage = () => typeof document !== "undefined" && document.documentElement.lang.startsWith("en") ? "en" : "ko";

/**
 * Reads a JSON API response in the browser. A body that is not JSON (a reverse proxy or tunnel error page sent in
 * place of the app's answer) becomes a readable error naming the HTTP status, instead of a bare JSON.parse failure.
 * A response that is not OK throws its `error` message.
 */
export async function readApiResponse<T = Record<string, unknown>>(response: Response, locale: "ko" | "en" = pageLanguage()): Promise<T> {
  const text = await response.text();
  let body: unknown;
  try { body = text ? JSON.parse(text) : {}; }
  catch {
    const preview = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    throw new ClientResponseError(locale === "ko"
      ? `서버가 JSON이 아닌 응답(HTTP ${response.status})을 보냈습니다. NeuralNetUI 앞의 프록시나 터널이 응답을 바꿨을 수 있습니다.${preview ? ` 응답: ${preview}` : ""}`
      : `The server sent a non-JSON response (HTTP ${response.status}). A proxy or tunnel in front of NeuralNetUI may have replaced it.${preview ? ` Response: ${preview}` : ""}`, response.status);
  }
  const record = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if (!response.ok) throw new ClientResponseError(typeof record.error === "string" && record.error ? record.error : `HTTP ${response.status}`, response.status, typeof record.code === "string" ? record.code : undefined);
  return record as T;
}
