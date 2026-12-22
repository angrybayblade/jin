/*
 * jin's service worker: notifications on this device (Web Push), and nothing else. It caches
 * nothing and handles no fetches: jin always loads from its server.
 *
 * - push: the daemon's notice (apps/daemon/src/webpush.ts), decrypted by the browser:
 *   { title, body, tag, url }. The icon's badge counts what arrived since jin was last opened.
 * - notificationclick: opens jin at the place (or focuses a jin window there), or the address
 *   where it happened (a PR comment, a Slack message).
 * - The page clears the count when it is shown (components/Notifications.tsx).
 */
const BADGE = "jin-badge";

async function bump() {
  try {
    const c = await caches.open(BADGE);
    const r = await c.match("/count");
    const n = (r ? Number(await r.text()) : 0) + 1;
    await c.put("/count", new Response(String(n)));
    if (self.navigator.setAppBadge) await self.navigator.setAppBadge(n);
  } catch {
    // no badge here
  }
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let m = { title: "jin", body: "", tag: undefined, url: "/" };
  try {
    m = { ...m, ...e.data.json() };
  } catch {
    // an empty or unreadable push still shows (iOS requires every push to show something)
  }
  e.waitUntil(Promise.all([self.registration.showNotification(m.title, { body: m.body, tag: m.tag, data: { url: m.url }, icon: "/icon-192.png", badge: "/icon-192.png" }), bump()]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const raw = (e.notification.data && e.notification.data.url) || "/";
  const url = new URL(raw, self.location.origin);
  e.waitUntil(
    (async () => {
      // Elsewhere (GitHub, Slack): a new window there.
      if (url.origin !== self.location.origin) return self.clients.openWindow(url.href);
      const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const win = wins.find((w) => new URL(w.url).origin === url.origin);
      if (win) {
        await win.focus();
        return win.navigate(url.href).catch(() => self.clients.openWindow(url.href));
      }
      return self.clients.openWindow(url.href);
    })(),
  );
});
