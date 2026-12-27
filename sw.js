/* Sullam service worker v80: precache full shell, network-first w/ timeout. */
const CACHE = 'sullam-v80';
const V = '?v=80';
const SHELL = ['./', './index.html', './manifest.webmanifest', './assets/icon-192.png', './assets/icon-512.png',
  './css/tailwind.css' + V, './css/styles.css' + V, './css/retention.css' + V,
  './js/theme-init.js' + V, './js/config.js' + V, './js/sound.js' + V, './js/validation.js' + V,
  './js/retention.js' + V, './js/vendor/firebase-app-compat.js' + V, './js/vendor/firebase-auth-compat.js' + V,
  './js/vendor/firebase-database-compat.js' + V, './js/verifier-config.js' + V, './js/verifier.js' + V,
  './js/app.js' + V, './js/vendor/qrcode.js' + V, './js/multiplayer.js' + V, './js/i18n.js' + V];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.pathname.includes('admin')) return;
  for (const k of reqUrl.searchParams.keys()) if (k.toLowerCase() === 'room') return;
  const network = fetch(event.request).then((res) => {
    if (res.ok && reqUrl.origin === self.location.origin) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {}); }
    return res;
  });
  if (event.request.mode === 'navigate') {
    // Never serve a stale index.html on a slow connection: old HTML + new
    // JS/CSS (or vice versa) caused clipped toasts and broken rooms.
    event.respondWith(network.catch(() => caches.match(event.request).then((r) => r || caches.match('./index.html'))));
    return;
  }
  const timeout = new Promise((resolve) => setTimeout(() => resolve(caches.match(event.request)), 2500));
  event.respondWith(Promise.race([network, timeout]).then((res) => res || network).catch(() => caches.match(event.request)));
});
