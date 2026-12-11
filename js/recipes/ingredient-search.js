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
