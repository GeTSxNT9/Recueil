'use strict';
/* Navegación con el historial (botón Atrás de Android): pruebas del controlador js/core/navigation-history.js
 * sobre un navegador simulado con la misma semántica que el real (pila de entradas, pushState que borra el «adelante»,
 * go() asíncrono que dispara popstate). Las pruebas en un Chromium real están en tests/python/test_navegacion_android.py. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fuente = fs.readFileSync(path.resolve(__dirname, '../../js/core/navigation-history.js'), 'utf8').replace(/^export /gm, '');
const { crearNavegacion } = new Function(fuente + '\nreturn { crearNavegacion };')();

const esperar = (ms = 8) => new Promise(r => setTimeout(r, ms));

class NavegadorFalso {
  constructor(url = 'https://usuario.github.io/Recueil/index.html') {
    this.entradas = [{ state: null, url: new URL(url) }]; this.i = 0; this.escuchas = { popstate: [] }; this.gestos = [];
    const self = this;
    this.location = {
      get href() { return self.entradas[self.i].url.href; }, get pathname() { return self.entradas[self.i].url.pathname; },
      get search() { return self.entradas[self.i].url.search; }, get hash() { return self.entradas[self.i].url.hash; },
      set hash(v) { const u = new URL(self.entradas[self.i].url); u.hash = v; self.entradas.splice(self.i + 1); self.entradas.push({ state: null, url: u }); self.i++; self.dispararPopstate(); },
    };
    this.history = {
      pushState: (s, _t, u) => { this.entradas.splice(this.i + 1); this.entradas.push({ state: structuredClone(s), url: new URL(u, this.entradas[this.i].url) }); this.i++; },
      replaceState: (s, _t, u) => { this.entradas[this.i] = { state: structuredClone(s), url: new URL(u, this.entradas[this.i].url) }; },
      go: d => { const j = this.i + d; if (j < 0 || j >= this.entradas.length) return; setTimeout(() => { this.i = j; this.dispararPopstate(); }, 0); },
      get state() { return self.entradas[self.i].state; }, get length() { return self.entradas.length; },
    };
    this.document = { body: {}, addEventListener: (t, fn) => { if (t === 'pointerdown') this.gestos.push(fn); } };
    this.addEventListener = (t, fn) => { (this.escuchas[t] ||= []).push(fn); };
    this.setTimeout = setTimeout; this.clearTimeout = clearTimeout; this.MutationObserver = null;
  }
  dispararPopstate() { for (const f of this.escuchas.popstate) f({ state: this.history.state }); }
  /** Botón Atrás del móvil. */ async atras() { this.history.go(-1); await esperar(); }
  async adelante() { this.history.go(1); await esperar(); }
  toque() { const g = this.gestos.splice(0); g.forEach(f => f({})); }
  get pila() { return this.entradas.map(e => (e.state ? `${e.state.t}${e.state.b ? '*' : ''}${e.state.id ? ':' + e.state.id : ''}` : 'sin-estado')); }
}

/** La «aplicación»: estado de la lista, capas abiertas y registro de lo que hace el controlador. */
function montar(opciones = {}) {
  const win = new NavegadorFalso(opciones.url);
  const app = { nivel: 'volumenes', vol: [], cat: [], q: '', capas: 0, rechazaCerrar: false, log: [], recetaVisible: '' };
  const idDeHash = () => decodeURIComponent(win.location.hash.replace(/^#/, ''));
  const nav = crearNavegacion({
    win, observar: false, esperaMax: 80,
    instantanea: () => ({ nivel: app.nivel, vol: [...app.vol], cat: [...app.cat], q: app.q }),
    instantaneaVacia: () => ({ nivel: 'volumenes', vol: [], cat: [], q: '' }),
    aplicar: s => { app.log.push('aplicar:' + JSON.stringify(s)); app.nivel = s.nivel; app.vol = [...s.vol]; app.cat = [...s.cat]; app.q = s.q; },
    repintarReceta: () => { app.recetaVisible = idDeHash(); app.log.push('receta:' + app.recetaVisible); },
    idDeHash,
    contarCapas: () => app.capas,
    cerrarCapaSuperior: () => { app.log.push('cerrarCapa'); if (!app.rechazaCerrar && app.capas > 0) { app.capas--; } },
  });
  const t = {
    win, app, nav,
    async iniciar() { nav.iniciar(); await esperar(); return t; },
    async entrarNivel(nivel, vol = [], cat = []) { app.nivel = nivel; app.vol = vol; app.cat = cat; nav.empujarNivel(); nav.sincronizar(); await esperar(); },
    async abrirReceta(id) { nav.abrirReceta(id); await esperar(); },
    async abrirCapa() { app.capas++; nav.revisarCapas(); await esperar(); },
    async cerrarCapaPorLaInterfaz() { app.capas--; nav.revisarCapas(); await esperar(30); },
  };
  return t;
}

test('niveles de la portada: cada nivel es una entrada y Atrás restaura el anterior', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('categorias', ['v1']); await t.entrarNivel('recetas', ['v1'], ['c1']);
  assert.deepEqual(t.win.pila, ['inicio', 'nivel', 'nivel']);
  await t.win.atras(); assert.deepEqual([t.app.nivel, t.app.cat], ['categorias', []]);
  await t.win.atras(); assert.equal(t.app.nivel, 'volumenes'); assert.deepEqual(t.app.vol, []);
  assert.equal(t.win.i, 0);
});

test('ficha de receta: la URL lleva el hash, Atrás la cierra y la lista queda como estaba', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('recetas', ['v1'], ['c1']);
  t.app.log.length = 0;
  await t.abrirReceta('guacamole');
  assert.equal(t.win.location.hash, '#guacamole'); assert.deepEqual(t.win.pila, ['inicio', 'nivel', 'receta:guacamole']);
  await t.win.atras();
  assert.equal(t.win.location.hash, ''); assert.equal(t.app.recetaVisible, '');
  assert.equal(t.app.log.filter(l => l.startsWith('aplicar')).length, 0, 'no debe restaurar la lista al cerrar una ficha');
  assert.equal(t.app.nivel, 'recetas');
});

test('recetas enlazadas: cada una es una entrada; Atrás vuelve a la anterior y «cerrar todas» sale de golpe', async () => {
  const t = await montar().iniciar();
  await t.abrirReceta('burrito'); await t.abrirReceta('cochinita'); await t.abrirReceta('guacamole');
  assert.equal(t.win.entradas[t.win.i].state.rd, 3);
  await t.win.atras(); assert.equal(t.app.recetaVisible, 'cochinita');
  await t.abrirReceta('guacamole');
  t.nav.cerrarTodasLasRecetas(); await esperar();
  assert.equal(t.win.location.hash, ''); assert.equal(t.win.i, 0); assert.equal(t.app.recetaVisible, '');
});

test('capas: Atrás cierra la capa (sin salir) y la entrada desaparece; cerrarla con su botón no deja entradas', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('categorias', ['v1']);
  await t.abrirCapa(); assert.deepEqual(t.win.pila, ['inicio', 'nivel', 'capa']);
  await t.win.atras(); assert.equal(t.app.capas, 0); assert.ok(t.app.log.includes('cerrarCapa'));
  assert.deepEqual([t.win.i, t.win.entradas[t.win.i].state.t], [1, 'nivel']);
  await t.abrirCapa(); await t.cerrarCapaPorLaInterfaz();
  assert.deepEqual([t.win.i, t.win.entradas[t.win.i].state.t], [1, 'nivel'], 'cerrar con el botón debe retirar la entrada');
  await t.win.atras(); assert.equal(t.win.i, 0);                // y Atrás sube un nivel (no sale ni se salta nada)
});

test('capas anidadas (ajustes → datos): cada Atrás cierra una', async () => {
  const t = await montar().iniciar();
  await t.abrirCapa(); await t.abrirCapa();
  assert.deepEqual(t.win.pila, ['inicio', 'capa', 'capa']);
  await t.win.atras(); assert.equal(t.app.capas, 1); await t.win.atras(); assert.equal(t.app.capas, 0);
  assert.equal(t.win.i, 0);
});

test('una capa que NO se cierra al pulsar Atrás (p. ej. aviso de cambios sin guardar) recupera su entrada', async () => {
  const t = await montar().iniciar();
  await t.abrirCapa(); t.app.rechazaCerrar = true;
  await t.win.atras(); await esperar(30);
  assert.equal(t.app.capas, 1); assert.equal(t.win.entradas[t.win.i].state.t, 'capa', 'la capa debe seguir interceptando Atrás');
  t.app.rechazaCerrar = false; await t.win.atras(); assert.equal(t.app.capas, 0);
});

test('cerrar una capa con su botón y abrir una receta en el mismo instante no deja entradas sobrantes', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('categorias', ['v1']);
  await t.abrirCapa();
  t.app.capas--;                       // la interfaz cierra el diálogo…
  t.nav.abrirReceta('dhal');           // …y a continuación navega, sin esperar
  await esperar(40);
  assert.deepEqual(t.win.pila, ['inicio', 'nivel', 'receta:dhal']);
  await t.win.atras(); assert.deepEqual([t.win.entradas[t.win.i].state.t, t.app.recetaVisible], ['nivel', '']);
});

test('búsqueda: la primera letra crea UNA entrada, seguir escribiendo no crea más y borrarla la retira', async () => {
  const t = await montar().iniciar();
  t.app.q = 'l'; t.nav.busqueda('l'); await esperar();
  t.app.q = 'le'; t.nav.busqueda('le'); t.app.q = 'len'; t.nav.busqueda('len'); await esperar();
  assert.deepEqual(t.win.pila, ['inicio', 'nivel*']); assert.equal(t.win.entradas[t.win.i].state.snap.q, 'len');
  t.app.q = ''; t.nav.busqueda(''); await esperar(40);
  assert.equal(t.win.i, 0); assert.equal(t.app.q, '');
  // Atrás con una búsqueda escrita la borra
  t.app.q = 'x'; t.nav.busqueda('x'); await esperar(); await t.win.atras(); assert.equal(t.app.q, '');
});

test('abrir un resultado de búsqueda y volver conserva la búsqueda', async () => {
  const t = await montar().iniciar();
  t.app.q = 'lentejas'; t.nav.busqueda('lentejas'); await esperar();
  await t.abrirReceta('lentejas'); await t.win.atras();
  assert.equal(t.app.q, 'lentejas'); assert.equal(t.win.entradas[t.win.i].state.b, 1);
});

test('enlace directo a una receta: tras el primer toque hay una portada debajo y Atrás no saca de la app', async () => {
  const t = await montar({ url: 'https://usuario.github.io/Recueil/index.html#dhal' }).iniciar();
  assert.deepEqual(t.win.pila, ['receta:dhal']);
  t.win.toque(); await esperar();
  assert.deepEqual(t.win.pila, ['inicio', 'receta:dhal']); assert.equal(t.win.location.hash, '#dhal');
  await t.win.atras(); assert.equal(t.win.location.hash, ''); assert.equal(t.app.recetaVisible, '');
});

test('enlace directo: el botón ← de la propia app, antes de tocar nada, también lleva a la lista', async () => {
  const t = await montar({ url: 'https://usuario.github.io/Recueil/index.html#dhal' }).iniciar();
  t.nav.cerrarReceta(); await esperar();
  assert.equal(t.win.location.hash, ''); assert.equal(t.app.recetaVisible, ''); assert.equal(t.win.i, 0);
});

test('volver al inicio (logo o pestaña Recetas) salta de golpe sobre todo lo abierto', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('categorias', ['v1']); await t.entrarNivel('recetas', ['v1'], ['c1']); await t.abrirReceta('dhal');
  assert.equal(t.nav.volverAlInicio(), true); await esperar(40);
  assert.equal(t.win.i, 0); assert.equal(t.app.nivel, 'volumenes'); assert.equal(t.app.recetaVisible, '');
  assert.equal(t.nav.volverAlInicio(), false, 'en la portada no hay nada que saltar');
});

test('«atrás» de la propia aplicación entre niveles usa el historial', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('categorias', ['v1']);
  assert.equal(t.nav.atrasNivel(), true); await esperar(); assert.equal(t.app.nivel, 'volumenes');
  assert.equal(t.nav.atrasNivel(), false, 'en la portada lo gestiona la aplicación');
});

test('cambios de filtros dentro de un nivel actualizan su entrada (no crean otra)', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('recetas', ['v1']);
  t.app.cat = ['c9']; t.nav.sincronizar(); await esperar();
  assert.equal(t.win.entradas.length, 2); assert.deepEqual(t.win.entradas[1].state.snap.cat, ['c9']);
});

test('recargar la página recupera la posición dentro de la lista', async () => {
  const t = await montar().iniciar();
  await t.entrarNivel('recetas', ['v1'], ['c1']);
  const win = t.win;                                    // la «recarga» conserva el historial pero no el estado de la aplicación
  const nuevo = montar(); nuevo.win.entradas = win.entradas; nuevo.win.i = win.i;
  await nuevo.iniciar();
  assert.deepEqual([nuevo.app.nivel, nuevo.app.vol, nuevo.app.cat], ['recetas', ['v1'], ['c1']]);
});

test('recargar con una capa abierta: la entrada de la capa se convierte en la de la pantalla de debajo', async () => {
  const t = await montar().iniciar(); await t.entrarNivel('categorias', ['v1']); await t.abrirCapa();
  const nuevo = montar(); nuevo.win.entradas = t.win.entradas; nuevo.win.i = t.win.i;
  await nuevo.iniciar();
  assert.equal(nuevo.win.entradas[nuevo.win.i].state.t, 'nivel'); assert.equal(nuevo.nav.capas(), 0);
});

test('adelante hacia una capa que ya no existe se salta', async () => {
  const t = await montar().iniciar(); await t.abrirCapa(); await t.win.atras();
  await t.win.adelante(); await esperar(30);
  assert.equal(t.win.entradas[t.win.i].state.t, 'inicio');
});

test('una entrada ajena (hash escrito a mano) se adopta y Atrás sigue funcionando', async () => {
  const t = await montar().iniciar();
  t.win.location.hash = '#manual'; await esperar();
  assert.equal(t.win.entradas[t.win.i].state.t, 'receta'); assert.equal(t.app.recetaVisible, 'manual');
  await t.win.atras(); assert.equal(t.app.recetaVisible, '');
});

test('el renombrado de la receta abierta cambia su URL sin añadir entradas', async () => {
  const t = await montar().iniciar(); await t.abrirReceta('viejo');
  const n = t.win.entradas.length; t.nav.reemplazarReceta('nuevo'); await esperar();
  assert.equal(t.win.location.hash, '#nuevo'); assert.equal(t.win.entradas.length, n);
});

test('el estado guardado es serializable y las entradas llevan siempre rv, t y n', async () => {
  const t = await montar().iniciar(); await t.entrarNivel('categorias', ['v1']); await t.abrirReceta('x'); await t.abrirCapa();
  for (const e of t.win.entradas) { assert.equal(e.state.rv, 2); assert.equal(typeof e.state.t, 'string'); assert.ok(Number.isInteger(e.state.n)); }
  assert.deepEqual(t.win.entradas.map(e => e.state.n), [0, 1, 2, 3]);
});
