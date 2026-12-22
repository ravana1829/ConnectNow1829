// Network-first: always tries the latest files, falls back to the saved copy when offline.
const CACHE = 'connectnow-v45';
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/app.html', '/css/style.css', '/js/config.js', '/js/i18n.js', '/js/chat-tr.js', '/js/lang-ta.js', '/js/lang-ru.js', '/js/ads.js', '/js/app.js', '/js/rt.js', '/js/media.js', '/js/emoji-data.js', '/icons/icon-192.png']).catch(() => {}))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api') || u.pathname.startsWith('/socket.io')) return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request)));
});
