'use strict';
/* Enlace para compartir y comportamiento del service worker con las páginas share/<id>.html. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const RAIZ = path.resolve(__dirname, '../..');

/* ---------- urlCompartir (se extrae del código real de la app) ---------- */
function cargarUrlCompartir(location) {
  const fuente = fs.readFileSync(path.join(RAIZ, 'js/core/app-core.js'), 'utf8');
  const m = /function urlCompartir\(r\)\{[\s\S]*?\n\}/.exec(fuente);
  assert.ok(m, 'no se encuentra urlCompartir en app-core.js');
  return vm.runInNewContext(`(${m[0].replace('function urlCompartir', 'function')})`, { location, encodeURIComponent });
}
const loc = (href) => { const u = new URL(href); return { href, protocol: u.protocol, hostname: u.hostname }; };

test('web publicada (github.io): el enlace es la página share/<id>.html con la vista previa', () => {
  const f = cargarUrlCompartir(loc('https://usuario.github.io/Recueil/index.html?x=1#otra'));
  assert.equal(f({ id: 'guacamole' }), 'https://usuario.github.io/Recueil/share/guacamole.html');
  assert.equal(cargarUrlCompartir(loc('https://usuario.github.io/Recueil/'))({ id: 'camposanto-burrito' }), 'https://usuario.github.io/Recueil/share/camposanto-burrito.html');
});
test('dominio propio en la raíz', () => {
  assert.equal(cargarUrlCompartir(loc('https://recetas.ejemplo.org/'))({ id: 'a-b' }), 'https://recetas.ejemplo.org/share/a-b.html');
});
test('en local (localhost) o desde un archivo, las páginas no existen: se usa el enlace con #', () => {
  assert.equal(cargarUrlCompartir(loc('http://localhost:8000/index.html'))({ id: 'x' }), 'http://localhost:8000/index.html#x'.replace('index.html', ''));
  assert.equal(cargarUrlCompartir(loc('http://127.0.0.1:5500/'))({ id: 'x' }), 'http://127.0.0.1:5500/#x');
  assert.equal(cargarUrlCompartir(loc('file:///C:/Recueil/index.html'))({ id: 'x' }), 'file:///C:/Recueil/#x');
});
test('los identificadores con caracteres especiales se codifican', () => {
  assert.equal(cargarUrlCompartir(loc('https://u.github.io/R/'))({ id: 'a b/ñ' }), 'https://u.github.io/R/share/a%20b%2F%C3%B1.html');
});

/* ---------- service worker ---------- */
function cargarSW({ fetchImpl }) {
  const manejadores = {};
  const sandbox = {
    self: { addEventListener: (t, fn) => { manejadores[t] = fn; }, location: new URL('https://usuario.github.io/Recueil/sw.js'), registration: { scope: 'https://usuario.github.io/Recueil/' }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => ({ put: async () => {}, addAll: async () => {} }), match: async () => null, keys: async () => [], delete: async () => true },
    fetch: fetchImpl, Response, URL, Promise, setTimeout, clearTimeout, console,
    // En un navegador las rutas relativas se resuelven respecto al service worker; Node exige URL absolutas.
    Request: class extends Request { constructor(u, i) { super(typeof u === 'string' ? new URL(u, 'https://usuario.github.io/Recueil/sw.js').href : u, i); } },
  };
  sandbox.self.caches = sandbox.caches;
  vm.runInNewContext(fs.readFileSync(path.join(RAIZ, 'sw.js'), 'utf8'), sandbox);
  return manejadores;
}
function lanzarNavegacion(manejadores, url) {
  let respuesta = null;
  const req = { method: 'GET', url, mode: 'navigate', destination: 'document' };
  manejadores.fetch({ request: req, respondWith: p => { respuesta = p; } });
  return respuesta;
}

test('SW: la página de una receta compartida se pide a la red (no se sirve index.html)', async () => {
  const pedidos = [];
  const m = cargarSW({ fetchImpl: async (req) => { pedidos.push(req.url); return new Response('<html>pagina de vista previa</html>', { status: 200 }); } });
  const p = lanzarNavegacion(m, 'https://usuario.github.io/Recueil/share/guacamole.html');
  assert.ok(p, 'el SW debe responder a la navegación');
  const r = await p; assert.equal(await r.text(), '<html>pagina de vista previa</html>');
  assert.deepEqual(pedidos, ['https://usuario.github.io/Recueil/share/guacamole.html']);
});
test('SW: sin conexión, el enlace compartido abre directamente la receta', async () => {
  const m = cargarSW({ fetchImpl: async () => { throw new TypeError('offline'); } });
  const r = await lanzarNavegacion(m, 'https://usuario.github.io/Recueil/share/camposanto-burrito-quebradora.html');
  assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://usuario.github.io/Recueil/#camposanto-burrito-quebradora');
});
test('SW: el resto de navegaciones siguen sirviendo la aplicación (index.html)', async () => {
  const pedidos = [];
  const m = cargarSW({ fetchImpl: async (req) => { pedidos.push(req.url || String(req)); return new Response('<html>app</html>', { status: 200, headers: { 'content-type': 'text/html' } }); } });
  const r = await lanzarNavegacion(m, 'https://usuario.github.io/Recueil/#algo');
  assert.ok(await r.text());
  assert.ok(pedidos.every(u => /index\.html$/.test(u)), 'debe pedir index.html: ' + pedidos);
});
