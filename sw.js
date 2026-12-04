const CACHE = 'recueil-shell-v10';
const IMAGE_CACHE = 'recueil-images-v1';
const FONT_CACHE = 'recueil-fonts-v1';
const MAX_RUNTIME_IMAGES = 250;
const RED_TIMEOUT_MS = 4000;
// Sin estos archivos la aplicación no funciona: si alguno falla, la instalación se cancela y sigue la versión anterior.
const CRITICOS = ['./', './index.html', './styles.css', './bootstrap.js', './app.js', './recipes.json'];
// El resto es opcional: si alguno falta, no impide instalar la aplicación.
const OPCIONALES = [
  './volumes.json', './manifest.webmanifest', './favicon.svg',
  './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/apple-touch-icon.png'
];

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 'reload' evita guardar una copia obsoleta que el navegador tuviera en su caché HTTP.
    await Promise.all(CRITICOS.map(u => cache.add(new Request(u, { cache: 'reload' }))));
    await Promise.allSettled(OPCIONALES.map(u => cache.add(new Request(u, { cache: 'reload' }))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  // Solo se limpian cachés antiguas de la aplicación. Los datos del usuario (IndexedDB y localStorage) no se tocan nunca aquí.
  event.waitUntil((async () => {
    const claves = await caches.keys();
    await Promise.all(claves
      .filter(k => (k.startsWith('recueil-shell-') && k !== CACHE) ||
        (k.startsWith('recueil-images-') && k !== IMAGE_CACHE) ||
        (k.startsWith('recueil-fonts-') && k !== FONT_CACHE))
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function guardarImagenLimitada(request, response) {
  const cache = await caches.open(IMAGE_CACHE);
  await cache.put(request, response.clone());
  const keys = await cache.keys();
  if (keys.length > MAX_RUNTIME_IMAGES) {
    await Promise.all(keys.slice(0, keys.length - MAX_RUNTIME_IMAGES).map(key => cache.delete(key)));
  }
}

async function enCache(request) {
  return (await caches.match(request, { ignoreSearch: true })) || null;
}

// Red primero (para recibir cambios), con caché como respaldo si no hay conexión o la red tarda demasiado.
async function redPrimero(request, alternativa) {
  const cache = await caches.open(CACHE);
  const copia = await enCache(request);
  try {
    const respuesta = await new Promise((resolve, reject) => {
      const t = copia ? setTimeout(() => reject(new Error('timeout')), RED_TIMEOUT_MS) : null;
      fetch(request).then(r => { clearTimeout(t); resolve(r); }, e => { clearTimeout(t); reject(e); });
    });
    if (respuesta.ok) { await cache.put(request, respuesta.clone()); return respuesta; }
    return copia || respuesta;
  } catch (_) {
    return copia || (alternativa && await enCache(alternativa)) || Response.error();
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Tipografías de Google: se guardan al usarlas para que se vean también sin conexión.
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith((async () => {
      const cache = await caches.open(FONT_CACHE);
      const guardada = await cache.match(request);
      const red = fetch(request).then(async r => { if (r.ok || r.type === 'opaque') await cache.put(request, r.clone()); return r; }).catch(() => null);
      if (guardada) { event.waitUntil(red); return guardada; }
      return (await red) || Response.error();
    })());
    return;
  }
  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;
  const esShell = /\/(app\.js|bootstrap\.js|styles\.css|index\.html|manifest\.webmanifest)$/.test(pathname);
  const esDatos = /\/(recipes|volumes)\.json$/.test(pathname);
  const esImagen = request.destination === 'image' || /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(pathname);

  if (esShell || esDatos) { event.respondWith(redPrimero(request, './index.html')); return; }
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const r = await redPrimero(new Request('./index.html'), './index.html');
      return r;
    })());
    return;
  }

  if (esImagen) {
    const actualizacion = fetch(request).then(async response => {
      if (response.ok && response.type === 'basic') await guardarImagenLimitada(request, response);
      return response;
    }).catch(() => null);
    // Las imágenes ya guardadas se sirven al instante y se actualizan en segundo plano.
    event.waitUntil(actualizacion.then(() => {}));
    event.respondWith((async () => {
      const imagenes = await caches.open(IMAGE_CACHE);
      const shell = await caches.open(CACHE);
      const guardada = await imagenes.match(request) || await shell.match(request);
      if (guardada) return guardada;
      return (await actualizacion) || Response.error();
    })());
    return;
  }

  event.respondWith(caches.match(request).then(guardada => guardada || fetch(request).then(async response => {
    if (response.ok && response.type === 'basic') {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  })));
});
