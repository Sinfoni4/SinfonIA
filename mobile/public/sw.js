/*
 * Service worker di SinfonIA Mobile. Conserva solo gli asset statici dello shell.
 * Le chiamate API restano sempre in rete e non vengono memorizzate.
 * Lo scope di registrazione distingue la build /m/ dalla demo alla radice /.
 */
const SCOPE_PATH = new URL(self.registration.scope).pathname;
const CACHE = `sinfonia-mobile-shell-v1:${SCOPE_PATH}`;
const SHELL = SCOPE_PATH;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.add(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) =>
                key !== CACHE &&
                ((SCOPE_PATH === '/m/' && key === 'sinfonia-mobile-shell-v1') ||
                  key.endsWith(`:${SCOPE_PATH}`)),
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(SHELL)) return;
  if (!isStaticAsset(url.pathname) && request.mode !== 'navigate') return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(SHELL, copy));
          }
          return response;
        })
        .catch(() => caches.match(SHELL).then((cached) => cached || Response.error())),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            void caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        }),
    ),
  );
});

function isStaticAsset(pathname) {
  return (
    pathname.startsWith(`${SHELL}assets/`) ||
    pathname.startsWith(`${SHELL}brand/`) ||
    pathname.startsWith(`${SHELL}icons/`) ||
    pathname === `${SHELL}manifest.webmanifest` ||
    pathname === `${SHELL}sw.js`
  );
}
