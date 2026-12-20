/* Garage Build Sheets — service worker.
 * Cache-first for the app shell so the garage works offline in the
 * shop. Version lives in the cache name; bump it on every release. */
var CACHE_NAME = 'garage-build-sheets-v21';
var CACHE_PREFIX = 'garage-build-sheets-';
var ASSETS = [
  './bike-profile.js',
  './bike-families.js',
  './bike-art.js',
  './bike-picker.js',
  './polish.css', './polish.js', './bike-hero.js',
  './',
  './styles.css',
  './store.js',
  './app.js',
  './sw-update.js',
  './manifest.webmanifest',
    './icons/icon-192.png',
  './icons/icon-512.png'
];
self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) { return cache.addAll(ASSETS); })
  );
});
/* Update button: the waiting worker takes over only when the user taps
 * "Update available" — no install-time skipWaiting (see sw-update.js). */
self.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      /* Scope to this app's own caches: Cache Storage is per-origin and
       * sibling Pocket Garage apps share it — never wipe theirs. */
      return Promise.all(keys.filter(function (k) { return k.indexOf(CACHE_PREFIX) === 0 && k !== CACHE_NAME; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});
self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  var url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return; /* Google Fonts etc. pass through */
  /* Handoff links open the app as /?handoff=... — a navigation whose
   * URL never matches a cached entry exactly. Serve the cached shell
   * for navigations so the link still opens offline. */
  if (event.request.mode === 'navigate') {
    event.respondWith(
      caches.match('./').then(function (cached) {
        return cached || fetch(event.request).catch(function () {
        return event.request.mode === 'navigate' ? caches.match('./', { ignoreSearch: true }) : Response.error();
      });
      })
    );
    return;
  }
  event.respondWith(
    caches.match(event.request).then(function (cached) {
      if (cached) return cached;
      return fetch(event.request).then(function (resp) {
        if (resp && resp.ok) {
          var copy = resp.clone();
          caches.open(CACHE_NAME).then(function (cache) { cache.put(event.request, copy); });
        }
        return resp;
      });
    })
  );
});
