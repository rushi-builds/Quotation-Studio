/* Service worker for the field app only.
   It never answers for the dashboard, the API or any other page: a request that
   is not one of the shell files below is left to the network untouched, so this
   worker can never serve a stale office screen.

   Updates: shell files are network-first, so every deploy reaches phones the
   next time they open the app (or come back to it), and the cache is only the
   offline fallback. A new worker activates immediately and the page reloads
   itself once, so nobody is ever left on an old build. */
var CACHE = 'ktm-field-v33';
var SHELL = [
  '/index.html',
  '/',
  '/assets/css/field.css?v=33',
  '/assets/js/field.js?v=33',
  '/assets/js/theme-init.js',
  '/manifest.webmanifest',
  '/assets/images/ktm-logo-field-trim.png',
  '/assets/images/ktm-logo-energy-experts.png',
  '/assets/fonts/poppins-latin-400-normal.woff2',
  '/assets/fonts/poppins-latin-500-normal.woff2',
  '/assets/fonts/poppins-latin-600-normal.woff2',
  '/assets/fonts/poppins-latin-700-normal.woff2',
  '/assets/fonts/inter-latin-400-normal.woff2',
  '/assets/fonts/inter-latin-500-normal.woff2',
  '/assets/fonts/inter-latin-600-normal.woff2',
  '/assets/fonts/inter-latin-700-normal.woff2',
  '/assets/images/app-icon-192.png',
  '/assets/images/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE)
      .then(function (cache) { return cache.addAll(SHELL); })
      .then(function () { return self.skipWaiting(); })
      .catch(function () {})
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys()
      .then(function (keys) {
        return Promise.all(keys.filter(function (k) { return k !== CACHE; })
          .map(function (k) { return caches.delete(k); }));
      })
      .then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('message', function (event) {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', function (event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;
  var isShell = url.pathname === '/index.html' || url.pathname === '/' ||
    SHELL.indexOf(url.pathname) !== -1;
  if (!isShell) return;
  /* Network first, so a new deploy lands immediately; the cache is the offline fallback. */
  event.respondWith(
    fetch(request).then(function (response) {
      if (response && response.ok) {
        var copy = response.clone();
        caches.open(CACHE).then(function (cache) { cache.put(request, copy); });
      }
      return response;
    }).catch(function () {
      return caches.match(request, { ignoreSearch: true }).then(function (hit) {
        return hit || caches.match('/index.html', { ignoreSearch: true });
      });
    })
  );
});
