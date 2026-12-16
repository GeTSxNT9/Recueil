'use strict';
/* Casos límite del renombrado con repositorios sintéticos: extensiones, nombres ocupados, fotos compartidas, ausentes, ids duplicados… */
const test = require('node:test');
const assert = require('node:assert/strict');
const { RG, conectado, renombrar, invariantes, diferencias, receta, fotos, sintetico } = require('./helpers/comun.js');

test('ejemplo del enunciado: «Burrito antiguo» → «Burrito nuevo» (id, foto, WebP y miniatura)', async () => {
  const id = 'camposanto-burrito-antiguo';
  const m = sintetico([receta(id, { titulo: 'Burrito antiguo', imagen: 'img/camposanto/' + id + '.jpg' })], fotos('img/camposanto/' + id + '.jpg'));
  const c = await conectado(m), antes = m.cabeza;
  const res = await renombrar(c, m, id, 'Burrito nuevo');
  assert.equal(res.id, 'camposanto-burrito-nuevo');
  assert.equal(m.catalogo()[0].imagen, 'img/camposanto/camposanto-burrito-nuevo.jpg');
  const d = diferencias(m, antes, m.cabeza);
  assert.deepEqual(d.eliminados, ['img/camposanto/camposanto-burrito-antiguo.jpg', 'img/camposanto/camposanto-burrito-antiguo.webp', 'img/thumbs/camposanto/camposanto-burrito-antiguo.webp']);
  assert.deepEqual(d.anadidos, ['img/camposanto/camposanto-burrito-nuevo.jpg', 'img/camposanto/camposanto-burrito-nuevo.webp', 'img/thumbs/camposanto/camposanto-burrito-nuevo.webp']);
  assert.deepEqual(invariantes(m, { total: 1 }), []);
});

for (const ext of ['jpg', 'jpeg', 'png', 'JPG', 'PNG']) {
  test('extensión .' + ext + ': se conserva (en minúsculas) en original, WebP y miniatura', async () => {
    const ruta = 'img/prueba/viejo.' + ext;
    const m = sintetico([receta('viejo', { imagen: ruta })], fotos(ruta));
    const c = await conectado(m);
    const res = await renombrar(c, m, 'viejo', 'Nuevo');
    const e = ext.toLowerCase();
    assert.equal(res.a, 'img/prueba/nuevo.' + e);
    for (const p of [ruta, 'img/prueba/viejo.webp', 'img/thumbs/prueba/viejo.webp']) assert.equal(m.existe(p), false, 'sigue ' + p);
    for (const p of ['img/prueba/nuevo.' + e, 'img/prueba/nuevo.webp', 'img/thumbs/prueba/nuevo.webp']) assert.equal(m.existe(p), true, 'falta ' + p);
    assert.equal(m.catalogo()[0].imagen, 'img/prueba/nuevo.' + e);
  });
}

test('un original .png junto a un .jpg de la misma raíz se trasladan juntos (mismo WebP)', async () => {
  const m = sintetico([receta('viejo')], { ...fotos('img/prueba/viejo.jpg'), 'img/prueba/viejo.png': 'PNG' });
  const c = await conectado(m);
  await renombrar(c, m, 'viejo', 'Nuevo');
  assert.deepEqual(m.rutas().filter(p => p.includes('viejo')), []);
  assert.ok(m.existe('img/prueba/nuevo.jpg') && m.existe('img/prueba/nuevo.png') && m.existe('img/prueba/nuevo.webp') && m.existe('img/thumbs/prueba/nuevo.webp'));
});

test('el destino ya existe (otra foto con ese nombre): nunca se sobrescribe; se usa -2 y la otra foto queda intacta', async () => {
  const ocupada = fotos('img/prueba/nuevo.jpg');
  const m = sintetico([receta('viejo'), receta('otra', { imagen: 'img/prueba/otra.jpg' })], { ...fotos('img/prueba/viejo.jpg'), ...fotos('img/prueba/otra.jpg'), ...ocupada });
  const c = await conectado(m), antes = m.cabeza, shaAjena = m.arbol().get('img/prueba/nuevo.jpg');
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.equal(res.guardada, true); assert.equal(res.id, 'nuevo');
  assert.equal(res.a, 'img/prueba/nuevo-2.jpg');
  assert.equal(m.arbol().get('img/prueba/nuevo.jpg'), shaAjena);                           // el archivo ajeno no cambió
  assert.equal(m.texto('img/prueba/nuevo-2.jpg'), 'ORIGINAL:img/prueba/viejo.jpg');          // y la foto viajó íntegra
  assert.ok(m.existe('img/prueba/nuevo-2.webp') && m.existe('img/thumbs/prueba/nuevo-2.webp'));
  assert.deepEqual(diferencias(m, antes, m.cabeza).modificados, ['recipes.json']);
});

test('el destino solo existe como WebP o como miniatura huérfanos: también cuenta como ocupado', async () => {
  for (const ocupado of [{ 'img/prueba/nuevo.webp': 'W' }, { 'img/thumbs/prueba/nuevo.webp': 'T' }, { 'img/prueba/NUEVO.PNG': 'P' }]) {
    const m = sintetico([receta('viejo')], { ...fotos('img/prueba/viejo.jpg'), ...ocupado });
    const c = await conectado(m), antes = m.arbol();
    const res = await renombrar(c, m, 'viejo', 'Nuevo');
    assert.equal(res.a, 'img/prueba/nuevo-2.jpg', JSON.stringify(ocupado));
    for (const [k, v] of Object.entries(ocupado)) assert.equal(m.arbol().get(k), antes.get(k), 'se tocó ' + k);
  }
});

test('el nombre de destino está reservado por una foto pendiente de OTRA receta: no se reutiliza', async () => {
  const m = sintetico([receta('viejo'), receta('otra', { imagen: 'img/prueba/nuevo.jpg' })], fotos('img/prueba/viejo.jpg'));   // «otra» espera img/prueba/nuevo.jpg
  const c = await conectado(m);
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.equal(res.a, 'img/prueba/nuevo-2.jpg');
  assert.equal(m.catalogo().find(r => r.id === 'otra').imagen, 'img/prueba/nuevo.jpg');
});

test('foto compartida por dos recetas: NO se renombra (no se rompe la otra); sí cambian id y enlaces', async () => {
  const comun = 'img/prueba/comun.jpg';
  const m = sintetico([receta('a', { imagen: comun }), receta('b', { imagen: comun, ingredientes: [{ nombre: 'A', enlace: 'a' }] })], fotos(comun));
  const c = await conectado(m), antes = m.cabeza;
  const res = await renombrar(c, m, 'a', 'Alfa');
  assert.equal(res.id, 'alfa'); assert.equal(res.motivoFoto, 'compartida'); assert.equal(res.fotoMovida, false);
  assert.deepEqual(diferencias(m, antes, m.cabeza), { anadidos: [], eliminados: [], modificados: ['recipes.json'] });
  const lista = m.catalogo();
  assert.equal(lista.find(r => r.id === 'alfa').imagen, comun); assert.equal(lista.find(r => r.id === 'b').imagen, comun);
  assert.equal(lista.find(r => r.id === 'b').ingredientes[0].enlace, 'alfa');
  assert.deepEqual(invariantes(m, { total: 2 }), []);
});

test('foto compartida aunque una receta cite .jpg y la otra .png de la misma raíz', async () => {
  const m = sintetico([receta('a', { imagen: 'img/prueba/x.jpg' }), receta('b', { imagen: 'img/prueba/x.png' })], { ...fotos('img/prueba/x.jpg'), 'img/prueba/x.png': 'P' });
  const c = await conectado(m);
  const res = await renombrar(c, m, 'a', 'Alfa');
  assert.equal(res.motivoFoto, 'compartida');
  assert.ok(m.existe('img/prueba/x.jpg') && m.existe('img/prueba/x.png') && m.existe('img/prueba/x.webp'));
});

test('foto aún no subida: solo cambia la ruta prevista, no aparece ningún archivo y se comunica qué falta subir', async () => {
  const m = sintetico([receta('viejo')], {});
  const c = await conectado(m), antes = m.cabeza;
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.equal(res.motivoFoto, 'ausente'); assert.deepEqual(res.pendientesSubir, ['img/prueba/nuevo.jpg']);
  assert.deepEqual(diferencias(m, antes, m.cabeza), { anadidos: [], eliminados: [], modificados: ['recipes.json'] });
  assert.equal(m.catalogo()[0].imagen, 'img/prueba/nuevo.jpg');
});

test('solo existen los derivados (WebP y miniatura) y falta el original: se trasladan y se avisa', async () => {
  const m = sintetico([receta('viejo')], fotos('img/prueba/viejo.jpg', { original: false }));
  const c = await conectado(m);
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.ok(m.existe('img/prueba/nuevo.webp') && m.existe('img/thumbs/prueba/nuevo.webp'));
  assert.equal(m.existe('img/prueba/viejo.webp'), false); assert.equal(m.existe('img/thumbs/prueba/viejo.webp'), false);
  assert.ok(res.advertencias.some(a => a.includes('no estaba en GitHub')));
});

test('identificador ya usado por otra receta: se añade -2 y la foto lleva ese id', async () => {
  const m = sintetico([receta('viejo'), receta('nuevo', { imagen: 'img/prueba/nuevo.jpg' })], { ...fotos('img/prueba/viejo.jpg'), ...fotos('img/prueba/nuevo.jpg') });
  const c = await conectado(m);
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.equal(res.id, 'nuevo-2'); assert.equal(res.a, 'img/prueba/nuevo-2.jpg');
  assert.equal(new Set(m.catalogo().map(r => r.id)).size, 2);
  assert.deepEqual(invariantes(m, { total: 2 }), []);
});

test('foto alojada en otra web (URL externa): cambia el id pero no se mueve ni se inventa ningún archivo', async () => {
  const m = sintetico([receta('viejo', { imagen: 'https://ejemplo.org/foto.jpg' })], {});
  const c = await conectado(m), antes = m.cabeza;
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.equal(res.id, 'nuevo'); assert.equal(m.catalogo()[0].imagen, 'https://ejemplo.org/foto.jpg');
  assert.deepEqual(diferencias(m, antes, m.cabeza), { anadidos: [], eliminados: [], modificados: ['recipes.json'] });
});

test('foto que está en el archivo sin referencia: no se mueve desde ahí', async () => {
  const ruta = 'img/_archivo_sin_referencia/prueba/viejo.jpg';
  const m = sintetico([receta('viejo', { imagen: ruta })], { [ruta]: 'A' });
  const c = await conectado(m);
  const res = await renombrar(c, m, 'viejo', 'Nuevo');
  assert.equal(res.motivoFoto, 'archivada'); assert.ok(m.existe(ruta));
});

test('cambio de título sin cambio de id ni de foto: un solo commit solo con recipes.json', async () => {
  const m = sintetico([receta('viejo', { titulo: 'Viejo' })], fotos('img/prueba/viejo.jpg'));
  const c = await conectado(m), antes = m.cabeza;
  const res = await renombrar(c, m, 'viejo', 'Viejo!');       // mismo slug
  assert.equal(res.id, 'viejo'); assert.equal(res.fotoMovida, false);
  assert.equal(m.commitsDesde(antes).length, 1); assert.deepEqual(diferencias(m, antes, m.cabeza), { anadidos: [], eliminados: [], modificados: ['recipes.json'] });
});

test('la foto ya tenía el nombre correcto salvo la mayúscula de la extensión: no se mueve nada', async () => {
  const m = sintetico([receta('viejo', { imagen: 'img/prueba/viejo.JPG' })], fotos('img/prueba/viejo.JPG'));
  const c = await conectado(m), antes = m.cabeza;
  await renombrar(c, m, 'viejo', 'Viejo', { receta: { descripcion: 'y'.repeat(95) + '.' }, nuevoId: null });
  assert.deepEqual(diferencias(m, antes, m.cabeza), { anadidos: [], eliminados: [], modificados: ['recipes.json'] });
});

test('la receta cambió en GitHub desde que se editó: no se pisa (conflicto) y no se crea ningún commit', async () => {
  const m = sintetico([receta('viejo')], fotos('img/prueba/viejo.jpg'));
  const c = await conectado(m), antes = m.cabeza;
  const original = m.catalogo()[0];
  m.commitExterno({ 'recipes.json': JSON.stringify([{ ...original, descripcion: 'z'.repeat(95) + '.' }], null, 2) + '\n' });
  const cabezaExterna = m.cabeza;
  const res = await c.guardarReceta({ id: 'viejo', receta: { ...original, titulo: 'Nuevo' }, bases: [original], nuevoId: 'nuevo', de: original.imagen });
  assert.equal(res.guardada, false); assert.equal(res.motivo, 'conflicto');
  assert.equal(m.cabeza, cabezaExterna); assert.ok(m.existe('img/prueba/viejo.jpg'));
  assert.notEqual(antes, cabezaExterna);
});

test('la receta ya no existe en GitHub: no se crea ningún commit', async () => {
  const m = sintetico([receta('otra')], {});
  const c = await conectado(m), antes = m.cabeza;
  const res = await c.guardarReceta({ id: 'viejo', receta: receta('viejo', { titulo: 'Nuevo' }), nuevoId: 'nuevo' });
  assert.equal(res.guardada, false); assert.equal(res.motivo, 'receta-ausente'); assert.equal(m.cabeza, antes);
});

test('id nuevo con formato no válido: se rechaza antes de llamar a GitHub', async () => {
  const m = sintetico([receta('viejo')], {});
  const c = await conectado(m);
  const n = m.peticiones.length;
  await assert.rejects(() => c.guardarReceta({ id: 'viejo', receta: receta('viejo'), nuevoId: 'Nuevo Id!' }), e => e.codigo === 'id');
  assert.equal(m.peticiones.length, n);
});

test('encadenar renombrados A→B→C→A no deja archivos intermedios', async () => {
  const m = sintetico([receta('a', { titulo: 'A' })], fotos('img/prueba/a.jpg'));
  const c = await conectado(m); const inicial = m.arbol();
  await renombrar(c, m, 'a', 'B'); await renombrar(c, m, 'b', 'C'); await renombrar(c, m, 'c', 'A');
  assert.deepEqual([...m.arbol().keys()].sort(), [...inicial.keys()].sort());
  assert.equal(m.arbol().get('img/prueba/a.jpg'), inicial.get('img/prueba/a.jpg'));
});

test('ids con prefijo (camposanto-, vertico-): se conserva el prefijo; sin prefijo no se inventa uno', () => {
  assert.equal(RG.nuevoIdDesdeTitulo('camposanto-burrito-antiguo', 'Burrito antiguo', 'Burrito nuevo'), 'camposanto-burrito-nuevo');
  assert.equal(RG.nuevoIdDesdeTitulo('vertico-tarta', 'Tarta', 'Tarta de queso'), 'vertico-tarta-de-queso');
  assert.equal(RG.nuevoIdDesdeTitulo('escalivada', 'Escalivada', 'Escalivada catalana'), 'escalivada-catalana');
  assert.equal(RG.nuevoIdDesdeTitulo('x', 'X', '¡¡¡'), null);
});

test('planificarFotos no modifica nada ni sobrescribe: sus destinos nunca existen ya', () => {
  const entradas = new Map(Object.keys({ ...fotos('img/p/a.jpg'), ...fotos('img/p/b.jpg') }).map(k => [k, { sha: 's' + k, mode: '100644' }]));
  const lista = [receta('a', { imagen: 'img/p/a.jpg' })];
  const plan = RG.planificarFotos(entradas, lista, 0, 'b', 'img/p/a.jpg');
  assert.ok(plan.movimientos.length === 3);
  for (const m of plan.movimientos) { assert.equal(entradas.has(m.a), false); assert.match(m.a, /b-2\./); }
  assert.equal(entradas.size, 6);
});
