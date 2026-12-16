'use strict';
/* Robustez: caídas de red, 5xx, carreras entre commits, respuestas perdidas y servidores que mienten.
 * Regla de oro: o se aplica TODO en un único commit verificado, o NO cambia nada. Y nunca se informa de éxito sin verificarlo. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { RG, repositorioReal, RAIZ, PENDIENTES, conectado, renombrar, invariantes, diferencias } = require('./helpers/comun.js');

const ID = 'camposanto-tacos-de-cochinita-pibil';
const nuevo = () => repositorioReal(RAIZ);
const mismoArbol = (m, commit0) => { const a = m.arbol(commit0), b = m.arbol(); assert.equal(a.size, b.size); for (const [k, v] of a) assert.equal(b.get(k), v, 'cambió ' + k); };
const casos = [
  ['GET rama', q => q.metodo === 'GET' && q.ruta.includes('/git/ref/heads/')],
  ['GET commit', q => q.metodo === 'GET' && /\/git\/commits\/[0-9a-f]+$/.test(q.ruta)],
  ['GET árbol', q => q.metodo === 'GET' && q.ruta.includes('/git/trees/')],
  ['GET blob', q => q.metodo === 'GET' && q.ruta.includes('/git/blobs/')],
  ['POST blob', q => q.metodo === 'POST' && q.ruta.endsWith('/git/blobs')],
  ['POST árbol', q => q.metodo === 'POST' && q.ruta.endsWith('/git/trees')],
  ['POST commit', q => q.metodo === 'POST' && q.ruta.endsWith('/git/commits')],
];

for (const [nombre, cuando] of casos) for (const accion of ['red', '500']) {
  test(`fallo PERSISTENTE (${accion}) en «${nombre}»: no cambia nada (ni commit, ni rama, ni archivos) y no se da por bueno`, async () => {
    const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
    m.fallar(cuando, accion, Infinity);
    await assert.rejects(() => renombrar(c, m, ID, 'Tacos de cochinita nuevos'), e => e instanceof RG.ErrorGitHub && ['red', 'http'].includes(e.codigo));
    assert.equal(m.cabeza, inicial); mismoArbol(m, inicial);
    assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
  });
  test(`fallo TRANSITORIO (${accion}) en «${nombre}»: se reintenta y queda exactamente UN commit correcto`, async () => {
    const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
    m.fallar(cuando, accion, 1);
    const res = await renombrar(c, m, ID, 'Tacos de cochinita nuevos');
    assert.equal(res.guardada, true); assert.equal(res.verificado, true);
    assert.equal(m.commitsDesde(inicial).length, 1);
    const viejo = 'img/camposanto/' + ID + '.jpg';
    assert.equal(m.existe(viejo), false); assert.equal(m.existe('img/camposanto/' + res.id + '.jpg'), true);
    assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
  });
}

test('el commit se rechaza al mover la rama (PATCH 500 sin aplicar): no cambia nada y se puede reintentar', async () => {
  const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
  m.fallar(q => q.metodo === 'PATCH', '500', Infinity);
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => e.codigo === 'http');
  assert.equal(m.cabeza, inicial); mismoArbol(m, inicial);
});

test('PATCH: la petición se pierde SIN aplicarse → error claro, rama intacta, y el reintento funciona', async () => {
  const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
  m.fallar(q => q.metodo === 'PATCH', 'red', 1);
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => e.codigo === 'red');
  assert.equal(m.cabeza, inicial);
  const res = await renombrar(c, m, ID, 'Tacos nuevos');
  assert.equal(res.guardada, true); assert.equal(m.commitsDesde(inicial).length, 1);
});

for (const accion of ['red-despues', '500-despues']) {
  test(`PATCH aplicado pero la respuesta se pierde (${accion}): se comprueba ANTES de repetir; un solo commit, verificado`, async () => {
    const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
    m.fallar(q => q.metodo === 'PATCH', accion, 1);
    const res = await renombrar(c, m, ID, 'Tacos nuevos');
    assert.equal(res.guardada, true); assert.equal(res.verificado, true);
    assert.equal(m.commitsDesde(inicial).length, 1, 'se repitió el commit');
    assert.equal(m.peticiones.filter(q => q.metodo === 'PATCH').length, 1, 'se volvió a mover la rama');
    assert.equal(m.peticiones.filter(q => q.metodo === 'POST' && q.ruta.endsWith('/git/commits')).length, 1, 'se creó otro commit');
    assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
  });
}

test('PATCH aplicado, respuesta perdida y ya sin conexión para comprobarlo: NO se informa de éxito («incierto»); al volver la red se detecta que ya está aplicado', async () => {
  const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
  let enviado = false;
  m.antes(q => { if (q.metodo === 'PATCH') enviado = true; });
  m.fallar(q => q.metodo === 'PATCH', 'red-despues', 1);
  m.fallar(q => enviado && q.metodo === 'GET', 'red', Infinity);
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => e.codigo === 'incierto' && /no repitas/i.test(e.message));
  assert.equal(m.commitsDesde(inicial).length, 1);               // GitHub sí lo aplicó…
  const aplicada = m.cabeza;
  m.limpiarFallos();                                              // …y vuelve la conexión
  const original = JSON.parse(m.texto('recipes.json', inicial)).find(r => r.id === ID);
  const nueva = { ...original, titulo: 'Tacos nuevos', fechaActualizacion: '2026-12-15T10:00:00.000Z' };
  const res = await c.guardarReceta({ id: ID, receta: nueva, bases: [original], nuevoId: RG.nuevoIdDesdeTitulo(ID, original.titulo, 'Tacos nuevos'), de: original.imagen });
  assert.equal(res.guardada, true); assert.equal(res.yaAplicado, true);
  assert.equal(res.id, 'camposanto-tacos-nuevos'); assert.equal(res.a, 'img/camposanto/camposanto-tacos-nuevos.jpg');
  assert.equal(m.cabeza, aplicada, 'el reintento creó un commit duplicado');
});

test('la rama avanza mientras se prepara el commit (otro cambio entra antes): se rehace con los datos nuevos, sin pisar lo ajeno', async () => {
  const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
  let hecho = false;
  m.antes(q => {
    if (q.metodo === 'PATCH' && !hecho) {
      hecho = true;
      const otra = m.catalogo().find(r => r.id === 'escalivada');
      m.commitExterno({ 'recipes.json': m.texto('recipes.json').replace('"titulo": "' + otra.titulo + '"', '"titulo": "' + otra.titulo + ' (editada fuera)"') });
    }
  });
  const res = await renombrar(c, m, ID, 'Tacos nuevos');
  assert.equal(res.guardada, true);
  const lista = m.catalogo();
  assert.ok(lista.find(r => r.id === 'escalivada').titulo.endsWith('(editada fuera)'), 'se perdió el cambio ajeno');
  assert.ok(lista.some(r => r.id === 'camposanto-tacos-nuevos'));
  assert.equal(m.commitsDesde(inicial).length, 2);                // el ajeno + el nuestro (uno solo)
  assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
});

test('la rama cambia SIEMPRE: tras los reintentos se rinde sin dejar nada a medias', async () => {
  const m = nuevo(), c = await conectado(m);
  m.antes(q => { if (q.metodo === 'PATCH') m.commitExterno({ ['ruido-' + m.commits.size + '.txt']: 'x' }); });
  const antesDelCliente = m.cabeza;
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => e.codigo === 'carrera');
  assert.equal(m.catalogo().some(r => r.id === 'camposanto-tacos-nuevos'), false);
  assert.equal(m.existe('img/camposanto/' + ID + '.jpg'), true);
  assert.equal(m.existe('img/camposanto/camposanto-tacos-nuevos.jpg'), false);
  assert.notEqual(m.cabeza, antesDelCliente);                       // solo avanzó por los commits AJENOS
  for (const k of m.rutas()) assert.ok(!k.includes('tacos-nuevos'), 'quedó ' + k);
});

test('un servidor que responde 200 al mover la rama pero NO la mueve: se detecta y NO se informa de éxito', async () => {
  const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
  m.fallar(q => q.metodo === 'PATCH', 'mentir', Infinity);
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => e.codigo === 'sin-confirmar');
  assert.equal(m.cabeza, inicial);
});

test('un árbol que conserva las rutas antiguas (borrado no aplicado) se detecta: la verificación exige que DESAPAREZCAN', async () => {
  const m = nuevo(), c = await conectado(m);
  m.fallar(q => q.metodo === 'POST' && q.ruta.endsWith('/git/trees'), 'ignorar-borrados', Infinity);
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => e.codigo === 'sin-confirmar');
  // el servidor defectuoso sí dejó antiguo y nuevo a la vez: la app no lo da por bueno (el usuario no ve «éxito»)
  assert.equal(m.existe('img/camposanto/' + ID + '.jpg'), true);
});

test('un servidor que pierde archivos en el commit (falta la foto nueva) se detecta', async () => {
  const m = nuevo(), c = await conectado(m);
  const original = m.arbol; void original;
  m.antes(q => { if (q.metodo === 'POST' && q.ruta.endsWith('/git/trees')) q.cuerpo.tree = q.cuerpo.tree.filter(e => !(e.path.includes('tacos-nuevos') && e.path.endsWith('.webp') && !e.path.includes('thumbs'))); });
  await assert.rejects(() => renombrar(c, m, ID, 'Tacos nuevos'), e => ['sin-confirmar', 'rechazada', 'http'].includes(e.codigo));
});

test('el token nunca aparece en los mensajes de error', async () => {
  const m = nuevo(), c = await conectado(m);
  m.fallar(q => q.metodo === 'POST' && q.ruta.endsWith('/git/commits'), 'red', Infinity);
  try { await renombrar(c, m, ID, 'Tacos nuevos'); assert.fail('debía fallar'); }
  catch (e) { assert.equal(String(e.message).includes('github_pat_PRUEBA'), false); }
});

test('verificación: se comprueba el commit, su árbol, el catálogo y la ausencia de rutas antiguas leyendo GitHub de nuevo', async () => {
  const m = nuevo(), c = await conectado(m);
  const antes = m.peticiones.length;
  await renombrar(c, m, ID, 'Tacos nuevos');
  const reqs = m.peticiones.slice(antes).map(q => q.metodo + ' ' + q.ruta.replace(/[0-9a-f]{40}/g, '<sha>'));
  const iPatch = reqs.indexOf(reqs.find(r => r.startsWith('PATCH')));
  const despues = reqs.slice(iPatch + 1);
  assert.ok(despues.some(r => r.includes('/compare/') || r.includes('/git/ref/heads/')), 'no relee la rama');
  assert.ok(despues.some(r => r.includes('/git/commits/')), 'no relee el commit');
  assert.ok(despues.some(r => r.includes('/git/trees/') && r.includes('recursive=1')), 'no relee el árbol');
  assert.ok(despues.some(r => r.includes('/git/blobs/')), 'no relee el catálogo');
});
