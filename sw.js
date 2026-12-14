// Multi-School ID Card Studio Pro — Hardened Offline-First Service Worker (2026.12.14-v20.11)
// Independent GitHub Pages & Firebase ready (zero hardcoded school branding)
const APP_VERSION = '2026.12.14-v20.11';
const CACHE_PREFIX = 'idcard-studio-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
// Long-lived cache ONLY for verifiable CORS 200 OK CDN responses (never opaque errors)
const LIB_CACHE = 'idcard-studio-libs-v3';
const ASSET_TIMEOUT_MS = 6000;
const NAV_TIMEOUT_MS = 12000;
const CDN_TIMEOUT_MS = 10000;

const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png'
];

const CDN_HOSTS = [
  'cdn.sheetjs.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'tessdata.projectnaptha.com'
];

// Never cache opaque cross-origin responses in long-lived LIB_CACHE
const OPAQUE_ALLOW_HOSTS = [];

const BYPASS_HOSTS = [
  'firebasedatabase.app',
  'firebaseio.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com'
];

function getScopePath() {
  try {
    return new URL(self.registration.scope).pathname.replace(/\/+$/, '') || '';
  } catch {
    return '';
  }
}

function isVersionCheck(req, urlObj) {
  return (
    req.mode !== 'navigate' &&
    (req.cache === 'no-store' ||
      urlObj.searchParams.has('_vcheck') ||
      urlObj.searchParams.has('vcheck') ||
      urlObj.searchParams.has('_ver'))
  );
}

async function fetchWithTimeout(req, ms = ASSET_TIMEOUT_MS) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try {
    return await fetch(req, ctrl ? { signal: ctrl.signal } : undefined);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function fetchCdnVerified(url, fallbackReq) {
  try {
    return await fetchWithTimeout(new Request(url, { mode: 'cors', credentials: 'omit' }), CDN_TIMEOUT_MS);
  } catch (_) {
    return fetchWithTimeout(fallbackReq || new Request(url, { mode: 'no-cors' }), CDN_TIMEOUT_MS);
  }
}

async function storeCdnSafe(url, res) {
  if (res && res.ok && res.status === 200 && res.type === 'cors') {
    const lib = await caches.open(LIB_CACHE);
    await lib.put(url, res);
  } else if (res && res.type === 'opaque' && OPAQUE_ALLOW_HOSTS.includes(new URL(url).hostname)) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(url, res);
  }
  // Anything else (404/500/opaque) is never cached
}

self.addEventListener('install', (event) => {
  // Do NOT auto-skipWaiting so unsaved modal edits are never interrupted;
  // page activates on user click via SKIP_WAITING message.
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        APP_SHELL.map(async (url) => {
          try {
            const res = await fetchWithTimeout(new Request(url, { cache: 'reload' }), ASSET_TIMEOUT_MS);
            if (res && res.ok && res.type !== 'opaque') await cache.put(url, res);
          } catch (err) {
            console.warn('[SW] Precache skipped:', url, err && err.message ? err.message : err);
          }
        })
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) =>
              (k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME) ||
              k === 'idcard-studio-libs-v1' ||
              k === 'idcard-studio-libs-v2'
            )
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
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

  // Always bypass Firebase Auth/RTDB & live version checks
  if (isVersionCheck(req, url) || BYPASS_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) {
    return;
  }

  // Verified CORS-only LIB_CACHE for CDN libraries & Google Fonts
  if (CDN_HOSTS.some((h) => url.hostname === h || url.hostname.endsWith('.' + h))) {
    event.respondWith(
      caches.open(LIB_CACHE).then(async (cache) => {
        const cached = await cache.match(req, { ignoreVary: true });
        if (cached) return cached;
        try {
          const res = await fetchCdnVerified(req.url, req);
          event.waitUntil(storeCdnSafe(req.url, res.clone()).catch(() => {}));
          return res;
        } catch {
          return new Response('Offline CDN', { status: 503, statusText: 'Service Unavailable' });
        }
      })
    );
    return;
  }

  // Same-origin app shell & assets: instant cache-first + background revalidate with strict type checks
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const scope = getScopePath();
        const relPath = scope && url.pathname.startsWith(scope)
          ? url.pathname.slice(scope.length)
          : url.pathname;
        const isNav = req.mode === 'navigate' || relPath === '' || relPath === '/' || relPath === '/index.html';
        const isForceRefresh = isNav && url.searchParams.has('refresh');
        const acceptsHtml = (req.headers.get('accept') || '').includes('text/html');
        const cacheKey = isNav ? './index.html' : req;
        const cached = isForceRefresh ? null : ((await cache.match(cacheKey)) || (await cache.match(cacheKey, { ignoreSearch: true })));

        const netReq = isForceRefresh ? new Request('./index.html', { cache: 'reload' }) : req;
        const networkPromise = fetchWithTimeout(netReq, isNav ? NAV_TIMEOUT_MS : ASSET_TIMEOUT_MS)
          .then((res) => {
            if (!res || res.type === 'opaqueredirect') return res;
            if (isNav) {
              const ct = (res.headers.get('content-type') || '').toLowerCase();
              if (res.ok && res.status === 200 && res.type !== 'opaque' && (!ct || ct.includes('text/html'))) {
                cache.put('./index.html', res.clone()).catch(() => {});
              }
            } else if (res.ok && res.status === 200 && res.type === 'basic') {
              cache.put(req, res.clone()).catch(() => {});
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

        if (isNav || acceptsHtml) {
          const fallback = await cache.match('./index.html');
          return fallback || new Response(
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline - ID Card Studio Pro</title><body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f1f5f9;text-align:center;padding:24px"><div style="max-width:340px;background:#fff;padding:24px;border-radius:14px;box-shadow:0 8px 24px rgba(0,0,0,.08)"><h2>Offline Mode</h2><p style="color:#475569;font-size:14px">Reconnect once to load ID Card Studio Pro, then it works 100% offline.</p><button onclick="location.reload()" style="background:#1e3a8a;color:#fff;border:0;padding:10px 18px;border-radius:9px;font-weight:700;cursor:pointer">Retry</button></div></body>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      })
    );
  }
});
