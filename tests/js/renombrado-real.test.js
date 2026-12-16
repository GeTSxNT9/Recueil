'use strict';
/* Renombrado sobre el catálogo REAL (339 recetas) y la lista REAL de archivos de img/ (sin las 34 huérfanas, ya archivadas). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { RG, repositorioReal, RAIZ, PENDIENTES, conectado, renombrar, invariantes, diferencias } = require('./helpers/comun.js');

const nuevo = () => repositorioReal(RAIZ);

test('estado inicial: 339 recetas, ids únicos, sin enlaces rotos, sin fotos huérfanas, 2 pendientes', () => {
  const m = nuevo();
  assert.equal(m.catalogo().length, 339);
  assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
  const faltan = m.catalogo().flatMap(r => RG.imagenesDeReceta(r)).filter(p => !m.existe(p));
  assert.deepEqual(faltan.sort(), [...PENDIENTES].sort());
});

test('renombrar con enlaces entrantes: id, foto, WebP, miniatura y enlaces; antiguos desaparecen y nuevos existen', async () => {
  const m = nuevo(), c = await conectado(m), antes = m.cabeza;
  const id = 'camposanto-tacos-de-cochinita-pibil';
  const orig = m.catalogo().find(r => r.id === id);
  assert.ok(orig && m.existe(orig.imagen));
  const sha = { jpg: m.arbol().get(orig.imagen) };
  const res = await renombrar(c, m, id, orig.titulo + ' Premium');
  assert.equal(res.guardada, true); assert.equal(res.verificado, true);
  assert.equal(res.id, 'camposanto-tacos-de-cochinita-pibil-premium');           // conserva el prefijo «camposanto-»
  const viejos = ['img/camposanto/' + id + '.jpg', 'img/camposanto/' + id + '.webp', 'img/thumbs/camposanto/' + id + '.webp'];
  const nuevos = viejos.map(p => p.replace(id, res.id));
  for (const p of viejos) assert.equal(m.existe(p), false, 'sigue existiendo ' + p);       // ← lo que fallaba antes
  for (const p of nuevos) assert.equal(m.existe(p), true, 'falta ' + p);
  assert.equal(m.arbol().get(nuevos[0]), sha.jpg, 'el contenido de la foto cambió');        // misma foto, otro nombre
  const lista = m.catalogo();
  assert.equal(lista.some(r => r.id === id), false);
  const r = lista.find(x => x.id === res.id);
  assert.equal(r.titulo, orig.titulo + ' Premium'); assert.equal(r.imagen, 'img/camposanto/' + res.id + '.jpg');
  // el enlace de «camposanto-burrito-quebradora» sigue apuntando a una receta existente
  const dependiente = lista.find(x => x.id === 'camposanto-burrito-quebradora');
  assert.ok(dependiente.ingredientes.some(i => i.enlace === res.id));
  assert.equal(JSON.stringify(m.texto('recipes.json')).includes('"enlace": "' + id + '"'), false);
  assert.equal(m.texto('recipes.json').includes('"' + id + '"'), false);
  assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
  // UN único commit, hijo directo de la cabeza anterior, y solo cambian los 6 archivos previstos + recipes.json
  assert.equal(m.commitsDesde(antes).length, 1);
  const d = diferencias(m, antes, m.cabeza);
  assert.deepEqual(d.modificados, ['recipes.json']);
  assert.deepEqual(d.eliminados, viejos.sort()); assert.deepEqual(d.anadidos, nuevos.sort());
});

test('solo cambian las recetas previstas: el resto de recipes.json queda idéntico', async () => {
  const m = nuevo(), c = await conectado(m), antes = clonLista(m);
  await renombrar(c, m, 'guacamole', 'Guacamole clásico');
  const despues = m.catalogo(), tocadas = new Set(['guacamole', 'guacamole-clasico', 'camposanto-nachos-nostalgia-quebradora', 'camposanto-nachos-sonora-pulled-pork']);
  antes.forEach((r, i) => { if (!tocadas.has(r.id)) assert.equal(RG.canonico(r), RG.canonico(despues[i]), 'cambió ' + r.id); });
  for (const idDep of ['camposanto-nachos-nostalgia-quebradora', 'camposanto-nachos-sonora-pulled-pork']) {
    const d = despues.find(r => r.id === idDep);
    assert.ok(d.ingredientes.some(i => i.enlace === 'guacamole-clasico'));
    assert.equal(d.ingredientes.some(i => i.enlace === 'guacamole'), false);
  }
});
function clonLista(m) { return JSON.parse(JSON.stringify(m.catalogo())); }

test('receta con dos fotos (carrusel): la segunda sigue a la principal con su -2', async () => {
  const m = nuevo(), c = await conectado(m), antes = m.cabeza;
  const id = 'lasana-trufada-anjali-mudra', orig = m.catalogo().find(r => r.id === id);
  assert.equal(orig.imagenes.length, 1);
  const res = await renombrar(c, m, id, 'Lasaña trufada Anjali');
  assert.equal(res.id, 'lasana-trufada-anjali');
  const r = m.catalogo().find(x => x.id === res.id);
  assert.equal(r.imagen, 'img/vertico/lasana-trufada-anjali.jpg'); assert.deepEqual(r.imagenes, ['img/vertico/lasana-trufada-anjali-2.jpg']);
  const d = diferencias(m, antes, m.cabeza);
  assert.equal(d.eliminados.length, 6); assert.equal(d.anadidos.length, 6);
  assert.ok(d.eliminados.every(p => p.includes(id)));
  assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES }), []);
});

test('receta con foto pendiente (la que el usuario añadirá a mano): solo cambia la ruta y se avisa; no se inventa ninguna imagen', async () => {
  const m = nuevo(), c = await conectado(m), antes = m.cabeza;
  const res = await renombrar(c, m, 'cazuela-de-arroz-meloso-de-pato', 'Cazuela de arroz meloso de pato y setas');
  assert.equal(res.motivoFoto, 'ausente'); assert.equal(res.fotoMovida, false);
  assert.equal(res.a, 'img/camposanto/cazuela-de-arroz-meloso-de-pato-y-setas.jpg');
  assert.deepEqual(res.pendientesSubir, [res.a]);
  const d = diferencias(m, antes, m.cabeza);
  assert.deepEqual(d, { anadidos: [], eliminados: [], modificados: ['recipes.json'] });   // ningún archivo de imagen aparece ni desaparece
  assert.deepEqual(invariantes(m, { total: 339, pendientes: [res.a, PENDIENTES[1]] }), []);
});

test('sin acumulación: renombrar las 339 recetas y devolverlas a su título no deja huérfanos, enlaces rotos ni archivos de más', { timeout: 300000 }, async () => {
  const m = nuevo(), c = await conectado(m), inicial = m.cabeza;
  const ficheros0 = m.rutas().length, titulos = new Map(m.catalogo().map(r => [r.id, r.titulo]));
  let n = 0;
  for (const r of m.catalogo()) {
    const res = await renombrar(c, m, r.id, r.titulo + ' v2');
    assert.equal(res.guardada, true); n++;
  }
  assert.equal(m.commitsDesde(inicial).length, 339);                    // un commit por renombrado, nada más
  assert.equal(m.rutas().length, ficheros0);                            // ni un archivo más ni menos
  assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES.map(p => p.replace(/\.jpg$/, '-v2.jpg')), inicial }), []);
  for (const r of m.catalogo()) {
    const p = RG.rutaImagenRepositorio(r.imagen);
    if (m.existe(p)) assert.equal(p.split('/').pop().replace(/\.jpg$/, ''), r.id, 'la foto no lleva el nombre del id: ' + r.id);
  }
  // vuelta atrás
  for (const r of m.catalogo().filter((_, i) => i % 6 === 0)) {
    const base = [...titulos.values()].find(t => t + ' v2' === r.titulo);
    const res = await renombrar(c, m, r.id, base);
    assert.equal(res.guardada, true);
  }
  assert.equal(m.rutas().length, ficheros0);
  assert.deepEqual(invariantes(m, { total: 339, pendientes: PENDIENTES.map(p => p.replace(/\.jpg$/, '-v2.jpg')).concat(PENDIENTES), inicial }).filter(x => !x.includes('foto inexistente')), []);   // vuelta atrás de 1 de cada 6
});
