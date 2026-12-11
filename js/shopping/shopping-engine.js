// Funciones puras para identificar y agrupar ingredientes de la lista de la compra.
// Este módulo es independiente de app-core: no depende de variables globales.
const norm = value => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase('es')
  .trim()
  .replace(/\s+/g, ' ');

const UNIDADES_PLURALES = {
  bote: 'botes', bola: 'bolas', vaina: 'vainas', tira: 'tiras', rodaja: 'rodajas',
  hebra: 'hebras', diente: 'dientes', hoja: 'hojas', rama: 'ramas', loncha: 'lonchas',
  rebanada: 'rebanadas', vaso: 'vasos', lata: 'latas', sobre: 'sobres', taza: 'tazas',
  punado: 'puñados', pizca: 'pizcas', chorro: 'chorros', manojo: 'manojos',
  ramillete: 'ramilletes', cabeza: 'cabezas', trozo: 'trozos', barra: 'barras'
};
const UNIDADES_SINGULARES = Object.fromEntries(
  Object.entries(UNIDADES_PLURALES).map(([singular, plural]) => [norm(plural), norm(singular)])
);

/** Clave estable: mismo ingrediente y unidad equivalente (singular/plural). */
export function claveIngredienteCompra(nombre, unidadCompra) {
  const unidadNormalizada = norm(unidadCompra);
  const unidadCanonica = UNIDADES_SINGULARES[unidadNormalizada] || unidadNormalizada;
  return `${norm(nombre)}::${unidadCanonica}`;
}

/** Conserva la procedencia múltiple y admite elementos de versiones anteriores. */
export function fuentesCompra(item) {
  if (Array.isArray(item?.origenes) && item.origenes.length) return item.origenes;
  return [{ receta: item?.receta || 'Manual', grupo: item?.grupo || '', ref: '' }];
}
