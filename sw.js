const CACHE = 'recueil-shell-v6';
const SHELL = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.webmanifest',
  './favicon.svg',
  './recipes.json',
  './volumes.json'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith('recueil-shell-') && key !== CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);

  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  const pathname = url.pathname;
  const isAppShell = pathname.endsWith('/app.js') ||
    pathname.endsWith('/styles.css') ||
    pathname.endsWith('/index.html') ||
    pathname.endsWith('/manifest.webmanifest');
  const isData = pathname.endsWith('/recipes.json') ||
    pathname.endsWith('/volumes.json');

  // Código, estilos y datos: red primero para recibir publicaciones nuevas;
  // la última respuesta válida queda guardada para el siguiente uso offline.
  if (isAppShell || isData) {
    event.respondWith(
      fetch(request)
        .then(async response => {
          if (response.ok) {
            const cache = await caches.open(CACHE);
            await cache.put(request, response.clone());
            return response;
          }
          return (await caches.match(request)) || response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(async response => {
          if (response.ok) {
            const cache = await caches.open(CACHE);
            await cache.put('./index.html', response.clone());
            return response;
          }
          return (await caches.match('./index.html')) || response;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Recursos estáticos restantes: caché primero y red como alternativa.
  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(async response => {
      if (response.ok && response.type === 'basic') {
        const cache = await caches.open(CACHE);
        await cache.put(request, response.clone());
      }
      return response;
    }))
  );
});
