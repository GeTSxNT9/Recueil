const CACHE = 'recueil-shell-v36';
const IMAGE_CACHE = 'recueil-images-v3';
// Fotografías guardadas a propósito desde «Datos → Guardar fotografías para uso sin conexión». La aplicación escribe aquí y este service worker
// las lee; no se recorta ni se borra al actualizar (solo la persona puede vaciarla borrando los datos del sitio).
const OFFLINE_CACHE = 'recueil-offline-v1';
const MAX_RUNTIME_IMAGES = 600;   // las miniaturas pesan poco: caben las de todo el catálogo y bastantes fotos completas
const IMAGEN_FRESCA_MS = 24 * 60 * 60 * 1000;
const RED_TIMEOUT_MS = 4000;
// Sin estos archivos la aplicación no funciona: si alguno falla, la instalación se cancela y sigue la versión anterior.
const CRITICOS = ['./', './index.html', './bootstrap.js', './recipes.json',
  './css/01-base.css', './css/02-layout.css', './css/03-components.css', './css/04-recipes.css', './css/05-responsive.css',
  './js/core/early-boot.js', './js/core/app-core.js', './js/core/app-utils.js', './js/core/navigation-history.js', './js/data/database.js', './js/recipes/ingredient-families.js', './js/recipes/ingredient-search.js', './js/recipes/quantities.js', './js/recipes/recipe-links.js', './js/shopping/shopping-engine.js', './js/integrations/github-sync.js'];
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
        k.startsWith('recueil-fonts-'))   // tipografías de Google: ya no se usan
      .map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});


// Una red con portal cautivo o un hosting mal configurado puede devolver una página HTML (200) en lugar de un JSON, un script o una imagen.
// Esas respuestas nunca deben sustituir a la copia buena de la caché.
function tipoCoherente(request, respuesta) {
  const tipo = (respuesta.headers.get('content-type') || '').toLowerCase();
  if (!tipo) return true;
  const ruta = new URL(request.url).pathname;
  if (/\.(?:json|js|css|webmanifest|svg)$/i.test(ruta)) return !tipo.includes('text/html');
  if (/\.(?:avif|gif|jpe?g|png|webp)$/i.test(ruta) || request.destination === 'image') return tipo.startsWith('image/') || tipo.includes('octet-stream');
  return true;
}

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
async function redPrimero(request) {
  const cache = await caches.open(CACHE);
  const copia = await enCache(request);
  try {
    const respuesta = await new Promise((resolve, reject) => {
      const t = copia ? setTimeout(() => reject(new Error('timeout')), RED_TIMEOUT_MS) : null;
      fetch(request, { cache: 'no-cache' }).then(r => { clearTimeout(t); resolve(r); }, e => { clearTimeout(t); reject(e); });
    });
    if (respuesta.ok && tipoCoherente(request, respuesta)) { await cache.put(request, respuesta.clone()); return respuesta; }
    return copia || respuesta;
  } catch (_) {
    return copia || Response.error();
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;

  const pathname = url.pathname;
  const esShell = /\/(?:bootstrap\.js|early-boot\.js|index\.html|manifest\.webmanifest|(?:app-core|app-utils|database|ingredient-families|ingredient-search|quantities|recipe-links|shopping-engine|github-sync)\.js|0[1-5]-[^/]+\.css)$/.test(pathname);
  const esDatos = /\/(recipes|volumes)\.json$/.test(pathname);
  const esImagen = request.destination === 'image' || /\.(?:avif|gif|jpe?g|png|svg|webp)$/i.test(pathname);

  if (esShell || esDatos) { event.respondWith(redPrimero(request)); return; }
  // Páginas para compartir (/share/<id>.html): se piden a la red tal cual (llevan la vista previa y redirigen a la receta).
  // Sin conexión se abre directamente la receta. Si se devolviera index.html aquí, sus rutas relativas se romperían.
  const compartida = request.mode === 'navigate' && /\/share\/([^/]+)\.html$/.exec(pathname);
  if (compartida) {
    event.respondWith(fetch(request).catch(() => Response.redirect(new URL('./#' + compartida[1], self.registration.scope).href, 302)));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const r = await redPrimero(new Request('./index.html'));
      return r;
    })());
    return;
  }

  if (esImagen) {
    // Una foto guardada se sirve al instante y solo se vuelve a pedir si la copia tiene más de un día: antes se descargaba de nuevo
    // cada foto en cada visita, compitiendo con las que se estaban viendo y haciendo la carga más lenta.
    const actualizar = () => fetch(request).then(async response => {
      if (response.ok && response.type === 'basic' && tipoCoherente(request, response)) {
        const copiaOffline = response.clone();
        await guardarImagenLimitada(request, response);
        // Si la foto estaba guardada para uso sin conexión, esa copia se renueva también (si no, quedaría obsoleta para siempre).
        const offline = await caches.open(OFFLINE_CACHE);
        if (await offline.match(request)) await offline.put(request, copiaOffline);
      }
      return response;
    }).catch(() => null);
    event.respondWith((async () => {
      const imagenes = await caches.open(IMAGE_CACHE);
      const shell = await caches.open(CACHE);
      const offline = await caches.open(OFFLINE_CACHE);
      const guardada = await imagenes.match(request) || await offline.match(request) || await shell.match(request);
      if (guardada) {
        const fecha = Date.parse(guardada.headers.get('date') || '');
        if (!(Date.now() - fecha < IMAGEN_FRESCA_MS)) event.waitUntil(actualizar().then(() => {}));
        return guardada;
      }
      return (await actualizar()) || Response.error();
    })());
    return;
  }

  event.respondWith(caches.match(request).then(guardada => guardada || fetch(request).then(async response => {
    if (response.ok && response.type === 'basic' && tipoCoherente(request, response)) {
      const cache = await caches.open(CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  })));
});
