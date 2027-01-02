// Resilient atomic-precached Service Worker for BuJo PWA.
// - Precache: bounded concurrency (4) + per-asset timeout & retry; still atomic so mixed old/new JS never activates.
// - Activation: waits cleanly until the user confirms reload (SKIP_WAITING message), preventing mid-session cache disruption.
// - Shell files (HTML/.css/.js/.png/.json): served only from cache. The cached HTML asks for "js/<CACHE_NAME>/app.js" (and its
//   imports follow), so one screen never mixes two versions even if the worker is replaced while the page is loading.
//   Updates arrive solely through a new worker whose downloads all belong to it (a half-propagated deploy fails and retries later).
// - Share target: shared text arrives as a POST body and is kept on the device; it never appears in a URL or reaches the server.
// - Bypasses /api/ requests and normalizes shell query-string keys.

const CACHE_NAME = 'bujo-shell-b64667cb43';
// SHA-256 per asset, stamped by publish-web.ps1 together with CACHE_NAME.
// index.html carries CACHE_NAME in a meta tag instead: ad blockers such as AdGuard rewrite HTML, which would never match a hash.
const ASSET_HASHES = {"./icon-192.png":"f0fdf921bf25d009fda5ff097c1095b82818c7184d267d836899acf50d248ae1","./icon-512.png":"677a9ebe2a8c13efb9551dc202e80e2e9d57bda277e4ea4ff172a7d4036f61a4","./manifest.json":"cc481c014f34669dc2673234b4dae1581ff330e6718037cb8401eea64213f97b","./styles.css":"0c1ea14f2e9c0fa02d50704faf942c1b1ec022324d8177b4eb6df4781c79a400","./js/app.js":"79781de5c89e6dcf332b158a31a77685d84001127a9d1cc6b84d1936272a9223","./js/bujo-core.js":"db8b535b55280c7410ffdf10f42852e6105ba913086f78794440be8a7916b226","./js/date-jump.js":"5749868aefdd4ee66520c02ba1ff5152aaf88336f4de0c9a76b85f6befd15fa8","./js/drag-context.js":"fcd34532e6d4bb29aad1483f72004226bba713d60939e45ae49c43a44eaa9aee","./js/habits.js":"9ad45e14ec628ebb56aba13da350382afb0c8ee7b656482e8a705b6392b35a4b","./js/habits-ui.js":"21ca1eee29c2dcbad8fba12c64396d1830a27dde0e326d8a6a158eb0c733dfb2","./js/idb-store.js":"a72eb66f5fe8ff73cec354a34d3e189937aff014b4249e8e773eccb0283e7c90","./js/markdown.js":"164301dfd09f552fd946840270c9316b474aa92470ad54abcf7c518e0fbfa1ed","./js/media.js":"d55b88426a89257560b2a5a4dba33cbd9077baebe00900bfc1dc9269a9587b2a","./js/modals.js":"e33c125c8b3ab9a76493c11d8e1362e85826383397a2b395a9a12b196ae4c55e","./js/previews.js":"7b7813011158fc4d397fdfd1a982dc5b728b3c6e96bed4f042b6fbc03c693d65","./js/routine.js":"ad924de397bddad9db2e80d5426141a746575d479f1ac978ed144fe52285aff4","./js/routine-ui.js":"8b6ce6f5ff8f136d1674c7159a8fb1606b092fcb0d6358084d729cfd1b122848","./js/snippets.js":"cfb5fc6bff299e3173ac85306717b5b6ebcee684cd8a0857f6d373962ea5ce8c","./js/storage.js":"fafc525e1b1cdcd6d002fc93b225e6c798469bf3af5ec199a28f6d130befa543","./js/ui-helpers.js":"7ad3660deef4378e68206e215fbac2ea56ef8229d6c694783dea3e6e44af73eb","./js/views.js":"277817025c1cc1d4c4fb62fbf3c232befae304a71106d4329212f859a988e05a","./js/workout.js":"ac5de305b354e945d2eb056e0907b3ea8a0277eba69110df372a62adbb8d3174"};
const SHARE_CACHE = 'bujo-share-inbox'; // also read by js/app.js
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
  './js/snippets.js',
  './js/storage.js',
  './js/ui-helpers.js',
  './js/views.js',
  './js/workout.js'
];

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchWithTimeout(url, timeoutMs, cacheMode) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { cache: cacheMode, credentials: 'same-origin', signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// Returns the response to store, or null when the download belongs to another version
async function checkedAsset(asset, res) {
  if (asset === './' || asset === './index.html') {
    const html = await res.text();
    if (!html.includes(CACHE_NAME)) return null;
    const pinned = html.replace('./js/app.js', `./js/${CACHE_NAME}/app.js`).replace('./styles.css', `./${CACHE_NAME}/styles.css`);
    return new Response(pinned, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }
  const expected = ASSET_HASHES[asset];
  return !expected || (await sha256Hex(await res.clone().arrayBuffer())) === expected ? res : null;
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
      const checked = await checkedAsset(asset, res);
      if (!checked) throw new Error(`Precache version mismatch: ${asset}`);
      await cache.put(new Request(absUrl), checked);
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

// The previous version stays cached for pages still using it. Only a first install takes over pages that have no worker yet.
async function activateVersion() {
  const older = (await caches.keys()).filter((k) => k !== CACHE_NAME && k !== SHARE_CACHE);
  await Promise.all(older.slice(0, -1).map((k) => caches.delete(k)));
  if (!older.length) await self.clients.claim();
}

self.addEventListener('activate', (event) => event.waitUntil(activateVersion()));

async function cacheFirst(req, cacheKey) {
  const pinned = cacheKey.match(/\/(bujo-shell-\w+)(?=\/)/);
  const plainKey = pinned ? cacheKey.replace(pinned[0], '') : cacheKey;
  const cache = await caches.open(pinned ? pinned[1] : CACHE_NAME);
  const res = (await cache.match(plainKey)) || (await fetch(pinned ? plainKey : req));
  // Drop the stored URL so that imports inside a pinned module resolve to pinned addresses too
  return pinned ? new Response(res.body, { status: res.status, headers: { 'Content-Type': res.headers.get('Content-Type') || '' } }) : res;
}

async function receiveShare(req) {
  const form = await req.formData();
  const field = (name) => String(form.get(name) || '');
  const cache = await caches.open(SHARE_CACHE);
  await cache.put(
    new URL(`./share-target/${Date.now()}`, self.location.href).href,
    new Response(JSON.stringify({ title: field('share_title'), text: field('share_text'), url: field('share_url') }))
  );
  return Response.redirect(new URL('./', self.location.href).href, 303);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const root = new URL('./', self.location.href).pathname;

  if (req.method === 'POST' && url.pathname === `${root}share-target`) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return;

  const isShellRoot = url.pathname === root || url.pathname === `${root}index.html`;
  if (!isShellRoot && !/\.(css|js|png|json)$/i.test(url.pathname)) return;
  event.respondWith(cacheFirst(req, url.origin + (isShellRoot ? root : url.pathname)));
});
