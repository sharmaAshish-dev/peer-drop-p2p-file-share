// PeerDrop service worker: makes the app installable and lets it open without a network.
//
// What it caches: the app page (network first, so updates show at once) and Next's build assets,
// whose file names change with every build. What it never touches: the signaling/relay WebSocket
// (/socket.io/), the health check, and anything from another origin. File data never passes
// through HTTP, and the share key lives in the URL #fragment, which is never part of a request,
// so neither can end up in a cache.
const SHELL = 'peerdrop-shell-v1';
const STATIC = 'peerdrop-static-v1';
const STATIC_MAX = 120; // old builds' assets are trimmed beyond this

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL)
      .then((c) => c.add(new Request('/', { cache: 'reload' })))
      .catch(() => {}) // offline install: the shell is cached on the next visit instead
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('peerdrop-') && k !== SHELL && k !== STATIC).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/socket.io/') || url.pathname === '/healthz' || url.pathname === '/sw.js') return;

  // The app page: network first; offline, the last copy (any ?view= maps to the same page).
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && url.pathname === '/') {
            const copy = res.clone();
            caches.open(SHELL).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/', { cacheName: SHELL }).then((r) => r || Response.error())),
    );
    return;
  }

  // Build assets (content-hashed) and icons: cache first.
  if (url.pathname.startsWith('/_next/static/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(
      caches.open(STATIC).then((cache) =>
        cache.match(req).then(
          (hit) =>
            hit ||
            fetch(req).then((res) => {
              if (res.ok) cache.put(req, res.clone()).then(() => trim(cache));
              return res;
            }),
        ),
      ),
    );
  }
});

async function trim(cache) {
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - STATIC_MAX))) await cache.delete(k);
}
