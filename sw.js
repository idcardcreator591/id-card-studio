// Multi-School ID Card Studio Pro — Hardened Offline-First Service Worker (2026.12.15-v21.1)
// Unified v19.0 + v20.x hardening:
//  • Shell-poisoning guard (only '/', '/index.html' read/write SHELL_KEY)
//  • Redirected response re-wrap (GitHub Pages '/repo' -> '/repo/')
//  • Navigation Preload + Range-request bypass + ?refresh= forced network bypass (12s nav timeout)
//  • Verified CORS-only LIB_CACHE with 160-entry LRU trim
const APP_VERSION = '2026.12.15-v21.1';
const CACHE_PREFIX = 'idcard-studio-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}${APP_VERSION}`;
const LIB_CACHE = 'idcard-studio-libs-v3';
const LIB_CACHE_MAX_ENTRIES = 160;
const ASSET_TIMEOUT_MS = 6000;
const NAV_TIMEOUT_MS = 12000;
const CDN_TIMEOUT_MS = 10000;
const SHELL_KEY = './index.html';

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

const OPAQUE_ALLOW_HOSTS = [
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'tessdata.projectnaptha.com'
];

const BYPASS_HOSTS = [
  'firebasedatabase.app',
  'firebaseio.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com'
];

let _shellCached = null;
const hostMatches = (hostname, list) => list.some((h) => hostname === h || hostname.endsWith('.' + h));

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

async function cleanResponse(res) {
  if (!res || !res.redirected) return res;
  const body = await res.blob();
  return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - maxEntries; i++) await cache.delete(keys[i]);
  } catch {}
}

async function fetchCdnVerified(url, fallbackReq) {
  try {
    return await fetchWithTimeout(new Request(url, { mode: 'cors', credentials: 'omit' }), CDN_TIMEOUT_MS);
  } catch (_) {
    return fetchWithTimeout(fallbackReq || new Request(url, { mode: 'no-cors' }), CDN_TIMEOUT_MS);
  }
}

async function storeCdnSafe(url, res) {
  const hostname = new URL(url).hostname;
  if (res && res.ok && res.status === 200 && res.type === 'cors') {
    const lib = await caches.open(LIB_CACHE);
    await lib.put(url, res);
    await trimCache(LIB_CACHE, LIB_CACHE_MAX_ENTRIES);
  } else if (res && res.type === 'opaque' && hostMatches(hostname, OPAQUE_ALLOW_HOSTS)) {
    const lib = await caches.open(LIB_CACHE);
    await lib.put(url, res);
    await trimCache(LIB_CACHE, LIB_CACHE_MAX_ENTRIES);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      const results = await Promise.allSettled(
        APP_SHELL.map(async (url) => {
          const res = await fetchWithTimeout(new Request(url, { cache: 'reload' }), NAV_TIMEOUT_MS);
          if (!res || !res.ok || res.type === 'opaque') throw new Error('HTTP ' + (res ? res.status : 0));
          await cache.put(url, await cleanResponse(res));
        })
      );
      _shellCached = results[0].status === 'fulfilled' || results[1].status === 'fulfilled';
      if (!_shellCached) console.warn('[SW] App shell NOT cached — offline start will wait for next online visit.');
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) =>
            (k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME) ||
            k === 'idcard-studio-libs-v1' ||
            k === 'idcard-studio-libs-v2'
          )
          .map((k) => caches.delete(k))
      );
      try {
        if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      } catch {}
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (event.data.type === 'GET_VERSION' && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: APP_VERSION, shellCached: _shellCached });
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
  if (req.headers.has('range')) return;

  // Always bypass Firebase Auth/RTDB & live version checks
  if (isVersionCheck(req, url) || hostMatches(url.hostname, BYPASS_HOSTS)) {
    return;
  }

  // Verified LIB_CACHE for CDN libraries & Google Fonts
  if (hostMatches(url.hostname, CDN_HOSTS)) {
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

  // Same-origin app shell & assets: shell-poisoning safe + redirect re-wrap + ?refresh= bypass
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const scope = getScopePath();
        const relPath = scope && url.pathname.startsWith(scope)
          ? url.pathname.slice(scope.length)
          : url.pathname;
        const isNav = req.mode === 'navigate';
        const isShellPath = relPath === '' || relPath === '/' || relPath === '/index.html';
        const isForceRefresh = (isNav || isShellPath) && url.searchParams.has('refresh');
        const acceptsHtml = (req.headers.get('accept') || '').includes('text/html');
        const cacheKey = isShellPath ? SHELL_KEY : req;
        const cached = isForceRefresh ? null : ((await cache.match(cacheKey, { ignoreSearch: true })) || (isShellPath ? null : await cache.match(req, { ignoreSearch: true })));

        const preload = (!isForceRefresh && isNav && event.preloadResponse) ? event.preloadResponse.catch(() => null) : Promise.resolve(null);
        const netReq = isForceRefresh ? new Request(SHELL_KEY, { cache: 'reload' }) : req;
        const networkPromise = preload
          .then((pre) => pre || fetchWithTimeout(netReq, (isNav || isShellPath) ? NAV_TIMEOUT_MS : ASSET_TIMEOUT_MS))
          .then(async (res) => {
            if (!res || res.type === 'opaqueredirect') return res;
            if (isShellPath) {
              const ct = (res.headers.get('content-type') || '').toLowerCase();
              if (res.ok && res.status === 200 && res.type !== 'opaque' && (!ct || ct.includes('text/html'))) {
                cache.put(SHELL_KEY, await cleanResponse(res.clone())).catch(() => {});
              }
            } else if (res.ok && res.status === 200 && res.type === 'basic') {
              cache.put(req, await cleanResponse(res.clone())).catch(() => {});
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkPromise);
          return cached;
        }
        const net = await networkPromise;
        if (net) return (isNav || isShellPath) ? cleanResponse(net) : net;

        if (isNav || acceptsHtml) {
          const fallback = await cache.match(SHELL_KEY);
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
