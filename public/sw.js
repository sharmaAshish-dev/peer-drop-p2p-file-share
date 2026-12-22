// PeerDrop service worker: makes the app installable and lets it open without a network.
//
// What it caches: the app page (network first, so updates show at once) and Next's build assets,
// whose file names change with every build. What it never touches: the signaling/relay WebSocket
// (/socket.io/), the health check, and anything from another origin. File data only crosses HTTP
// as a streamed download this worker answers itself (never fetched, never cached), and the share
// key lives in the URL #fragment, which is never part of a request, so neither can end up in a cache.
const SHELL = 'peerdrop-shell-v1';
const STATIC = 'peerdrop-static-v1';
const STATIC_MAX = 120; // old builds' assets are trimmed beyond this

// Streamed downloads: the page posts { type: 'peerdrop-dl', id, size, mime, disposition } with a
// MessagePort, then opens /__peerdrop/dl/<id> in a hidden iframe. The decrypted file flows
// page -> port -> ReadableStream -> the browser's download manager, never into a cache.
const DL = '/__peerdrop/dl/';
const downloads = new Map(); // id -> { port, size, mime, disposition }; consumed on first fetch
const streaming = new Map(); // id -> port, while its response is being read

self.addEventListener('message', (event) => {
  const d = event.data;
  // The ping event keeps us alive; the reply tells the page this worker still holds the stream
  // (a restarted worker has lost it, and stays silent).
  if (d && d.type === 'peerdrop-ping') return streaming.get(d.id)?.postMessage({ alive: true });
  if (!d || d.type !== 'peerdrop-dl' || typeof d.id !== 'string' || !event.ports[0]) return;
  downloads.set(d.id, { port: event.ports[0], size: d.size, mime: d.mime, disposition: d.disposition });
  event.ports[0].postMessage({ pulled: 0 }); // tells the page the entry exists, so the iframe can't race it
});

function download(id) {
  const dl = downloads.get(id);
  if (!dl) return new Response(null, { status: 404 });
  downloads.delete(id);
  const { port } = dl;
  streaming.set(id, port);
  const stop = () => {
    streaming.delete(id);
    port.close();
  };
  let enqueued = 0;
  let closing = false; // the page sent its last chunk; close once the browser has read it all
  let waiting = false; // the reader is waiting on an empty queue (pull ran, nothing enqueued since)
  const close = (controller) => {
    controller.close();
    port.postMessage({ closed: true }); // the file is fully in the download manager's hands
    stop();
  };
  const body = new ReadableStream(
    {
      start(controller) {
        port.onmessage = ({ data }) => {
          if (data.abort) {
            stop();
            controller.error(new Error('aborted')); // the browser marks the download failed and drops the file
            return;
          }
          if (data.chunk) {
            controller.enqueue(new Uint8Array(data.chunk));
            enqueued += data.chunk.byteLength;
            waiting = false;
          }
          if (data.done) {
            // Not closed yet: a cancel (download denied or cancelled, disk error) must still reach the page.
            closing = true;
            if (waiting) close(controller); // nothing left to read, and no pull is coming
          }
        };
      },
      // highWaterMark 0: pull runs only when the reader is waiting on an empty queue, so
      // everything enqueued so far has really been consumed by the browser.
      pull(controller) {
        if (closing) return close(controller);
        waiting = true;
        port.postMessage({ pulled: enqueued });
      },
      cancel() {
        port.postMessage({ cancel: true }); // user cancelled the download: unblock the page's writes
        stop();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    headers: {
      'Content-Type': dl.mime || 'application/octet-stream',
      'Content-Length': String(dl.size),
      'Content-Disposition': dl.disposition,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': 'sandbox', // a peer-declared text/html must never run script in our origin
    },
  });
}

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
  // Before the navigate branch: the hidden download iframe's request is a navigation.
  if (url.pathname.startsWith(DL)) {
    event.respondWith(download(url.pathname.slice(DL.length)));
    return;
  }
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
