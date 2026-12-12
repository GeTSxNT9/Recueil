// Ingredientes que son, a su vez, recetas de la colección (masa quebrada, guacamole, kimchi…).
// Funciones puras, sin DOM. Dan dos cosas: el enlace a la receta y, si se puede calcular, las cantidades
// necesarias para obtener justo lo que pide la receta principal.
import { escalarCantidad } from './quantities.js';

const sinTildes = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const singular = p => (p.length > 4 && p.endsWith('es') ? p.slice(0, -2) : p.length > 3 && p.endsWith('s') ? p.slice(0, -1) : p);
/** Clave comparable de un nombre: sin tildes, sin paréntesis, sin plurales. «Merengue francés (4 claras…)» → «merengue frances». */
export const claveNombre = valor => sinTildes(valor).replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9ñ\s]/g, ' ')
  .split(/\s+/).filter(Boolean).map(singular).join(' ');

// Contexto dulce/salado: «Masa quebrada» es la Sablée en un plato salado y la Sucrée en un postre. Una receta usa `aliasDulce`
// para los nombres que solo valen cuando la receta que los cita es un postre; `dulce: true/false` en la receta que cita lo fuerza.
const CATEGORIA_DULCE = /postre|dulce|reposter|pasteler/;
export function esRecetaDulce(receta) {
  if (typeof receta?.dulce === 'boolean') return receta.dulce;
  return numeroVolumen(receta) === 14 || CATEGORIA_DULCE.test(sinTildes(receta?.categoria));
}

// Volúmenes de preparaciones base (masas, postres base, salsas, técnicas). Solo ellos se enlazan por coincidencia de título:
// así «Lentejas» (ingrediente) no se confunde con el plato «Lentejas». Cualquier receta puede añadir `alias` para ser enlazable,
// y cualquier ingrediente puede fijar su enlace con `enlace: "id-de-la-receta"` o desactivarlo con `enlace: false`.
const VOLUMENES_BASE = new Set([13, 14, 16, 17]);
function numeroVolumen(r) { const m = String(r?.volumen ?? '').match(/^\s*(\d+)/); return m ? Number(m[1]) : null; }

/** Índice por clave de título y alias. Si dos recetas comparten clave, esa clave es ambigua y no se enlaza sola. */
export function construirIndiceEnlaces(recetas) {
  const porId = new Map(), claves = new Map(), clavesDulce = new Map();
  const anadir = (clave, receta, mapa = claves) => {
    if (!clave) return;
    const lista = mapa.get(clave) || mapa.set(clave, []).get(clave);
    if (!lista.includes(receta)) lista.push(receta);
  };
  for (const r of recetas || []) {
    if (!r || r.id == null) continue;
    porId.set(String(r.id), r);
    if (VOLUMENES_BASE.has(numeroVolumen(r))) anadir(claveNombre(r.titulo), r);
    if (Array.isArray(r.alias)) r.alias.forEach(a => anadir(claveNombre(a), r));
    if (Array.isArray(r.aliasDulce)) r.aliasDulce.forEach(a => anadir(claveNombre(a), r, clavesDulce));
  }
  return { porId, claves, clavesDulce };
}

/** Receta a la que apunta un ingrediente, o null. */
export function recetaEnlazada(ingrediente, receta, indice) {
  if (!ingrediente || typeof ingrediente !== 'object' || !indice) return null;
  if (ingrediente.enlace === false) return null;
  if (typeof ingrediente.enlace === 'string' && ingrediente.enlace) {
    const r = indice.porId.get(ingrediente.enlace);
    return r && String(r.id) !== String(receta?.id) ? r : null;
  }
  const clave = claveNombre(ingrediente.nombre);
  if (!clave) return null;
  const distinta = r => String(r.id) !== String(receta?.id);
  // En un postre, los nombres de `aliasDulce` tienen prioridad (Masa quebrada → Sucrée).
  if (esRecetaDulce(receta)) {
    const dulces = (indice.clavesDulce?.get(clave) || []).filter(distinta);
    if (dulces.length === 1) return dulces[0];
  }
  const lista = (indice.claves.get(clave) || []).filter(distinta);
  return lista.length === 1 ? lista[0] : null;
}

// Equivalencias a gramos. Se usan solo unidades de masa/volumen y las que no dejan dudas (huevos, cucharadas).
// El mililitro se trata como gramo (densidad ≈ 1). Cualquier otra unidad con cantidad impide calcular el rendimiento.
const A_GRAMOS = { g: 1, kg: 1000, ml: 1, l: 1000, dl: 100, cda: 15, cdta: 5 };
const DESPRECIABLES = new Set(['pizca', 'chorro']);
const PESO_UD = [[/\byemas?\b/, 18], [/\bclaras?\b/, 33], [/\bhuevos?\b/, 55]];
function gramosDe(cantidad, unidad, nombre) {
  const u = String(unidad ?? '').trim().toLowerCase();
  if (A_GRAMOS[u]) return cantidad * A_GRAMOS[u];
  if (DESPRECIABLES.has(u)) return 0;
  if (u === 'ud' || u === '') {
    const n = sinTildes(nombre);
    const par = PESO_UD.find(([re]) => re.test(n));
    if (par) return cantidad * par[1];
  }
  return null;
}
// Solo se desglosa cuando la receta principal pide la preparación en peso o volumen (g, kg, ml, l, dl); con «2 cucharadas» o «1 ud» solo se enlaza.
const MEDIDAS_PESO = { g: 1, kg: 1000, ml: 1, l: 1000, dl: 100 };
/** Cantidad usada de un ingrediente expresada en gramos (para comparar con el rendimiento), o null. */
export function gramosIngrediente(ing) {
  const f = MEDIDAS_PESO[String(ing?.unidad ?? '').trim().toLowerCase()];
  return f && typeof ing?.cantidad === 'number' && Number.isFinite(ing.cantidad) && ing.cantidad > 0 && !ing.gusto ? ing.cantidad * f : null;
}

/** Rendimiento aproximado de una receta en gramos: suma de sus ingredientes. null si algún ingrediente medible no se puede pesar. */
export function rendimientoGramos(receta) {
  let total = 0, medidos = 0;
  for (const i of receta?.ingredientes || []) {
    if (!i || typeof i !== 'object' || (!i.nombre && !i.texto) || i.gusto || i.opcional) continue;
    if (typeof i.cantidad !== 'number' || !Number.isFinite(i.cantidad) || i.cantidad <= 0) continue;
    const g = gramosDe(i.cantidad, i.unidad, i.nombre || i.texto);
    if (g === null) return null;
    total += g; medidos++;
  }
  return medidos >= 2 && total > 0 ? total : null;
}

/** Cantidades de la receta enlazada para obtener `gramos` de ella. Devuelve null si no se puede calcular con honradez. */
export function desgloseSubreceta(sub, gramos) {
  const rend = rendimientoGramos(sub);
  if (!rend || !Number.isFinite(gramos) || gramos <= 0) return null;
  const factor = gramos / rend;
  if (factor < 0.05 || factor > 40) return null;
  const lineas = [];
  for (const i of sub.ingredientes) {
    if (!i || typeof i !== 'object' || (!i.nombre && !i.texto) || i.gusto) continue;
    if (typeof i.cantidad !== 'number' || !Number.isFinite(i.cantidad)) continue;
    lineas.push({ nombre: i.nombre || i.texto, cantidad: escalarCantidad(i.cantidad, factor, i.unidad), unidad: i.unidad || '' });
  }
  return lineas.length ? { factor, rendimiento: rend, lineas } : null;
}
