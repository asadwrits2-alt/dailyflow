/* DailyFlow service worker — offline-first PWA caching, tuned for iOS Safari.
   Strategy:
   - Install: precache the complete app shell + every JS/CSS asset it needs.
     One failed entry never blocks installation.
   - Navigations: CACHE-FIRST. On cold start (e.g. iOS Home-Screen relaunch with
     no connectivity) the cached /app shell is served instantly — the app never
     waits for a network response before rendering. A fresh copy is refreshed in
     the background when online. respondWith NEVER resolves undefined.
   - Redirected responses are never cached (protects the /app shell from being
     overwritten by a login redirect).
   - /api/* is always network, never cached.
   - Static assets: cache-first + background refresh; last-resort network. */
const CACHE = 'dailyflow-shell-v4';

const PRECACHE = [
  '/app',
  '/offline',
  '/manifest.json',
  '/css/style.css',
  '/css/shell.css',
  '/js/app.js',
  '/js/shell/i18n.js',
  '/js/shell/idb.js',
  '/js/shell/ui.js',
  '/js/shell/index.js',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-192.png',
  '/icons/icon-maskable-512.png',
];

/* ---------- helpers ---------- */

/** True only for complete, same-origin, non-redirected 2xx responses.
    Redirects (e.g. /app → /login when logged out) must never be cached. */
function isCacheable(res) {
  try {
    return res && res.ok && res.type !== 'opaque' && res.type !== 'opaqueredirect' && !res.redirected;
  } catch (e) {
    return false;
  }
}

async function putIfCacheable(key, res) {
  if (!isCacheable(res)) return;
  const cache = await caches.open(CACHE);
  await cache.put(key, res.clone());
}

/** Refresh an entry in the background (never affects the response we already served). */
function refreshInBackground(evt, request) {
  if (!self.navigator.onLine) return; // skip pointless offline fetches
  evt.waitUntil((async () => {
    try {
      const res = await fetch(request, { cache: 'no-store' });
      if (isCacheable(res)) {
        const cache = await caches.open(CACHE);
        await cache.put(request.url, res.clone());
      }
    } catch (e) { /* offline — ignore */ }
  })());
}

/** The exact cached response for a navigation, guaranteed non-redirected. */
async function cachedNavigation(request) {
  const cache = await caches.open(CACHE);
  const exact = await cache.match(request, { ignoreVary: true });
  if (exact && !exact.redirected) return exact;
  const shell = await cache.match('/app', { ignoreVary: true });
  if (shell && !shell.redirected) return shell;
  return null;
}

function offlineFallbackResponse() {
  return new Response(
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>DailyFlow</title><style>body{font-family:-apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7fb;color:#1f2937}'
    + 'main{text-align:center;padding:24px}h1{font-size:20px}p{color:#6b7280;font-size:14px}</style></head>'
    + '<body><main><h1>DailyFlow is offline</h1><p>This screen appears only if the app shell was never cached.<br>'
    + 'Connect to the internet once and reopen DailyFlow.</p></main></body></html>',
    { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }
  );
}

/* ---------- install / activate ---------- */

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((cache) => Promise.allSettled(
        PRECACHE.map(async (url) => {
          const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
          if (isCacheable(res)) await cache.put(url, res);
          // redirected/failed entries are skipped — the navigation fallback chain covers them
        })
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* ---------- fetch ---------- */

self.addEventListener('fetch', (e) => {
  const req = e.request;

  if (req.method !== 'GET') return;                 // never intercept POST/PUT/DELETE
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;  // never intercept cross-origin
  if (url.pathname.startsWith('/api/')) return;     // API: always live network, never cached

  const accept = req.headers.get('accept') || '';
  const isNavigation = req.mode === 'navigate' || accept.includes('text/html');

  /* ---- navigations: cache-first (iOS cold-start safe) ---- */
  if (isNavigation) {
    e.respondWith((async () => {
      const cached = await cachedNavigation(req);
      if (cached) {
        refreshInBackground(e, req); // keep the shell fresh for next launch
        return cached;
      }
      // Nothing cached yet (first visit before SW activation): try network.
      try {
        const res = await fetch(req); // navigation requests are redirect:'manual' — a 302 passes straight through
        if (isCacheable(res) && url.pathname === '/app') {
          const clone = res.clone();
          e.waitUntil(putIfCacheable('/app', clone)); // only cache the shell itself, never other server pages
        }
        return res;
      } catch (err) {
        const offline = await caches.match('/offline', { ignoreVary: true });
        return offline || offlineFallbackResponse(); // never resolve undefined
      }
    })());
    return;
  }

  /* ---- static assets: cache-first + background refresh ---- */
  e.respondWith((async () => {
    const cached = await caches.match(req, { ignoreVary: true });
    if (cached) {
      refreshInBackground(e, req);
      return cached;
    }
    try {
      const res = await fetch(req);
      if (isCacheable(res)) {
        const clone = res.clone();
        e.waitUntil(putIfCacheable(req, clone));
      }
      return res;
    } catch (err) {
      // asset missing offline — fail the subresource, not the whole page
      return new Response('', { status: 504, statusText: 'Offline', headers: { 'Content-Type': req.headers.get('accept') || 'text/plain' } });
    }
  })());
});

/* message hook: allows the page to force-skip waiting updates if ever needed */
self.addEventListener('message', (e) => {
  if (e.data === 'SKIP_WAITING') self.skipWaiting();
});
