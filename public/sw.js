/* WIRECREW service worker: keeps the app shell available offline (tablet offline mode). */
const CACHE = 'wirecrew-2.8.0';
const SHELL = ['/', '/styles.css?v=2.8.0', '/js/theme.js?v=2.8.0', '/js/core.js?v=2.8.0', '/js/admin.js?v=2.8.0', '/js/tablet.js?v=2.8.0', '/js/tv.js?v=2.8.0', '/js/report.js?v=2.8.0', '/js/main.js?v=2.8.0', '/fonts/rajdhani-latin-400-normal.woff2', '/fonts/rajdhani-latin-500-normal.woff2', '/fonts/rajdhani-latin-600-normal.woff2', '/fonts/rajdhani-latin-700-normal.woff2', '/icon.svg', '/manifest.webmanifest'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
