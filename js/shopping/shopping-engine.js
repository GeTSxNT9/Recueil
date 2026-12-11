// Normalización de claves y procedencia para agrupar compra sin conversiones ambiguas.
export function claveIngredienteCompra(nombre, unidadCompra) {
  // «diente» y «dientes» (o «hoja» y «hojas») son la misma unidad: si no, el mismo ingrediente quedaría repetido en la lista.
  const u = String(unidadCompra || '').trim().toLocaleLowerCase('es');
  return `${norm(String(nombre || '').trim())}::${PLU[u] || u}`;
}
export function fuentesCompra(item) {
  if (Array.isArray(item.origenes) && item.origenes.length) return item.origenes;
  return [{ receta: item.receta || 'Manual', grupo: item.grupo || '', ref: '' }];
}
