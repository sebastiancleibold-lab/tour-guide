// Service Worker: App offline nutzbar. App-Dateien: erst Netz, dann Cache.
// Kartenkacheln und Bilder: aus dem Cache, sobald einmal angesehen (für Funklöcher).
const CACHE = 'tour-v27', TILES = 'tour-tiles-v1';
const FILES = ['./', './index.html', './app.js', './style.css', './manifest.webmanifest', './vendor/leaflet/leaflet.js', './vendor/leaflet/leaflet.css', './tours/index.json', './icons/icon-192.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('tour-') && k !== CACHE && k !== TILES).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.hostname === 'tile.openstreetmap.org' || url.hostname === 'upload.wikimedia.org' || url.hostname === 'commons.wikimedia.org' || url.hostname === 'thumb.wikimedia.org') {
    e.respondWith(caches.open(TILES).then(c => c.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; }))));
    return;
  }
  if (url.origin !== location.origin) return;
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return r; })
    .catch(() => caches.match(req).then(r => r || caches.match('./index.html'))));
});
