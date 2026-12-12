// Familias de ingredientes para «¿Qué puedo cocinar?».
// Objetivo: lo que es la misma materia prima da igual cómo se corte o prepare (cebolla picada = cebolla = cebolla en juliana),
// mientras que lo que es otro producto o otra pieza se mantiene aparte (tomate frito ≠ tomate triturado; pechuga ≠ alitas ≠ pollo entero).
// Funciones puras, sin DOM. Los nombres que no encajan en ninguna regla se dejan tal cual: nunca se funden por suposición.
const sinTildes = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

/** Texto comparable: sin tildes, sin paréntesis ni porcentajes («Nata 35% m.g» → «nata»). */
export function limpiarNombre(nombre) {
  return sinTildes(nombre)
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ').replace(/\bm\.?\s?g\b\.?/g, ' ')
    .replace(/[.;]/g, ' ').replace(/\s+/g, ' ').trim();
}
// Varios ingredientes en una sola línea («Tomate, cebolla y ajo asados», «Queso oaxaca o mozzarella») no se asignan a una familia.
export const esCompuesto = limpio => /[,:/]| y | o | e /.test(limpio);

// [expresión sobre el nombre limpio, clave, etiqueta]. Gana la primera que encaja; el orden va de lo más concreto a lo más general.
const REGLAS = [
  // Cebolla: se funden los cortes y puntos de cocción; se separan variedades y productos distintos.
  [/^cebollas? (?:morada|roja)\b/, 'cebolla morada', 'Cebolla morada'],
  [/^cebollas? (?:tierna|tiernas)\b|^cebolleta/, 'cebolleta', 'Cebolleta'],
  [/^cebollas? en polvo$/, 'cebolla en polvo', 'Cebolla en polvo'],
  [/^cebollas? frita/, 'cebolla frita crujiente', 'Cebolla frita crujiente'],
  [/^cebollas?(?: (?:blanca|dulce|de fuentes|picada|picada fina|en juliana|juliana|brunoise|troceada|en dados|en aros|laminada|pelada|caramelizada|pochada|claveteada con \d+ clavos))*$/, 'cebolla', 'Cebolla'],
  // Tomate: la materia prima es una cosa y cada preparado industrial, otra.
  [/^tomates? cherry$/, 'tomate cherry', 'Tomate cherry'],
  [/^tomates? (?:frito )?concentrado$|^concentrado de tomate$|^pasta de tomate$/, 'tomate concentrado', 'Tomate concentrado'],
  [/^tomates? frito$/, 'tomate frito', 'Tomate frito'],
  [/^tomates? triturado$/, 'tomate triturado', 'Tomate triturado'],
  [/^tomates?(?: (?:maduro|pera|pera maduro|natural|rama|de rama|picado|troceado|rallado|pelado|fresco|sin semillas|sin piel|en dados))*$/, 'tomate', 'Tomate'],
  // Pollo: pieza (pechuga, muslo, contramuslo, alitas, entero) sí cuenta; troceado, asado o cocido, no.
  [/^caldo de pollo/, 'caldo de pollo', 'Caldo de pollo'],
  [/^pechugas? de pollo/, 'pechuga de pollo', 'Pechuga de pollo'],
  [/^contramuslos?(?: de pollo)?|^contramuslitos?/, 'contramuslo de pollo', 'Contramuslo de pollo'],
  [/^(?:muslos?|muslitos?|jamoncitos?) de pollo/, 'muslo de pollo', 'Muslo de pollo'],
  [/^alitas? de pollo/, 'alitas de pollo', 'Alitas de pollo'],
  [/^pollo entero/, 'pollo entero', 'Pollo entero'],
  [/^pollos?(?: |$)/, 'pollo', 'Pollo'],
  // Resto de materias primas habituales
  [/^ajos?(?: (?:picado|laminado|entero|rallado|machacado|fileteado|pelado))*$|^cabezas? de ajos?$/, 'ajo', 'Ajo'],
  [/^patatas?(?: (?:cocida|pelada|baby))*$/, 'patata', 'Patata'],
  [/^zanahorias?(?: (?:baby|rallada|pelada))*$/, 'zanahoria', 'Zanahoria'],
  [/^pepinos?(?: baby)?$/, 'pepino', 'Pepino'],
  [/^pimientos? (?:asado )?rojo(?: asado)?$/, 'pimiento rojo', 'Pimiento rojo'],
  [/^pimientos? (?:asado )?verde(?: largos?| asado)?$/, 'pimiento verde', 'Pimiento verde'],
  [/^pimientos? asados?$/, 'pimiento', 'Pimiento'],
  [/piquillo/, 'pimiento del piquillo', 'Pimiento del piquillo'],
  [/^pimientos? choricero/, 'pimiento choricero', 'Pimiento choricero'],
  [/^huevos?(?: (?:duro|cocido|batido|para empanar|clarificado|pasteurizado))*$/, 'huevo', 'Huevo'],
  [/^yemas?(?: (?:de huevo|pasteurizada|confit))*$/, 'yema de huevo', 'Yema de huevo'],
  [/^claras? de huevo$|^claras?$/, 'clara de huevo', 'Clara de huevo'],
  [/^(?:zumos? de )?limon(?: (?:zumo|ralladura|ralladura y zumo))?$|^corteza de limon$|^ralladura de limon$/, 'limon', 'Limón'],
  [/^(?:zumos? de )?naranja$|^corteza de naranja$|^ralladura de naranja$/, 'naranja', 'Naranja'],
  [/^(?:zumos? de )?lima$|^ralladura de lima$/, 'lima', 'Lima'],
  [/^(perejil|cilantro|albahaca|menta|hierbabuena|eneldo|cebollino|tomillo|romero|oregano|salvia|estragon)(?: (?:fresco|fresca|picado|picada|en hojas|hojas))*$/, '$1', null],
  [/^champinon(?:es)?(?: (?:laminado|laminados|fileteado|fileteados|limpio|limpios|fresco|frescos))*$/, 'champinon', 'Champiñón'],
  [/^espinacas?(?: (?:congelada|congeladas|frescas?))?$/, 'espinaca', 'Espinaca'],
  [/^(?:lechuga(?: en juliana)?)$/, 'lechuga', 'Lechuga'],
  [/^apio$|^ramas? de apio$|^tallos? de apio$/, 'apio', 'Apio'],
  [/^jengibre(?: fresco)?(?: rallado)?$/, 'jengibre', 'Jengibre'],
  [/^almendras?(?: (?:sin tostar|picada|picada cruda|en granillo|molida|laminada|cruda))*$/, 'almendra', 'Almendra'],
  [/^guindillas?(?: (?:seca|secas|fresca|frescas))?$|^chiles?(?: (?:fresco|rojo|rojo fresco|seco))?$|^cayena$/, 'guindilla', 'Guindilla o chile'],
  // Legumbres y fruta/verdura de uso corriente
  [/^garbanzos?(?: (?:cocido|cocidos|seco|secos))*$/, 'garbanzo', 'Garbanzos'],
  [/^lentejas?(?: (?:seca|secas|cocida|cocidas))*$/, 'lenteja', 'Lentejas'],
  [/^(?:alubias?|judias?) rojas?(?: cocidas?)?$/, 'alubia roja', 'Alubias rojas'],
  [/^(?:alubias?|judias?) negras?(?: seca)?$/, 'alubia negra', 'Alubias negras'],
  [/^(?:alubias?|judias?) blancas?(?: (?:seca|secas|cocida|cocidas))*$/, 'alubia blanca', 'Alubias blancas'],
  [/^judias? verdes?(?: planas?)?$/, 'judia verde', 'Judías verdes'],
  [/^aguacates?(?: maduros?)?$/, 'aguacate', 'Aguacate'],
  // Básicos de despensa: la presentación no cambia lo que hay en casa; tipos distintos se mantienen aparte.
  [/^harina(?: de trigo)?(?: tamizada)?$|^harina para (?:rebozar|empanar)$/, 'harina de trigo', 'Harina de trigo'],
  [/^harina de fuerza(?: media)?$|^harina de media fuerza$|^harina de trigo de fuerza$/, 'harina de fuerza', 'Harina de fuerza'],
  [/^harina de maiz(?: fina)?$/, 'harina de maiz', 'Harina de maíz'],
  [/^mantequilla(?: (?:fundida|sin sal|derretida|pomada|fria))*$/, 'mantequilla', 'Mantequilla'],
  [/^leche(?: (?:entera|templada|fria|caliente|semidesnatada|desnatada))*$/, 'leche', 'Leche'],
  [/^nata(?: (?:liquida|para cocinar|para montar|montada))*$/, 'nata', 'Nata'],
  [/^nata vegetal(?: azucarada)?$/, 'nata vegetal', 'Nata vegetal'],
  [/^aceite(?: para freir)?$/, 'aceite', 'Aceite'],
  [/^aceite de oliva(?: virgen extra)?(?: para freir)?$/, 'aceite de oliva', 'Aceite de oliva'],
  [/^aceite de girasol(?: para freir)?$/, 'aceite de girasol', 'Aceite de girasol'],
  [/^azucar(?: (?:blanco|para el caramelo|para el almibar))*$/, 'azucar', 'Azúcar'],
  [/^azucar glas[e]?$/, 'azucar glas', 'Azúcar glas'],
  [/^sal(?: (?:fina|gorda))?$/, 'sal', 'Sal'],
  [/^agua(?: (?:fria|templada|caliente|hirviendo|helada|fria con hielo))?$/, 'agua', 'Agua'],
  [/^miga de pan$|^pan rallado$/, 'pan rallado', 'Pan rallado'],
  [/^vino blanco(?: seco)?$/, 'vino blanco', 'Vino blanco'],
  [/^pimenton(?: dulce)?(?: de la vera)?$/, 'pimenton dulce', 'Pimentón dulce'],
  [/^pimenton ahumado(?: picante)?$/, 'pimenton ahumado', 'Pimentón ahumado'],
  [/^canela(?: (?:molida|en polvo))?$/, 'canela molida', 'Canela molida'],
  [/^pimienta(?: (?:negra|molida|en grano|negra en grano))?$/, 'pimienta negra', 'Pimienta negra'],
  [/^chocolate negro(?: (?:fundente))?$|^chocolate$/, 'chocolate negro', 'Chocolate negro'],
  [/^tortillas? de trigo(?: .*)?$/, 'tortilla de trigo', 'Tortilla de trigo'],
  [/^tortillas? de maiz$/, 'tortilla de maiz', 'Tortilla de maíz'],
  [/^queso gruyer[e]?(?: rallado)?$/, 'queso gruyere', 'Queso gruyère'],
  [/^queso (cheddar|monterey jack|parmesano|mozzarella|emmental|oaxaca)(?: rallado| fresco)?$/, 'queso $1', null],
  [/^bacalao(?: (?:desalado|desalado sin piel ni espina))$|^lomos? de bacalao desalado$/, 'bacalao desalado', 'Bacalao desalado'],
  [/^lomos? de bacalao salado$|^bacalao salado$/, 'bacalao salado', 'Bacalao salado'],
  [/^merluza(?: por persona)?$/, 'merluza', 'Merluza'],
  [/^(?:carne picada de ternera|ternera picada)$/, 'ternera picada', 'Ternera picada'],
  [/^panceta(?: (?:curada|salada|fresca|a la parrilla|en tiras|en tiras gruesas|de cerdo iberico en trozo ancho|de cerdo con piel))*$/, 'panceta', 'Panceta'],
  [/^chorizos?$|^trozos de chorizo$/, 'chorizo', 'Chorizo'],
];
const ARTICULOS = /^(?:de |del |la |el )/;

/** { clave, etiqueta } de una familia, o null si el nombre no encaja en ninguna (entonces se usa su clave normal). */
export function familiaDe(nombre) {
  const limpio = limpiarNombre(nombre);
  if (!limpio || esCompuesto(limpio)) return null;
  for (const [re, clave, etiqueta] of REGLAS) {
    const m = re.exec(limpio);
    if (!m) continue;
    const k = clave.replace(/\$(\d)/g, (_, n) => m[Number(n)]);
    const e = etiqueta ?? k.charAt(0).toUpperCase() + k.slice(1);
    return { clave: k, etiqueta: e };
  }
  return null;
}

/**
 * Líneas que en realidad son una lista de ingredientes («Tomate, cebolla y ajo asados», «Cebolla y cilantro») → sus partes.
 * No se parten las alternativas («queso oaxaca o mozzarella»), los preparados («Sofrito de…») ni las líneas con una sola parte.
 */
export function partesDe(nombre) {
  const limpio = limpiarNombre(nombre);
  if (!esCompuesto(limpio) || / o |\/|;/.test(limpio)) return null;
  let texto = String(nombre).replace(/\([^)]*\)/g, ' ');
  const dosPuntos = texto.indexOf(':');
  if (dosPuntos >= 0) texto = texto.slice(dosPuntos + 1);
  if (/^\s*(?:sofrito|helado|salsa|crema|masala|praline|pasta)\b/i.test(texto)) return null;
  const partes = texto.split(/,|\s+y\s+(?!de\b)|\s+e\s+/i).map(p => p.replace(/\s+(?:asad[oa]s?|picad[oa]s?)$/i, '').trim())
    .filter(p => p && !/^mirepoix$/i.test(p));
  return partes.length > 1 && partes.every(p => p.split(/\s+/).length <= 4) ? partes : null;
}

/* ---------- Qué cuenta como requisito cuando un ingrediente va «al gusto» ---------- */
// «Al gusto» habla de la cantidad, no de si el ingrediente hace falta: la guindilla de una arrabbiata es lo que la define.
// Se dan por hechos sal, pimienta y agua (y el aceite cuando va al gusto); los condimentos y guarniciones al gusto no bloquean;
// todo lo demás al gusto (guindilla, mostaza, pan rallado, huevo para rebozar…) cuenta como requisito.
const SIEMPRE_EN_CASA = /^(?:sal(?: fina| gorda| marina)?|pimienta(?: (?:negra|blanca|molida|en grano))*|agua(?: (?:fria|caliente|templada|hirviendo|helada))?(?: con hielo)?(?: hasta cubrir.*| para el guiso)?)$/;
const ACEITE_GUSTO = /^aceite(?: de (?:oliva|girasol)(?: virgen extra)?)?(?: para freir)?$/;
const CONDIMENTO = /^(?:perejil|tomillo|romero|oregano|laurel|albahaca|cilantro|cebollino|menta|hierbabuena|eneldo|comino|nuez moscada|canela|curcuma|azafran|clavo|cardamomo|especias?|hierbas?|hiervas?|pimenton(?: dulce| ahumado| de la vera)*|esencia de vainilla|vainilla|ralladura.*|gotas de limon|piel de citrico|sal negra.*|azucar.*|vinagre|harina(?: de trigo)?|jengibre|trozo de jengibre)(?: fresco| picado| molido| en polvo)?(?: o .*| y .*)?$/;
const sinAlGusto = nombre => limpiarNombre(nombre).replace(/\b(?:al gusto|a gusto|opcional)\b/g, ' ').replace(/\s+/g, ' ').trim();
/** 'siempre' (se da por hecho), 'condimento' (no bloquea) o 'esencial' (hace falta) para un ingrediente marcado «al gusto». */
export function categoriaGusto(nombre) {
  const l = sinAlGusto(nombre);
  if (SIEMPRE_EN_CASA.test(l) || ACEITE_GUSTO.test(l)) return 'siempre';
  if (CONDIMENTO.test(l)) return 'condimento';
  return 'esencial';
}
/** Ingredientes que se dan por hechos en cualquier cocina, lleven o no cantidad: sal, pimienta y agua. */
export const esDeSiempre = nombre => SIEMPRE_EN_CASA.test(sinAlGusto(nombre));

// Si la primera opción lleva un nombre de producto («queso oaxaca o mozzarella rallado»), las demás lo heredan cuando solas no dicen qué son.
const PRODUCTOS_BASE = ['queso', 'harina', 'vinagre', 'vino', 'pimiento', 'pimenton'];
/**
 * Líneas con alternativas («Tomate triturado o tomate frito», «Carne de ternera, cordero o pollo») → sus opciones: basta con tener una.
 * No se parten si mezclan «y» con «o» (ambiguas) ni si alguna opción es una frase larga.
 */
export function alternativasDe(nombre) {
  const limpio = limpiarNombre(nombre);
  if (!/ o |\//.test(limpio) || / y /.test(limpio)) return null;
  const texto = String(nombre).replace(/\([^)]*\)/g, ' ');
  const partes = texto.split(/,|\s+o\s+|\//i).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (partes.length < 2 || !partes.every(p => p.split(' ').length <= 4)) return null;
  const cabeza = limpiarNombre(partes[0]).split(' ')[0];
  return partes.map((p, i) => i > 0 && PRODUCTOS_BASE.includes(cabeza) && !familiaDe(p) && limpiarNombre(p).split(' ')[0] !== cabeza ? `${partes[0].split(' ')[0]} ${p}` : p);
}
