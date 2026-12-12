// Motor determinista y local de disponibilidad de ingredientes.
import { familiaDe, partesDe, alternativasDe, categoriaGusto, esDeSiempre } from './ingredient-families.js';
import { recetaEnlazada } from './recipe-links.js';
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
// Solo utiliza ingredientes estructurados; los marcadores de grupo y las notas no son requisitos.
const sinonimos = new Map([
  ['papa', 'patata'], ['papas', 'patata'], ['patatas', 'patata'],
  ['cebolla tierna', 'cebolleta'], ['cebollas tiernas', 'cebolleta'],
  ['alubia', 'judia'], ['alubias', 'judia'], ['judias', 'judia'],
  ['frijoles', 'frijol']
]);

export const normalizarIngrediente = valor => {
  let s = norm(String(valor || '').trim())
    .replace(/[()[\],.;:]/g, ' ')
    .replace(/\b(opcional|optativo|optativa|al gusto|a gusto)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();
  if (sinonimos.has(s)) s = sinonimos.get(s);
  const partes = s.split(' ').filter(Boolean);
  const ultima = partes.at(-1) || '';
  if (ultima.length > 4 && ultima.endsWith('es')) partes[partes.length - 1] = ultima.slice(0, -2);
  else if (ultima.length > 3 && ultima.endsWith('s')) partes[partes.length - 1] = ultima.slice(0, -1);
  return partes.join(' ');
};

/** Clave de un ingrediente para «¿Qué puedo cocinar?»: la de su familia (cebolla picada → cebolla) o, si no tiene, la normal. */
export const claveDespensa = valor => familiaDe(valor)?.clave ?? normalizarIngrediente(valor);

const mayus = t => t.charAt(0).toUpperCase() + t.slice(1);
/**
 * Requisitos de una línea de ingredientes: normalmente uno; varios si la línea es una lista («Tomate y cebolla»).
 * Una línea con alternativas («Tomate triturado o tomate frito») es un solo requisito con varias `opciones`: basta con tener una.
 */
export function requisitosDe(nombre) {
  const alternativas = alternativasDe(nombre);
  if (alternativas) {
    // Si una de las opciones se da por hecha (agua o caldo), la línea no exige nada.
    if (alternativas.some(esDeSiempre)) return [];
    const opciones = alternativas.map(a => ({ clave: claveDespensa(a), nombre: mayus(a) })).filter(o => o.clave)
      .filter((o, i, arr) => arr.findIndex(x => x.clave === o.clave) === i);
    if (opciones.length > 1) return [{ clave: opciones.map(o => o.clave).sort().join('|'), nombre: mayus(String(nombre).replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim()), opciones }];
    if (opciones.length === 1) return [{ ...opciones[0], opciones }];
    return [];
  }
  const partes = partesDe(nombre);
  const lista = partes ? partes.map(p => ({ clave: claveDespensa(p), nombre: mayus(p) })) : [{ clave: claveDespensa(nombre), nombre }];
  return lista.filter(x => x.clave && !esDeSiempre(x.nombre)).map(x => ({ ...x, opciones: [{ clave: x.clave, nombre: x.nombre }] }));
}

function esMarcadorGrupo(i) {
  return !!(i && typeof i === 'object' && i.grupo && !i.nombre && !i.texto &&
    i.cantidad == null && !i.unidad);
}

/**
 * Requisitos de una receta: ingredientes con nombre, sin marcadores de grupo, notas, ni lo que se da por hecho (sal, pimienta, agua).
 * Lo marcado «al gusto» cuenta si es esencial (guindilla, mostaza, pan rallado…); los condimentos y guarniciones al gusto no bloquean.
 * `esencial: true|false` en el ingrediente fuerza la decisión. Si una receta se queda sin requisitos (empanado, enharinado), lo «al gusto» manda.
 */
export function ingredientesDe(receta) {
  if (!Array.isArray(receta?.ingredientes)) return [];
  const base = [], alGusto = [];
  for (const i of receta.ingredientes) {
    if (!i || typeof i !== 'object' || esMarcadorGrupo(i)) continue;
    const nombre = String(i.nombre || i.texto || '').trim();
    if (!nombre) continue;
    const gusto = i.gusto === true || /\b(?:al gusto|a gusto)\b/i.test(nombre);
    const opcional = i.opcional === true || /\b(?:opcional|optativo|optativa)\b/i.test(nombre);
    if (esDeSiempre(nombre)) continue;
    const item = { nombre, opcional, original: i };
    if (!gusto) { base.push(item); continue; }
    const categoria = i.esencial === true ? 'esencial' : i.esencial === false ? 'condimento' : categoriaGusto(nombre);
    if (categoria === 'siempre') continue;
    alGusto.push({ ...item, categoria });
  }
  const sinBase = !base.some(x => !x.opcional);
  const extra = alGusto.filter(x => x.categoria === 'esencial' || (sinBase && x.categoria === 'condimento'));
  return [...base, ...extra.map(({ categoria, ...x }) => x)];
}

// Claves que hacen falta para preparar en casa el ingrediente que es otra receta (un nivel). Vacío si no es una receta de la colección.
function alternativaDe(ingrediente, receta, indice) {
  const sub = indice && ingrediente ? recetaEnlazada(ingrediente, receta, indice) : null;
  if (!sub) return [];
  const claves = new Set();
  for (const x of ingredientesDe(sub)) if (!x.opcional) for (const r of requisitosDe(x.nombre)) for (const o of r.opciones) claves.add(o.clave);
  return [...claves];
}

/**
 * Compara una receta con lo que hay en casa. Si un ingrediente es otra receta de la colección (masa quebrada) y se pasa el índice de
 * enlaces, también cuenta como disponible cuando se tienen los ingredientes de esa receta.
 */
export function compararDisponibilidad(receta, disponibles, { indice = null } = {}) {
  const unicos = new Map();
  for (const base of ingredientesDe(receta)) {
    for (const req of requisitosDe(base.nombre)) {
      const item = { nombre: req.nombre, opcional: base.opcional, alternativa: alternativaDe(base.original, receta, indice), opciones: req.opciones }, clave = req.clave;
      // Si una receta repite un ingrediente como opcional y obligatorio, prevalece el requisito obligatorio.
      if (!unicos.has(clave) || (unicos.get(clave).opcional && !item.opcional)) unicos.set(clave, item);
    }
  }
  let pesoTotal = 0, pesoDisponible = 0;
  const faltan = [], estan = [];
  for (const [clave, item] of unicos) {
    const peso = item.opcional ? 0.25 : 1;
    pesoTotal += peso;
    if (item.opciones.some(o => disponibles.has(o.clave)) || (item.alternativa.length && item.alternativa.every(k => disponibles.has(k)))) {
      pesoDisponible += peso;
      estan.push(item.nombre);
    } else if (!item.opcional) {
      faltan.push(item.nombre);
    }
  }
  return {
    porcentaje: pesoTotal ? Math.round(pesoDisponible / pesoTotal * 100) : 0,
    faltan, estan, pendientes: faltan.length, evaluables: unicos.size
  };
};

/* ---------- Catálogo de ingredientes y autocompletado («¿Qué puedo cocinar?») ---------- */
const sinParentesis = s => String(s).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();

/** Ingredientes distintos de todo el catálogo, con las recetas que los usan. Una entrada por familia (cebolla picada y cebolla juntas). */
export function catalogoIngredientes(recetas) {
  const mapa = new Map();
  for (const r of recetas || []) {
    const vistos = new Set();
    for (const base of ingredientesDe(r)) {
      for (const req of requisitosDe(base.nombre)) for (const item of req.opciones) {
        const clave = item.clave;
        let e = mapa.get(clave);
        if (!e) mapa.set(clave, e = { clave, formas: new Map(), n: 0, etiqueta: familiaDe(item.nombre)?.etiqueta || null });
        e.formas.set(item.nombre, (e.formas.get(item.nombre) || 0) + 1);
        if (!vistos.has(clave)) { vistos.add(clave); e.n++; }
      }
    }
  }
  return [...mapa.values()].map(e => {
    const nombre = [...e.formas.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))[0][0];
    // Los nombres larguísimos («Queso gruyer rallado (o emmental, parmesano…)») se acortan para que quepan en una pastilla.
    const corto = nombre.length > 36 ? sinParentesis(nombre) : nombre;
    const etiqueta = e.etiqueta || (corto || nombre).charAt(0).toUpperCase() + (corto || nombre).slice(1);
    return { clave: e.clave, nombre, etiqueta, n: e.n, busca: norm(etiqueta) };
  });
}

const variantes = t => { const v = [t]; if (t.length > 3 && t.endsWith('s')) v.push(t.slice(0, -1)); if (t.length > 4 && t.endsWith('es')) v.push(t.slice(0, -2)); return v; };

/** Ingredientes del catálogo que contienen lo escrito (sin tildes ni mayúsculas, plurales incluidos), mejores primero. */
export function buscarIngredientes(catalogo, texto, { excluir = new Set() } = {}) {
  const tokens = norm(texto).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const completo = claveDespensa(texto);
  const rango = e => {
    if (e.clave === completo) return 0;
    if (e.busca.startsWith(tokens[0])) return 1;
    return 2;
  };
  return catalogo
    // Cada palabra escrita debe ser el comienzo de alguna palabra del ingrediente («pollo» no encuentra «repollo»).
    .filter(e => { if (excluir.has(e.clave)) return false; const palabras = e.busca.split(/[^a-z0-9ñ]+/).filter(Boolean); return tokens.every(t => variantes(t).some(v => palabras.some(w => w.startsWith(v)))); })
    .sort((a, b) => rango(a) - rango(b) || b.n - a.n || a.etiqueta.localeCompare(b.etiqueta, 'es'));
}
