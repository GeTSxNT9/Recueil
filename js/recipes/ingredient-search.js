// Motor determinista y local de disponibilidad de ingredientes.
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

function esMarcadorGrupo(i) {
  return !!(i && typeof i === 'object' && i.grupo && !i.nombre && !i.texto &&
    i.cantidad == null && !i.unidad);
}

export function ingredientesDe(receta) {
  if (!Array.isArray(receta?.ingredientes)) return [];
  return receta.ingredientes.flatMap(i => {
    if (!i || typeof i !== 'object' || esMarcadorGrupo(i)) return [];
    const nombre = String(i.nombre || i.texto || '').trim();
    if (!nombre) return [];
    // «Al gusto» no debe generar una compra pendiente ni reducir la compatibilidad.
    if (i.gusto === true || /\b(?:al gusto|a gusto)\b/i.test(nombre)) return [];
    const opcional = i.opcional === true || /\b(?:opcional|optativo|optativa)\b/i.test(nombre);
    return [{ nombre, opcional }];
  });
}

export function compararDisponibilidad(receta, disponibles) {
  const unicos = new Map();
  for (const item of ingredientesDe(receta)) {
    const clave = normalizarIngrediente(item.nombre);
    if (!clave) continue;
    // Si una receta repite un ingrediente como opcional y obligatorio, prevalece el requisito obligatorio.
    if (!unicos.has(clave) || (unicos.get(clave).opcional && !item.opcional)) unicos.set(clave, item);
  }
  let pesoTotal = 0, pesoDisponible = 0;
  const faltan = [], estan = [];
  for (const [clave, item] of unicos) {
    const peso = item.opcional ? 0.25 : 1;
    pesoTotal += peso;
    if (disponibles.has(clave)) {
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

/** Ingredientes distintos de todo el catálogo, con las recetas que los usan. Una entrada por clave normalizada (plural/singular juntos). */
export function catalogoIngredientes(recetas) {
  const mapa = new Map();
  for (const r of recetas || []) {
    const vistos = new Set();
    for (const item of ingredientesDe(r)) {
      const clave = normalizarIngrediente(item.nombre);
      if (!clave) continue;
      let e = mapa.get(clave);
      if (!e) mapa.set(clave, e = { clave, formas: new Map(), n: 0 });
      e.formas.set(item.nombre, (e.formas.get(item.nombre) || 0) + 1);
      if (!vistos.has(clave)) { vistos.add(clave); e.n++; }
    }
  }
  return [...mapa.values()].map(e => {
    const nombre = [...e.formas.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es'))[0][0];
    // Los nombres larguísimos («Queso gruyer rallado (o emmental, parmesano…)») se acortan para que quepan en una pastilla.
    const corto = nombre.length > 36 ? sinParentesis(nombre) : nombre;
    const etiqueta = (corto || nombre).charAt(0).toUpperCase() + (corto || nombre).slice(1);
    return { clave: e.clave, nombre, etiqueta, n: e.n, busca: norm(nombre) };
  });
}

const variantes = t => { const v = [t]; if (t.length > 3 && t.endsWith('s')) v.push(t.slice(0, -1)); if (t.length > 4 && t.endsWith('es')) v.push(t.slice(0, -2)); return v; };

/** Ingredientes del catálogo que contienen lo escrito (sin tildes ni mayúsculas, plurales incluidos), mejores primero. */
export function buscarIngredientes(catalogo, texto, { excluir = new Set() } = {}) {
  const tokens = norm(texto).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const completo = normalizarIngrediente(texto);
  const rango = e => {
    if (e.clave === completo) return 0;
    if (e.busca.startsWith(tokens[0])) return 1;
    if (e.busca.split(/[\s(),]+/).some(w => w.startsWith(tokens[0]))) return 2;
    return 3;
  };
  return catalogo
    .filter(e => !excluir.has(e.clave) && tokens.every(t => variantes(t).some(v => e.busca.includes(v))))
    .sort((a, b) => rango(a) - rango(b) || b.n - a.n || a.etiqueta.localeCompare(b.etiqueta, 'es'));
}
