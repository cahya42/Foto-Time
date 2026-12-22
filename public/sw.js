/* FotoTime service worker: cache-first untuk aset lokal agar aplikasi tetap bisa dibuka offline. */
const CACHE = 'fototime-shell-v23';
const OFFLINE = 'fototime-offline-v1';
const OFFLINE_HOSTS = new Set(['tile.openstreetmap.org', 'nominatim.openstreetmap.org', 'api.open-meteo.com']);

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-maskable.svg'])).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== OFFLINE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (OFFLINE_HOSTS.has(url.hostname)) {
    event.respondWith(
      caches.open(OFFLINE).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              cache.put(req, copy).catch(() => undefined);
            }
            return res;
          }).catch(() => cached || Response.error());
        })
      )
    );
    return;
  }

  if (url.origin !== self.location.origin) return;
  // Jangan cache modul dev/Vite agar tidak memakai kode basi saat pengembangan.
  if (url.pathname.startsWith('/src/') || url.pathname.startsWith('/node_modules/') || url.pathname.startsWith('/@')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./index.html', copy)).catch(() => undefined);
          return res;
        })
        .catch(() => caches.match('./index.html').then((r) => r || caches.match('./')))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then((cached) => {
      if (cached) return cached;
      return fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => undefined);
        }
        return res;
      });
    })
  );
});
