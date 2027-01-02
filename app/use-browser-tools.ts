"use client";

import { useRef } from "react";
import { runInBrowserSandbox } from "@/lib/code-runner-client";
import { isFinished, type ChatJobSnapshot } from "@/lib/open-chat";
import { clientRendererFor } from "@/lib/tools/catalog";
import { normalizeCodeRunResult, readCodeRunRequest } from "@/lib/tools/code-runner";
import type { ToolEvent } from "@/lib/types";

const OWN_REPLY = "neural-own-reply";

/**
 * Answers the tool calls a browser has to answer: where the person is, and code run in the sandbox of this page.
 *
 * Every page that shows the chat sees such a call, and the first answer counts. So the page the message was sent from
 * answers at once, and another one only steps in when nobody has answered for a while (that page may be closed). A
 * refusal from a page that stepped in says nothing about the others, so it waits once more.
 */
export function useBrowserTools(call: (chatId: string, toolCallId: string, value: unknown) => void) {
  const handled = useRef(new Set<string>()), waiting = useRef(new Set<string>());

  function locate(answer: (value: unknown) => void, refuse: (reason: string) => void) {
    if (!navigator.geolocation) { refuse("Geolocation is not supported by this browser."); return; }
    navigator.geolocation.getCurrentPosition(
      position => answer({ latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy }),
      failure => refuse(failure.message || "Location permission was denied."),
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 15_000 },
    );
  }

  /** Runs a waiting code call in this browser's sandbox and sends the report back; the server never runs it. */
  function runCode(event: ToolEvent, answer: (value: unknown) => void) {
    const request = readCodeRunRequest(event.arguments);
    if (!request) { answer({ error: "The code request could not be read." }); return; }
    void runInBrowserSandbox(request)
      .then(raw => answer(normalizeCodeRunResult(raw, request.language)))
      .catch(caught => answer({ error: caught instanceof Error ? caught.message : String(caught) }));
  }

  return function answerToolCalls(snapshot: ChatJobSnapshot, sentHere: boolean) {
    const events = (snapshot.message.toolEvents || []).filter(event => ["location", "code-runner"].includes(clientRendererFor(event.name) || ""));
    for (const event of events) if (event.status === "waiting" && !isFinished(snapshot)) waiting.current.add(event.id); else waiting.current.delete(event.id);
    // Remembered per tab, so that it still holds after the page was loaded again.
    try { if (sentHere && events.length) sessionStorage.setItem(OWN_REPLY, snapshot.message.id); else sentHere ||= sessionStorage.getItem(OWN_REPLY) === snapshot.message.id; } catch { /* storage can be off */ }
    for (const event of events) {
      if (!waiting.current.has(event.id) || handled.current.has(event.id)) continue;
      handled.current.add(event.id);
      const open = () => waiting.current.has(event.id);
      const answer = (value: unknown) => { if (open()) call(snapshot.conversationId, event.id, value); };
      const start = () => {
        if (!open()) return;
        if (clientRendererFor(event.name) === "code-runner") runCode(event, answer);
        else locate(answer, reason => { if (sentHere) answer({ error: reason }); else setTimeout(() => answer({ error: reason }), 20_000); });
      };
      if (sentHere) start(); else setTimeout(start, document.hidden ? 10_000 : 5_000);
    }
  };
}
