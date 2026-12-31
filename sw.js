// Atomic-precached Service Worker for BuJo PWA.
// - HTML / navigation: Network-first with 3s timeout -> instant cached fallback on slow/offline networks.
// - Static shell assets (.css/.js/.png/.json): Stale-While-Revalidate (SWR) for fast mobile startup.
// - Bypasses /api/ requests and normalizes shell query-string keys.

const CACHE_NAME = 'bujo-shell-44fed99688';
const HTML_NETWORK_TIMEOUT_MS = 3000;

const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './js/app.js',
  './js/bujo-core.js',
  './js/drag-context.js',
  './js/habits.js',
  './js/habits-ui.js',
  './js/idb-store.js',
  './js/markdown.js',
  './js/media.js',
  './js/modals.js',
  './js/previews.js',
  './js/storage.js',
  './js/ui-helpers.js',
  './js/views.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        CORE_ASSETS.map((asset) => {
          const absUrl = new URL(asset, self.location.href).href;
          const req = new Request(absUrl, { cache: 'reload' });
          return fetch(req).then((res) => {
            if (!res.ok) throw new Error(`Precache failed: ${asset} (${res.status})`);
            return cache.put(new Request(absUrl), res);
          });
        })
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function fetchWithTimeout(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: 'no-cache', credentials: 'same-origin', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function networkFirstHtml(reqUrl, cacheKey) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const res = await fetchWithTimeout(reqUrl, HTML_NETWORK_TIMEOUT_MS);
    if (res && res.status === 200) {
      await cache.put(cacheKey, res.clone());
      return res;
    }
    const cached = await cache.match(cacheKey, { ignoreSearch: true });
    return cached || res;
  } catch (err) {
    const cached = await cache.match(cacheKey, { ignoreSearch: true });
    if (cached) return cached;
    throw err;
  }
}

async function staleWhileRevalidate(reqUrl, cacheKey, event) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(cacheKey);

  const networkPromise = fetch(reqUrl, { cache: 'no-cache', credentials: 'same-origin' })
    .then(async (res) => {
      if (res && res.status === 200) {
        await cache.put(cacheKey, res.clone());
      }
      return res;
    })
    .catch((err) => {
      if (!cached) throw err;
      return null;
    });

  if (cached) {
    event.waitUntil(networkPromise);
    return cached;
  }
  return networkPromise;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  const isShellRoot = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  const isStaticAsset = /\.(css|js|png|json)$/i.test(url.pathname);
  if (!isShellRoot && !isStaticAsset) return;

  const cacheKey = isShellRoot
    ? new Request(new URL('./', self.location.href).href)
    : new Request(url.origin + url.pathname);

  if (isShellRoot) {
    event.respondWith(networkFirstHtml(req.url, cacheKey));
  } else {
    event.respondWith(staleWhileRevalidate(req.url, cacheKey, event));
  }
});
