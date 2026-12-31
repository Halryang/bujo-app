// Atomic-precached network-first service worker for BuJo PWA.
// Cleans old caches on activate, normalizes shell query-string keys, and bypasses /api/.
const CACHE_NAME = 'bujo-shell-20261231122158';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './js/app.js',
  './js/bujo-core.js',
  './js/habits.js',
  './js/storage.js',
  './js/markdown.js',
  './js/media.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        CORE_ASSETS.map((asset) => {
          const req = new Request(new URL(asset, self.location.href).href, { cache: 'reload' });
          return fetch(req).then((res) => {
            if (!res.ok) throw new Error(`Precache failed: ${asset} (${res.status})`);
            return cache.put(new Request(new URL(asset, self.location.href).href), res);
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

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never intercept local API requests
  if (url.pathname.startsWith('/api/')) return;

  const isShellRoot = url.pathname.endsWith('/') || url.pathname.endsWith('/index.html');
  const cacheable = /\.(html|css|js|png|json)$/i.test(url.pathname) || isShellRoot;
  if (!cacheable) return;

  // Normalize query-string cache key (e.g. ?share_url=...) to avoid unbounded cache bloat
  const cacheKey = isShellRoot
    ? new Request(new URL('./', self.location.href).href)
    : new Request(url.origin + url.pathname);

  event.respondWith(
    fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(cacheKey, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(cacheKey, { ignoreSearch: isShellRoot }))
  );
});
