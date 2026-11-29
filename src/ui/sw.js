// Only the offline page is kept. The app's page holds the token and the API holds the data: neither is ever cached,
// so both always come from the running server.
const CACHE = 'flightdeck-offline-v2';
const KEPT = ['/offline.html', '/offline.js', '/tokens.css', '/app.css'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(KEPT)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const { pathname } = new URL(request.url);
  const fallback = request.mode === 'navigate' ? '/offline.html' : KEPT.includes(pathname) ? pathname : null;
  if (request.method !== 'GET' || !fallback) return;
  // The network first, always: the cache answers only when nothing does.
  event.respondWith(fetch(request).catch(() => caches.match(fallback)));
});
