/** A refusal by a model server. `message` keeps what the server said, which the code reads; people get describeModelError. */
export class ModelServerError extends Error {
  readonly status: number;
  /** The body as the server sent it. */
  readonly detail: string;
  constructor(message: string, status: number, detail: string) { super(message); this.name = "ModelServerError"; this.status = status; this.detail = detail; }
}

/** The sentence in an error body: `error.message` of the usual JSON shapes (Google wraps it in a list), else the text itself. */
export function providerMessage(detail: string): string {
  let text = detail;
  try {
    const parsed: unknown = JSON.parse(detail), body = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: unknown; message?: unknown; detail?: unknown } | null;
    const error = body?.error as { message?: unknown } | string | undefined;
    const found = [typeof error === "object" ? error?.message : error, body?.message, body?.detail].find(item => typeof item === "string" && item.trim());
    if (found) text = String(found);
  } catch { /* not JSON */ }
  return text.replace(/\s+/g, " ").trim().slice(0, 500);
}

const SHORT = {
  key: { ko: "모델 서버가 이 작업 공간의 API 키를 거부했습니다. 관리자에게 알려 주세요.", en: "The model server rejected the workspace's API key. Tell an administrator." },
  busy: { ko: "모델 서버의 요청 한도에 도달했습니다. 잠시 후 다시 시도해 주세요.", en: "The model server's request limit is reached. Try again in a moment." },
  missing: { ko: "모델 서버에서 이 모델을 찾을 수 없습니다. 다른 모델을 고르거나 관리자에게 알려 주세요.", en: "The model server does not have this model. Choose another one or tell an administrator." },
  server: { ko: "모델 서버에서 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.", en: "The model server had an error. Try again in a moment." },
  request: { ko: "모델 서버가 요청을 받아들이지 않았습니다. 메시지를 줄이거나 첨부 파일을 빼고 다시 시도해 주세요.", en: "The model server did not accept the request. Try a shorter message or leave out the attachments." },
};
const kindOf = (status: number): keyof typeof SHORT => status === 401 || status === 402 || status === 403 ? "key" : status === 429 ? "busy" : status === 404 ? "missing" : status >= 500 ? "server" : "request";

/**
 * What a person reads about a failed request. A provider's own words can name the key, the organization or paths of the
 * server, so only administrators see them; the others learn what kind of problem it is.
 */
export function describeModelError(error: unknown, { admin, language }: { admin: boolean; language: "ko" | "en" }): string {
  if (!(error instanceof ModelServerError)) return error instanceof Error ? error.message : "Chat generation failed.";
  const short = `${SHORT[kindOf(error.status)][language]} (HTTP ${error.status})`, said = admin ? providerMessage(error.detail) : "";
  return said ? `${short} ${said}` : short;
}
