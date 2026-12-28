/*
 * Service worker di SinfonIA Mobile. Conserva solo i file dell'app, mai le risposte del server.
 * - Alla prima apertura salva tutti i file, così l'app si apre anche senza rete.
 * - Con la rete la pagina arriva sempre dal server: riaprendo l'app si ha l'ultima versione.
 * - Ogni versione ha la sua memoria; quella vecchia si cancella solo quando la nuova è completa.
 * La costruzione dell'app scrive qui versione ed elenco dei file (mobile/build/app-files.ts).
 * Lo scope di registrazione distingue l'app sotto /m/ dalla demo alla radice /.
 */
const VERSION = 'dev';
const FILES = [];

const SCOPE_PATH = new URL(self.registration.scope).pathname;
const CACHE = `sinfonia-mobile-shell-${VERSION}:${SCOPE_PATH}`;
const SHELL = SCOPE_PATH;
const KEPT = new Set(FILES.map((file) => SCOPE_PATH + file));

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // «reload»: mai una copia vecchia tenuta dal browser. Se ne manca uno non si salva nulla.
      .then((cache) =>
        cache.addAll([SHELL, ...KEPT].map((path) => new Request(path, { cache: 'reload' }))),
      )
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
                  (key.startsWith('sinfonia-mobile-shell-') && key.endsWith(`:${SCOPE_PATH}`))),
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
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (!url.pathname.startsWith(SHELL)) return;
    event.respondWith(
      fetch(request).catch(() => saved(SHELL).then((copy) => copy || Response.error())),
    );
    return;
  }
  // Solo i file dell'app: tutto il resto, le risposte del server per prime, resta in rete.
  if (!KEPT.has(url.pathname)) return;
  event.respondWith(saved(url.pathname).then((copy) => copy || fetch(request)));
});

function saved(path) {
  return caches.open(CACHE).then((cache) => cache.match(path));
}
