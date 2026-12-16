'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RG, repositorioReal, RAIZ, PENDIENTES, conectado, invariantes, diferencias, receta, fotos, sintetico } = require('./helpers/comun.js');

/* ---------- Eliminar una receta (regresión: debe seguir borrando foto, WebP y miniatura en un único commit) ---------- */
test('eliminar: quita receta, original, WebP y miniatura, limpia enlaces entrantes y deja UN commit verificado', async () => {
  const m = repositorioReal(RAIZ), c = await conectado(m), antes = m.cabeza;
  const id = 'camposanto-tacos-de-cochinita-pibil';
  const res = await c.eliminarReceta(id);
  assert.equal(res.verificado, true); assert.equal(m.commitsDesde(antes).length, 1);
  for (const p of ['img/camposanto/' + id + '.jpg', 'img/camposanto/' + id + '.webp', 'img/thumbs/camposanto/' + id + '.webp']) assert.equal(m.existe(p), false);
  assert.equal(m.catalogo().length, 338);
  assert.deepEqual(invariantes(m, { total: 338, pendientes: PENDIENTES }), []);
});
test('eliminar: una foto compartida con otra receta se conserva', async () => {
  const m = sintetico([receta('a', { imagen: 'img/p/x.jpg' }), receta('b', { imagen: 'img/p/x.jpg' })], fotos('img/p/x.jpg'));
  const c = await conectado(m);
  await c.eliminarReceta('a');
  assert.ok(m.existe('img/p/x.jpg') && m.existe('img/p/x.webp') && m.existe('img/thumbs/p/x.webp'));
});
test('eliminar: si no se puede verificar tras un commit aceptado, NO se da por eliminado («incierto»)', async () => {
  const m = repositorioReal(RAIZ), c = await conectado(m);
  let enviado = false;
  m.antes(q => { if (q.metodo === 'PATCH') enviado = true; });
  m.fallar(q => enviado && q.metodo === 'GET', 'red', Infinity);
  await assert.rejects(() => c.eliminarReceta('escalivada'), e => e.codigo === 'incierto');
});
test('eliminar: tras un fallo persistente no cambia nada', async () => {
  const m = repositorioReal(RAIZ), c = await conectado(m), inicial = m.cabeza;
  m.fallar(q => q.metodo === 'POST' && q.ruta.endsWith('/git/trees'), '500', Infinity);
  await assert.rejects(() => c.eliminarReceta('escalivada'));
  assert.equal(m.cabeza, inicial);
});

/* ---------- Utilidades puras ---------- */
test('rutaImagenRepositorio: solo rutas internas de img/ y seguras', () => {
  const f = RG.rutaImagenRepositorio;
  assert.equal(f('img/a/b.jpg'), 'img/a/b.jpg'); assert.equal(f('./img/a/b.jpg?x=1#y'), 'img/a/b.jpg');
  for (const mala of ['https://x/y.jpg', '//x/y.jpg', '../img/a.jpg', 'img/../a.jpg', '/img/a.jpg', 'img\\a.jpg', 'otra/a.jpg', '', null, 3]) assert.equal(f(mala), null, String(mala));
});
test('slugTitulo: sin acentos, minúsculas, guiones', () => {
  assert.equal(RG.slugTitulo('Lasaña trufada — Anjali Mudra'), 'lasana-trufada-anjali-mudra');
  assert.equal(RG.slugTitulo('  ¡Ñoquis!  '), 'noquis');
});
test('miembrosDeFoto: original(es), WebP y miniatura de la misma raíz, sin mezclar otras fotos', () => {
  const claves = ['img/a/x.jpg', 'img/a/x.png', 'img/a/x.webp', 'img/thumbs/a/x.webp', 'img/a/x-2.jpg', 'img/a/y.jpg', 'img/thumbs/a/y.webp', 'img/b/x.jpg'];
  const r = RG.miembrosDeFoto(claves, 'img/a/x');
  assert.deepEqual(r.todos, ['img/a/x.jpg', 'img/a/x.png', 'img/a/x.webp', 'img/thumbs/a/x.webp']);
});
test('comprobarCatalogoResultante rechaza: recetas perdidas, ids duplicados, cambios no pedidos y enlaces rotos', () => {
  const A = [receta('a'), receta('b', { ingredientes: [{ nombre: 'A', enlace: 'a' }] }), receta('c')];
  const ok = JSON.parse(JSON.stringify(A)); ok[0].id = 'a2'; ok[1].ingredientes[0].enlace = 'a2';
  assert.doesNotThrow(() => RG.comprobarCatalogoResultante(A, ok, { idx: 0, id: 'a', idFinal: 'a2', indicesEnlaces: [1] }));
  const perdida = ok.slice(0, 2);
  assert.throws(() => RG.comprobarCatalogoResultante(A, perdida, { idx: 0, id: 'a', idFinal: 'a2', indicesEnlaces: [1] }), /número distinto/);
  const dup = JSON.parse(JSON.stringify(ok)); dup[2].id = 'a2';
  assert.throws(() => RG.comprobarCatalogoResultante(A, dup, { idx: 0, id: 'a', idFinal: 'a2', indicesEnlaces: [1] }), /duplicados/);
  const tocada = JSON.parse(JSON.stringify(ok)); tocada[2].titulo = 'otra';
  assert.throws(() => RG.comprobarCatalogoResultante(A, tocada, { idx: 0, id: 'a', idFinal: 'a2', indicesEnlaces: [1] }), /habría cambiado/);
  const sinEnlace = JSON.parse(JSON.stringify(ok)); sinEnlace[1].ingredientes[0].enlace = 'a';
  assert.throws(() => RG.comprobarCatalogoResultante(A, sinEnlace, { idx: 0, id: 'a', idFinal: 'a2', indicesEnlaces: [1] }), /enlace/);
});
test('actualizarEnlacesReceta actualiza TODOS los ingredientes enlazados (regresión: antes no se llegaba a ejecutar)', () => {
  const lista = [receta('x'), receta('y', { ingredientes: [{ nombre: 'X', enlace: 'x' }, { nombre: 'X2', enlace: 'x' }] })];
  const texto = JSON.stringify(lista, null, 2) + '\n';
  const r = RG.actualizarEnlacesReceta(texto, lista.slice(1), 'x', 'x-nuevo');
  assert.deepEqual(r.actualizados, ['y']);
  assert.deepEqual(JSON.parse(r.texto)[1].ingredientes.map(i => i.enlace), ['x-nuevo', 'x-nuevo']);
});
