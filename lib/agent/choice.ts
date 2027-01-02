/**
 * Suggestion cards and task threads, shared by the server and the agent screen (no server imports).
 *
 * A tap on a suggestion card (suggest_action in the main chat, request_input's answers in a task thread) is sent as
 * an ordinary message whose hidden context line names the card: `<agent-choice for="<tool call or run id>">label</agent-choice>`.
 * The card reads its own answer back from that line, so nothing else has to be stored.
 */

const A2UI_ACTION = /^<a2ui-action>\n[\s\S]*\n<\/a2ui-action>$/;
const CHOICE = /^<agent-choice for="([A-Za-z0-9_:.-]{1,200})">([^<\n]{0,200})<\/agent-choice>$/;

/** The hidden context a button press may carry to the model; anything else is dropped. */
export function agentContextPrefix(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (A2UI_ACTION.test(value)) return value.slice(0, 100_000);
  if (CHOICE.test(value)) return value;
  return undefined;
}

const escapeLabel = (label: string) => label.replace(/[<>\n]/g, " ").trim().slice(0, 200);

/** The context line for a tap on one card's answer. */
export function choicePrefix(cardId: string, label: string) {
  return `<agent-choice for="${cardId.replace(/[^A-Za-z0-9_:.-]/g, "").slice(0, 200)}">${escapeLabel(label)}</agent-choice>`;
}

/** Which card a message answered, and with what. */
export function readChoice(contextPrefix: string | undefined): { cardId: string; label: string } | undefined {
  if (!contextPrefix) return undefined;
  for (const line of contextPrefix.split("\n")) {
    const match = CHOICE.exec(line.trim());
    if (match) return { cardId: match[1], label: match[2] };
  }
  return undefined;
}

/**
 * A main-chat notice from a task starts with `**title** · state` (the model reads it that way); the agent screen
 * shows the title and state as the thread header instead.
 */
export function readThreadNotice(content: string): { title: string; state: string; body: string } | undefined {
  const match = /^\*\*(.+?)\*\* · ([^\n]{1,40})(?:\n\n([\s\S]*))?$/.exec(content);
  return match ? { title: match[1], state: match[2], body: (match[3] ?? "").trim() } : undefined;
}

export type SuggestionCard = { title: string; body?: string; options: string[] };

/** The answers a call offers. Tool arguments are stored as the model wrote them, so a list may be anything. */
const optionsOf = (value: unknown) => Array.isArray(value)
  ? [...new Set(value.filter((item): item is string => typeof item === "string").map(item => item.trim().slice(0, 60)).filter(Boolean))].slice(0, 4) : [];

/** A request_input call's question, if its arguments hold one. */
export function questionOf(args: unknown): { question: string; options: string[] } | undefined {
  const value = args && typeof args === "object" ? args as { question?: unknown; options?: unknown } : {};
  return typeof value.question === "string" && value.question.trim() ? { question: value.question, options: optionsOf(value.options) } : undefined;
}

/** A suggest_action call's card, if its arguments make one. */
export function suggestionOf(args: unknown): SuggestionCard | undefined {
  if (!args || typeof args !== "object") return undefined;
  const value = args as { title?: unknown; body?: unknown; options?: unknown };
  const title = typeof value.title === "string" ? value.title.trim() : "";
  const options = optionsOf(value.options);
  if (!title || !options.length) return undefined;
  return { title, ...(typeof value.body === "string" && value.body.trim() ? { body: value.body.trim() } : {}), options };
}
