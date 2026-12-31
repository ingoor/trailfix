'use strict';
/* Keeps the app and the saved maps on the device. Raise CACHE with every release, together with VERSION in js/upload.js and the version in sw-sync.js. */
const CACHE = 'trailfix-app-1.5.0', SAVED = 'trailfix-map', SEEN = 'trailfix-seen', MAP_HOST = 'https://tiles.openfreemap.org';
const FILES = ['./', 'index.html', 'styles.css', 'manifest.webmanifest', 'style/map.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  'vendor/maplibre-gl.mjs', 'vendor/maplibre-gl-worker.mjs', 'vendor/maplibre-gl.css',
  ...['geo', 'tags', 'paths', 'changes', 'cut', 'around', 'tips', 'files', 'fit', 'api', 'upload', 'config', 'db', 'send', 'auth', 'tiles', 'area', 'gpx', 'gps', 'icons', 'map', 'ui', 'app'].map(f => `js/${f}.js`)];
/* Lettering and symbols that every saved area needs: Latin, Hebrew and Arabic. */
const BASICS = ['/planet', ...['ofm.json', 'ofm.png', 'ofm@2x.json', 'ofm@2x.png'].map(f => '/sprites/ofm_f384/' + f),
  ...['Regular', 'Bold', 'Italic'].flatMap(w => ['0-255', '256-511', '1280-1535', '1536-1791', '8192-8447'].map(r => `/fonts/Noto%20Sans%20${w}/${r}.pbf`))];

self.addEventListener('install', e => e.waitUntil((async () => {
  await (await caches.open(CACHE)).addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  const saved = await caches.open(SAVED);
  await Promise.all(BASICS.map(async p => { try { if (!await saved.match(MAP_HOST + p)) await saved.add(MAP_HOST + p); } catch { /* loaded when it is first shown */ } }));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('trailfix-app-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin === MAP_HOST) { e.respondWith(mapPart(e.request.url)); return; }
  if (url.origin !== location.origin || url.pathname.startsWith('/mock')) return;
  e.respondWith((async () => (await (await caches.open(CACHE)).match(e.request.mode === 'navigate' ? 'index.html' : e.request, { ignoreSearch: true })) || fetch(e.request))());
});

async function mapPart(url) {
  const key = url.replace(/\/planet\/[^/]+\/(\d+\/\d+\/\d+\.pbf)$/, '/planet/$1'), saved = await caches.open(SAVED), seen = await caches.open(SEEN);
  const old = (await saved.match(key)) || (await seen.match(key));
  const age = old ? Date.now() - Date.parse(old.headers.get('date') || 0) : Infinity;
  if (old && (!navigator.onLine || age < (key.endsWith('/planet') ? 3600e3 : 14 * 864e5))) return old;
  try {
    const res = await fetch(url, old ? { signal: AbortSignal.timeout(5000) } : {});
    if (res.ok) {
      const store = (await saved.match(key)) || !key.includes('/planet/') ? saved : seen;
      store.put(key, res.clone()).then(() => store === seen && Math.random() < 0.02 && trim(seen)).catch(() => {});
      return res;
    }
    return old || res;
  } catch (err) { if (old) return old; throw err; }
}
async function trim(cache) { const keys = await cache.keys(); await Promise.all(keys.slice(0, Math.max(0, keys.length - 1500)).map(k => cache.delete(k))); }
