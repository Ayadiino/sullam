/* Sullam service worker: cache app shell for installable PWA.
   Network-first for pages/data so questions stay fresh. */
const CACHE = 'sullam-v76';
const SHELL = ['./', './index.html', './manifest.webmanifest', './assets/icon-192.png', './assets/icon-512.png',
  './css/tailwind.css?v=76', './css/styles.css?v=76', './css/retention.css?v=76', './js/theme-init.js', './js/vendor/qrcode.js', './js/verifier-config.js', './js/verifier.js'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.pathname.includes('admin')) return;
  // Never cache invite links: the private room code must not persist in SW cache.
  for (const k of reqUrl.searchParams.keys()) if (k.toLowerCase() === 'room') return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res.ok && new URL(event.request.url).origin === self.location.origin) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {}); }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
