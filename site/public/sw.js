const V = 'kc-v5';
const TILES = 'kc-tiles-v1';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'cameras.json', 'manifest.webmanifest',
  'icons/icon-192.png', 'icons/icon-512.png',
  'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(V).then(c => Promise.all(SHELL.map(u => c.add(u).catch(() => {})))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
async function trimTiles() {
  const c = await caches.open(TILES); const ks = await c.keys();
  for (let i = 0; i < ks.length - 1500; i++) await c.delete(ks[i]);
}
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // map tiles: network first, keep a copy for weak signal on the road
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    e.respondWith(fetch(req).then(r => { const cp = r.clone(); caches.open(TILES).then(c => c.put(req, cp)).then(trimTiles); return r; })
      .catch(() => caches.match(req)));
    return;
  }
  // camera list: always try to get the newest
  if (url.pathname.endsWith('cameras.json')) {
    e.respondWith(fetch(req).then(r => { const cp = r.clone(); caches.open(V).then(c => c.put(req, cp)); return r; }).catch(() => caches.match(req)));
    return;
  }
  // app files: network first so updates arrive at once, cache when offline
  if (url.origin === self.location.origin) {
    e.respondWith(fetch(req, { cache: 'no-cache' }).then(r => { const cp = r.clone(); caches.open(V).then(c => c.put(req, cp)); return r; }).catch(() => caches.match(req)));
    return;
  }
  e.respondWith(caches.match(req).then(m => m || fetch(req)));
});
