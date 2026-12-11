// Cantidades: escalado por raciones y formato legible. Funciones puras, sin DOM.
// Objetivo: que al cambiar las raciones salgan cantidades «de cocina» (130 g, no 130,9 g) y no milígramos.

const unidadBase = u => String(u ?? '').trim().toLowerCase();
const esMasa = u => u === 'g' || u === 'ml';
const esGrande = u => u === 'kg' || u === 'l';

// Redondeo por tramos para gramos y mililitros.
function redondearPequeno(n) {
  if (n < 1) return Math.round(n * 10) / 10;       // 0,3 g
  if (n < 5) return Math.round(n * 2) / 2;         // 2,5 g
  if (n < 100) return Math.round(n);               // 47 g
  return Math.round(n / 5) * 5;                    // 130 g (en vez de 130,9)
}

/** Redondea una cantidad ya escalada según su unidad. */
export function redondearCantidad(n, unidad) {
  if (!Number.isFinite(n)) return n;
  const u = unidadBase(unidad);
  if (esMasa(u)) return redondearPequeno(n);
  if (esGrande(u)) return n >= 1 ? Math.round(n * 20) / 20 : Math.round(n * 100) / 100;   // 1,35 kg · 0,25 kg
  // Pizcas y chorros no se parten en fracciones: como mínimo una.
  if (u === 'pizca' || u === 'pizcas' || u === 'chorro' || u === 'chorros') return Math.max(1, Math.round(n));
  // Unidades, cucharadas, dientes…: tramos de cuarto, medio y entero.
  if (n < 3) return Math.round(n * 4) / 4;
  if (n < 10) return Math.round(n * 2) / 2;
  return Math.round(n);
}

/** Escala una cantidad. Con factor 1 devuelve el dato original sin tocarlo. */
export function escalarCantidad(cantidad, factor, unidad) {
  if (typeof cantidad !== 'number' || !Number.isFinite(cantidad)) return null;
  if (!Number.isFinite(factor) || factor === 1) return cantidad;
  const r = redondearCantidad(cantidad * factor, unidad);
  // Una cantidad muy pequeña no debe desaparecer en el redondeo.
  return cantidad > 0 && r === 0 ? Math.round(cantidad * factor * 100) / 100 : r;
}

const coma = n => String(Math.round(n * 100) / 100).replace('.', ',');
const FRACCIONES = { 0: '', 0.25: '¼', 0.5: '½', 0.75: '¾' };

/** Texto de la cantidad (sin la unidad, salvo que se convierta a kg o l). */
export function formatearCantidad(n, unidad) {
  if (!Number.isFinite(n)) return '';
  const u = unidadBase(unidad);
  if (esMasa(u)) {
    if (n >= 1000) return coma(n / 1000) + (u === 'g' ? ' kg' : ' l');
    return coma(n);
  }
  if (esGrande(u)) return coma(n);
  const q = Math.round(n * 4) / 4, ent = Math.floor(q), fr = q - ent;
  if (n > 0 && q === 0) return coma(n);
  const f = FRACCIONES[fr];
  return String(ent || !f ? ent : '') + f;
}
