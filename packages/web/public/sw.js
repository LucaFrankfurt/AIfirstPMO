/* Kolibri service worker.
 *
 * The app shell is precached so a cold start works offline; data never touches
 * the HTTP cache because it lives in IndexedDB and syncs through /api/sync.
 * Uploaded files are kept for offline use only: online the server is asked, since
 * who may read a file changes and a session ends.
 */
const VERSION = 'kolibri-v3';
const SHELL = `${VERSION}-shell`;
const FILES = `${VERSION}-files`;
/* `icon-192` and `badge-96` are here for the push handler rather than the shell.
   They are 9KB together, and a notification that renders without its mark
   because the network was slow is the one moment the mark is doing real work. */
const PRECACHE = [
  '/', '/index.html', '/manifest.webmanifest',
  '/icon.svg', '/icon-192.png', '/badge-96.png',
];

/* What the server answers itself, outside the app, and the worker never touches.

   It used to be `/api/` and `/mcp` alone, and everything else went through the
   worker. A navigation was answered network-first and stored as the app shell —
   whatever page it was. A support widget's window lives on this origin, so in a
   browser that had the app, opening a chat window replaced the shell with it:
   measured on 2 December 2026, the app opened offline afterwards was "Chat ·
   This chat is not available right now." Any other GET went through the
   cache-first branch below, which stores only the shell and `/assets/` — for the
   rest, a widget's live stream included, a detour that bought nothing.

   `/w/` is the widget's window, its calls and its stream; `/s/` a shared link;
   `/calendar/` a feed; `/oauth/` and `/.well-known/` an MCP client signing in;
   `/openapi.json` the API described. */
const SERVER_PATHS = ['/api/', '/mcp', '/w/', '/s/', '/calendar/', '/oauth/', '/.well-known/', '/openapi.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll(PRECACHE).catch(() => undefined))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

/* A push carries nothing.
 *
 * The server sends an empty notification on purpose: encrypting a payload would
 * mean a whole cryptography stack on the server to deliver a sentence this
 * worker can simply ask for. Same origin, same session — so the message is
 * fetched here, and never sits encrypted on a push service's disk.
 */
self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let title = 'Kolibri';
    let body = 'Something happened in your workspace.';
    let url = '/inbox';

    try {
      const response = await fetch('/api/notifications/latest', { credentials: 'include' });
      if (response.ok) {
        const latest = await response.json();
        if (!latest || !latest.title) return; // nothing unread: say nothing
        title = latest.title;
        body = latest.body || '';
        url = latest.url || '/inbox';
      }
    } catch {
      // Offline, or signed out. The generic line above is still true, and a
      // silent push is worse than a vague one.
    }

    await self.registration.showNotification(title, {
      body,
      // Both are PNG rather than the SVG: Chrome on Android silently drops an
      // SVG notification icon, and a badge is masked down to its alpha, so the
      // white tile would have arrived in the status bar as a filled square.
      icon: '/icon-192.png',
      badge: '/badge-96.png',
      // One at a time: a phone that was off for an hour should not stack
      // fifteen identical banners.
      tag: 'kolibri',
      renotify: true,
      data: { url },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/inbox';
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // A tab that is already open is focused rather than a second one opened.
    for (const client of clients) {
      if (client.url.includes(self.location.origin)) {
        await client.focus();
        if ('navigate' in client) await client.navigate(url).catch(() => undefined);
        return;
      }
    }
    await self.clients.openWindow(url);
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Live, and not the app's: the API (the client handles offline itself), and
  // the pages the server draws for people who are not in the app.
  if (SERVER_PATHS.some((path) => url.pathname.startsWith(path))) return;

  if (url.pathname.startsWith('/files/')) {
    event.respondWith(
      caches.open(FILES).then(async (cache) => {
        let response;
        try {
          response = await fetch(request);
        } catch (error) {
          const hit = await cache.match(request);
          if (hit) return hit;
          throw error;
        }
        if (response.ok) cache.put(request, response.clone());
        // Signed out or expired: no copy answers for a session that is gone.
        else if (response.status === 401) await caches.delete(FILES);
        else if (response.status === 403 || response.status === 404) await cache.delete(request);
        return response;
      }),
    );
    return;
  }

  // Navigations: network first so a deploy is picked up, cache as the fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html').then((hit) => hit ?? new Response('Offline', { status: 503 }))),
    );
    return;
  }

  // Fingerprinted assets and the shell: cache first. Nothing else is stored, so
  // nothing else is the worker's to answer — the browser fetches it as if there
  // were no worker, a stream included.
  if (!url.pathname.startsWith('/assets/') && !PRECACHE.includes(url.pathname)) return;
  event.respondWith(
    caches.open(SHELL).then(async (cache) => {
      const hit = await cache.match(request);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) cache.put(request, response.clone());
      return response;
    }),
  );
});
