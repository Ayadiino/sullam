/* Sullam service worker v142: precache full shell, network-first w/ timeout.
   CACHE and asset ?v= must match index/admin asset versions (v142). */
const CACHE = 'sullam-v142';
const V = '?v=142';
const SHELL = ['./', './index.html', './auth-action.html', './privacy.html', './manifest.webmanifest', './assets/icon-180.png', './assets/icon-192.png', './assets/icon-512.png', './assets/favicon.svg',
  './data/categories.json',
  './assets/avatars/hero-01-baby.webp', './assets/avatars/hero-02-student.webp', './assets/avatars/hero-03-idea.webp', './assets/avatars/hero-04-explorer.webp',
  './assets/avatars/hero-05-champion.webp', './assets/avatars/hero-06-knight.webp', './assets/avatars/hero-07-wizard.webp', './assets/avatars/hero-08-king.webp',
  './css/tailwind.css' + V, './css/styles.css' + V, './css/retention.css' + V,
  './js/theme-init.js' + V, './js/auth-action.js' + V, './js/privacy.js' + V, './js/dialog.js' + V, './js/config.js' + V, './js/sound.js' + V, './js/validation.js' + V,
  './js/retention.js' + V, './js/vendor/firebase-app-compat.js' + V, './js/vendor/firebase-auth-compat.js' + V,
  './js/vendor/firebase-database-compat.js' + V, './js/verifier-config.js' + V, './js/verifier.js' + V,
  './js/app.js' + V, './js/multiplayer.js' + V, './js/i18n.js' + V];
self.addEventListener('install', (event) => {
  // cache:'reload' so precache never bakes in a stale mixed-version shell.
  const requests = SHELL.map((url) => new Request(url, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(requests)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.pathname.includes('admin') || reqUrl.pathname.includes('management-ayad-7x9k')) return;
  // Auth-action links carry a one-time oobCode in the query: never cache
  // that URL and never answer it with the index fallback (which would
  // swallow the code). Straight to network, untouched (v133).
  if (reqUrl.pathname.endsWith('auth-action.html')) return;
  const network = fetch(event.request).then((res) => {
    if (res.ok && reqUrl.origin === self.location.origin) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {}); }
    return res;
  });
  if (event.request.mode === 'navigate') {
    // Network-first, but a hanging connection must not blank-hang the
    // cold start: after 2.5s fall back to the precached shell (assets
    // are versioned ?v=NN, so shell+assets stay consistent).
    const fallback = () => caches.match('./index.html', { ignoreSearch: true }).then((r) => r || caches.match(event.request, { ignoreSearch: true }));
    const timeout = new Promise((resolve) => setTimeout(() => resolve(fallback()), 2500));
    event.respondWith(Promise.race([network, timeout]).then((res) => res || network).catch(fallback));
    return;
  }
  const timeout = new Promise((resolve) => setTimeout(() => resolve(caches.match(event.request)), 2500));
  event.respondWith(Promise.race([network, timeout]).then((res) => res || network).catch(() => caches.match(event.request)));
});
