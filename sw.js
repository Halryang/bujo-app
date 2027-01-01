// Resilient atomic-precached Service Worker for BuJo PWA.
// - Precache: bounded concurrency (4) + per-asset timeout & retry; still atomic so mixed old/new JS never activates.
// - Activation: waits cleanly until the user confirms reload (SKIP_WAITING message), preventing mid-session cache disruption.
// - HTML / navigation: Network-first with 3s timeout -> instant cached fallback on slow/offline networks.
// - Static shell assets (.css/.js/.png/.json): Stale-While-Revalidate (SWR) for fast mobile startup.
// - Bypasses /api/ requests and normalizes shell query-string keys.

const CACHE_NAME = 'bujo-shell-362a270ffd';
const HTML_NETWORK_TIMEOUT_MS = 3000;
const PRECACHE_CONCURRENCY = 4;
const PRECACHE_TIMEOUT_MS = 10000;
const PRECACHE_RETRIES = 1;
const PRECACHE_RETRY_DELAY_MS = 500;

const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './js/app.js',
  './js/bujo-core.js',
  './js/date-jump.js',
  './js/drag-context.js',
  './js/habits.js',
  './js/habits-ui.js',
  './js/idb-store.js',
  './js/markdown.js',
  './js/media.js',
  './js/modals.js',
  './js/previews.js',
  './js/routine.js',
  './js/routine-ui.js',
  './js/storage.js',
  './js/ui-helpers.js',
  './js/views.js',
  './js/workout.js'
];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, timeoutMs, cacheMode = 'no-cache') {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: cacheMode, credentials: 'same-origin', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function precacheAsset(cache, asset) {
  const absUrl = new URL(asset, self.location.href).href;
  let lastErr = null;
  for (let attempt = 0; attempt <= PRECACHE_RETRIES; attempt++) {
    try {
      const res = await fetchWithTimeout(absUrl, PRECACHE_TIMEOUT_MS, 'reload');
      if (!res || !res.ok) {
        throw new Error(`Precache failed: ${asset} (${res ? res.status : 'no-response'})`);
      }
      await cache.put(new Request(absUrl), res);
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < PRECACHE_RETRIES) {
        await delay(PRECACHE_RETRY_DELAY_MS);
      }
    }
  }
  throw lastErr || new Error(`Precache failed: ${asset}`);
}

async function precacheAllAssets(cache, assets) {
  const queue = assets.slice();
  const workerCount = Math.max(1, Math.min(PRECACHE_CONCURRENCY, queue.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next) await precacheAsset(cache, next);
    }
  });
  await Promise.all(workers);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => precacheAllAssets(cache, CORE_ASSETS))
      .catch(async (err) => {
        await caches.delete(CACHE_NAME).catch(() => {});
        throw err;
      })
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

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
