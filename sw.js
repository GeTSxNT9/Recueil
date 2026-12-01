const CACHE = 'recueil-shell-v7';
const IMAGE_CACHE = 'recueil-images-v1';
const MAX_RUNTIME_IMAGES = 250;
const SHELL = [
  './', './index.html', './styles.css', './app.js',
  './manifest.webmanifest', './favicon.svg', './recipes.json', './volumes.json'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(key => (key.startsWith('recueil-shell-') && key !== CACHE) ||
          (key.startsWith('recueil-images-') && key !== IMAGE_CACHE))
        .map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

async function guardarImagenLimitada(request, response) {
  const cache = await caches.open(IMAGE_CACHE);
  await cache.put(request, response.clone());
  const keys = await cache.keys();
  if (keys.length > MAX_RUNTIME_IMAGES) {
    await Promise.all(keys.slice(0, keys.length - MAX_RUNTIME_IMAGES).map(key => cache.delete(key)));
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;
  const isAppShell = pathname.endsWith('/app.js') || pathname.endsWith('/styles.css') ||
    pathname.endsWith('/index.html') || pathname.endsWith('/manifest.webmanifest');
  const isData = pathname.endsWith('/recipes.json') || pathname.endsWith('/volumes.json');
  const isImage = request.destination === 'image' || /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(pathname);

  if (isAppShell || isData) {
    event.respondWith(
      fetch(request).then(async response => {
        if (response.ok) {
          const cache = await caches.open(CACHE);
          await cache.put(request, response.clone());
          return response;
        }
        return (await caches.match(request)) || response;
      }).catch(async () => (await caches.match(request)) || (await caches.match('./index.html')) || Response.error())
    );
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).then(async response => {
        if (response.ok) {
          const cache = await caches.open(CACHE);
          await cache.put('./index.html', response.clone());
          return response;
        }
        return (await caches.match('./index.html')) || response;
      }).catch(async () => (await caches.match(request)) || (await caches.match('./index.html')) || Response.error())
    );
    return;
  }

  if (isImage) {
    const actualizacion = fetch(request).then(async response => {
      if (response.ok && response.type === 'basic') await guardarImagenLimitada(request, response);
      return response;
    }).catch(() => null);
    // Las imágenes ya guardadas se sirven al instante y se actualizan en segundo plano.
    // Si es un recurso del shell (por ejemplo favicon.svg), también se consulta esa caché.
    event.waitUntil(actualizacion.then(() => {}));
    event.respondWith((async () => {
      const imagenes = await caches.open(IMAGE_CACHE);
      const shell = await caches.open(CACHE);
      const cached = await imagenes.match(request) || await shell.match(request);
      if (cached) return cached;
      return (await actualizacion) || Response.error();
    })());
    return;
  }

  event.respondWith(caches.match(request).then(cached => cached || fetch(request).then(async response => {
    if (response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  })));
});
