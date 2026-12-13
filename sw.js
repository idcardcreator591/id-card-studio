// Multi-School ID Card Studio Pro — Offline-First Service Worker
// Independent GitHub Pages & Firebase ready (zero hardcoded school branding)
const APP_VERSION = '2026.12.13-v2';
const CACHE_PREFIX = 'idcard-studio-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
const LIB_CACHE = 'idcard-studio-libs-v1';

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

const CDN_HOSTS = [
  'unpkg.com',
  'cdn.jsdelivr.net',
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
];

const BYPASS_HOSTS = [
  'firebasedatabase.app',
  'firebaseio.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com'
];

function isVersionCheck(urlObj) {
  return urlObj.searchParams.has('_vcheck');
}

async function fetchWithTimeout(req, ms = 6000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(req, { signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: APP_VERSION });
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Always bypass Firebase & live version checks
  if (isVersionCheck(url) || BYPASS_HOSTS.some((h) => url.hostname.endsWith(h))) {
    return;
  }

  // CDN libraries & fonts: cache-first with background refresh
  if (CDN_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) {
    event.respondWith(
      caches.open(LIB_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        if (cached) return cached;
        try {
          const res = await fetchWithTimeout(req, 8000);
          if (res && (res.ok || res.type === 'opaque')) {
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        } catch {
          return cached || new Response('', { status: 504, statusText: 'Offline' });
        }
      })
    );
    return;
  }

  // Same-origin app shell: stale-while-revalidate for instant offline boot
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const isNav = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
        const cacheKey = isNav ? './index.html' : req;
        const cached = (await cache.match(cacheKey)) || (await cache.match(req));

        const networkPromise = fetchWithTimeout(req, 5000)
          .then((res) => {
            if (res && res.ok) {
              cache.put(cacheKey, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const net = await networkPromise;
        if (net) return net;
        const fallback = await cache.match('./index.html');
        return fallback || new Response('Offline — please reconnect once to load the app.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
      })
    );
  }
});
