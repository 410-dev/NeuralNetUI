// Neural Chat service worker: makes the app installable over HTTPS.
// It caches nothing; every request goes to the network. Page navigations that
// fail while offline get a small fallback page instead of the browser error.
const OFFLINE_HTML = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Neural Chat</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#0a0a0c;color:#e8e8ec;font-family:system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}button{margin-top:16px;padding:10px 18px;border-radius:10px;border:1px solid #2a2a30;background:#16161a;color:inherit;font:inherit;cursor:pointer}</style></head><body><div><p>서버에 연결할 수 없습니다.<br>Can't reach the server.</p><button onclick="location.reload()">다시 시도 / Retry</button></div></body></html>`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", event => {
  if (event.request.mode !== "navigate") return;
  event.respondWith(fetch(event.request).catch(() => new Response(OFFLINE_HTML, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  })));
});

// Agent notifications. Every device receives them, each message under its own tag so that none hides an earlier one. A
// "close" message, sent once the person looks at the agent on any device, closes all of them everywhere.
const AGENT_TAG = "neuralnetui-agent";

self.addEventListener("push", event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  const group = data.tag || AGENT_TAG, agent = group === AGENT_TAG, urgent = data.urgent === true;
  event.waitUntil((async () => {
    if (data.close) {
      // Browsers expect a visible notification for each push, so a silent replacement is shown and closed at once.
      await self.registration.showNotification(data.title || "Neural Chat", { tag: group, silent: true, renotify: false });
      for (const notification of await self.registration.getNotifications()) if (notification.tag === group || notification.tag.startsWith(`${group}:`)) notification.close();
      return;
    }
    await self.registration.showNotification(data.title || "Neural Chat", {
      body: data.body || "", tag: agent ? `${group}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}` : group, renotify: true,
      // The agent says which of its messages may interrupt; the others arrive without a sound, as in the mobile app.
      silent: agent && !urgent, requireInteraction: urgent,
      icon: "/pwa/icon-192.png", badge: "/pwa/icon-192.png", data: { url: data.url || "/?agent=1" },
    });
  })());
});

/** Windows that show the app itself: files and the computer's screen open in tabs of their own, which cannot navigate. */
const showsApp = client => { const url = new URL(client.url); return url.origin === self.location.origin && (url.pathname === "/" || url.pathname.startsWith("/chat/")); };

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/?agent=1", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(showsApp);
    if (existing) { await existing.focus(); existing.postMessage(/[?&]agent=1\b/.test(url) ? { type: "open-agent" } : { type: "open-url", url }); return; }
    await self.clients.openWindow(url);
  })());
});
