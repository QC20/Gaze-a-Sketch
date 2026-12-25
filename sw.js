/**
 * Offline support and instant repeat visits.
 *
 *  - The big, rarely changing files (MediaPipe runtime + model, fonts) are served from the cache once
 *    downloaded. VENDOR_CACHE is a fingerprint of them: after updating one, `npm test` gives the new name.
 *  - Everything else is fetched from the network first, so a new deploy shows up straight away, with
 *    the cache as the fallback when offline.
 */
/* global self, caches */
const VENDOR_CACHE = 'gaze-vendor-92266b8aec';
const APP_CACHE = 'gaze-app-v3';

const SHELL = [
  './',
  'index.html',
  'css/style.css',
  'manifest.webmanifest',
  'assets/favicon.svg',
  'assets/icon-192.png',
  ...['main', 'device', 'ink', 'guide', 'audio', 'eyestrip', 'stylus', 'palette', 'activities', 'challenge', 'pop', 'fx', 'peek', 'store', 'share', 'toy-render', 'motion', 'link', 'perf'].map((f) => `js/${f}.js`),
  ...['tracker', 'detector', 'worker', 'accuracy', 'calibration', 'coords', 'features', 'filters', 'gestures', 'model'].map((f) => `js/gaze/${f}.js`),
  'js/examples/data.js',
  'js/examples/paths.js',
];
const FONTS = ['assets/fonts/nunito-latin.woff2', 'assets/fonts/pacifico-latin.woff2'];
/** Ask the server whether it changed: a browser-cached copy could be half of an older deploy. */
const fresh = (url) => new Request(url, { cache: 'no-cache' });

self.addEventListener('install', (e) => {
  e.waitUntil(
    Promise.all([caches.open(APP_CACHE).then((c) => c.addAll(SHELL.map(fresh))), caches.open(VENDOR_CACHE).then((c) => c.addAll(FONTS))]).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('gaze-') && k !== APP_CACHE && k !== VENDOR_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(request) {
  const cache = await caches.open(VENDOR_CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone());
  return res;
}

async function networkFirst(request) {
  const cache = await caches.open(APP_CACHE);
  try {
    const res = await fetch(request, { cache: 'no-cache' });
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch (e) {
    const hit = (await cache.match(request, { ignoreSearch: true })) ?? (request.mode === 'navigate' && (await cache.match('index.html')));
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const big = url.pathname.includes('/vendor/') || url.pathname.includes('/assets/fonts/');
  e.respondWith(big ? cacheFirst(e.request) : networkFirst(e.request));
});
