'use strict';
const path = require('node:path');
const RG = require('../../../js/integrations/github-sync.js');
const { MockGitHub, repositorioReal } = require('./mock-github.js');

const RAIZ = path.resolve(__dirname, '../../..');
const PENDIENTES = ['img/camposanto/cazuela-de-arroz-meloso-de-pato.jpg', 'img/camposanto/guacamole-el-aguacate-la-piparra-y-el-mejillon-escabechado.jpg'];

const clon = x => JSON.parse(JSON.stringify(x));
function cliente(mock, extra = {}) {
  return RG.crearCliente({ owner: mock.owner, repo: mock.repo, fetch: mock.fetch, esperar: async () => {}, ...extra });
}
async function conectado(mock, extra) { const c = cliente(mock, extra); await c.conectar('github_pat_PRUEBA'); return c; }

/** Hace lo mismo que el editor de la app: título nuevo → id nuevo (conservando prefijo) → guardarReceta con la foto original. */
async function renombrar(c, mock, id, tituloNuevo, { nuevoId, de, receta } = {}) {
  const original = mock.catalogo().find(r => r.id === id);
  const nueva = { ...clon(original), titulo: tituloNuevo, fechaActualizacion: '2026-12-15T10:00:00.000Z', ...(receta || {}) };
  const sugerido = nuevoId !== undefined ? nuevoId : RG.nuevoIdDesdeTitulo(original.id, original.titulo, tituloNuevo);
  return c.guardarReceta({ id, receta: nueva, bases: [original], nuevoId: sugerido && sugerido !== id ? sugerido : null, de: de !== undefined ? de : original.imagen });
}

const esImagen = k => /\.(?:jpe?g|png|webp)$/i.test(k);
const raizActiva = k => (k.startsWith('img/thumbs/') ? 'img/' + RG.raizImagen(k).slice('img/thumbs/'.length) : RG.raizImagen(k));

/** Invariantes que NUNCA pueden romperse tras una operación: devuelve la lista de problemas (vacía = todo bien). */
function invariantes(mock, { total, pendientes = [], inicial = null, commit } = {}) {
  const prob = [], arbol = mock.arbol(commit), lista = mock.catalogo(commit);
  const ids = lista.map(r => r.id), idSet = new Set(ids);
  if (total != null && ids.length !== total) prob.push('número de recetas ' + ids.length + ' ≠ ' + total);
  if (idSet.size !== ids.length) prob.push('identificadores duplicados');
  const raicesRef = new Set();
  for (const r of lista) {
    for (const i of r.ingredientes || []) if (i && typeof i.enlace === 'string' && !idSet.has(i.enlace)) prob.push('enlace roto ' + r.id + ' -> ' + i.enlace);
    for (const x of RG.imagenesDeReceta(r)) {
      const p = RG.rutaImagenRepositorio(x); if (!p) continue;
      raicesRef.add(RG.raizImagen(p));
      if (!arbol.has(p) && !pendientes.includes(p)) prob.push('foto inexistente en ' + r.id + ': ' + p);
      if (arbol.has(p)) {
        const w = p.replace(/\.[A-Za-z0-9]+$/, '.webp'), t = 'img/thumbs/' + w.slice(4);
        if (!arbol.has(w)) prob.push('falta WebP de ' + p);
        if (!arbol.has(t)) prob.push('falta miniatura de ' + p);
      }
    }
  }
  for (const k of arbol.keys()) {
    if (!k.startsWith('img/') || k.startsWith('img/_archivo_sin_referencia/') || !esImagen(k)) continue;
    if (!raicesRef.has(raizActiva(k))) prob.push('archivo de foto sin receta (huérfano): ' + k);
  }
  if (inicial) {   // el archivo sin referencia nunca cambia
    const antes = mock.arbol(inicial);
    for (const [k, s] of antes) if (k.startsWith('img/_archivo_sin_referencia/') && arbol.get(k) !== s) prob.push('archivo alterado: ' + k);
  }
  return prob;
}

/** Diferencias entre dos commits del mock. */
function diferencias(mock, a, b) {
  const A = mock.arbol(a), B = mock.arbol(b);
  const res = { anadidos: [], eliminados: [], modificados: [] };
  for (const [k, s] of B) { if (!A.has(k)) res.anadidos.push(k); else if (A.get(k) !== s) res.modificados.push(k); }
  for (const k of A.keys()) if (!B.has(k)) res.eliminados.push(k);
  for (const l of Object.values(res)) l.sort();
  return res;
}

/** Repositorio sintético: recetas mínimas + archivos de foto con sus derivados. */
function receta(id, extra = {}) {
  return { id, titulo: extra.titulo || id, volumen: 1, categoria: 'Prueba', descripcion: 'x'.repeat(95) + '.', ingredientes: [], pasos: ['Paso.'], raciones: 2, imagen: 'img/prueba/' + id + '.jpg', ...extra };
}
function fotos(ruta, { webp = true, thumb = true, original = true } = {}) {
  const o = {}, w = ruta.replace(/\.[A-Za-z0-9]+$/, '.webp'), t = 'img/thumbs/' + w.slice(4);
  if (original) o[ruta] = 'ORIGINAL:' + ruta;
  if (webp) o[w] = 'WEBP:' + w;
  if (thumb) o[t] = 'THUMB:' + t;
  return o;
}
function sintetico(recetas, archivos = {}) {
  return new MockGitHub({ archivos: { 'recipes.json': JSON.stringify(recetas, null, 2) + '\n', 'volumes.json': '[]\n', ...archivos } });
}

module.exports = { RG, MockGitHub, repositorioReal, RAIZ, PENDIENTES, clon, cliente, conectado, renombrar, invariantes, diferencias, receta, fotos, sintetico, esImagen };
