'use strict';
/* sw.js: the service worker. It keeps a copy of the app's own files, so the app opens without internet.
   After you change any file, raise VERSION. Devices then fetch the new files and use them the next time they open the app. */
const VERSION = '1.2.3', PREFIX = 'life-tracker-', CACHE = PREFIX + VERSION;
const FILES = ['./', 'index.html', 'style.css', 'courses.js', 'logic.js', 'store.js', 'sync.js', 'app.js', 'font.woff2', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => { // remove this app's older copies, and nothing else
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return; // sync goes straight to GitHub
  e.respondWith(caches.open(CACHE).then(c => c.match(e.request, { ignoreSearch: true })).then(hit => hit || fetch(e.request)));
});
