// Service worker: offline app shell + turn notifications.
const VERSION = 'hf-v39';
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/engine.js',
  './js/util.js',
  './js/sanitize.js',
  './js/wheel.js',
  './js/config.js',
  './js/backend-demo.js',
  './js/backend-firebase.js',
  './js/backend-practice.js',
  './js/bot.js',
  './js/advisor.js',
  './js/sound.js',
  './fonts/bodoni-moda.woff2',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './icons/badge-96.png',
  './icons/react-gulp.png',
  './icons/react-toolbox.png',
];

self.addEventListener('install', (event) => {
  // cache: 'reload' skips the browser's HTTP cache, so a new version never installs old files.
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Firebase SDK files are versioned and never change: cache first.
  if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      const copy = res.clone();
      caches.open(VERSION).then((c) => c.put(req, copy));
      return res;
    })));
    return;
  }
  if (url.origin !== self.location.origin) return;

  // Network first so updates show up right away; fall back to the cache offline.
  event.respondWith(
    // no-cache: always ask the server (cheap when nothing changed), never a stale HTTP copy.
    (req.mode === 'navigate' ? fetch(req) : fetch(req, { cache: 'no-cache' })).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('./index.html') : Response.error()))),
  );
});

// ----- push notifications -----
// The Cloud Function sends data-only FCM messages: { title, body, url, tag }.
self.addEventListener('push', (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = { data: { body: event.data && event.data.text() } }; }
  const d = payload.data || payload.notification || payload;
  const title = d.title || 'Hand & Foot';
  const options = {
    body: d.body || 'It’s your turn.',
    icon: './icons/icon-192.png',
    badge: './icons/badge-96.png',
    tag: d.tag || 'hand-and-foot',
    renotify: true,
    data: { url: d.url || './' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data && event.notification.data.url ? event.notification.data.url : './', self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of all) {
      if (client.url.startsWith(self.registration.scope)) {
        client.postMessage({ type: 'open', url: target });
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});
