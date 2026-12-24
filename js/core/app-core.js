// Se conserva el zoom nativo: es importante para accesibilidad y para usuarios Android.
import { $, esc, rutaWebP, rutaMiniatura, fuentesFoto, norm, cap, es, leer, guardar } from './app-utils.js';
import { abrirDB, ejecutarTransaccion, dbAll, dbPut, dbDelete, configurarAlCambiarCompra } from '../data/database.js';
import { normalizarIngrediente, compararDisponibilidad, catalogoIngredientes, buscarIngredientes } from '../recipes/ingredient-search.js';
import { escalarCantidad, formatearCantidad } from '../recipes/quantities.js';
import { construirIndiceEnlaces, recetaEnlazada, desgloseSubreceta, gramosIngrediente } from '../recipes/recipe-links.js';
import { claveIngredienteCompra, fuentesCompra } from '../shopping/shopping-engine.js';
configurarAlCambiarCompra(programarBadgeCompra);

let recetas = [], selVol = new Set(), selCat = new Set(), selEtq = new Set(), busqueda = '', actual = null, raciones = 0;
let vista = leer('vista', 'rejilla');
let nivel = 'volumenes';   // pantalla de tarjetas de filtros: 'volumenes' → 'categorias' → 'recetas'
// IDs permitidos: únicamente los que llegan en el catálogo oficial.
const idsCatalogoBase = new Set();
const catalogoCrudo = new Map();   // id -> JSON exacto de recipes.json (antes de cualquier transformación)
const catalogoBase = new Map();    // id -> receta del catálogo tal como se muestra
const volumenBase = new Map();     // id -> { raw, texto }: el volumen numérico original y su texto visible
let nombresVol = {};
const textoVolumen = n => String(n).padStart(2, '0') + (nombresVol[n] ? '. ' + nombresVol[n] : '');
let cargaCatalogoCompleta = Promise.resolve();

/* Accesibilidad común para diálogos: fondo inerte, foco contenido y restauración. */
function activarDialogoAccesible(overlay, cerrar) {
  const dialogo = overlay.querySelector('[role="dialog"]');
  if (!dialogo) return () => {};
  const anteriores = [...document.body.children].filter(el => el !== overlay).map(el => ({
    el, inert: el.inert, ariaHidden: el.getAttribute('aria-hidden'),
    dialogos: [...el.querySelectorAll('[role="dialog"][aria-modal]')].map(d => ({ d, ariaModal: d.getAttribute('aria-modal') }))
  }));
  anteriores.forEach(x => {
    x.el.inert = true;
    x.el.setAttribute('aria-hidden', 'true');
    // Un diálogo que queda detrás de otro modal deja de anunciarse como modal activo.
    x.dialogos.forEach(v => v.d.setAttribute('aria-modal', 'false'));
  });
  const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const visibles = () => [...dialogo.querySelectorAll(selector)].filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  const alTeclado = ev => {
    if (ev.key !== 'Tab') return;
    const lista = visibles();
    if (!lista.length) { ev.preventDefault(); dialogo.setAttribute('tabindex', '-1'); dialogo.focus(); return; }
    const primero = lista[0], ultimo = lista[lista.length - 1];
    if (ev.shiftKey && (document.activeElement === primero || !dialogo.contains(document.activeElement))) {
      ev.preventDefault(); ultimo.focus();
    } else if (!ev.shiftKey && (document.activeElement === ultimo || !dialogo.contains(document.activeElement))) {
      ev.preventDefault(); primero.focus();
    }
  };
  const esDialogoSuperior = () => {
    const dialogos = [...document.querySelectorAll('[role="dialog"]')].filter(el => el.getClientRects().length);
    return dialogos[dialogos.length - 1] === dialogo;
  };
  const alFoco = ev => {
    if (!esDialogoSuperior()) return;
    if (!dialogo.contains(ev.target)) (visibles()[0] || dialogo).focus();
  };
  const alTecladoSuperior = ev => { if (esDialogoSuperior()) alTeclado(ev); };
  overlay.addEventListener('keydown', alTecladoSuperior);
  document.addEventListener('focusin', alFoco, true);
  return () => {
    overlay.removeEventListener('keydown', alTecladoSuperior);
    document.removeEventListener('focusin', alFoco, true);
    anteriores.forEach(x => {
      x.el.inert = x.inert;
      if (x.ariaHidden === null) x.el.removeAttribute('aria-hidden');
      else x.el.setAttribute('aria-hidden', x.ariaHidden);
      x.dialogos.forEach(v => {
        if (v.ariaModal === null) v.d.removeAttribute('aria-modal');
        else v.d.setAttribute('aria-modal', v.ariaModal);
      });
    });
  };
}

// Campos retirados de la aplicación: fuente, procedencia, origen y el texto de imagen ilustrativa.
const CAMPOS_OBSOLETOS = ['fuente', 'fuentes', 'origen', 'imagenTipo'];
function limpiarObsoletos(r) {
  if (r && typeof r === 'object') CAMPOS_OBSOLETOS.forEach(k => { delete r[k]; });
  return r;
}
function esRecetaExistente(r) {
  return !!r && r.id != null && idsCatalogoBase.has(String(r.id));
}
if (!['rejilla', 'lista'].includes(vista)) vista = 'rejilla';

/* ---------- Persistencia local-first ---------- */
function paraAlmacen(r) {
  const c = clonarDato(r);
  const vb = volumenBase.get(String(c.id));
  if (vb && c.volumen === vb.texto) c.volumen = vb.raw;
  return c;
}
function desdeAlmacen(r) {
  const c = limpiarObsoletos(clonarDato(r));
  if (typeof c.volumen === 'number') c.volumen = textoVolumen(c.volumen);
  return c;
}
async function huella(texto, algoritmo) {
  if (algoritmo !== 'fnv') {
    const d = await calcularSHA256(texto);
    if (d) return 'sha256:' + d;
    if (algoritmo === 'sha256') return null;
  }
  return 'fnv:' + hashSimple(texto);
}
function reconciliarMarcas(previo, nuevo) {
  // Las marcas de ingredientes y pasos se guardan por posición: si cambia la estructura, se reinician para no marcar el elemento equivocado.
  try {
    const n = (v, k) => (Array.isArray(v?.[k]) ? v[k] : []);
    const pasosIguales = JSON.stringify(n(previo, 'pasos')) === JSON.stringify(n(nuevo, 'pasos'));
    const ingsIguales = JSON.stringify(n(previo, 'ingredientes').map(i => [i?.nombre, i?.texto, i?.grupo])) ===
      JSON.stringify(n(nuevo, 'ingredientes').map(i => [i?.nombre, i?.texto, i?.grupo]));
    if (!pasosIguales) localStorage.removeItem('pasos:' + nuevo.id);
    if (!ingsIguales) localStorage.removeItem('checks:' + nuevo.id);
  } catch (_) {}
}
async function guardarRecetaLocal(r, previo) {
  const indice = recetas.findIndex(x => String(x.id) === String(r?.id));
  if (!esRecetaExistente(r) || !previo || String(r.id) !== String(previo.id) ||
      indice < 0 || !esRecetaExistente(recetas[indice])) {
    throw new Error('Operación bloqueada: solo se pueden modificar recetas que ya existen en el catálogo original.');
  }
  const copiaPrevia = clonarDato(previo);
  const copiaNueva = clonarDato(r);
  const aGuardar = paraAlmacen(copiaNueva);
  const fecha = new Date().toISOString();
  const metaBase = { key: 'base:' + r.id, id: r.id, baseHash: await huellaCatalogoSesion(String(r.id)), fecha };
  await ejecutarTransaccion(['recetas', 'meta'], 'readwrite', tx => {
    tx.objectStore('recetas').put(aGuardar);
    const metaStore = tx.objectStore('meta');
    const gm = metaStore.get(metaBase.key);
    gm.onsuccess = () => { if (!gm.result) metaStore.put(metaBase); };
  });
  const leidas = (await dbAll('recetas')).filter(x => String(x.id) === String(r.id));
  const guardada = leidas[0];
  if (!guardada || JSON.stringify(guardada) !== JSON.stringify(aGuardar)) {
    throw new Error('La comprobación posterior al guardado ha fallado. La receta en pantalla no se ha modificado; vuelve a intentarlo.');
  }
  recetas[indice] = copiaNueva;
  reconciliarMarcas(copiaPrevia, copiaNueva);
}

async function calcularSHA256(texto) {
  if (!globalThis.crypto?.subtle || !globalThis.TextEncoder) return null;
  const bytes = new TextEncoder().encode(texto);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function clonarDato(valor) {
  return JSON.parse(JSON.stringify(valor));
}
function descargarTexto(nombre, texto, tipo) {
  const blob = new Blob([texto], { type: tipo || 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement('a');
  enlace.href = url;
  enlace.download = nombre;
  document.body.append(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
async function construirCopia() {
  await cargaCatalogoCompleta;
  if (!recetas.length || !idsCatalogoBase.size) {
    throw new Error('El catálogo todavía no está disponible. Espera a que aparezcan las recetas e inténtalo de nuevo.');
  }
  // Se leen las tres tiendas antes de exportar: nunca se genera una copia parcial silenciosamente.
  const [locales, compra, metas, notasPersonales] = await Promise.all([dbAll('recetas'), dbAll('compra'), dbAll('meta'), dbAll('notasPersonales')]);
  const mapa = new Map(recetas.map(r => [String(r.id), clonarDato(r)]));
  for (const local of locales) {
    if (!local || local.id == null || !idsCatalogoBase.has(String(local.id))) continue;
    const base = mapa.get(String(local.id));
    if (!base || typeof local.titulo !== 'string') continue;
    mapa.set(String(local.id), { ...base, ...desdeAlmacen(local), id: base.id });
  }
  // Huellas de referencia del catálogo (detección de conflictos): sin ellas, al restaurar en otro dispositivo las ediciones parecerían «anteriores a la actualización 08».
  const referencias = metas.filter(m => m && typeof m.key === 'string' && m.key.startsWith('base:') && m.id != null &&
    idsCatalogoBase.has(String(m.id)) && typeof m.baseHash === 'string').map(m => ({ id: m.id, baseHash: m.baseHash, fecha: m.fecha || null }));
  // Ediciones locales de recetas que ya no están en el catálogo (p. ej. renombradas o eliminadas desde otro dispositivo): no se restauran, pero tampoco se pierden en silencio.
  const huerfanas = locales.filter(l => l && l.id != null && !idsCatalogoBase.has(String(l.id))).map(desdeAlmacen);
  const contenido = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    catalogoCount: idsCatalogoBase.size,
    recetas: [...mapa.values()],
    historial: [],   // campo conservado vacío por compatibilidad con copias y versiones anteriores
    compra,
    notasPersonales: notasPersonales.filter(n => n && n.id != null && typeof n.texto === 'string'),
    ...(referencias.length ? { referencias } : {}),
    ...(huerfanas.length ? { huerfanas } : {})
  };
  const digest = await calcularSHA256(JSON.stringify(contenido));
  const copia = digest
    ? { ...contenido, integrity: { algorithm: 'SHA-256', digest } }
    : { ...contenido, integrity: { algorithm: 'unavailable', digest: null } };
  return { copia, digest };
}
async function exportarJSON() {
  try {
    const { copia, digest } = await construirCopia();
    descargarTexto(`recueil-copia-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(copia, null, 2));
    if (!digest) alert('Copia exportada. Este navegador no permite calcular SHA-256, por lo que la copia no incluye una huella criptográfica.');
  } catch (error) {
    console.error('Recueil: no se pudo crear la copia de seguridad.', error);
    alert('No se pudo exportar la copia de seguridad completa: ' + (error?.message || error));
  }
}
async function crearRespaldoAutomatico(motivo) {
  const { copia } = await construirCopia();
  const fecha = new Date().toISOString();
  const registro = { key: fecha, fecha, motivo, recetas: copia.recetas.length, texto: JSON.stringify(copia) };
  await ejecutarTransaccion(['respaldos'], 'readwrite', tx => {
    const st = tx.objectStore('respaldos');
    st.put(registro);
    const todos = st.getAllKeys();
    todos.onsuccess = () => {
      const claves = (todos.result || []).map(String).sort().reverse();
      claves.slice(3).forEach(k => st.delete(k));   // se conservan los 3 respaldos más recientes
    };
  });
  const guardados = await dbAll('respaldos');
  if (!guardados.some(x => x.key === fecha && x.texto === registro.texto)) {
    throw new Error('No se pudo verificar el respaldo automático previo.');
  }
  return registro;
}

$('#archivo-importar').onchange=importarJSON;

/* ---------- Tema ---------- */
const textoTema = () => (document.documentElement.dataset.tema === 'oscuro' ? 'Oscuro' : 'Claro');
function alternarTema() {
  const t = document.documentElement.dataset.tema === 'oscuro' ? 'claro' : 'oscuro';
  document.documentElement.dataset.tema = t; guardar('tema', t);
}

/* ---------- Navegación principal: título «Recueil» y barra inferior ---------- */
// Vuelve a la portada de tarjetas: cierra la ficha si estuviera abierta y limpia búsqueda y filtros.
function irAlInicio() {
  if (!$('#detalle').hidden) cerrarRutaReceta();
  selVol.clear(); selCat.clear(); selEtq.clear(); nivel = 'volumenes';
  $('#buscar').value = ''; busqueda = '';
  refrescar();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('#marca').onclick = irAlInicio;
$('#tab-recetas').onclick = irAlInicio;
$('#tab-compra').onclick = () => mostrarCompra();
$('#tab-ajustes').onclick = () => abrirAjustes();

// Contador de la pestaña «Compra»: ingredientes pendientes de comprar. Se refresca tras cualquier escritura en la lista.
var temporizadorBadge = 0;
async function actualizarBadgeCompra() {
  try {
    const n = (await dbAll('compra')).filter(x => !x.comprado).length, b = $('#compra-badge');
    b.hidden = n === 0; b.textContent = n > 99 ? '99+' : String(n);
    $('#tab-compra').setAttribute('aria-label', n ? 'Compra, ' + n + ' pendientes' : 'Compra');
  } catch (_) {}
}
function programarBadgeCompra() { clearTimeout(temporizadorBadge); temporizadorBadge = setTimeout(actualizarBadgeCompra, 120); }

// Sustituye los manejadores inline de imágenes; listener delegado compatible con CSP más estricta.
document.addEventListener('error', ev => {
  const img = ev.target;
  if (!(img instanceof HTMLImageElement)) return;
  // Cadena de respaldo (miniatura → WebP → original): cada fallo prueba la siguiente fuente.
  const siguientes = (img.dataset.fallback || '').split('|').filter(Boolean);
  if (siguientes.length) {
    img.dataset.fallback = siguientes.slice(1).join('|');
    img.src = siguientes[0];
    return;
  }
  if (img.dataset.ph) { const plantilla = document.createElement('template'); plantilla.innerHTML = img.dataset.ph; img.replaceWith(plantilla.content.cloneNode(true)); }
  else img.remove();
}, true);

/* ---------- Catálogo ---------- */
function foto(r, prioritaria = false, miniatura = true) {
  const ph = `<div class="ph">${esc(r.titulo)}</div>`;
  if (!r.imagen) return ph;
  const f = fuentesFoto(r.imagen, miniatura);
  return `<img class="foto" src="${esc(f.src)}" ${f.fallback ? `data-fallback="${esc(f.fallback)}"` : ''} alt="${esc(r.titulo)}" loading="${prioritaria ? 'eager' : 'lazy'}" decoding="async" ${prioritaria ? 'fetchpriority="high"' : ''} ${r.imagenPosicion ? `style="object-position:${esc(r.imagenPosicion)}"` : ''} data-ph="${esc(ph)}">`;
}
// Imagen pequeña para listas y resultados (miniatura con respaldo a la foto completa).
const imgMiniatura = (ruta, clase = '') => { const f = fuentesFoto(ruta, true); return `<img${clase ? ` class="${clase}"` : ''} src="${esc(f.src)}"${f.fallback ? ` data-fallback="${esc(f.fallback)}"` : ''} alt="" loading="lazy" decoding="async">`; };
// Fotografías de la ficha: una sola se muestra como siempre; varias (por ejemplo, dos versiones de un plato) forman un carrusel
// deslizable con contador y puntos, en el mismo sitio de la foto principal. `leyendas` (opcional) rotula cada foto.
function galeriaHTML(r) {
  const extra = (Array.isArray(r.imagenes) ? r.imagenes : []).filter(x => typeof x === 'string' && x.trim());
  if (!extra.length || !r.imagen) {
    // Sin foto principal o sin más fotos: comportamiento de siempre (si solo hay `imagenes`, se muestran en fila).
    return marco(r, 'grande', true) + (r.imagen ? '' : extra.map(x => marco({ ...r, imagen: x }, 'grande', true)).join(''));
  }
  const fotos = [r.imagen, ...extra], leyendas = Array.isArray(r.leyendas) ? r.leyendas : [];
  const etiqueta = i => String(leyendas[i] || '').trim() || `Foto ${i + 1}`;
  return `<section class="galeria" role="region" aria-roledescription="carrusel" aria-label="Fotografías de ${esc(r.titulo)}">
    <div class="galeria-pista" tabindex="0">${fotos.map((x, i) => `<div class="galeria-slide" role="group" aria-roledescription="diapositiva" aria-label="${i + 1} de ${fotos.length}">${marco({ ...r, imagen: x }, 'grande', i === 0)}</div>`).join('')}</div>
    <span class="galeria-cont" aria-hidden="true">1 / ${fotos.length}</span>
    <button class="galeria-flecha ant" type="button" aria-label="Foto anterior" hidden>${ICO.atras}</button>
    <button class="galeria-flecha sig" type="button" aria-label="Foto siguiente">${ICO.atras}</button>
    <div class="galeria-puntos">${fotos.map((_, i) => `<button type="button" class="galeria-punto" data-i="${i}" aria-label="${esc(etiqueta(i))}"${i === 0 ? ' aria-current="true"' : ''}><span>${leyendas[i] ? esc(leyendas[i]) : ''}</span></button>`).join('')}</div>
  </section>`;
}
function iniciarGaleria(raiz) {
  const g = raiz.querySelector('.galeria'); if (!g) return;
  const pista = g.querySelector('.galeria-pista'), puntos = [...g.querySelectorAll('.galeria-punto')], cont = g.querySelector('.galeria-cont');
  const ant = g.querySelector('.ant'), sig = g.querySelector('.sig'), total = puntos.length;
  const reducido = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const indice = () => Math.max(0, Math.min(total - 1, Math.round(pista.scrollLeft / (pista.clientWidth || 1))));
  const ir = i => pista.scrollTo({ left: i * pista.clientWidth, behavior: reducido ? 'auto' : 'smooth' });
  let pendiente = false;
  const actualizar = () => {
    pendiente = false;
    const i = indice();
    puntos.forEach((p, k) => k === i ? p.setAttribute('aria-current', 'true') : p.removeAttribute('aria-current'));
    cont.textContent = `${i + 1} / ${total}`; ant.hidden = i === 0; sig.hidden = i === total - 1;
  };
  pista.addEventListener('scroll', () => { if (!pendiente) { pendiente = true; requestAnimationFrame(actualizar); } }, { passive: true });
  puntos.forEach(p => { p.onclick = () => ir(Number(p.dataset.i)); });
  ant.onclick = () => ir(indice() - 1); sig.onclick = () => ir(indice() + 1);
}
const marco = (r, extra = '', prioritaria = false) => `<div class="marco ${extra}"><div class="in">${foto(r, prioritaria, extra !== 'grande')}</div></div>`;
function filtradas() {
  // La búsqueda mira solo el título: sin distinguir mayúsculas ni acentos, y cada palabra escrita debe ser el comienzo
  // de alguna palabra del título («cevi» y «Ceviche» encuentran «Ceviche de lubina»; «croquetas» encuentra «Croqueta»).
  const palabras = norm(busqueda.trim()).split(/\s+/).filter(Boolean);
  const variantes = p => p.length > 3 && p.endsWith('s') ? [p, p.slice(0, -1)] : [p];
  const coincide = r => {
    const titulo = norm(r.titulo).split(/[^a-z0-9ñ]+/).filter(Boolean);
    return palabras.every(p => variantes(p).some(v => titulo.some(w => w.startsWith(v))));
  };
  return recetas.filter(r =>
    (!selVol.size || selVol.has(String(r.volumen))) &&
    (!selCat.size || selCat.has(r.categoria)) &&
    [...selEtq].every(t => (r.etiquetas || []).includes(t)) &&
    (!palabras.length || coincide(r)));
}
// Sin búsqueda se conserva el orden del catálogo por volumen/categoría/título.
// Con búsqueda, primero el título exacto, luego los que empiezan por lo escrito y después el resto.
function ordenadas(l) {
  const q = norm(busqueda.trim());
  const palabras = q.split(/\s+/).filter(Boolean);
  const rangoTitulo = r => {
    if (!q) return 0;
    const titulo = norm(r.titulo || '');
    if (titulo === q) return 0;
    if (titulo.startsWith(q)) return 1;
    if (titulo.includes(q) || palabras.every(p => titulo.includes(p))) return 2;
    return 3;
  };
  return [...l].sort((a, b) => rangoTitulo(a) - rangoTitulo(b) ||
    es(a.volumen, b.volumen) || es(a.categoria, b.categoria) || es(a.titulo, b.titulo));
}
const esVolumenRestaurantes = r => /^0(?:0)?(?:\.|$)/.test(String(r.volumen ?? ''));
const tarjeta = r => {
  const restaurante = esVolumenRestaurantes(r);
  return `<a class="tarjeta" href="#${esc(r.id)}">${marco(r)}<div class="tc-texto">${selloFicha(r) || '<span class="sello sello-vacio" aria-hidden="true">&nbsp;</span>'}<h2>${esc(r.titulo)}</h2>${!restaurante && r.tipo ? `<p class="meta">${esc(r.tipo)}</p>` : ''}</div></a>`;
};
const fila = r => {
  const restaurante = esVolumenRestaurantes(r);
  const sub = [r.categoria, r.tipo, ...(r.etiquetas || []).map(cap)].filter(Boolean).join(' / ');
  return `<a class="fila" href="#${esc(r.id)}"><span class="thumb">${r.imagen ? imgMiniatura(r.imagen) : ''}</span>
    <span class="txt">${restaurante
      ? `<span class="l1">${esc(r.categoria || '')}</span><span class="l2"><b>${esc(r.titulo)}</b></span>`
      : `<span class="l1"><b>${esc(r.titulo)}</b></span><span class="l2">${esc(sub)}</span>`}</span></a>`;
};
/* ---------- Tarjetas de filtros: volúmenes → categorías → recetas ---------- */
const sinNumero = s => String(s ?? '').replace(/^\d+\.\s*/, '').trim();
const nRecetas = n => `${n} ${n === 1 ? 'receta' : 'recetas'}`;
// Nivel que se muestra: una búsqueda siempre enseña recetas; si el volumen elegido ya no existe se vuelve al inicio.
function nivelVisible() {
  if (nivel === 'categorias' && selVol.size !== 1) nivel = 'volumenes';
  // Sin ningún filtro ni búsqueda no se enseña la lista completa: se vuelve a las tarjetas.
  if (nivel === 'recetas' && !selVol.size && !selCat.size && !selEtq.size && !busqueda.trim()) nivel = 'volumenes';
  return busqueda.trim() ? 'recetas' : nivel;
}
const portadasDe = lista => [...new Set([...lista].sort((a, b) => es(a.titulo, b.titulo)).map(r => r.imagen).filter(Boolean))].slice(0, 8);
// El título va sobre la foto, así que todas las tarjetas miden lo mismo aunque un título sea más largo que otro.
const tarjetaFiltro = (nav, valor, titulo, meta, lista) =>
  `<button type="button" class="tarjeta tarjeta-filtro" data-nav="${nav}" data-v="${esc(valor)}" data-portadas="${esc(JSON.stringify(portadasDe(lista)))}" aria-label="${esc(titulo + ', ' + meta)}">` +
  `<div class="marco"><div class="in"><div class="ph"></div></div></div><span class="tf-texto"><span class="tf-titulo">${esc(titulo)}</span><span class="tf-meta">${esc(meta)}</span></span></button>`;
// La portada de cada tarjeta es la primera fotografía que cargue de las recetas del grupo (si ninguna carga, se queda el marcador con el nombre).
function cargarPortadas() {
  document.querySelectorAll('#rejilla .tarjeta-filtro').forEach(el => {
    let cand = [];
    try { cand = JSON.parse(el.dataset.portadas || '[]'); } catch (_) {}
    const hueco = el.querySelector('.in');
    const probar = (i, paso = 0) => {
      if (i >= cand.length || !el.isConnected) return;
      const cadena = fuentesFoto(cand[i], true).cadena;   // miniatura → WebP → original
      const sonda = new Image();
      sonda.decoding = 'async';
      sonda.onload = () => {
        if (!el.isConnected) return;
        const img = document.createElement('img');
        img.className = 'foto'; img.alt = ''; img.decoding = 'async'; img.src = sonda.src;
        hueco.replaceChildren(img);
      };
      sonda.onerror = () => { paso + 1 < cadena.length ? probar(i, paso + 1) : probar(i + 1); };
      sonda.src = cadena[paso];
    };
    probar(0);
  });
}
function pintarNav(nv) {
  const nav = $('#nav'), q = busqueda.trim();
  let titulo = '', sub = '', atras = '';
  if (nv === 'categorias') {
    const v = [...selVol][0], lista = recetas.filter(r => String(r.volumen) === v);
    const n = new Set(lista.map(r => r.categoria).filter(Boolean)).size;
    titulo = sinNumero(v); atras = 'Volúmenes';
    const nombre = lista.some(esVolumenRestaurantes) ? (n === 1 ? 'restaurante' : 'restaurantes') : (n === 1 ? 'categoría' : 'categorías');
    sub = `${n} ${nombre} · ${nRecetas(lista.length)}`;
  } else if (nv === 'recetas') {
    if (q) titulo = 'Resultados';
    else {
      titulo = selCat.size === 1 ? [...selCat][0] : selVol.size === 1 ? sinNumero([...selVol][0]) : 'Recetas';
      atras = selVol.size === 1 ? (selCat.size === 1 ? sinNumero([...selVol][0]) : 'Categorías') : 'Volúmenes';
    }
  }
  nav.hidden = !titulo;
  nav.innerHTML = titulo
    ? `<div class="nav-fila">${atras ? `<button type="button" class="btn-circ atras" data-nav="atras" aria-label="Volver a ${esc(atras)}" title="Volver a ${esc(atras)}">${ICO.atras}</button>` : '<span class="nav-hueco"></span>'}<h2 class="titulo-nivel" tabindex="-1">${esc(titulo)}</h2><span class="nav-hueco"></span></div>${sub ? `<p class="sub-nivel">${esc(sub)}</p>` : ''}`
    : '';
}
function pintarRejilla() {
  const nv = nivelVisible();
  pintarNav(nv);
  const herramientas = document.querySelector('.herramientas');
  if (nv !== 'recetas') {
    herramientas.hidden = true; $('#vacio').hidden = true;
    const g = $('#rejilla'); g.className = 'rejilla';
    const agrupar = (lista, clave) => { const m = new Map(); lista.forEach(r => { const k = clave(r); if (k) (m.get(k) || m.set(k, []).get(k)).push(r); }); return m; };
    if (nv === 'volumenes') {
      const grupos = agrupar(recetas, r => String(r.volumen));
      g.innerHTML = [...grupos.keys()].sort(es).map(v => tarjetaFiltro('vol', v, sinNumero(v), nRecetas(grupos.get(v).length), grupos.get(v))).join('');
    } else {
      const v = [...selVol][0], lista = recetas.filter(r => String(r.volumen) === v), grupos = agrupar(lista, r => r.categoria);
      // Botón bajo y alargado para ver todas las recetas del volumen; debajo, las tarjetas de categorías.
      g.innerHTML = `<button type="button" class="todas-barra" data-nav="vol-todas" aria-label="Todas las recetas, ${esc(nRecetas(lista.length))}"><span>Todas las recetas</span><span class="n">${lista.length}</span></button>` +
        [...grupos.keys()].sort(es).map(c => tarjetaFiltro('cat', c, c, nRecetas(grupos.get(c).length), grupos.get(c))).join('');
    }
    cargarPortadas();
    return;
  }
  herramientas.hidden = false;
  const lista = ordenadas(filtradas());
  $('#vacio').hidden = lista.length > 0;
  $('#cuenta').textContent = `${lista.length} ${lista.length === 1 ? 'receta' : 'recetas'}`;
  const g = $('#rejilla'); g.className = vista === 'lista' ? 'lista' : 'rejilla';
  g.innerHTML = lista.map(vista === 'lista' ? fila : tarjeta).join('');
  // Prioriza solo las primeras imágenes visibles; el resto conserva la carga diferida.
  g.querySelectorAll('img').forEach((img, i) => {
    img.decoding = 'async';
    if (i < 4) {
      img.loading = 'eager';
      img.fetchPriority = 'high';
    }
  });
}
const chip = (k, v) => `<button data-k="${k}" data-v="${esc(v)}" aria-label="Quitar filtro ${esc(v)}">${esc(k === 'v' ? v.replace(/^\d+\.\s*/, '') : cap(v))}</button>`;
function pintarFiltros() {
  const nv = nivelVisible();
  // El botón queda solo para las etiquetas (si alguna receta las tiene); volumen y categoría se eligen con las tarjetas.
  const verBoton = nv === 'recetas' && recetas.some(r => (r.etiquetas || []).length);
  const verChips = nv === 'recetas' && (selEtq.size > 0 || selVol.size > 1 || selCat.size > 1);
  const boton = $('#abrir-filtros');
  boton.hidden = !verBoton;
  boton.textContent = 'Etiquetas' + (selEtq.size ? ` (${selEtq.size})` : '');
  $('#chips').innerHTML = verChips ? [...[...selVol].map(v => chip('v', v)), ...[...selCat].map(c => chip('c', c)), ...[...selEtq].map(t => chip('e', t))].join('') : '';
  document.querySelector('.filtros').hidden = !(verBoton || verChips);
}
$('#buscar').oninput = e => { busqueda = e.target.value; pintarFiltros(); pintarRejilla(); };

// Buscador culinario local: escribes lo que tienes, eliges las variantes del catálogo (pollo → pechuga de pollo, caldo de pollo…)
// y se comparan con los ingredientes estructurados de las recetas, sin enviar datos fuera del dispositivo.
let despensa = new Map();   // ingredientes elegidos (clave → etiqueta); se conservan mientras la aplicación esté abierta
function abrirBuscadorIngredientes() {
  const catalogo = catalogoIngredientes(recetas), indice = construirIndiceEnlaces(recetas);
  const frecuentes = [...catalogo].sort((a, b) => b.n - a.n || a.etiqueta.localeCompare(b.etiqueta, 'es')).slice(0, 14);
  const MAX_SUG = 20, PASO = 12;
  let mostrar = PASO;
  const overlay = document.createElement('div'); overlay.className = 'panel cocinar-overlay'; overlay.style.zIndex = '60';
  overlay.innerHTML = `<div class="velo"></div><section class="hoja-filtros hoja-cocinar" role="dialog" aria-modal="true" aria-label="¿Qué puedo cocinar?">
    <div class="cuerpo-filtros">
      <div class="sec"><i></i><h3>¿Qué puedo cocinar?</h3><i></i></div>
      <p class="cocinar-ayuda">Escribe un ingrediente y elige las opciones que tengas. Se dan por hechos sal, pimienta y agua.</p>
      <input id="disp-input" class="cocinar-input" type="search" enterkeyhint="done" placeholder="Ej. pollo, tomate, arroz…" autocomplete="off" autocapitalize="none" spellcheck="false" aria-label="Ingrediente que tienes">
      <div id="disp-sug" class="cocinar-bloque" aria-live="polite"></div>
      <div id="disp-sel" class="cocinar-bloque cocinar-sel"></div>
      <div id="disp-results" aria-live="polite"></div>
    </div>
    <div class="pie-filtros"><button id="disp-close" class="boton solido" type="button">Cerrar</button></div>
  </section>`;
  document.body.append(overlay); document.body.classList.add('bloqueado');
  const input = overlay.querySelector('#disp-input'), sug = overlay.querySelector('#disp-sug'), sel = overlay.querySelector('#disp-sel'), results = overlay.querySelector('#disp-results');
  let sugeridos = [];
  const chipSug = e => `<button type="button" class="chip-sug" data-clave="${esc(e.clave)}" title="${esc(e.nombre)} · ${e.n} ${e.n === 1 ? 'receta' : 'recetas'}">${esc(e.etiqueta)}<small>${e.n}</small></button>`;
  const renderSug = () => {
    const q = input.value.trim(), ya = new Set(despensa.keys());
    if (!q) {
      sugeridos = frecuentes.filter(e => !ya.has(e.clave));
      sug.innerHTML = sugeridos.length ? `<p class="cocinar-etq">Más usados</p><div class="cocinar-chips">${sugeridos.map(chipSug).join('')}</div>` : '';
      return;
    }
    const todos = buscarIngredientes(catalogo, q, { excluir: ya });
    sugeridos = todos.slice(0, MAX_SUG);
    if (!todos.length) { sug.innerHTML = `<p class="cocinar-etq">No hay ingredientes con «${esc(q)}». Prueba con otra palabra.</p>`; return; }
    const masBoton = todos.length > 1 && todos.length <= 30 ? `<button type="button" class="texto" data-todas>Añadir las ${todos.length}</button>` : '';
    sug.innerHTML = `<div class="cocinar-cabecera"><p class="cocinar-etq">${todos.length} ${todos.length === 1 ? 'opción' : 'opciones'} con «${esc(q)}»</p>${masBoton}</div>` +
      `<div class="cocinar-chips">${sugeridos.map(chipSug).join('')}</div>` +
      (todos.length > MAX_SUG ? `<p class="cocinar-nota">Hay ${todos.length - MAX_SUG} más: sigue escribiendo para afinar.</p>` : '');
  };
  const renderSel = () => {
    sel.innerHTML = despensa.size
      ? `<div class="cocinar-cabecera"><p class="cocinar-etq">Tus ingredientes · ${despensa.size}</p><button type="button" class="texto" data-limpiar>Limpiar</button></div>` +
        `<div class="cocinar-chips">${[...despensa].map(([k, v]) => `<button type="button" class="chip-sel" data-quitar="${esc(k)}" aria-label="Quitar ${esc(v)}">${esc(v)}<span aria-hidden="true">×</span></button>`).join('')}</div>`
      : '';
  };
  const renderResultados = () => {
    if (!despensa.size) { results.innerHTML = ''; return; }
    const set = new Set(despensa.keys());
    const listo = x => x.evaluables > 0 && x.pendientes === 0;
    const ranked = recetas.map(r => ({ r, ...compararDisponibilidad(r, set, { indice }) })).filter(x => x.estan.length > 0)
      .sort((a, b) => Number(!listo(a)) - Number(!listo(b)) || b.porcentaje - a.porcentaje || a.pendientes - b.pendientes || es(a.r.titulo, b.r.titulo));
    if (!ranked.length) { results.innerHTML = '<p class="vacio">Ninguna receta usa esos ingredientes todavía.</p>'; return; }
    const ya = ranked.filter(listo).length;
    const fila = x => {
      const faltan = x.faltan.slice(0, 4).map(n => esc(n.length > 42 ? n.slice(0, 41) + '…' : n)).join(', ') + (x.faltan.length > 4 ? ` y ${x.faltan.length - 4} más` : '');
      return `<article class="resultado-ingredientes"><button type="button" data-open="${esc(x.r.id)}">${x.r.imagen ? imgMiniatura(x.r.imagen, 'thumb') : '<span class="thumb"></span>'}` +
        `<span class="res-txt"><b>${esc(x.r.titulo)}</b><span class="res-estado ${listo(x) ? 'ok' : ''}">${listo(x) ? 'Puedes cocinarla ya' : `Tienes ${x.estan.length} · te faltan ${x.pendientes}`}</span></span><span class="res-pct">${x.porcentaje}%</span></button>` +
        (listo(x) ? '' : `<p class="res-faltan">Faltan: ${faltan}</p>`) + '</article>';
    };
    results.innerHTML = `<div class="cocinar-cabecera"><p class="cocinar-etq">${ranked.length} ${ranked.length === 1 ? 'receta' : 'recetas'}${ya ? ` · ${ya} ${ya === 1 ? 'lista' : 'listas'} para cocinar` : ''}</p></div>` +
      ranked.slice(0, mostrar).map(fila).join('') +
      (ranked.length > mostrar ? `<div class="cocinar-mas"><button type="button" class="boton" data-mas>Mostrar más (${ranked.length - mostrar})</button></div>` : '');
  };
  const renderTodo = () => { renderSug(); renderSel(); renderResultados(); };
  const anadir = e => { despensa.set(e.clave, e.etiqueta); mostrar = PASO; };
  const porClave = k => catalogo.find(e => e.clave === k);

  input.addEventListener('input', renderSug);
  input.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (sugeridos[0] && input.value.trim()) { anadir(sugeridos[0]); input.value = ''; renderTodo(); }
  });
  // Pulsar una opción no debe quitar el foco del campo: así se pueden marcar varias seguidas con el teclado abierto.
  sug.addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
  sug.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.todas !== undefined) {
      buscarIngredientes(catalogo, input.value, { excluir: new Set(despensa.keys()) }).forEach(anadir);
      input.value = ''; renderTodo(); return;
    }
    const item = porClave(b.dataset.clave); if (!item) return;
    anadir(item);
    // Si ya no quedan opciones con lo escrito, se vacía el campo y vuelven a verse los ingredientes más usados.
    if (input.value.trim() && !buscarIngredientes(catalogo, input.value, { excluir: new Set(despensa.keys()) }).length) input.value = '';
    renderTodo();
  });
  sel.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.limpiar !== undefined) despensa.clear(); else if (b.dataset.quitar) despensa.delete(b.dataset.quitar); else return;
    mostrar = PASO; renderTodo();
  });
  results.addEventListener('click', e => {
    if (e.target.closest('[data-mas]')) { mostrar += PASO; renderResultados(); return; }
    const b = e.target.closest('[data-open]');
    if (b) { const id = b.dataset.open; close(); navegarAReceta(id); }
  });
  // En el móvil el teclado tapa la parte baja: la hoja se ajusta a la zona visible para que el campo y las opciones queden a la vista.
  const vv = window.visualViewport;
  const ajustar = () => { if (!vv) return; overlay.style.setProperty('--alto', vv.height + 'px'); overlay.style.setProperty('--arriba', vv.offsetTop + 'px'); };
  if (vv) { vv.addEventListener('resize', ajustar); vv.addEventListener('scroll', ajustar); ajustar(); }
  let restaurar = () => {};
  const foco = document.activeElement;
  function close() {
    restaurar();
    if (vv) { vv.removeEventListener('resize', ajustar); vv.removeEventListener('scroll', ajustar); }
    overlay.remove(); document.body.classList.remove('bloqueado');
    if (foco && typeof foco.focus === 'function' && document.contains(foco)) foco.focus({ preventScroll: true });
  }
  overlay.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
  overlay.querySelector('.velo').onclick = close; overlay.querySelector('#disp-close').onclick = close;
  restaurar = activarDialogoAccesible(overlay, close);
  renderTodo(); input.focus({ preventScroll: true });
}
$('#abrir-ingredientes').onclick = abrirBuscadorIngredientes;

$('#chips').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  (b.dataset.k === 'v' ? selVol : b.dataset.k === 'c' ? selCat : selEtq).delete(b.dataset.v);
  if (!selVol.size && !selCat.size && !selEtq.size) nivel = 'volumenes';
  pintarFiltros(); pintarRejilla();
};
// Navegación con las tarjetas de filtros y el botón «atrás».
function irArriba() {
  window.scrollTo(0, 0);
  const t = $('#nav .titulo-nivel');
  if (t) t.focus({ preventScroll: true });
}
function atras() {
  if (nivel === 'recetas' && selVol.size === 1) { selCat.clear(); selEtq.clear(); nivel = 'categorias'; }
  else { selVol.clear(); selCat.clear(); selEtq.clear(); nivel = 'volumenes'; }
}
$('#rejilla').addEventListener('click', e => {
  const b = e.target.closest('button[data-nav]'); if (!b) return;
  const k = b.dataset.nav, v = b.dataset.v;
  if (k === 'vol') { selVol.clear(); selVol.add(v); selCat.clear(); selEtq.clear(); nivel = 'categorias'; }
  else if (k === 'vol-todas') { selCat.clear(); nivel = 'recetas'; }
  else if (k === 'cat') { selCat.clear(); selCat.add(v); nivel = 'recetas'; }
  else return;
  refrescar(); irArriba();
});
$('#nav').addEventListener('click', e => {
  if (!e.target.closest('[data-nav="atras"]')) return;
  atras(); refrescar(); irArriba();
});
function pintarVista() {
  $('#v-rejilla').setAttribute('aria-pressed', vista === 'rejilla');
  $('#v-lista').setAttribute('aria-pressed', vista === 'lista');
}
[['#v-rejilla', 'rejilla'], ['#v-lista', 'lista']].forEach(([s, v]) => $(s).onclick = () => { vista = v; guardar('vista', v); pintarVista(); pintarRejilla(); });
pintarVista();

/* ---------- Panel de filtros ---------- */
function pintarPanel() {
  const etqs = [...new Set(recetas.flatMap(r => r.etiquetas || []))].sort(es);
  const vols = [...new Set(recetas.map(r => String(r.volumen)))].sort(es);
  $('#lista-vol').innerHTML = vols.map(v => {
    const sel = selVol.has(v);
    const cats = sel ? [...new Set(recetas.filter(r => String(r.volumen) === v).map(r => r.categoria))].sort(es) : [];
    const sub = sel ? `<ul class="subcats">${cats.map(c => `<li><button class="sub" aria-pressed="${selCat.has(c)}" data-c="${esc(c)}"><span class="p"></span><span>${esc(c)}</span><i></i><span class="c">${recetas.filter(r => r.categoria === c && String(r.volumen) === v).length}</span></button></li>`).join('')}</ul>` : '';
    return `<li><button aria-pressed="${sel}" data-v="${esc(v)}"><span class="p"></span><span>${esc(v)}</span><i></i><span class="c">${recetas.filter(r => String(r.volumen) === v).length}</span></button>${sub}</li>`;
  }).join('');
  $('#bloque-etq').hidden = !etqs.length;
  $('#lista-etq').innerHTML = etqs.map(t => `<button aria-pressed="${selEtq.has(t)}" data-v="${esc(t)}">${esc(cap(t))}</button>`).join('');
  const n = filtradas().length;
  $('#aplicar').textContent = `Ver ${n} ${n === 1 ? 'receta' : 'recetas'}`;
}
const refrescar = () => { pintarPanel(); pintarFiltros(); pintarRejilla(); };
function abrirPanel() { pintarPanel(); $('#panel').hidden = false; document.body.classList.add('bloqueado'); }
function cerrarPanel() { $('#panel').hidden = true; document.body.classList.remove('bloqueado'); }
$('#abrir-filtros').onclick = abrirPanel;
$('#velo').onclick = $('#aplicar').onclick = cerrarPanel;
$('#borrar').onclick = () => { selVol.clear(); selCat.clear(); selEtq.clear(); refrescar(); };
const alternar = (set, e) => { const b = e.target.closest('button'); if (!b) return; const v = b.dataset.v; set.has(v) ? set.delete(v) : set.add(v); refrescar(); };
$('#lista-vol').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.c) { const c = b.dataset.c; selCat.has(c) ? selCat.delete(c) : selCat.add(c); }
  else {
    const v = b.dataset.v; selVol.has(v) ? selVol.delete(v) : selVol.add(v);
    [...selCat].forEach(c => { if (!recetas.some(r => r.categoria === c && selVol.has(String(r.volumen)))) selCat.delete(c); });
  }
  refrescar();
};
$('#lista-etq').onclick = e => alternar(selEtq, e);

/* ---------- Cantidades ---------- */
const UNI = { bote: 'botes', bola: 'bolas', vaina: 'vainas', tira: 'tiras', rodaja: 'rodajas', hebra: 'hebras', diente: 'dientes', hoja: 'hojas', rama: 'ramas', loncha: 'lonchas', rebanada: 'rebanadas', vaso: 'vasos', lata: 'latas', sobre: 'sobres', taza: 'tazas', puñado: 'puñados', pizca: 'pizcas', chorro: 'chorros', manojo: 'manojos', ramillete: 'ramilletes', cabeza: 'cabezas', trozo: 'trozos', barra: 'barras' };
const PLU = Object.fromEntries(Object.entries(UNI).map(([s, p]) => [p, s]));
const unidad = (u, c) => { if (!u) return ''; const s = PLU[u] || u; return UNI[s] ? (c <= 1 ? s : UNI[s]) : u; };
function secciones(ings) {
  const out = []; let cur = { titulo: 'Ingredientes', items: [] };
  for (const i of ings) {
    const esMarcadorGrupo = i && typeof i === 'object' && i.grupo &&
      !i.nombre && !i.texto && i.cantidad == null && !i.unidad;
    if (esMarcadorGrupo) {
      if (cur.items.length) out.push(cur);
      cur = { titulo: i.grupo, items: [] };
      continue;
    }
    if (i && typeof i === 'object' && i.grupo && cur.titulo !== i.grupo) {
      if (cur.items.length) out.push(cur);
      cur = { titulo: i.grupo, items: [] };
    }
    cur.items.push(i);
  }
  if (cur.items.length) out.push(cur);
  return out;
}
// Texto de una cantidad ya escalada: «130 g», «1 kg», «2½ cdas», o el texto libre del ingrediente («al gusto», «por confirmar»).
function textoCantidad(i, c) {
  if (c == null) return i.texto || (i.pendiente ? 'por confirmar' : 'al gusto');
  const f = formatearCantidad(c, i.unidad);
  return f + (i.unidad && !/(?: kg| l)$/.test(f) ? ' ' + unidad(i.unidad, c) : '');
}
const ICO_ENLACE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
let indiceEnlaces = null;   // índice de recetas enlazables (se reconstruye al abrir cada ficha)
// Si el ingrediente es otra receta de la colección: enlace a ella y, cuando se puede calcular, las cantidades para obtener justo lo que pide esta receta.
function bloqueSubreceta(i, c, receta) {
  const sub = recetaEnlazada(i, receta, indiceEnlaces);
  if (!sub) return { enlace: null, desglose: '' };
  const enlace = `<a class="enlace-receta" href="#${esc(sub.id)}" data-enlace="${esc(sub.id)}" aria-label="${esc(cap(i.nombre || sub.titulo) + ': abrir la receta')}">${esc(cap(i.nombre || sub.titulo))}${ICO_ENLACE}</a>`;
  const gramos = c == null ? null : gramosIngrediente({ ...i, cantidad: c });
  const d = gramos ? desgloseSubreceta(sub, gramos) : null;
  if (!d) return { enlace, desglose: '' };
  const lineas = d.lineas.map(l => `<li><span>${esc(cap(l.nombre))}</span><b>${esc(textoCantidad({ unidad: l.unidad }, l.cantidad))}</b></li>`).join('');
  return { enlace, desglose: `<div class="desglose"><p>Para obtener ${esc(textoCantidad(i, c))} (aprox.) de ${esc(sub.titulo)}:</p><ul>${lineas}</ul></div>` };
}
function pintarIngredientes() {
  const k = actual.raciones ? raciones / actual.raciones : 1;
  $('#ings').innerHTML = secciones(actual.ingredientes).map((s, n) => (n ? sec(s.titulo) : '') + '<ul class="ingredientes">' + s.items.map(i => {
    const c = i.cantidad == null || i.gusto || typeof i.cantidad !== 'number' || !Number.isFinite(i.cantidad) ? null : escalarCantidad(i.cantidad, k, i.unidad);
    const { enlace, desglose } = bloqueSubreceta(i, c, actual);
    return `<li><label><span class="n">${enlace || esc(cap(i.nombre || i.texto || 'Ingrediente'))}</span><i class="l"></i><b>${esc(textoCantidad(i, c))}</b></label>${desglose}</li>`;
  }).join('') + '</ul>').join('');
  const n = $('#n'); if (n) n.textContent = raciones;
  const orig = $('#raciones-originales'); if (orig) orig.disabled = raciones === Number(actual.raciones);
}
function pasosHTML(pasos) {
  const secs = []; let cur = { titulo: null, items: [] };
  for (const p of pasos || []) {
    if (p && typeof p === 'object') { if (cur.items.length) secs.push(cur); cur = { titulo: p.grupo || '', items: [] }; }
    else cur.items.push(p);
  }
  secs.push(cur);
  return secs.filter(s => s.items.length).map(s =>
    (s.titulo ? sec(s.titulo) : '') + `<ol class="pasos">${s.items.map(p => `<li><span class="paso-text">${esc(p)}</span></li>`).join('')}</ol>`
  ).join('');
}
const sec = t => `<div class="sec"><i></i><h3>${esc(t)}</h3><i></i></div>`;

/* ---------- Detalle ---------- */
// Cabecera de la ficha sin repeticiones: solo se muestra lo que aporta algo distinto del título y la categoría.
function tipoUtil(r) {
  // Camposanto: el «tipo» solo era la sección de su carta (Burritos, Nachos…) y no aporta nada.
  if (norm(r.categoria).startsWith('camposanto')) return '';
  const nombreVol = String(r.volumen ?? '').replace(/^\d+\.\s*/, '');
  const vistos = new Set([norm(r.categoria), norm(nombreVol), norm(r.titulo)]);
  return String(r.tipo ?? '').split(' / ').map(x => x.trim()).filter(x => x && !vistos.has(norm(x))).join(' / ');
}
const selloFicha = r => (!r.categoria || norm(r.categoria) === norm(r.titulo)) ? '' : `<span class="sello">${esc(r.categoria)}</span>`;
const ICO = {
  atras: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
  mas: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>',
  lapiz: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19.5 8.5a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14.5 7.5l3 3"/></svg>',
  imprimir: '<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 9V4h10v5"/><rect x="4" y="9" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/></svg>',
  mas1: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  carrito: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><use href="#i-compra"/></svg>',
  compartir: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7a1 1 0 0 0-1-1h-1"/></svg>'
};
function abrir(r) {
  actual = r; raciones = r.raciones || 0;
  indiceEnlaces = construirIndiceEnlaces(recetas);
  const d = $('#detalle');
  d.innerHTML = `
    <div class="barra barra-ficha">
      <button id="cerrar" class="btn-circ" type="button" aria-label="Volver" title="Volver">${ICO.atras}</button>
      <span class="barra-titulo" aria-hidden="true">${esc(r.titulo)}</span>
      <div class="barra-der">
        <button id="editar" class="pildora-editar" type="button">${ICO.lapiz}<span>Editar</span></button>
        <div class="menu-ficha">
          <button id="menu-receta-btn" class="btn-circ" type="button" aria-label="Más opciones" title="Más opciones" aria-haspopup="menu" aria-expanded="false">${ICO.mas}</button>
          <div id="menu-receta" class="menu-ficha-lista" role="menu" hidden>
            <button id="ver-compra-receta" type="button" role="menuitem">${ICO.carrito}<span>Ver lista de la compra</span></button>
            <button id="imprimir-receta" type="button" role="menuitem">${ICO.imprimir}<span>Imprimir receta</span></button>
          </div>
        </div>
      </div>
    </div>
    <div class="ficha">
      ${selloFicha(r)}
      <h2>${esc(r.titulo)}</h2>
      ${r.alergenos && r.alergenos.length ? `<p class="datos">Alérgenos: <b>${esc(r.alergenos.join(', '))}</b></p>` : ''}
      ${tipoUtil(r) ? `<p class="datos">${esc(tipoUtil(r))}</p>` : ''}
      ${r.etiquetas && r.etiquetas.length ? `<p class="datos">${esc(r.etiquetas.map(cap).join(' / '))}</p>` : ''}
      ${galeriaHTML(r)}
      <div class="acciones-receta">
        <button id="anadir-compra" class="accion primaria" type="button">${ICO.mas1}<span>Añadir a la compra</span></button>
        <button id="compartir-receta" class="accion" type="button">${ICO.compartir}<span>Compartir</span></button>
      </div>
      ${r.descripcion ? `<p class="descripcion">${esc(r.descripcion)}</p>` : ''}
      ${secciones(r.ingredientes).length ? sec(secciones(r.ingredientes)[0].titulo) : ''}
      ${r.raciones ? `<div class="escalador" role="group" aria-label="Raciones"><span class="esc-etq">Raciones</span><div class="esc-ctrl"><button id="menos" type="button" aria-label="Menos raciones">−</button><b id="n" aria-live="polite"></b><button id="mas" type="button" aria-label="Más raciones">+</button></div><button id="raciones-originales" class="esc-orig" type="button" aria-label="Volver a las ${esc(r.raciones)} raciones originales">Originales · ${esc(r.raciones)}</button></div>` : ''}
      <div id="ings"></div>
      ${sec('Elaboración')}
      ${pasosHTML(r.pasos)}
      ${r.notas ? sec('Consejos') + `<div class="notas"><p>${esc(Array.isArray(r.notas)?r.notas.join('\n'):r.notas)}</p></div>` : ''}
      <section class="notas-personales" aria-label="Notas personales">${sec('Mis notas')}<textarea id="nota-personal" rows="4" maxlength="10000" placeholder="Tus observaciones privadas sobre esta receta…"></textarea><div class="nota-acciones"><button id="nota-guardar" class="boton solido" type="button">Guardar nota</button><button id="nota-borrar" class="texto peligro-txt" type="button">Eliminar nota</button></div><p id="nota-estado" class="nota-estado" aria-live="polite"></p></section>
      <div class="zona-borrar"><button id="eliminar" class="peligro" type="button">Eliminar receta</button></div>
    </div>`;
  d.hidden = false; d.scrollTop = 0;
  document.body.classList.add('bloqueado');
  pintarIngredientes();
  const campoNota = $('#nota-personal'), estadoNota = $('#nota-estado');
  dbAll('notasPersonales').then(lista => {
    const nota = lista.find(x => String(x.id) === String(r.id));
    if (nota && campoNota && $('#detalle').contains(campoNota)) { campoNota.value = nota.texto; estadoNota.textContent = 'Nota guardada'; }
  }).catch(() => { if (estadoNota) estadoNota.textContent = 'No se pudieron leer las notas locales'; });
  $('#nota-guardar').onclick = async () => {
    const texto = campoNota.value.trim();
    try {
      if (texto) await dbPut('notasPersonales', { id: String(r.id), texto, actualizado: new Date().toISOString() });
      else await dbDelete('notasPersonales', String(r.id));
      estadoNota.textContent = texto ? 'Nota guardada solo en este dispositivo' : 'Nota vacía';
    } catch (e) { estadoNota.textContent = 'No se pudo guardar: ' + (e.message || 'error'); }
  };
  $('#nota-borrar').onclick = async () => {
    try { await dbDelete('notasPersonales', String(r.id)); campoNota.value = ''; estadoNota.textContent = 'Nota eliminada de este dispositivo'; }
    catch (e) { estadoNota.textContent = 'No se pudo eliminar la nota'; }
  };
  // «Añadir a la compra» pasa a «Ver lista de compra · N» tras añadir; si cambian las raciones vuelve a ofrecer añadir (las cantidades cambian).
  const botonCompra = $('#anadir-compra');
  const reiniciarBotonCompra = () => { botonCompra.dataset.estado = ''; botonCompra.classList.remove('hecha'); botonCompra.removeAttribute('aria-label'); botonCompra.innerHTML = `${ICO.mas1}<span>Añadir a la compra</span>`; };
  botonCompra.onclick = async () => {
    if (botonCompra.dataset.estado === 'lista') { mostrarCompra(); return; }
    botonCompra.disabled = true;
    try {
      const n = await anadirCompra(r);
      if (n > 0) {
        const pendientes = (await dbAll('compra')).filter(x => !x.comprado).length;
        botonCompra.dataset.estado = 'lista'; botonCompra.classList.add('hecha'); botonCompra.setAttribute('aria-label', 'Ver lista de compra, ' + pendientes + ' pendientes');
        botonCompra.innerHTML = `${ICO.carrito}<span>Ver lista · ${pendientes}</span>`;
      }
    } finally { botonCompra.disabled = false; }
  };
  const menos = $('#menos'), mas = $('#mas');
  if (menos) {
    menos.onclick = () => { if (raciones > 1) { raciones--; pintarIngredientes(); reiniciarBotonCompra(); } };
    mas.onclick = () => { if (raciones < 40) { raciones++; pintarIngredientes(); reiniciarBotonCompra(); } };
    $('#raciones-originales').onclick = () => { raciones = Number(r.raciones); pintarIngredientes(); reiniciarBotonCompra(); };
  }
  $('#cerrar').onclick = volverDeFicha;
  $('#editar').onclick = () => editarReceta(r);
  $('#imprimir-receta').onclick = () => { cerrarMenuFicha(); window.print(); };
  $('#compartir-receta').onclick = () => compartirReceta(r);
  $('#ver-compra-receta').onclick = () => { cerrarMenuFicha(); mostrarCompra(); };
  $('#eliminar').onclick = () => eliminarRecetaUI(r);
  $('#menu-receta-btn').onclick = () => {
    const lista = $('#menu-receta'), abrirla = lista.hidden;
    lista.hidden = !abrirla; $('#menu-receta-btn').setAttribute('aria-expanded', String(abrirla));
    if (abrirla) lista.querySelector('button')?.focus({ preventScroll: true });
  };
  // El título de la receta aparece en la barra al bajar, para no perder el contexto.
  const alDesplazar = () => d.classList.toggle('titulo-visible', d.scrollTop > 170);
  d.onscroll = alDesplazar; alDesplazar();
  iniciarGaleria(d);

}
function cerrarMenuFicha() {
  const lista = $('#menu-receta'); if (!lista || lista.hidden) return false;
  lista.hidden = true; $('#menu-receta-btn')?.setAttribute('aria-expanded', 'false');
  return true;
}
// Un clic fuera del menú lo cierra; un clic en el nombre de un ingrediente que es receta abre esa receta.
$('#detalle').addEventListener('click', e => {
  if (!e.target.closest('.menu-ficha')) cerrarMenuFicha();
  const enlace = e.target.closest('a[data-enlace]');
  if (enlace && actual) {
    e.preventDefault();
    pilaFichas.push({ id: String(actual.id), y: $('#detalle').scrollTop });
    navegarAReceta(enlace.dataset.enlace);
  }
});
// «Volver» regresa a la receta desde la que se llegó (con su posición); si no hay ninguna, cierra la ficha.
let pilaFichas = [];
function volverDeFicha() { if (history.state?.recueilView === 'recipe') history.back(); else cerrarRutaReceta(); }
// Enlace para compartir. En la web publicada es la página share/<id>.html (tiene la foto de la receta como vista previa en
// WhatsApp y similares y redirige a la receta); en local o desde un archivo esas páginas no existen y se usa el enlace con «#».
function urlCompartir(r){
  const base=location.href.split('#')[0].split('?')[0].replace(/[^/]*$/,'');
  const publicada=/^https?:$/.test(location.protocol)&&!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  return publicada?`${base}share/${encodeURIComponent(r.id)}.html`:`${base}#${encodeURIComponent(r.id)}`;
}
async function compartirReceta(r){
  const url=urlCompartir(r);
  const texto=`${r.titulo}\n${url}`;
  try{if(navigator.share){await navigator.share({title:r.titulo,text:r.titulo,url});}else if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(texto);alert('Enlace copiado.');}else prompt('Copia el enlace de la receta:',url);}catch(e){if(e.name!=='AbortError')prompt('Copia el enlace de la receta:',url);}
}
function cerrar() {
  $('#detalle').hidden = true;
  document.body.classList.remove('bloqueado');
}
function idDesdeHash() {
  const crudo = location.hash.slice(1);
  try { return decodeURIComponent(crudo); } catch (_) { return crudo; }
}
function ruta() {
  const id = idDesdeHash();
  const r = recetas.find(x => String(x.id) === id);
  if (!r) { pilaFichas = []; cerrar(); return; }
  const tope = pilaFichas.at(-1), vuelve = !!tope && tope.id === String(r.id);
  if (vuelve) pilaFichas.pop();
  abrir(r);
  if (vuelve && tope.y) $('#detalle').scrollTop = tope.y;
}

// Historial explícito para que el botón/gesto Atrás de Android funcione también en la PWA instalada.
// La portada es la entrada raíz; cada receta añade una entrada real del historial.
function prepararHistorialAndroid() {
  const hash = location.hash;
  const base = location.pathname + location.search;
  try {
    if (hash) {
      const id = idDesdeHash();
      history.replaceState({ recueilRoot: true }, '', base);
      history.pushState({ recueilView: 'recipe', id }, '', base + hash);
    } else if (!history.state?.recueilRoot) {
      history.replaceState({ recueilRoot: true }, '', location.href);
    }
  } catch (error) { console.warn('Recueil: no se pudo preparar el historial de navegación.', error); }
}
function navegarAReceta(id) {
  const clave = String(id), hash = '#' + encodeURIComponent(clave);
  if (location.hash === hash) { ruta(); return; }
  try { history.pushState({ recueilView: 'recipe', id: clave }, '', location.pathname + location.search + hash); }
  catch (_) { location.hash = encodeURIComponent(clave); return; }
  ruta();
}
function cerrarRutaReceta() {
  if (history.state?.recueilView === 'recipe') { history.back(); return; }
  try { history.replaceState({ recueilRoot: true }, '', location.pathname + location.search); }
  catch (_) { location.hash = ''; }
  ruta();
}
prepararHistorialAndroid();
addEventListener('hashchange', ruta);

// Los diálogos también consumen Atrás antes de abandonar la pantalla que hay debajo.
const SELECTOR_CAPA_ATRAS = '.editor-overlay,.compra-overlay,.historial-overlay,.datos-overlay,.github-overlay,.ajustes-overlay,.cocinar-overlay,#panel:not([hidden])';
let modalEnHistorial = false, modalCerradoPorUI = false, sincronizandoModal = false;
const hayCapaAtras = () => !!document.querySelector(SELECTOR_CAPA_ATRAS);
const observarCapas = new MutationObserver(() => {
  if (sincronizandoModal) return;
  const abierta = hayCapaAtras();
  if (abierta && !modalEnHistorial) {
    try { history.pushState({ ...(history.state || {}), recueilModal: true }, '', location.href); modalEnHistorial = true; }
    catch (_) {}
  } else if (!abierta && modalEnHistorial) {
    modalEnHistorial = false;
    if (history.state?.recueilModal) { modalCerradoPorUI = true; history.back(); }
  }
});
observarCapas.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
addEventListener('popstate', event => {
  if (modalEnHistorial || (event.state && !event.state.recueilModal && hayCapaAtras())) {
    modalEnHistorial = false;
    sincronizandoModal = true;
    // Reutiliza los cierres accesibles ya implementados por cada diálogo.
    const capa = document.querySelector(SELECTOR_CAPA_ATRAS);
    capa?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    sincronizandoModal = false;
    return;
  }
  if (modalCerradoPorUI) { modalCerradoPorUI = false; return; }
  ruta();
});
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (document.querySelector('.editor-overlay,.compra-overlay,.historial-overlay,.datos-overlay,.github-overlay,.ajustes-overlay,.cocinar-overlay')) return;
  if (cerrarMenuFicha()) return;
  if (!$('#panel').hidden) cerrarPanel(); else if (!$('#detalle').hidden) volverDeFicha();
});

/* ---------- Ediciones huérfanas ---------- */
// Si una receta se renombró desde otro dispositivo, aquí queda una edición local con el identificador antiguo, que ya no existe en el catálogo.
// Se traslada sola a la receta renombrada solo cuando hay UNA coincidencia clara (mismo volumen y casi los mismos ingredientes); si hay duda,
// o la receta fue eliminada, la edición se conserva sin tocar (y viaja en las copias, apartado «huerfanas»).
async function recuperarHuerfanas(locales, mapa) {
  const nombres = r => new Set((Array.isArray(r?.ingredientes) ? r.ingredientes : [])
    .map(i => norm(String(typeof i === 'string' ? i : (i && i.nombre) || '')).trim()).filter(Boolean));
  const parecido = (a, b) => { let comunes = 0; a.forEach(x => { if (b.has(x)) comunes++; }); const union = a.size + b.size - comunes; return union ? comunes / union : 0; };
  const conLocal = new Set(locales.filter(l => l && l.id != null).map(l => String(l.id)));
  const huerfanas = locales.filter(l => l && l.id != null && !idsCatalogoBase.has(String(l.id)) && typeof l.titulo === 'string' && Array.isArray(l.ingredientes) && Array.isArray(l.pasos));
  const pares = [];
  for (const o of huerfanas) {
    const od = desdeAlmacen(o), ingO = nombres(od);
    if (ingO.size < 3) continue;
    const candidatas = [...catalogoBase.values()].filter(b => !conLocal.has(String(b.id)) && String(b.volumen) === String(od.volumen) && parecido(ingO, nombres(b)) >= 0.8);
    if (candidatas.length === 1) pares.push({ od, base: candidatas[0] });
  }
  // Una receta del catálogo reclamada por dos ediciones distintas es ambigua: no se toca ninguna.
  const usos = new Map();
  pares.forEach(x => usos.set(String(x.base.id), (usos.get(String(x.base.id)) || 0) + 1));
  let trasladadas = 0;
  for (const { od, base } of pares.filter(x => usos.get(String(x.base.id)) === 1)) {
    const nueva = { ...od, id: base.id, titulo: base.titulo };
    if (Object.prototype.hasOwnProperty.call(base, 'imagen')) nueva.imagen = base.imagen; else delete nueva.imagen;
    if (Object.prototype.hasOwnProperty.call(base, 'imagenes')) nueva.imagenes = clonarDato(base.imagenes); else delete nueva.imagenes;
    const fecha = new Date().toISOString();
    const meta = { key: 'base:' + base.id, id: base.id, baseHash: await huellaCatalogoSesion(String(base.id)), fecha };
    try {
      // Se guarda la edición con el identificador nuevo y se retira la antigua en la misma transacción: nunca queda a medias.
      await ejecutarTransaccion(['recetas', 'meta'], 'readwrite', tx => {
        tx.objectStore('recetas').put(paraAlmacen(nueva));
        tx.objectStore('recetas').delete(od.id);
        tx.objectStore('meta').delete('base:' + od.id);
        tx.objectStore('meta').put(meta);
      });
      mapa.set(String(base.id), { ...base, ...nueva, id: base.id });
      trasladadas++;
    } catch (error) { console.warn('Recueil: no se pudo trasladar una edición huérfana; se conserva sin cambios.', error); }
  }
  return trasladadas;
}

/* ---------- Inicio ---------- */
cargaCatalogoCompleta = Promise.all([
  fetch('recipes.json').then(async r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' en recipes.json'); return r.json(); }),
  fetch('volumes.json').then(r => r.ok ? r.json() : []).catch(() => [])
]).then(async ([data, vols]) => {
  if (!Array.isArray(data)) throw new Error('recipes.json no contiene una lista de recetas válida.');
  data = await ocultarEliminadas(data);
  data = await aplicarRenombradas(data);
  const nombres = {};
  (Array.isArray(vols) ? vols : []).forEach(v => { if (v && v.n != null) nombres[v.n] = v.nombre; });
  nombresVol = nombres;
  catalogoCrudo.clear(); volumenBase.clear(); catalogoBase.clear();
  // El catálogo acaba de recargarse: descartar cualquier huella de la versión anterior.
  huellasCatalogoSesion.clear();
  data.forEach(r => {
    if (!r || r.id == null) return;
    catalogoCrudo.set(String(r.id), JSON.stringify(r));
    if (typeof r.volumen === 'number') volumenBase.set(String(r.id), { raw: r.volumen, texto: textoVolumen(r.volumen) });
  });
  data.forEach(r => {
    limpiarObsoletos(r);
    if (r && typeof r.volumen === 'number') r.volumen = textoVolumen(r.volumen);
  });
  idsCatalogoBase.clear();
  data.forEach(r => { if (r && r.id != null) { idsCatalogoBase.add(String(r.id)); catalogoBase.set(String(r.id), clonarDato(r)); } });
  recetas = data.slice();
  // El catálogo base aparece de inmediato, aunque IndexedDB tarde o no esté disponible.
  pintarFiltros();
  pintarPanel();
  pintarRejilla();
  ruta();
  // El historial de versiones ya no se usa: se elimina lo que pudiera quedar de versiones anteriores de la aplicación.
  ejecutarTransaccion('historial', 'readwrite', tx => tx.objectStore('historial').clear()).catch(() => {});
  try {
    let locales = await dbAll('recetas');
    if (Array.isArray(locales) && locales.length) {
      const limpias = await limpiarPublicadas(locales);
      locales = locales.filter(l => !(l && limpias.has(String(l.id))));
    }
    if (Array.isArray(locales) && locales.length) {
      const mapa = new Map(data.map(r => [String(r.id), r]));
      locales.forEach(local => {
        if (!local || local.id == null || !idsCatalogoBase.has(String(local.id))) return;
        const base = mapa.get(String(local.id));
        if (!base || typeof local.titulo !== 'string') return;
        if (Object.prototype.hasOwnProperty.call(base, 'ingredientes') && !Array.isArray(local.ingredientes)) return;
        if (Object.prototype.hasOwnProperty.call(base, 'pasos') && !Array.isArray(local.pasos)) return;
        mapa.set(String(local.id), { ...base, ...desdeAlmacen(local), id: base.id });
      });
      await recuperarHuerfanas(locales, mapa);
      recetas = [...mapa.values()];
      pintarFiltros();
      pintarPanel();
      pintarRejilla();
      ruta();
    }
  } catch (error) {
    console.warn('Recueil: no se pudieron leer los cambios locales; se mantiene el catálogo remoto.', error);
  }
}).catch(e => {
  const vacio = $('#vacio');
  vacio.hidden = false;
  vacio.textContent = 'No se pudieron mostrar las recetas (' + e.message + '). Comprueba la conexión o vuelve a cargar la aplicación.';
  throw e;
});
// Evita rechazos no gestionados cuando el fallo de carga ya se ha mostrado en pantalla.
cargaCatalogoCompleta.catch(() => {});

/* ---------- Protección permanente de la colección ---------- */
// Recueil es un catálogo cerrado: la interfaz no crea recetas. Solo se pueden eliminar con «Eliminar receta» (sincronizado con GitHub).

/* ---------- Editor y lista de la compra ---------- */
function refrescarTrasGuardar(id) {
  pintarFiltros(); pintarPanel(); pintarRejilla();
  const nueva = recetas.find(x => String(x.id) === String(id));
  if (!nueva) return;
  // Si la ficha ya está abierta no habrá 'hashchange': se vuelve a pintar con los datos guardados.
  if (idDesdeHash() === String(id)) abrir(nueva); else navegarAReceta(id);
}

function editarReceta(r) {
  if (!r || !esRecetaExistente(r) || !recetas.some(x => String(x.id) === String(r.id))) return;
  const original = clonarDato(r);   // versión previa intacta, para detectar cambios
  const copia = clonarDato(r);      // solo para rellenar el formulario
  const overlay = document.createElement('div');
  overlay.className = 'editor-overlay';
  overlay.innerHTML = `
    <section class="editor-dialog" role="dialog" aria-modal="true" aria-labelledby="editor-titulo">
      <header class="editor-header"><div><span class="editor-kicker">RECUEIL · EDICIÓN</span><h2 id="editor-titulo">Editar receta</h2><p>Con GitHub conectado, los cambios se publican al guardar. Si no, se guardan en este dispositivo.</p></div><button type="button" class="editor-close" data-editor-close aria-label="Cerrar">×</button></header>
      <form id="editor-form" class="editor-form">
        <section class="editor-section"><h3>Información general</h3>
          <div class="editor-grid"><label class="editor-field editor-wide">Título<input name="titulo" required maxlength="240"></label>
          <label class="editor-field editor-wide">Descripción<textarea name="descripcion" rows="2"></textarea></label>
          <label class="editor-field">Categoría<input name="categoria"></label><label class="editor-field">Volumen<input name="volumen"></label>
          <label class="editor-field">Fotografía (ruta)<input name="imagen" placeholder="img/archivo.jpg"></label><label class="editor-field">Raciones<input name="raciones" type="number" min="0" step="any"></label>
          <label class="editor-field">Tipo<input name="tipo"></label>
          <label class="editor-field">Etiquetas<input name="etiquetas" placeholder="Separadas por comas"></label><label class="editor-field">Alérgenos<input name="alergenos" placeholder="Separados por comas"></label></div>
        </section>
        <section class="editor-section"><div class="editor-section-head"><h3>Ingredientes</h3><div class="editor-actions"><button type="button" class="editor-add" data-add-ingredient>+ Añadir ingrediente</button><button type="button" class="editor-add" data-add-ingredient-group>+ Añadir grupo</button></div></div><p class="editor-help">Se conservan los campos adicionales de cada ingrediente, aunque no estén representados aquí.</p><div id="editor-ingredients"></div></section>
        <section class="editor-section"><div class="editor-section-head"><h3>Elaboración</h3><div class="editor-actions"><button type="button" class="editor-add" data-add-step>+ Añadir paso</button><button type="button" class="editor-add" data-add-group>+ Añadir grupo</button></div></div><div id="editor-steps"></div></section>
        <section class="editor-section"><h3>Consejos</h3><label class="editor-field editor-wide"><textarea name="notas" rows="4" placeholder="Trucos, conservación, presentación…"></textarea></label></section>
        <footer class="editor-footer"><span>Al cambiar el título, GitHub también renombra el identificador y la foto.</span><div><button type="button" class="editor-cancel" data-editor-close>Cancelar</button><button type="submit" class="editor-save">Guardar cambios</button></div></footer>
      </form>
    </section>`;
  document.body.append(overlay);
  const form=overlay.querySelector('#editor-form');
  const set=(name,value)=>{const el=form.elements.namedItem(name);if(el)el.value=value==null?'':String(value);};
  set('titulo',copia.titulo);set('descripcion',copia.descripcion);set('categoria',copia.categoria);set('volumen',copia.volumen);set('imagen',copia.imagen);set('raciones',copia.raciones);set('tipo',copia.tipo);
  set('etiquetas',Array.isArray(copia.etiquetas)?copia.etiquetas.join(', '):'');set('alergenos',Array.isArray(copia.alergenos)?copia.alergenos.join(', '):'');
  set('notas',Array.isArray(copia.notas)?copia.notas.join('\n'):copia.notas);
  const ingBox=overlay.querySelector('#editor-ingredients'),stepBox=overlay.querySelector('#editor-steps');
  let ingredientes=clonarDato(Array.isArray(original.ingredientes)?original.ingredientes:[]);
  let pasos=clonarDato(Array.isArray(original.pasos)?original.pasos:[]);
  const nuevosIng=new WeakSet();
  const inicial={};
  [...form.elements].forEach(el=>{if(el.name)inicial[el.name]=el.value;});
  const move=(arr,i,delta)=>{const j=i+delta;if(j<0||j>=arr.length)return;[arr[i],arr[j]]=[arr[j],arr[i]];};
  const renderIngredients=()=>{ingBox.innerHTML=ingredientes.map((v,i)=>{const x=v&&typeof v==='object'?v:{nombre:String(v??'')};const marker=!!(x.grupo&&!x.nombre&&!x.texto&&x.cantidad==null&&!x.unidad);return `<article class="editor-item editor-ingredient" data-index="${i}" data-group-marker="${marker}"><div class="editor-item-head"><b>${marker?'Grupo de ingredientes':'Ingrediente'} ${i+1}</b><div><button type="button" data-up="ingredient" data-index="${i}" aria-label="Subir">↑</button><button type="button" data-down="ingredient" data-index="${i}" aria-label="Bajar">↓</button><button type="button" data-remove="ingredient" data-index="${i}" aria-label="Eliminar">×</button></div></div>${marker?`<label class="editor-field editor-wide">Nombre del grupo<input data-field="grupo" value="${esc(x.grupo)}"></label>`:`<div class="editor-grid"><label class="editor-field editor-wide">Nombre<input data-field="nombre" value="${esc(x.nombre??'')}"></label><label class="editor-field">Cantidad<input data-field="cantidad" inputmode="decimal" value="${esc(x.cantidad??'')}"></label><label class="editor-field">Unidad<input data-field="unidad" value="${esc(x.unidad??'')}"></label><label class="editor-field">Texto original<input data-field="texto" value="${esc(x.texto??'')}"></label><label class="editor-field">Grupo<input data-field="grupo" value="${esc(x.grupo??'')}"></label><label class="editor-field editor-wide">Nota<input data-field="nota" value="${esc(x.nota??'')}"></label><label class="editor-check"><input type="checkbox" data-field="gusto" ${x.gusto?'checked':''}> Al gusto</label><label class="editor-check"><input type="checkbox" data-field="opcional" ${x.opcional?'checked':''}> Opcional</label><label class="editor-check"><input type="checkbox" data-field="escalable" ${x.escalable?'checked':''}> Escalable</label><label class="editor-check"><input type="checkbox" data-field="estimada" ${x.estimada?'checked':''}> Cantidad estimada</label></div>`}</article>`;}).join('')||'<p class="editor-empty">Todavía no hay ingredientes.</p>';};
  const renderSteps=()=>{stepBox.innerHTML=pasos.map((v,i)=>{const isGroup=v&&typeof v==='object';const value=isGroup?(v.grupo??''):String(v??'');return `<article class="editor-item editor-step" data-index="${i}" data-group="${isGroup}"><div class="editor-item-head"><b>${isGroup?'Grupo':'Paso'} ${i+1}</b><div><button type="button" data-up="step" data-index="${i}" aria-label="Subir">↑</button><button type="button" data-down="step" data-index="${i}" aria-label="Bajar">↓</button><button type="button" data-remove="step" data-index="${i}" aria-label="Eliminar">×</button></div></div><label class="editor-field editor-wide">${isGroup?'Nombre del grupo':'Instrucción'}${isGroup?`<input data-step-value value="${esc(value)}">`:`<textarea data-step-value rows="2">${esc(value)}</textarea>`}</label></article>`;}).join('')||'<p class="editor-empty">Todavía no hay pasos.</p>';};
  renderIngredients();renderSteps();
  // Si GitHub está conectado, al guardar con el título cambiado se renombran también el identificador y la foto (se desactiva en «Sincronización con GitHub»).
  const campoTitulo = form.elements.namedItem('titulo'), campoImagen = form.elements.namedItem('imagen');
  let publicado = null;   // resultado de GitHub ya aplicado (por si falla el guardado local y se reintenta)
  const nombreArchivo = p => String(p).split('/').pop();
  const idLibre = base => { let id = base, n = 2; while (recetas.some(x => String(x.id) === id && String(x.id) !== String(original.id))) id = base + '-' + n++; return id; };
  const propuestaCambios = () => {
    if (!github || publicado) return null;
    const RG = globalThis.RecueilGitHub, titulo = campoTitulo.value.trim();
    if (!titulo || titulo === String(original.titulo ?? '').trim()) return null;
    const sugerido = RG.nuevoIdDesdeTitulo(original.id, original.titulo, titulo);
    const idCambia = !!sugerido && sugerido !== String(original.id);
    const nuevoId = idCambia ? idLibre(sugerido) : null;
    const fotoSinTocar = campoImagen.value.trim() === String(original.imagen ?? '').trim();   // si has cambiado la ruta a mano, se respeta
    const de = fotoSinTocar ? RG.rutaImagenRepositorio(original.imagen) : null;
    const a = de ? RG.rutaFotoParaId(de, nuevoId || String(original.id)) : null;
    const fotoCambia = !!a && a !== de;
    if (!idCambia && !fotoCambia) return null;
    return { nuevoId, de, a: fotoCambia ? a : null };
  };
  const focoAnterior = document.activeElement;
  let editorModificado = false;
  const antesDeSalir = ev => { if (editorModificado) { ev.preventDefault(); ev.returnValue = ''; } };
  addEventListener('beforeunload', antesDeSalir);
  let restaurarAccesibilidad=()=>{};
  const close = (forzar = false) => {
    if (editorModificado && !forzar && !confirm('Hay cambios sin guardar. ¿Cerrar el editor y descartarlos?')) return;
    restaurarAccesibilidad();
    overlay.remove();
    removeEventListener('beforeunload', antesDeSalir);
    document.body.classList.remove('editor-abierto');
    if (focoAnterior && typeof focoAnterior.focus === 'function') focoAnterior.focus();
  };
  restaurarAccesibilidad=activarDialogoAccesible(overlay,()=>close());
  document.body.classList.add('editor-abierto');
  form.addEventListener('input', () => { editorModificado = true; });
  overlay.addEventListener('click', e => {
    if (e.target.closest('[data-add-ingredient],[data-add-ingredient-group],[data-add-step],[data-add-group],[data-remove],[data-up],[data-down]')) editorModificado = true;
  }, true);
  overlay.querySelectorAll('[data-editor-close]').forEach(b => b.onclick = () => close());
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  overlay.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key !== 'Tab') return;
    const focusables = [...overlay.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')].filter(el => el.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
  form.querySelector('[name="titulo"]')?.focus();
  overlay.querySelector('[data-add-ingredient]').onclick=()=>{const o={nombre:'',cantidad:null,unidad:''};nuevosIng.add(o);ingredientes.push(o);renderIngredients();};
  overlay.querySelector('[data-add-ingredient-group]').onclick=()=>{const o={grupo:'Nuevo grupo'};nuevosIng.add(o);ingredientes.push(o);renderIngredients();};
  overlay.querySelector('[data-add-step]').onclick=()=>{pasos.push('');renderSteps();};
  overlay.querySelector('[data-add-group]').onclick=()=>{pasos.push({grupo:'Nuevo grupo'});renderSteps();};
  overlay.addEventListener('click',e=>{const b=e.target.closest('button[data-remove],button[data-up],button[data-down]');if(!b)return;const type=b.dataset.remove||b.dataset.up||b.dataset.down;const index=Number(b.dataset.index);const arr=type==='ingredient'?ingredientes:pasos;if(b.dataset.remove)arr.splice(index,1);else move(arr,index,b.dataset.up?-1:1);type==='ingredient'?renderIngredients():renderSteps();});
  form.onsubmit = async e => {
    e.preventDefault();
    const botonGuardar = overlay.querySelector('.editor-save');
    const tiene = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const valor = name => form.elements.namedItem(name)?.value ?? '';
    const cambiado = name => valor(name) !== inicial[name];
    const aNumero = v => {
      if (String(v).trim() === '') return null;
      const n = Number(String(v).replace(',', '.'));
      if (!Number.isFinite(n)) throw new Error('Hay una cantidad o un número de raciones no válido.');
      if (n < 0) throw new Error('Las cantidades y las raciones no pueden ser negativas.');
      return n;
    };
    const lista = v => v.split(',').map(x => x.trim()).filter(Boolean);
    const rutaValida = v => v === '' || /^https:\/\//i.test(v) || !/^[a-z][a-z0-9+.-]*:/i.test(v);
    try {
      const nuevo = clonarDato(original);
      // Solo se modifica lo que la persona ha cambiado; el resto de campos y de formatos queda tal cual.
      for (const name of ['titulo', 'descripcion', 'categoria', 'volumen', 'imagen', 'tipo']) {
        if (!cambiado(name)) continue;
        const v = valor(name).trim();
        if (v === '' && !tiene(original, name)) continue;
        if (name === 'imagen' && !rutaValida(v)) throw new Error('La ruta de la fotografía debe ser relativa (por ejemplo img/archivo.jpg) o una dirección https.');
        nuevo[name] = v;
      }
      if (cambiado('raciones')) { const n = aNumero(valor('raciones')); if (n !== null || tiene(original, 'raciones')) nuevo.raciones = n; }
      if (cambiado('notas')) {
        const v = valor('notas').trim();
        if (Array.isArray(original.notas)) nuevo.notas = v ? v.split('\n').map(x => x.trim()).filter(Boolean) : [];
        else if (v || tiene(original, 'notas')) nuevo.notas = v;
      }
      for (const name of ['etiquetas', 'alergenos']) {
        if (!cambiado(name)) continue;
        const l = lista(valor(name));
        if (l.length || tiene(original, name)) nuevo[name] = l;
      }

      const ing = [];
      for (const el of ingBox.querySelectorAll('.editor-ingredient')) {
        const i = Number(el.dataset.index), base = ingredientes[i];
        const x = base && typeof base === 'object' ? { ...base } : { nombre: String(base ?? '') };
        const esNuevo = nuevosIng.has(base);
        if (el.dataset.groupMarker === 'true') {
          const g = el.querySelector('[data-field="grupo"]').value.trim();
          if (!g) throw new Error(`El grupo ${i + 1} necesita un nombre.`);
          if (esNuevo || g !== String(x.grupo ?? '').trim()) x.grupo = g;
          ing.push(x); continue;
        }
        let tocado = esNuevo;
        for (const f of ['nombre', 'unidad', 'texto', 'grupo', 'nota']) {
          const v = el.querySelector(`[data-field="${f}"]`)?.value ?? '';
          const orig = x[f] == null ? '' : String(x[f]);
          if (v.trim() !== orig.trim()) { tocado = true; if (v.trim() || tiene(x, f)) x[f] = v.trim(); }
        }
        const crudoQ = el.querySelector('[data-field="cantidad"]').value;
        if (crudoQ.trim() !== (x.cantidad == null ? '' : String(x.cantidad)).trim()) {
          tocado = true;
          const q = aNumero(crudoQ);
          if (q !== null || tiene(x, 'cantidad')) x.cantidad = q;
        }
        for (const f of ['gusto', 'opcional', 'escalable', 'estimada']) {
          const cb = el.querySelector(`[data-field="${f}"]`);
          if (cb && cb.checked !== !!x[f]) { tocado = true; if (cb.checked || tiene(x, f)) x[f] = cb.checked; }
        }
        if (tocado && !String(x.nombre ?? '').trim() && !String(x.texto ?? '').trim()) throw new Error(`El ingrediente ${i + 1} necesita un nombre o texto.`);
        ing.push(x);
      }
      const steps = [];
      for (const el of stepBox.querySelectorAll('.editor-step')) {
        const i = Number(el.dataset.index), base = pasos[i];
        const v = el.querySelector('[data-step-value]').value;
        const esGrupo = el.dataset.group === 'true';
        if (!v.trim()) throw new Error(`El paso o grupo ${i + 1} está vacío.`);
        const orig = esGrupo ? String(base?.grupo ?? '') : String(base ?? '');
        if (v.trim() === orig.trim()) steps.push(base);
        else steps.push(esGrupo ? { ...base, grupo: v.trim() } : v.trim());
      }
      const asignar = (clave, v) => {
        const existe = tiene(original, clave);
        if ((existe || v.length) && JSON.stringify(v) !== JSON.stringify(original[clave])) nuevo[clave] = v;
      };
      asignar('ingredientes', ing); asignar('pasos', steps);

      if (!String(nuevo.titulo ?? '').trim()) throw new Error('El título es obligatorio.');
      if (JSON.stringify(nuevo) === JSON.stringify(original)) {
        alert('No hay cambios que guardar.');
        return;
      }
      nuevo.fechaActualizacion = new Date().toISOString();
      botonGuardar.disabled = true; botonGuardar.textContent = 'Guardando…';
      const avisos = [];
      // 1. Publicar en GitHub (un único commit). Si no se puede, la edición se guarda aquí y se publicará sola más adelante.
      if (!publicado && github && github.conectado()) {
        botonGuardar.textContent = 'Publicando en GitHub…';
        const prop = propuestaCambios();
        try {
          const res = await github.guardarReceta({ id: original.id, receta: recetaParaRepositorio(nuevo), bases: (await estadoPublicacion(original.id)).bases,
            nuevoId: prop && prop.nuevoId, de: prop && prop.de });
          if (res.guardada) { publicado = res; fijarEstadoGH('ok'); }
          else {
            const motivos = { conflicto: 'GitHub tiene una versión más reciente de esta receta, así que no se ha publicado. Tu cambio queda guardado en este dispositivo; revísalo en Ajustes → Datos.',
              'receta-ausente': 'GitHub no encuentra esta receta en recipes.json, así que no se ha publicado. Tu cambio queda guardado en este dispositivo.' };
            avisos.push(motivos[res.motivo] || 'No se ha publicado en GitHub. Tu cambio queda guardado en este dispositivo.');
            if (res.motivo === 'conflicto') conflictoConGitHub.add(String(original.id));
          }
        } catch (e) {
          if (e && e.codigo === 'token') fijarEstadoGH('invalido', mensajeGH(e));
          if (e && e.codigo === 'incierto') {
            // GitHub puede haber aplicado ya el cambio: guardar ahora aquí dejaría este dispositivo desincronizado con el repositorio.
            alert(mensajeGH(e) + '\n\nNo se ha guardado ningún cambio en este dispositivo.');
            botonGuardar.disabled = false; botonGuardar.textContent = 'Guardar cambios'; return;
          }
          avisos.push('No se ha podido publicar en GitHub: ' + (e instanceof Error && !(globalThis.RecueilGitHub && e instanceof globalThis.RecueilGitHub.ErrorGitHub) ? e.message : mensajeGH(e)) + '\nTu cambio queda guardado en este dispositivo y se publicará solo cuando sea posible.');
        }
        botonGuardar.textContent = 'Guardando…';
      } else if (!publicado) {
        avisos.push('Guardado solo en este dispositivo. Conecta GitHub en Ajustes → Datos → Sincronización para publicar tus cambios automáticamente.');
      }
      // 2. Guardar en este dispositivo (si cambió el id o la foto, también se migran la lista de la compra y las referencias).
      const idPublicado = publicado ? String(publicado.id) : String(original.id);
      const renombra = !!publicado && (idPublicado !== String(original.id) || !!publicado.a);
      if (renombra) {
        await aplicarRenombrado(original, nuevo, publicado);
        const cambioId = idPublicado !== String(original.id);
        const l = ['Publicado en GitHub. Receta renombrada:'];
        if (cambioId) l.push('· Identificador: ' + original.id + ' → ' + publicado.id);
        if (publicado.a) l.push('· Foto: ' + nombreArchivo(publicado.de) + ' → ' + nombreArchivo(publicado.a));
        if (publicado.trasladados && publicado.trasladados.length) l.push('· Archivos trasladados en el mismo commit: ' + publicado.trasladados.length + ' (original, WebP y miniatura).');
        const motivosFoto = { 'ausente': 'La foto todavía no está subida a GitHub: solo se ha cambiado su ruta. Cuando la subas, guárdala como ' + (publicado.a || '') + '.',
          'ocupada': 'No se ha cambiado la ruta de la foto porque ya existe otro archivo con el nombre nuevo.', 'compartida': 'La foto no se ha renombrado porque la usan otras recetas.',
          'distinta': 'La foto no se ha renombrado porque en GitHub esta receta usa otra foto distinta a la de este dispositivo.', 'archivada': 'La foto está en el archivo sin referencia y no se ha renombrado.' };
        if (motivosFoto[publicado.motivoFoto]) l.push(motivosFoto[publicado.motivoFoto]);
        l.push('GitHub Pages puede tardar uno o dos minutos en mostrarlo a todos.' + (cambioId ? ' Los enlaces antiguos a esta receta (#' + original.id + ') dejarán de funcionar.' : ''));
        avisos.unshift(l.join('\n'), ...(publicado.advertencias || []));
        editorModificado = false; close(true);
        if (cambioId) { try { history.replaceState({ ...(history.state || {}), recueilView: 'recipe', id: String(publicado.id) }, '', location.pathname + location.search + '#' + encodeURIComponent(publicado.id)); } catch (_) {} }
        refrescarTrasGuardar(publicado.id);
      } else {
        await guardarRecetaLocal(nuevo, original);
        if (publicado) avisos.unshift('Publicado en GitHub. GitHub Pages puede tardar uno o dos minutos en mostrarlo a todos.', ...(publicado.advertencias || []));
        editorModificado = false; close(true);
        refrescarTrasGuardar(original.id);
      }
      if (publicado) await marcarPublicada(idPublicado, publicado.receta);
      if (avisos.length) setTimeout(() => alert(avisos.join('\n\n')), 60);
    } catch (err) {
      alert('No se han guardado los cambios: ' + err.message + (publicado ? '\n\nGitHub ya se actualizó. Si vuelves a pulsar «Guardar cambios» solo se reintentará el guardado en este dispositivo.' : ''));
      botonGuardar.disabled = false; botonGuardar.textContent = 'Guardar cambios';
    }
  };
}

async function anadirCompra(r) {
  if (!r || !esRecetaExistente(r)) return 0;
  const factor=r.raciones ? (raciones || r.raciones)/r.raciones : 1;
  let items;
  try { items=await dbAll('compra'); }
  catch(err){ alert('No se pudo leer la lista de la compra: '+(err?.message||'error desconocido')); return 0; }
  // Todo se calcula en memoria y se escribe en una sola transacción: si algo falla no queda la lista a medias.
  const porGuardar=new Map();
  let anadidos=0, agrupados=0, yaIncluidos=0, omitidos=0;
  for (let indice=0; indice<(r.ingredientes||[]).length; indice++) {
    const ing=r.ingredientes[indice];
    const marcador=ing && typeof ing==='object' && ing.grupo && !ing.nombre && !ing.texto && ing.cantidad==null && !ing.unidad;
    if(marcador) continue;
    const nombre=String(ing?.nombre || ing?.texto || '').trim();
    if(!nombre){omitidos++;continue;}
    const unidadIng=String(ing?.unidad||'').trim();
    const cantidad=ing?.cantidad==null?null:(typeof ing.cantidad==='number'?escalarCantidad(ing.cantidad,factor,ing.unidad):Math.round(Number(ing.cantidad)*factor*10000)/10000);
    if(cantidad!==null && !Number.isFinite(cantidad)){omitidos++;continue;}
    const ref=`${r.id}:${indice}`;
    const origen={ref,receta:r.titulo,grupo:String(ing?.grupo||''),nota:String(ing?.nota||''),gusto:!!ing?.gusto};
    const key=claveIngredienteCompra(nombre,unidadIng);
    const existentes=items.filter(x=>claveIngredienteCompra(x.nombre,x.unidad)===key && x.tipo!=='manual' && x.receta!=='Manual');
    const ya=existentes.find(x=>fuentesCompra(x).some(o=>o.ref===ref) || (!Array.isArray(x.origenes) && x.receta===r.titulo && String(x.grupo||'')===origen.grupo));
    if(ya){yaIncluidos++;continue;}
    // Solo se suman cantidades cuando nombre y unidad coinciden exactamente y ambas cantidades son conocidas.
    const redondear=n=>Math.round(n*10000)/10000;
    const compatible=existentes.find(x=>(x.cantidad==null && cantidad==null) || (x.cantidad!=null && Number.isFinite(Number(x.cantidad)) && cantidad!==null));
    if(compatible){
      if(cantidad!==null) compatible.cantidad=redondear(Number(compatible.cantidad)+cantidad);
      compatible.origenes=fuentesCompra(compatible).concat(origen);
      compatible.receta=[...new Set(compatible.origenes.map(o=>o.receta).filter(Boolean))].join(', ');
      compatible.grupo=compatible.origenes.length===1?compatible.origenes[0].grupo:'';
      if(compatible.cantidad!=null) compatible.unidad=unidad(compatible.unidad,Number(compatible.cantidad));
      porGuardar.set(String(compatible.id),compatible);
      agrupados++;
      continue;
    }
    const id=`rec-${String(r.id)}-${indice}`;
    const item={id,nombre,cantidad,unidad:unidadIng,comprado:false,receta:r.titulo,grupo:origen.grupo,tipo:'receta',origenes:[origen],orden:items.length};
    porGuardar.set(String(item.id),item);items.push(item);anadidos++;
  }
  if(porGuardar.size){
    try{
      await ejecutarTransaccion('compra','readwrite',tx=>{const store=tx.objectStore('compra');porGuardar.forEach(item=>store.put(item));});
    }catch(err){
      alert('No se pudo actualizar la lista de la compra. No se ha guardado ningún cambio: '+(err?.message||'error desconocido'));
      return 0;
    }
  }
  const partes=[];
  if(anadidos)partes.push(`${anadidos} añadidos`);
  if(agrupados)partes.push(`${agrupados} agrupados con ingredientes compatibles`);
  if(yaIncluidos)partes.push(`${yaIncluidos} ya estaban incluidos`);
  if(omitidos)partes.push(`${omitidos} omitidos por datos incompletos`);
  alert(partes.length?'Lista actualizada: '+partes.join(', ')+'.':'No había ingredientes que añadir.');
  return anadidos+agrupados+yaIncluidos;
}
async function mostrarCompra(){
  const items=(await dbAll('compra')).sort((a,b)=>(Number(a.orden)||0)-(Number(b.orden)||0));
  const overlay=document.createElement('div');overlay.className='panel compra-overlay';overlay.style.zIndex='40';
  overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros compra-dialog" role="dialog" aria-modal="true" aria-label="Lista de la compra"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Lista de la compra</h3><i></i></div><p class="compra-intro">Los ingredientes están organizados por receta. Si un producto pertenece a varias recetas, aparecerá en cada grupo correspondiente.</p><div id="compra-items"></div><details class="compra-nuevo"><summary>Añadir producto manual</summary><div class="compra-nuevo-grid"><label>Producto<input id="compra-nuevo" placeholder="Producto" maxlength="180"></label><label>Cantidad<input id="compra-cantidad" inputmode="decimal" placeholder="Opcional"></label><label>Unidad<input id="compra-unidad" placeholder="g, ml, ud…"></label></div><button id="compra-add" class="boton">Añadir producto</button></details><div class="compra-herramientas"><button id="compra-copiar" class="texto">Copiar</button><button id="compra-compartir" class="texto">Compartir</button><button id="compra-imprimir" class="texto">Imprimir</button></div></div><div class="pie-filtros"><button id="compra-cerrar" class="texto">Cerrar</button><button id="compra-limpiar" class="texto">Vaciar lista</button></div></section>`;
  document.body.append(overlay);document.body.classList.add('compra-abierta');
  const cont=overlay.querySelector('#compra-items');
  const render=()=>{
    items.sort((a,b)=>(Number(a.orden)||0)-(Number(b.orden)||0));
    const grupos=new Map();
    items.forEach(item=>{
      const origenes=fuentesCompra(item);
      const nombres=[...new Set(origenes.map(o=>String(o.receta||'Manual').trim()||'Manual'))];
      (nombres.length?nombres:['Manual']).forEach(nombre=>{
        if(!grupos.has(nombre))grupos.set(nombre,[]);
        grupos.get(nombre).push(item);
      });
    });
    cont.innerHTML=[...grupos.entries()].map(([receta,productos])=>`<section class="compra-grupo"><div class="sec"><i></i><h3>${esc(receta)}: ${productos.length} ${productos.length===1?'ingrediente':'ingredientes'}</h3><i></i></div>${productos.map(i=>{
      const n=items.indexOf(i);
      return `<article class="compra-fila ${i.comprado?'esta-comprado':''}" data-item="${esc(i.id)}"><div class="compra-fila-check"><input type="checkbox" data-check="${esc(i.id)}" aria-label="Marcar ${esc(i.nombre)} como comprado" ${i.comprado?'checked':''}></div><div class="compra-fila-contenido"><input class="compra-editar-nombre" data-name="${esc(i.id)}" aria-label="Nombre del producto" value="${esc(i.nombre)}" maxlength="180"><div class="compra-cantidades"><label>Cantidad<input data-quantity="${esc(i.id)}" inputmode="decimal" aria-label="Cantidad de ${esc(i.nombre)}" value="${i.cantidad==null?'':esc(Math.round(Number(i.cantidad)*10000)/10000)}" placeholder="—"></label><label>Unidad<input data-unit="${esc(i.id)}" aria-label="Unidad de ${esc(i.nombre)}" value="${esc(i.unidad||'')}" placeholder="—"></label></div></div><div class="compra-fila-acciones"><button type="button" data-move="up" data-id="${esc(i.id)}" aria-label="Subir producto" ${n===0?'disabled':''}>↑</button><button type="button" data-move="down" data-id="${esc(i.id)}" aria-label="Bajar producto" ${n===items.length-1?'disabled':''}>↓</button><button type="button" data-del="${esc(i.id)}" aria-label="Eliminar producto">×</button></div></article>`;
    }).join('')}</section>`).join('')||'<p class="dlg-texto">La lista está vacía.</p>';
  };
  const persistirOrden=async()=>{
    items.forEach((item,i)=>{item.orden=i;});
    await ejecutarTransaccion('compra','readwrite',tx=>{
      const store=tx.objectStore('compra');
      items.forEach(item=>store.put(item));
    });
  };
  const focoPrevio=document.activeElement;
  const alTeclear=ev=>{if(ev.key==='Escape'){const ds=[...document.querySelectorAll('[role="dialog"]')].filter(el=>el.getClientRects().length);if(ds[ds.length-1]!==overlay.querySelector('[role="dialog"]'))return;ev.preventDefault();cerrar();}};
  let restaurarAccesibilidad=()=>{};
  const cerrar=()=>{restaurarAccesibilidad();overlay.remove();removeEventListener('keydown',alTeclear);document.body.classList.remove('compra-abierta');if(focoPrevio&&focoPrevio.focus)focoPrevio.focus();};
  addEventListener('keydown',alTeclear);
  restaurarAccesibilidad=activarDialogoAccesible(overlay,cerrar);
  render();
  overlay.querySelector('#compra-cerrar').focus();
  overlay.querySelector('.velo').onclick=cerrar;overlay.querySelector('#compra-cerrar').onclick=cerrar;
  cont.onchange=async e=>{
    const id=e.target.dataset.check||e.target.dataset.quantity||e.target.dataset.unit||e.target.dataset.name;
    if(!id)return;
    const item=items.find(x=>String(x.id)===String(id));if(!item)return;
    const previo=clonarDato(item);   // si no se puede guardar, la pantalla vuelve a mostrar lo que sigue guardado
    try{
      if(e.target.dataset.check){item.comprado=e.target.checked;}
      if(e.target.dataset.name){const v=e.target.value.trim();if(!v)throw new Error('El nombre no puede quedar vacío.');item.nombre=v;}
      if(e.target.dataset.quantity){const raw=e.target.value.trim();if(!raw)item.cantidad=null;else{const n=Number(raw.replace(',','.'));if(!Number.isFinite(n)||n<0)throw new Error('Introduce una cantidad válida y no negativa.');item.cantidad=n;}}
      if(e.target.dataset.unit)item.unidad=e.target.value.trim();
      await dbPut('compra',item);
      if(e.target.dataset.check){const fila=e.target.closest('.compra-fila');if(fila)fila.classList.toggle('esta-comprado',!!item.comprado);}
    }catch(err){Object.keys(item).forEach(k=>delete item[k]);Object.assign(item,previo);alert(err.message);render();}
  };
  cont.onclick=async e=>{
    const del=e.target.closest('[data-del]');
    if(del){
      const id=del.dataset.del;
      try{
        await dbDelete('compra',id);
        const pos=items.findIndex(x=>String(x.id)===String(id));
        if(pos>=0)items.splice(pos,1);
        await persistirOrden();
      }catch(err){alert('No se pudo eliminar el producto: '+(err?.message||'error desconocido'));}
      render();return;
    }
    const move=e.target.closest('[data-move]');
    if(move){
      const index=items.findIndex(x=>String(x.id)===String(move.dataset.id));const next=index+(move.dataset.move==='up'?-1:1);if(index<0||next<0||next>=items.length)return;
      [items[index],items[next]]=[items[next],items[index]];
      try{await persistirOrden();}
      catch(err){[items[index],items[next]]=[items[next],items[index]];items.forEach((item,i)=>{item.orden=i;});alert('No se pudo guardar el nuevo orden: '+(err?.message||'error desconocido'));}
      render();
    }
  };
  overlay.querySelector('#compra-add').onclick=async()=>{
    const nombre=overlay.querySelector('#compra-nuevo').value.trim();
    const raw=overlay.querySelector('#compra-cantidad').value.trim();
    const unidadManual=overlay.querySelector('#compra-unidad').value.trim();
    if(!nombre){alert('Escribe el nombre del producto.');return;}
    let cantidad=null;if(raw){cantidad=Number(raw.replace(',','.'));if(!Number.isFinite(cantidad)||cantidad<0){alert('Introduce una cantidad válida y no negativa.');return;}}
    const id=`manual-${Date.now()}-${Math.random().toString(36).slice(2,7)}`;
    const item={id,nombre,cantidad,unidad:unidadManual,comprado:false,receta:'Manual',grupo:'',tipo:'manual',origenes:[{receta:'Manual',grupo:'',ref:''}],orden:items.length};
    try{await dbPut('compra',item);items.push(item);render();overlay.querySelector('#compra-nuevo').value='';overlay.querySelector('#compra-cantidad').value='';overlay.querySelector('#compra-unidad').value='';}catch(err){alert('No se pudo añadir el producto: '+err.message);}
  };
  // Recetas de origen de un producto (los manuales no tienen). Antes este nombre no estaba definido y «Copiar» y «Compartir» fallaban sin avisar.
  const fuentesTexto=i=>[...new Set(fuentesCompra(i).map(o=>String(o.receta||'').trim()).filter(x=>x&&x!=='Manual'))].join(', ');
  const textoLista=()=>items.map(i=>`${i.comprado?'[x]':'[ ]'} ${i.nombre}${i.cantidad!=null?' · '+String(Math.round(Number(i.cantidad)*1000)/1000).replace('.',','):''}${i.unidad?' '+i.unidad:''}${fuentesTexto(i)?' — '+fuentesTexto(i):''}`).join('\n');
  overlay.querySelector('#compra-copiar').onclick=async()=>{const text=textoLista();try{await navigator.clipboard.writeText(text);alert('Lista copiada.');}catch(_){prompt('Copia la lista:',text);}};
  overlay.querySelector('#compra-compartir').onclick=async()=>{const text=textoLista();try{if(navigator.share)await navigator.share({title:'Lista de la compra · Recueil',text});else{await navigator.clipboard.writeText(text);alert('Lista copiada para compartir.');}}catch(err){if(err?.name!=='AbortError')prompt('Copia la lista para compartir:',text);}};
  overlay.querySelector('#compra-imprimir').onclick=()=>window.print();
  overlay.querySelector('#compra-limpiar').onclick=async()=>{
    if(!items.length)return;
    if(!confirm('¿Vaciar toda la lista de la compra? Esta acción no se puede deshacer desde la lista.'))return;
    const boton=overlay.querySelector('#compra-limpiar');
    boton.disabled=true;
    try{
      await ejecutarTransaccion('compra','readwrite',tx=>tx.objectStore('compra').clear());
      items.length=0;
      render();
    }catch(err){
      alert('No se pudo vaciar la lista. No se han confirmado cambios: '+(err?.message||'error desconocido'));
    }finally{
      if(boton.isConnected)boton.disabled=false;
    }
  };
}


/* ---------- Copias de seguridad ---------- */
function hashSimple(texto) {
  let h = 2166136261;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}
function esRecetaImportable(r, base) {
  if (!r || typeof r !== 'object' || Array.isArray(r) || r.id == null ||
      String(r.id) !== String(base.id) || typeof r.titulo !== 'string' || !r.titulo.trim()) return false;
  if (Object.prototype.hasOwnProperty.call(base, 'volumen') && typeof r.volumen !== 'string') return false;
  if (Object.prototype.hasOwnProperty.call(base, 'categoria') && typeof r.categoria !== 'string') return false;
  if (Object.prototype.hasOwnProperty.call(base, 'ingredientes') && !Array.isArray(r.ingredientes)) return false;
  if (Object.prototype.hasOwnProperty.call(base, 'pasos') && !Array.isArray(r.pasos)) return false;
  if (Object.prototype.hasOwnProperty.call(r, 'etiquetas') && !Array.isArray(r.etiquetas)) return false;
  if (Object.prototype.hasOwnProperty.call(r, 'alergenos') && !Array.isArray(r.alergenos)) return false;
  if (Object.prototype.hasOwnProperty.call(r, 'imagenes') && !Array.isArray(r.imagenes)) return false;
  if (Object.prototype.hasOwnProperty.call(r, 'notas') && typeof r.notas !== 'string' && !Array.isArray(r.notas)) return false;
  if (r.ingredientes && r.ingredientes.some(i => i == null || (typeof i === 'object' && Array.isArray(i)) || (typeof i !== 'object' && typeof i !== 'string'))) return false;
  if (r.pasos && r.pasos.some(p => p == null || (typeof p === 'object' && Array.isArray(p)) || (typeof p !== 'object' && typeof p !== 'string'))) return false;
  if (Object.prototype.hasOwnProperty.call(r, 'imagen') && typeof r.imagen !== 'string') return false;
  if (Object.prototype.hasOwnProperty.call(r, 'raciones') && r.raciones != null && (!Number.isFinite(Number(r.raciones)) || Number(r.raciones) < 0)) return false;
  return true;
}
async function importarJSON(e) {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    await cargaCatalogoCompleta;
    if (file.size > 50 * 1024 * 1024) throw new Error('El archivo supera el límite de 50 MB.');
    const parsed = JSON.parse(await file.text());
    const backup = parsed;
    const entrantes = backup?.recetas;
    if (!backup || Array.isArray(backup) || !Array.isArray(entrantes) || !entrantes.length ||
        (backup.schemaVersion != null && ![1, 2].includes(Number(backup.schemaVersion))) ||
        !entrantes.every(r => r && typeof r === 'object' && !Array.isArray(r) && r.id != null && typeof r.titulo === 'string')) {
      throw new Error('El archivo no parece una copia de seguridad válida de Recueil. No importes directamente recipes.json; utiliza una copia generada desde la aplicación.');
    }
    if (backup.integrity?.algorithm === 'SHA-256') {
      if (!backup.integrity.digest || !globalThis.crypto?.subtle) throw new Error('No se puede verificar la integridad SHA-256 de esta copia en este navegador.');
      const { integrity, ...contenido } = backup;
      const digest = await calcularSHA256(JSON.stringify(contenido));
      if (digest !== backup.integrity.digest) throw new Error('La huella SHA-256 no coincide. El archivo puede estar incompleto o modificado; no se ha importado nada.');
    }
    // Copias antiguas: se descartan los campos retirados de la aplicación (fuente, procedencia, origen…).
    entrantes.forEach(limpiarObsoletos);
    const idsArchivo = new Set();
    for (const r of entrantes) {
      const id = String(r.id);
      if (idsArchivo.has(id)) throw new Error('El archivo contiene identificadores repetidos: ' + id);
      idsArchivo.add(id);
    }
    const bases = new Map(recetas.map(r => [String(r.id), r]));
    const desconocidas = entrantes.filter(r => !idsCatalogoBase.has(String(r.id)));
    const invalidas = entrantes.filter(r => {
      const base = bases.get(String(r.id));
      return !!base && !esRecetaImportable(r, base);
    });
    if (invalidas.length) throw new Error(`La copia contiene ${invalidas.length} recetas con estructuras no válidas. No se ha modificado ningún dato.`);
    const actuales = new Map(recetas.map(r => [String(r.id), r]));
    const cambios = entrantes.filter(r => {
      const id = String(r.id);
      return idsCatalogoBase.has(id) && actuales.has(id) && JSON.stringify(actuales.get(id)) !== JSON.stringify(r);
    });
    const iguales = entrantes.length - desconocidas.length - cambios.length;
    const comprasEntrantes = Array.isArray(backup.compra) ? backup.compra.filter(item =>
      item?.id != null && typeof item.nombre === 'string' && item.nombre.trim() &&
      (item.cantidad == null || (Number.isFinite(Number(item.cantidad)) && Number(item.cantidad) >= 0)) &&
      (item.unidad == null || typeof item.unidad === 'string')
    ) : [];
    const referenciasEntrantes = Array.isArray(backup.referencias) ? backup.referencias.filter(x => x && x.id != null &&
      typeof x.baseHash === 'string' && /^(?:sha256|fnv):[a-f0-9]+$/i.test(x.baseHash) && idsCatalogoBase.has(String(x.id))) : [];
    const resumen = `Copia analizada:\n${entrantes.length} recetas revisadas.\n${cambios.length} recetas con cambios que se pueden restaurar.\n${iguales} recetas idénticas.\n${desconocidas.length} IDs ajenos al catálogo (se omitirán).\n${comprasEntrantes.length} productos de compra.\n\nLas recetas desconocidas nunca se crearán. Los productos con IDs en conflicto no sobrescribirán los existentes. ¿Continuar?`;
    if (!confirm(resumen)) return;
    try { await crearRespaldoAutomatico('Antes de importar una copia'); }
    catch (errRespaldo) { throw new Error('No se importó nada porque no se pudo crear el respaldo automático previo: ' + (errRespaldo?.message || errRespaldo)); }

    const fechaImportacion = new Date().toISOString();
    let resultado = { recetas: 0, compra: 0, notasPersonales: 0 };
    const notasEntrantes = Array.isArray(backup.notasPersonales) ? backup.notasPersonales.filter(n => n && n.id != null && typeof n.texto === 'string') : [];
    await ejecutarTransaccion(['recetas', 'compra', 'meta', 'notasPersonales'], 'readwrite', (tx, setResult) => {
      const storeRecetas = tx.objectStore('recetas');
      const storeMeta = tx.objectStore('meta');
      const storeCompra = tx.objectStore('compra');
      const storeNotas = tx.objectStore('notasPersonales');
      const reqCompra = storeCompra.getAll();
      let existentesCompra = [];
      const aplicar = () => {
        try {
          for (const nota of notasEntrantes) { storeNotas.put({ id: String(nota.id), texto: nota.texto, actualizado: nota.actualizado || fechaImportacion }); resultado.notasPersonales++; }
          for (const r of cambios) {
            const id = String(r.id);
            const base = bases.get(id);
            const previo = actuales.get(id);
            // Restaurar los campos de la copia sin eliminar campos adicionales locales ausentes en copias antiguas.
            storeRecetas.put(paraAlmacen({ ...clonarDato(previo), ...clonarDato(r), id: base.id }));
            resultado.recetas++;
            // Se recupera la huella de referencia de la copia solo si este dispositivo no tiene ya una propia.
            const ref = referenciasEntrantes.find(x => String(x.id) === id);
            if (ref) {
              const clave = 'base:' + id, pedirMeta = storeMeta.get(clave);
              pedirMeta.onsuccess = () => { if (!pedirMeta.result) storeMeta.put({ key: clave, id: base.id, baseHash: ref.baseHash, fecha: ref.fecha || fechaImportacion, restauradaDeCopia: true }); };
            }
          }
          const compraMap = new Map(existentesCompra.map(v => [String(v.id), v]));
          for (const item of comprasEntrantes) {
            const contenido = x => JSON.stringify({ nombre:x.nombre, cantidad:x.cantidad ?? null, unidad:x.unidad || '', comprado:!!x.comprado, receta:x.receta || '', grupo:x.grupo || '', tipo:x.tipo || '', origenes:x.origenes || [] });
            if ([...compraMap.values()].some(x => contenido(x) === contenido(item))) continue;
            const originalId = String(item.id);
            let id = originalId;
            if (compraMap.has(id)) id = `import-${hashSimple(originalId + contenido(item))}`;
            if (compraMap.has(id)) continue;
            const copia = { ...clonarDato(item), id };
            compraMap.set(id, copia);
            storeCompra.put(copia);
            resultado.compra++;
          }
          setResult(resultado);
        } catch (error) {
          try { tx.abort(); } catch (_) {}
        }
      };
      reqCompra.onerror = () => { try { tx.abort(); } catch (_) {} };
      reqCompra.onsuccess = () => { existentesCompra = reqCompra.result || []; aplicar(); };
    }).then(res => { if (res) resultado = res; });
    for (const r of cambios) {
      const base = bases.get(String(r.id));
      const indice = recetas.findIndex(x => String(x.id) === String(r.id));
      if (indice >= 0) recetas[indice] = { ...clonarDato(actuales.get(String(r.id))), ...clonarDato(r), id: base.id };
    }
    pintarFiltros();
    pintarPanel();
    pintarRejilla();
    if (actual) {
      const actualizada = recetas.find(x => String(x.id) === String(actual.id));
      if (actualizada) actual = actualizada;
    }
    alert(`Importación terminada.\nRecetas restauradas: ${resultado.recetas}.\nProductos de compra añadidos: ${resultado.compra}.\nNotas personales restauradas: ${resultado.notasPersonales}.\nIDs ajenos omitidos: ${desconocidas.length}.\nNo se ha creado ni eliminado ninguna receta.`);
  } catch (err) {
    console.error('Recueil: importación cancelada o fallida.', err);
    alert('No se pudo importar la copia: ' + (err?.message || err));
  }
}
/* ---------- Datos, sincronización preparada y uso sin conexión ---------- */
// Las ediciones no se envían a GitHub (solo la eliminación de recetas, ver más abajo). Esta sección compara el catálogo del repositorio con los cambios locales,
// detecta conflictos (el catálogo cambió después de editar aquí) y genera un recipes.json listo para subir manualmente.
const huellasCatalogoSesion = new Map();
async function huellaCatalogoSesion(id, algoritmo) {
  const clave = `${id}::${algoritmo || 'sha256'}`;
  if (!huellasCatalogoSesion.has(clave)) huellasCatalogoSesion.set(clave, huella(catalogoCrudo.get(String(id)) || '', algoritmo));
  return huellasCatalogoSesion.get(clave);
}
async function calcularEstadoSync() {
  await cargaCatalogoCompleta;
  const [locales, metas] = await Promise.all([dbAll('recetas'), dbAll('meta')]);
  const metaPorId = new Map(metas.filter(m => m && m.id != null && String(m.key).startsWith('base:')).map(m => [String(m.id), m]));
  const items = [];
  let sinComprobar = 0;
  for (const local of locales) {
    const id = String(local?.id);
    if (!idsCatalogoBase.has(id)) continue;
    const base = catalogoBase.get(id);
    const receta = { ...base, ...desdeAlmacen(local), id: base.id };
    const cambios = resumirCambiosReceta(base, receta);
    if (!cambios.length) continue;
    let conflicto = false;
    let meta = metaPorId.get(id);
    let referenciaPendiente = false;
    if (!meta || typeof meta.baseHash !== 'string' || !/^(?:sha256|fnv):[a-f0-9]+$/i.test(meta.baseHash)) {
      // Las ediciones antiguas sin una huella válida no permiten reconstruir con seguridad la referencia original.
      referenciaPendiente = true;
    } else {
      const alg = meta.baseHash.split(':')[0];
      const h = await huellaCatalogoSesion(id, alg);
      if (h === null) sinComprobar++; else conflicto = h !== meta.baseHash;
    }
    items.push({ id, receta, base, cambios, conflicto, referenciaPendiente });
  }
  items.sort((a, b) => Number(b.conflicto) - Number(a.conflicto) || es(a.receta.titulo, b.receta.titulo));
  return { items, sinComprobar, total: idsCatalogoBase.size };
}
async function guardarImagenesOffline(alProgresar) {
  if (!('caches' in window)) throw new Error('Este navegador no permite guardar archivos para uso sin conexión.');
  // Caché propia que lee sw.js: no se recorta como la de fotos vistas ni se borra al actualizar la aplicación.
  const cache = await caches.open('recueil-offline-v1');
  const rutas = [...new Set(recetas.flatMap(r => [r.imagen, ...(Array.isArray(r.imagenes) ? r.imagenes : [])])
    .filter(x => typeof x === 'string' && x && !/^[a-z][a-z0-9+.-]*:/i.test(x)))];
  const r = { total: rutas.length, guardadas: 0, yaGuardadas: 0, noEncontradas: 0, errores: 0, procesadas: 0 };
  // Se guarda lo que la aplicación muestra primero (la variante WebP); el original solo si esa variante no existe.
  const traer = async url => {
    try {
      const resp = await fetch(url, { cache: 'reload' });
      const tipo = resp.headers.get('content-type') || '';
      if (resp.ok && resp.type === 'basic' && (!tipo || tipo.startsWith('image/'))) { await cache.put(url, resp); return 'ok'; }
      return resp.status === 404 ? '404' : 'error';
    } catch (_) { return 'error'; }
  };
  let cursor = 0;
  const trabajador = async () => {
    while (cursor < rutas.length) {
      const ruta = rutas[cursor++];
      try {
        const original = new URL(ruta, location.href).href;
        const w = rutaWebP(ruta), webp = w ? new URL(w, location.href).href : null;
        // La miniatura de tarjetas y listas también se guarda (si existe), para que sin conexión se vea el catálogo entero.
        const m = rutaMiniatura(ruta), mini = m ? new URL(m, location.href).href : null;
        if (mini && !(await cache.match(mini))) await traer(mini);
        if ((webp && await cache.match(webp)) || await cache.match(original)) r.yaGuardadas++;
        else {
          let estado = webp ? await traer(webp) : '404';
          if (estado === '404') estado = await traer(original);
          if (estado === 'ok') r.guardadas++; else if (estado === '404') r.noEncontradas++; else r.errores++;
        }
      } catch (_) { r.errores++; }
      r.procesadas++;
      if (alProgresar) alProgresar(r);
    }
  };
  await Promise.all([trabajador(), trabajador(), trabajador(), trabajador()]);
  return r;
}

async function mostrarDatos() {
  const focoPrevio = document.activeElement;
  const overlay = document.createElement('div');
  overlay.className = 'panel datos-overlay'; overlay.style.zIndex = '45';
  overlay.innerHTML = `<div class="velo"></div><section class="hoja-filtros datos-dialog" role="dialog" aria-modal="true" aria-label="Datos y sincronización"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Datos y sincronización</h3><i></i></div><p class="compra-intro">Con GitHub conectado, tus ediciones se publican al guardar.</p><div id="datos-estado" aria-live="polite"><p class="dlg-texto">Comprobando…</p></div><div id="datos-detalle" class="historial-comparacion" aria-live="polite"></div><div class="datos-lista"><button id="datos-copia" class="datos-fila" type="button"><b>Descargar copia completa</b><small>Recetas editadas y lista de la compra, para restaurarlas.</small></button><button id="datos-github" class="datos-fila" type="button"><b>Sincronización con GitHub <span id="datos-gh-chip" class="gh-chip"></span></b><small>Publica tus ediciones y elimina recetas directamente en el repositorio.</small></button><button id="datos-imagenes" class="datos-fila" type="button"><b>Guardar fotografías sin conexión</b><small>Descarga todas las fotos para verlas sin internet.</small></button></div><p id="datos-imagenes-estado" class="dlg-texto" aria-live="polite"></p><p id="datos-persist" class="dlg-texto"></p><div class="sec"><i></i><h3>Respaldos automáticos</h3><i></i></div><p class="compra-intro">Se guarda uno antes de cada importación (los 3 últimos).</p><div id="datos-respaldos"></div></div><div class="pie-filtros"><button class="texto" id="datos-cerrar" type="button">Cerrar</button></div></section>`;
  document.body.append(overlay);
  const alTeclear = ev => { if (ev.key === 'Escape') { const ds=[...document.querySelectorAll('[role="dialog"]')].filter(el=>el.getClientRects().length); if(ds[ds.length-1]!==overlay.querySelector('[role="dialog"]'))return; ev.preventDefault(); cerrar(); } };
  let restaurarAccesibilidad=()=>{};
  const cerrar = () => { restaurarAccesibilidad(); overlay.remove(); removeEventListener('keydown', alTeclear); if (focoPrevio && focoPrevio.focus) focoPrevio.focus(); };
  addEventListener('keydown', alTeclear);
  restaurarAccesibilidad=activarDialogoAccesible(overlay,cerrar);
  overlay.querySelector('.velo').onclick = cerrar;
  overlay.querySelector('#datos-cerrar').onclick = cerrar;
  overlay.querySelector('#datos-cerrar').focus();
  const estado = overlay.querySelector('#datos-estado'), detalle = overlay.querySelector('#datos-detalle');
  const fechaTxt = v => { const d = new Date(v); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('es-ES'); };
  let datos = { items: [] };
  const pintarCambios = cambios => `<div class="historial-cambios">${cambios.slice(0, 60).map(c => `<article class="historial-cambio"><strong>${esc(etiquetaCampoHistorial(c.campo))}</strong><div class="historial-valores"><div><small>${c.añadido ? 'No existía' : 'Catálogo'}</small><p>${esc(textoValorHistorial(c.antes).slice(0, 500))}</p></div><div><small>${c.eliminado ? 'Ya no existe' : 'Local'}</small><p>${esc(textoValorHistorial(c.despues).slice(0, 500))}</p></div></div></article>`).join('')}</div>${cambios.length > 60 ? '<p class="historial-mas">Se muestran los primeros 60 cambios.</p>' : ''}`;
  const pintarEstado = async () => {
    try { datos = await calcularEstadoSync(); }
    catch (err) { estado.innerHTML = `<p class="dlg-texto">No se pudo comprobar el estado: ${esc(err.message)}</p>`; return; }
    const RG = globalThis.RecueilGitHub;
    for (const x of datos.items) {   // ¿ya enviada a GitHub y a la espera de que GitHub Pages la muestre?
      try { const { ultima } = await estadoPublicacion(x.id); x.enEspera = !!ultima && RG.canonico(ultima) === RG.canonico(recetaParaRepositorio(x.receta)); } catch (_) { x.enEspera = false; }
    }
    const conflictos = datos.items.filter(x => x.conflicto).length;
    const sinPublicar = datos.items.filter(x => !x.enEspera).length;
    const publicables = github && github.conectado() && datos.items.some(x => !x.conflicto && !x.referenciaPendiente && !x.enEspera);
    const pendientes = datos.items.filter(x => x.referenciaPendiente).length;
    const resumen = `${datos.total} recetas en el catálogo · ${sinPublicar ? sinPublicar + ' sin publicar' : 'todo publicado'}${conflictos ? ` · <b>${conflictos} en conflicto</b>` : ''}`;
    estado.innerHTML = `<p class="datos-resumen">${resumen}</p>` + (pendientes ? `<p class="aviso-referencia-antigua" role="note">${pendientes} receta(s) con cambios anteriores a la actualización 08, sin huella de referencia: no se puede saber si el catálogo cambió antes. Revisa la comparación y adopta la referencia solo si todo es correcto.</p>` : '') + (datos.sinComprobar ? '<p class="dlg-texto">En este navegador no se puede comprobar si el catálogo cambió (falta SHA-256).</p>' : '') +
      (datos.items.length ? datos.items.map(x => `<article class="fila-historial-avanzada" data-id="${esc(x.id)}"><div class="fila-historial-info"><span class="historial-kicker">${x.conflicto ? 'CONFLICTO: EL CATÁLOGO CAMBIÓ DESPUÉS DE TU EDICIÓN' : (x.enEspera ? 'PUBLICADA · GITHUB PAGES LA MOSTRARÁ EN UNOS MINUTOS' : conflictoConGitHub.has(x.id) ? 'GITHUB TIENE UNA VERSIÓN MÁS RECIENTE' : 'PENDIENTE DE PUBLICAR')}</span><strong>${esc(x.receta.titulo)}</strong><small>${x.cambios.length} ${x.cambios.length === 1 ? 'campo' : 'campos'}${x.receta.fechaActualizacion ? ' · ' + esc(fechaTxt(x.receta.fechaActualizacion)) : ''}</small></div><div class="fila-historial-acciones"><button class="texto" type="button" data-ver="${esc(x.id)}">Ver cambios</button>${x.referenciaPendiente ? `<button class="texto" type="button" data-adoptar="${esc(x.id)}" ${revisadasLegacy.has(x.id)?'':'disabled'}>Adoptar referencia tras revisar</button>` : ''}${x.conflicto ? `<button class="texto" type="button" data-resolver="${esc(x.id)}">Resolver campo a campo</button><button class="texto" type="button" data-conservar="${esc(x.id)}">Conservar la mía</button><button class="texto" type="button" data-catalogo="${esc(x.id)}">Usar catálogo</button>` : ''}</div></article>`).join('') : '<p class="dlg-texto">Todo está publicado: no hay cambios locales.</p>') +
      (publicables ? '<button id="datos-publicar" class="datos-fila" type="button"><b>Publicar ahora</b><small>Envía a GitHub las ediciones pendientes.</small></button>' : '');
  };
  estado.onclick = async ev => {
    const publicar = ev.target.closest('#datos-publicar');
    if (publicar) {
      publicar.disabled = true;
      const r = await publicarPendientes();
      detalle.innerHTML = `<p class="dlg-texto">${r.publicadas ? 'Publicadas en GitHub: ' + r.publicadas + '.' : 'No se ha publicado nada.'}${r.conflictos ? ' ' + r.conflictos + ' con una versión más reciente en GitHub.' : ''}${r.error ? ' ' + esc(r.error) : ''}</p>`;
      await pintarEstado(); return;
    }
    const ver = ev.target.closest('[data-ver]');
    const conservar = ev.target.closest('[data-conservar]');
    const usarCat = ev.target.closest('[data-catalogo]');
    const adoptar = ev.target.closest('[data-adoptar]');
    const resolver = ev.target.closest('[data-resolver]');
    const item = id => datos.items.find(x => x.id === id);
    if (adoptar) {
      const x=item(adoptar.dataset.adoptar); if(!x || !x.referenciaPendiente || !revisadasLegacy.has(x.id)) return;
      if(!confirm('Has revisado la comparación con el catálogo actual. Se guardará ahora su huella como referencia para futuras detecciones. Esto no modifica la receta. ¿Continuar?')) return;
      try {
        const hash=await huellaCatalogoSesion(x.id);
        if(hash===null) throw new Error('Este navegador no permite calcular SHA-256; no se ha adoptado la referencia.');
        await dbPut('meta',{key:'base:'+x.id,id:x.id,baseHash:hash,fecha:new Date().toISOString(),adoptadaTrasRevision:true});
        detalle.innerHTML='<p class="dlg-texto">Referencia adoptada. Las futuras modificaciones del catálogo podrán compararse con esta huella.</p>';
        await pintarEstado();
      } catch(err){alert('No se pudo adoptar la referencia: '+err.message);}
    } else if (resolver) {
      const x=item(resolver.dataset.resolver); if(!x || !x.conflicto) return;
      // La resolución se ofrece por campos de primer nivel; los arrays (ingredientes/pasos) se mantienen como unidades completas para evitar desplazar índices.
      const campos=[...new Set(x.cambios.map(c=>c.campo.split(/[.[]/)[0]))].map(campo=>({
        campo, antes:x.base[campo], despues:x.receta[campo],
        existeAntes:Object.prototype.hasOwnProperty.call(x.base,campo),
        existeDespues:Object.prototype.hasOwnProperty.call(x.receta,campo)
      }));
      detalle.innerHTML=`<div class="historial-comparacion-head"><div><span class="historial-kicker">RESOLUCIÓN MANUAL</span><h4>${esc(x.receta.titulo)}</h4><p>Elige por campo qué versión conservar. Ingredientes, pasos y otros arrays se resuelven como un campo completo. No se guardará nada hasta confirmar.</p></div></div><form id="datos-resolver-form"><div class="historial-cambios">${campos.map(c=>`<article class="historial-cambio"><strong>${esc(etiquetaCampoHistorial(c.campo))}</strong><div class="historial-valores"><div><small>Catálogo</small><p>${esc(textoValorHistorial(c.antes).slice(0,500))}</p></div><div><small>Local</small><p>${esc(textoValorHistorial(c.despues).slice(0,500))}</p></div></div><label class="editor-field">Conservar <select data-field-choice="${esc(c.campo)}"><option value="local" selected>Mi versión local</option><option value="catalogo">Valor del catálogo</option></select></label></article>`).join('')}</div><div class="datos-acciones"><button class="boton" type="submit">Guardar resolución</button></div></form>`;
      detalle.querySelector('#datos-resolver-form').onsubmit=async e=>{
        e.preventDefault();
        if(!confirm('Se guardará la combinación elegida. ¿Aplicar la resolución?'))return;
        try{
          const resultado=clonarDato(x.receta);
          detalle.querySelectorAll('[data-field-choice]').forEach(sel=>{
            if(sel.value!=='catalogo')return;
            const cambio=campos.find(c=>c.campo===sel.dataset.fieldChoice);
            if(!cambio)return;
            if(cambio.existeAntes) resultado[cambio.campo]=clonarDato(cambio.antes);
            else delete resultado[cambio.campo];
          });
          resultado.id=x.base.id;
          await guardarRecetaLocal(resultado,x.receta);
          await dbPut('meta',{key:'base:'+x.id,id:x.id,baseHash:await huellaCatalogoSesion(x.id),fecha:new Date().toISOString(),resueltaManualmente:true});
          detalle.innerHTML='<p class="dlg-texto">Resolución guardada en el dispositivo.</p>';
          refrescarTrasGuardar(x.id);
          await pintarEstado();
        }catch(err){alert('No se pudo guardar la resolución: '+err.message);}
      };
      detalle.scrollIntoView({behavior:'smooth',block:'nearest'});
    } else if (ver) {
      const x = item(ver.dataset.ver); if (!x) return;
      if(x.referenciaPendiente){
        revisadasLegacy.add(x.id);
        estado.querySelectorAll('[data-adoptar]').forEach(b=>{if(b.dataset.adoptar===x.id)b.disabled=false;});
      }
      detalle.innerHTML = `<div class="historial-comparacion-head"><div><span class="historial-kicker">${x.conflicto ? 'DIFERENCIAS CON EL CATÁLOGO ACTUAL' : 'CAMBIOS RESPECTO AL CATÁLOGO'}</span><h4>${esc(x.receta.titulo)}</h4></div><span class="historial-total">${x.cambios.length} ${x.cambios.length === 1 ? 'cambio' : 'cambios'}</span></div>${pintarCambios(x.cambios)}`;
      detalle.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (conservar) {
      const x = item(conservar.dataset.conservar); if (!x) return;
      if (!confirm('Se conservará tu versión y se tomará el catálogo actual como nueva referencia. No se modifica ninguna receta. ¿Continuar?')) return;
      try { await dbPut('meta', { key: 'base:' + x.id, id: x.id, baseHash: await huellaCatalogoSesion(x.id), fecha: new Date().toISOString() }); detalle.innerHTML = ''; await pintarEstado(); }
      catch (err) { alert('No se pudo registrar la decisión: ' + err.message); }
    } else if (usarCat) {
      const x = item(usarCat.dataset.catalogo); if (!x) return;
      if (!confirm('Se usará la versión del catálogo. Tu versión actual se descartará. ¿Continuar?')) return;
      try {
        const actualReceta = recetas.find(r => String(r.id) === x.id);
        await guardarRecetaLocal(clonarDato(x.base), actualReceta);
        await dbPut('meta', { key: 'base:' + x.id, id: x.id, baseHash: await huellaCatalogoSesion(x.id), fecha: new Date().toISOString() });
        detalle.innerHTML = ''; refrescarTrasGuardar(x.id); await pintarEstado();
      } catch (err) { alert('No se pudo aplicar el catálogo: ' + err.message); }
    }
  };
  overlay.querySelector('#datos-copia').onclick = exportarJSON;
  overlay.querySelector('#datos-github').onclick = mostrarGitHub;
  const chipGH = overlay.querySelector('#datos-gh-chip');
  const pintarChipGH = () => { if (!overlay.isConnected) { bajaChipGH(); return; } const i = infoEstadoGH(); chipGH.className = 'gh-chip ' + i.clase; chipGH.textContent = i.corto; };
  const bajaChipGH = alEstadoGH(pintarChipGH);
  pintarChipGH();
  if (github && github.conectado() && estadoGitHub !== 'ok' && estadoGitHub !== 'comprobando') comprobarConexionGH();
  const botonImg = overlay.querySelector('#datos-imagenes'), estadoImg = overlay.querySelector('#datos-imagenes-estado');
  botonImg.onclick = async () => {
    botonImg.disabled = true; estadoImg.textContent = 'Guardando…';
    try {
      const r = await guardarImagenesOffline(p => { estadoImg.textContent = `Guardando… ${p.procesadas} de ${p.total}`; });
      estadoImg.textContent = `Listo: ${r.guardadas} guardadas, ${r.yaGuardadas} que ya estaban${r.noEncontradas ? `, ${r.noEncontradas} no existen en el repositorio` : ''}${r.errores ? `, ${r.errores} con error de red` : ''}.`;
    } catch (err) { estadoImg.textContent = 'No se pudo completar: ' + (err?.message || err); }
    botonImg.disabled = false;
  };
  try {
    if (navigator.storage?.persist) {
      const ya = await navigator.storage.persisted();
      const ok = ya || await navigator.storage.persist();
      overlay.querySelector('#datos-persist').textContent = ok ? 'Almacenamiento protegido: el navegador no borrará tus cambios.' : 'Sin almacenamiento protegido: haz copias de vez en cuando.';
    }
  } catch (_) {}
  const pintarRespaldos = async () => {
    const lista = (await dbAll('respaldos')).sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    overlay.querySelector('#datos-respaldos').innerHTML = lista.length ? lista.map(x => `<article class="fila-historial-avanzada"><div class="fila-historial-info"><strong>${esc(fechaTxt(x.fecha))}</strong><small>${esc(x.motivo || 'Respaldo')} · ${x.recetas} recetas</small></div><div class="fila-historial-acciones"><button class="texto" type="button" data-bajar="${esc(x.key)}">Descargar</button></div></article>`).join('') : '<p class="dlg-texto">Todavía no hay respaldos automáticos.</p>';
  };
  overlay.querySelector('#datos-respaldos').onclick = async ev => {
    const b = ev.target.closest('[data-bajar]'); if (!b) return;
    const x = (await dbAll('respaldos')).find(v => v.key === b.dataset.bajar);
    if (x) descargarTexto('recueil-respaldo-' + x.fecha.slice(0, 19).replace(/[:T]/g, '-') + '.json', x.texto);
  };
  await pintarEstado();
  try { await pintarRespaldos(); } catch (_) {}
}


/* ---------- Eliminación de recetas y sincronización con GitHub ---------- */
// La eliminación es real: se borra de recipes.json y del repositorio de GitHub (un único commit) y de este dispositivo.
// El token se pide en pantalla, vive solo en la memoria del módulo github-sync.js y nunca se guarda en ningún almacenamiento.
const GH_REPO = { owner: 'GeTSxNT9', repo: 'Recueil', rama: 'main' };
const github = globalThis.RecueilGitHub ? globalThis.RecueilGitHub.crearCliente(GH_REPO) : null;

/* ---------- Conexión con GitHub: se mantiene hasta que se pulse «Desconectar» ---------- */
// El token se guarda cifrado (AES-GCM con una clave no extraíble de WebCrypto) en una base IndexedDB propia, separada de los datos de la app:
// no entra en las copias que se descargan ni se ve en claro en las herramientas del navegador.
const BD_CONEXION = 'recueil-conexion';
function bdConexion(modo, fn) {
  return new Promise((ok, no) => {
    const q = indexedDB.open(BD_CONEXION, 1);
    q.onupgradeneeded = () => q.result.createObjectStore('k');
    q.onerror = () => no(q.error);
    q.onsuccess = () => {
      const bd = q.result; let res;
      const tx = bd.transaction('k', modo);
      tx.oncomplete = () => { bd.close(); ok(res); };
      tx.onerror = tx.onabort = () => { bd.close(); no(tx.error || new Error('transacción cancelada')); };
      const r = fn(tx.objectStore('k'));
      if (r && 'onsuccess' in r) r.onsuccess = () => { res = r.result; };
    };
  });
}
const conexionSoportada = () => !!(globalThis.indexedDB && globalThis.crypto && crypto.subtle);
async function guardarConexionGH(token) {
  if (!conexionSoportada()) return false;
  try {
    const clave = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cif = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, clave, new TextEncoder().encode(token));
    await bdConexion('readwrite', st => st.put({ clave, iv, cif, repo: GH_REPO.owner + '/' + GH_REPO.repo, fecha: new Date().toISOString() }, 'github'));
    return true;
  } catch (_) { return false; }
}
async function leerConexionGH() {
  if (!conexionSoportada()) return null;
  try {
    const r = await bdConexion('readonly', st => st.get('github'));
    if (!r || r.repo !== GH_REPO.owner + '/' + GH_REPO.repo) return null;
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv }, r.clave, r.cif));
  } catch (_) { return null; }
}
async function borrarConexionGH() { try { await bdConexion('readwrite', st => st.delete('github')); return true; } catch (_) { return false; } }

let estadoGitHub = 'no', detalleGitHub = '', conexionPersistente = true;   // estados: no | comprobando | ok | sin-red | invalido
const oyentesGH = new Set();
function fijarEstadoGH(estado, detalle = '') {
  estadoGitHub = estado; detalleGitHub = detalle;
  [...oyentesGH].forEach(f => { try { f(); } catch (_) {} });
}
const alEstadoGH = f => { oyentesGH.add(f); return () => oyentesGH.delete(f); };
function infoEstadoGH() {
  switch (estadoGitHub) {
    case 'ok': return { clase: 'gh-ok', corto: 'Conectado', largo: 'Conectado' };
    case 'comprobando': return { clase: 'gh-ok', corto: 'Conectado', largo: 'Conectado · comprobando con GitHub…' };
    case 'sin-red': return { clase: 'gh-aviso', corto: 'Conectado', largo: 'Conectado · sin conexión para comprobarlo ahora' };
    case 'invalido': return { clase: 'gh-error', corto: 'Token no válido', largo: 'El token guardado no funciona' };
    default: return { clase: 'gh-no', corto: 'No conectado', largo: 'No conectado' };
  }
}
async function comprobarConexionGH() {
  if (!github || !github.conectado()) return;
  fijarEstadoGH('comprobando');
  try { await github.verificar(); fijarEstadoGH('ok'); }
  catch (e) { const c = e && e.codigo; fijarEstadoGH(c === 'token' || c === 'permisos' ? 'invalido' : 'sin-red', mensajeGH(e)); }
}
async function conectadoGH(token) {   // se llama tras conectar con éxito: la conexión queda guardada
  conexionPersistente = await guardarConexionGH(token);
  fijarEstadoGH('ok');
  publicarPendientes();   // las ediciones guardadas sin conexión o sin token se publican ahora
}
async function desconectarGH() {
  if (github) github.desconectar();   // el token deja de estar en memoria pase lo que pase
  const borrado = await borrarConexionGH();
  conexionPersistente = true;
  fijarEstadoGH('no');
  // Si el navegador no deja borrar la copia cifrada, la conexión volvería al recargar: se avisa en vez de dar la desconexión por completa.
  if (!borrado) alert('Se ha desconectado en esta sesión, pero el navegador no ha permitido borrar el token guardado (cifrado) y podría reconectarse al recargar. Revoca el token en GitHub (Settings → Developer settings → Fine-grained tokens) para anularlo.');
  return borrado;
}
async function restaurarConexionGH() {
  if (!github) return;
  const t = await leerConexionGH();
  if (!t || !github.restaurar(t)) return;
  await comprobarConexionGH();
}
addEventListener('online', () => { (estadoGitHub === 'sin-red' ? comprobarConexionGH() : Promise.resolve()).then(publicarPendientes); });
restaurarConexionGH().then(publicarPendientes);
actualizarBadgeCompra();
const TUMBA_DIAS = 7;

// GitHub Pages tarda en publicar el nuevo recipes.json (y los navegadores pueden guardarlo unos minutos).
// Mientras tanto, una marca local impide que la receta eliminada vuelva a aparecer al recargar.
async function ocultarEliminadas(data) {
  let metas = [];
  try {
    metas = await Promise.race([dbAll('meta'), new Promise((_, no) => setTimeout(() => no(new Error('tiempo')), 2500))]);
  } catch (_) { return data; }
  const tumbas = (metas || []).filter(m => m && typeof m.key === 'string' && m.key.startsWith('eliminada:'));
  if (!tumbas.length) return data;
  const presentes = new Set(data.filter(r => r && r.id != null).map(r => String(r.id)));
  const ocultas = new Set();
  for (const t of tumbas) {
    const caducada = !(Date.now() - new Date(t.fecha).getTime() < TUMBA_DIAS * 86400000);
    // Se retira la marca cuando el catálogo publicado ya no contiene la receta (o si pasó demasiado tiempo).
    if (!presentes.has(String(t.id)) || caducada) dbDelete('meta', t.key).catch(() => {});
    else ocultas.add(String(t.id));
  }
  return ocultas.size ? data.filter(r => !(r && ocultas.has(String(r.id)))) : data;
}

function modalGH(clase, etiqueta, html) {
  const focoPrevio = document.activeElement;
  const overlay = document.createElement('div');
  overlay.className = 'panel ' + clase; overlay.style.zIndex = '60';
  overlay.innerHTML = `<div class="velo"></div><section class="hoja-filtros gh-dialog" role="dialog" aria-modal="true" aria-label="${esc(etiqueta)}">${html}</section>`;
  document.body.append(overlay);
  let restaurar = () => {}, ocupado = false;
  const alTeclear = ev => {
    if (ev.key !== 'Escape') return;
    const ds = [...document.querySelectorAll('[role="dialog"]')].filter(el => el.getClientRects().length);
    if (ds[ds.length - 1] !== overlay.querySelector('[role="dialog"]')) return;
    ev.preventDefault(); cerrarModal();
  };
  const cerrarModal = () => {
    if (ocupado) return;
    restaurar(); overlay.remove(); removeEventListener('keydown', alTeclear);
    if (focoPrevio && focoPrevio.focus) focoPrevio.focus();
  };
  addEventListener('keydown', alTeclear);
  restaurar = activarDialogoAccesible(overlay, cerrarModal);
  overlay.querySelector('.velo').onclick = cerrarModal;
  return { overlay, cerrar: cerrarModal, ocupado: v => { ocupado = v; } };
}
/* ---------- Ajustes (pestaña inferior): reúne lo que antes estaba en «Datos» y en el menú «···» ---------- */
function abrirAjustes() {
  const m = modalGH('ajustes-overlay', 'Ajustes', `<div class="cuerpo-filtros"><div class="sec"><i></i><h3>Ajustes</h3><i></i></div>
    <div class="aj-lista">
      <button id="aj-datos" class="aj-fila" type="button"><span>Datos y sincronización</span><i aria-hidden="true">›</i></button>
      <button id="aj-github" class="aj-fila" type="button"><span>Sincronización con GitHub <span id="aj-gh-chip" class="gh-chip"></span></span><i aria-hidden="true">›</i></button>
      <button id="aj-exportar" class="aj-fila" type="button"><span>Exportar</span><i aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"/></svg></i></button>
      <button id="aj-importar" class="aj-fila" type="button"><span>Importar copia</span><i aria-hidden="true"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19.5h14"/></svg></i></button>
      <button id="aj-tema" class="aj-fila" type="button"><span>Apariencia</span><span id="aj-tema-txt" class="aj-valor"></span></button>
    </div>
    <div class="datos-acciones"><button id="aj-cerrar" class="texto" type="button">Cerrar</button></div></div>`);
  const o = m.overlay;
  const pintar = () => {
    if (!o.isConnected) { baja(); return; }
    const i = infoEstadoGH(), chip = o.querySelector('#aj-gh-chip');
    chip.className = 'gh-chip ' + i.clase; chip.textContent = i.corto;
    o.querySelector('#aj-tema-txt').textContent = textoTema();
  };
  const baja = alEstadoGH(pintar);
  pintar();
  o.querySelector('#aj-datos').onclick = () => { m.cerrar(); mostrarDatos(); };
  o.querySelector('#aj-github').onclick = () => { m.cerrar(); mostrarGitHub(); };
  o.querySelector('#aj-exportar').onclick = () => { m.cerrar(); exportarJSON(); };
  o.querySelector('#aj-importar').onclick = () => { m.cerrar(); $('#archivo-importar').click(); };
  o.querySelector('#aj-tema').onclick = () => { alternarTema(); pintar(); };
  o.querySelector('#aj-cerrar').onclick = m.cerrar;
  o.querySelector('#aj-datos').focus();
}
// Mueve una clave conservando el orden de inserción (el orden de las recetas debe coincidir con el de recipes.json).
function reemplazarClave(coleccion, viejo, nuevo, transformar) {
  if (coleccion instanceof Set) { const v = [...coleccion]; coleccion.clear(); v.forEach(x => coleccion.add(x === viejo ? nuevo : x)); return; }
  const e = [...coleccion.entries()]; coleccion.clear();
  e.forEach(([k, v]) => (k === viejo ? coleccion.set(nuevo, transformar ? transformar(v) : v) : coleccion.set(k, v)));
}
// Tras renombrar una receta en GitHub (nuevo id y/o foto), este dispositivo debe quedar coherente: la edición local, la referencia del
// catálogo, la lista de la compra y las marcas de pasos/ingredientes pasan al id nuevo. Si algo falla antes de terminar,
// no se modifica nada de la memoria de la sesión (y la transacción de IndexedDB es atómica).
async function aplicarRenombrado(original, nuevo, res) {
  const viejo = String(original.id), nid = String(res.id);
  const cambiarRuta = x => (res.rutas && typeof x === 'string' && Object.prototype.hasOwnProperty.call(res.rutas, x) ? res.rutas[x] : (res.de && res.a && x === res.de ? res.a : x));
  nuevo.id = nid;
  if (typeof nuevo.imagen === 'string') nuevo.imagen = cambiarRuta(nuevo.imagen);
  if (Array.isArray(nuevo.imagenes)) nuevo.imagenes = nuevo.imagenes.map(cambiarRuta);
  const indice = recetas.findIndex(x => String(x.id) === viejo);
  if (indice < 0 || !esRecetaExistente(recetas[indice])) throw new Error('Operación bloqueada: solo se pueden modificar recetas que ya existen en el catálogo original.');
  if (viejo !== nid && recetas.some(x => String(x.id) === nid)) throw new Error('Ya existe otra receta con el identificador «' + nid + '» en este dispositivo.');
  // Referencia del catálogo tal como quedará cuando GitHub Pages publique el cambio.
  const crudoViejo = catalogoCrudo.get(viejo);
  let crudoNuevo;
  try {
    const o = JSON.parse(crudoViejo); o.id = nid;
    if (typeof o.imagen === 'string') o.imagen = cambiarRuta(o.imagen);
    if (Array.isArray(o.imagenes)) o.imagenes = o.imagenes.map(cambiarRuta);
    crudoNuevo = JSON.stringify(o);
  } catch (_) { throw new Error('No se pudo preparar la referencia del catálogo para la receta renombrada.'); }
  const metas = await dbAll('meta');
  const metaViejo = metas.find(m => m && m.key === 'base:' + viejo);
  const alg = metaViejo && typeof metaViejo.baseHash === 'string' ? metaViejo.baseHash.split(':')[0] : undefined;
  const hViejo = await huella(crudoViejo, alg), hNuevo = await huella(crudoNuevo, alg);
  const fecha = new Date().toISOString();
  const aGuardar = paraAlmacen(clonarDato(nuevo));
  // Si había un cambio pendiente respecto al catálogo (huella distinta), se conserva tal cual; si no, la huella nueva evita un falso conflicto.
  const nuevaBase = metaViejo
    ? { ...metaViejo, key: 'base:' + nid, id: nid, baseHash: metaViejo.baseHash === hViejo ? hNuevo : metaViejo.baseHash }
    : { key: 'base:' + nid, id: nid, baseHash: hNuevo, fecha };
  // Marca anti-desfase: mientras GitHub Pages sirva el catálogo anterior, la app aplica el cambio al leerlo (ver aplicarRenombradas).
  const alias = { key: 'renombrada:' + viejo, id: viejo, nuevoId: nid, imagenAntigua: res.de || null, imagenNueva: res.a || null, fecha, commit: res.commit || null };
  await ejecutarTransaccion(['recetas', 'meta', 'compra'], 'readwrite', tx => {
    const st = tx.objectStore('recetas');
    if (viejo !== nid) st.delete(viejo);
    st.put(aGuardar);
    const meta = tx.objectStore('meta');
    if (viejo !== nid) meta.delete('base:' + viejo);
    meta.put(nuevaBase); meta.put(alias);
    if (viejo !== nid) {
      const compra = tx.objectStore('compra'), pC = compra.getAll();
      pC.onsuccess = () => (pC.result || []).forEach(it => {
        if (!Array.isArray(it.origenes)) return;
        let tocado = false;
        const origenes = it.origenes.map(o => (o && typeof o.ref === 'string' && o.ref.startsWith(viejo + ':') ? (tocado = true, { ...o, ref: nid + o.ref.slice(viejo.length) }) : o));
        if (tocado) compra.put({ ...it, origenes });
      });
    }
  });
  const leidas = await dbAll('recetas');
  const guardada = leidas.find(x => String(x.id) === nid);
  if (!guardada || JSON.stringify(guardada) !== JSON.stringify(aGuardar) || (viejo !== nid && leidas.some(x => String(x.id) === viejo))) {
    throw new Error('La comprobación posterior al guardado ha fallado. La receta en pantalla no se ha modificado; vuelve a intentarlo.');
  }
  // A partir de aquí solo memoria de la sesión y marcas del navegador (no pueden fallar a medias de forma relevante).
  if (viejo !== nid) {
    try { for (const p of ['checks:', 'pasos:']) { const v = localStorage.getItem(p + viejo); if (v != null) { localStorage.setItem(p + nid, v); localStorage.removeItem(p + viejo); } } } catch (_) {}
  }
  const base = catalogoBase.get(viejo);
  if (base) { base.id = nid; if (typeof base.imagen === 'string') base.imagen = cambiarRuta(base.imagen); if (Array.isArray(base.imagenes)) base.imagenes = base.imagenes.map(cambiarRuta); }
  if (viejo !== nid) {
    reemplazarClave(idsCatalogoBase, viejo, nid); reemplazarClave(catalogoBase, viejo, nid);
    reemplazarClave(catalogoCrudo, viejo, nid); reemplazarClave(volumenBase, viejo, nid);
  }
  catalogoCrudo.set(nid, crudoNuevo);
  huellasCatalogoSesion.clear();
  const copiaNueva = clonarDato(nuevo);
  recetas[indice] = copiaNueva;
  if (actual && String(actual.id) === viejo) actual = copiaNueva;
  reconciliarMarcas(original, copiaNueva);
}

// El catálogo que sirve GitHub Pages puede ir uno o dos minutos por detrás de un renombrado: mientras tanto se aplica el cambio al leerlo,
// para que la app vea lo mismo que verá cuando se publique. La marca se retira sola cuando el catálogo publicado ya lo incluye.
async function aplicarRenombradas(data) {
  let metas = [];
  try {
    metas = await Promise.race([dbAll('meta'), new Promise((_, no) => setTimeout(() => no(new Error('tiempo')), 2500))]);
  } catch (_) { return data; }
  const marcas = (metas || []).filter(m => m && typeof m.key === 'string' && m.key.startsWith('renombrada:'));
  for (const a of marcas) {
    const caducada = !(Date.now() - new Date(a.fecha).getTime() < TUMBA_DIAS * 86400000);
    const idViejo = String(a.id), idNuevo = String(a.nuevoId ?? a.id);
    const cambiarRuta = x => (a.imagenAntigua && a.imagenNueva && x === a.imagenAntigua ? a.imagenNueva : x);
    const r = data.find(x => x && String(x.id) === idViejo);
    const publicada = idNuevo !== idViejo
      ? data.some(x => x && String(x.id) === idNuevo)
      : !!r && (!a.imagenNueva || r.imagen === a.imagenNueva || (Array.isArray(r.imagenes) && r.imagenes.includes(a.imagenNueva)));
    if (publicada || caducada || !r) { dbDelete('meta', a.key).catch(() => {}); continue; }
    if (idNuevo !== idViejo) r.id = idNuevo;
    if (typeof r.imagen === 'string') r.imagen = cambiarRuta(r.imagen);
    if (Array.isArray(r.imagenes)) r.imagenes = r.imagenes.map(cambiarRuta);
  }
  return data;
}


/* ---------- Publicación automática en GitHub ---------- */
// Cada edición guardada se publica en recipes.json con un único commit. Si no se puede (sin conexión, sin token, conflicto), la edición
// queda en este dispositivo y se publica sola en cuanto sea posible. Una edición local idéntica al catálogo publicado se retira sola.
function recetaParaRepositorio(r) {
  const cand = paraAlmacen(clonarDato(r));
  const orig = catalogoCrudo.has(String(r.id)) ? JSON.parse(catalogoCrudo.get(String(r.id))) : null;
  if (orig) {
    const perdidas = Object.keys(orig).filter(k => !CAMPOS_OBSOLETOS.includes(k) && !Object.prototype.hasOwnProperty.call(cand, k));
    if (perdidas.length) throw new Error(`La receta ${r.id} perdería campos (${perdidas.join(', ')}). No se publica para proteger los datos.`);
  }
  CAMPOS_OBSOLETOS.forEach(k => { delete cand[k]; });
  return cand;
}
// Versiones de GitHub sobre las que una edición es válida: el catálogo publicado y, si se envió una antes, la última versión enviada
// (GitHub Pages tarda uno o dos minutos en reflejarla).
async function estadoPublicacion(id) {
  const bases = [];
  if (catalogoCrudo.has(String(id))) bases.push(JSON.parse(catalogoCrudo.get(String(id))));
  let ultima = null;
  try {
    const m = (await dbAll('meta')).find(x => x && x.key === 'pub:' + id);
    if (m && typeof m.receta === 'string') { ultima = JSON.parse(m.receta); bases.push(ultima); }
  } catch (_) {}
  return { bases, ultima };
}
async function marcarPublicada(id, recetaRepo) {
  try { await dbPut('meta', { key: 'pub:' + id, id, receta: JSON.stringify(recetaRepo), fecha: new Date().toISOString() }); } catch (_) {}
}
const conflictoConGitHub = new Set();   // ediciones que GitHub no admitió porque la receta cambió allí (se resuelven en Datos)
let cadenaPublicacion = Promise.resolve({ publicadas: 0, conflictos: 0, error: null });
function publicarPendientes() {
  cadenaPublicacion = cadenaPublicacion.then(publicarPendientesAhora, publicarPendientesAhora);
  return cadenaPublicacion;
}
async function publicarPendientesAhora() {
  const r = { publicadas: 0, conflictos: 0, error: null };
  if (!github || !github.conectado() || estadoGitHub === 'invalido') return r;
  try {
    await cargaCatalogoCompleta;
    const { items } = await calcularEstadoSync();
    for (const it of items) {
      if (it.conflicto || it.referenciaPendiente) continue;
      let repo;
      try { repo = recetaParaRepositorio(it.receta); } catch (e) { r.error = e.message; continue; }
      const { bases, ultima } = await estadoPublicacion(it.id);
      if (ultima && globalThis.RecueilGitHub.canonico(ultima) === globalThis.RecueilGitHub.canonico(repo)) continue;   // ya enviada: solo falta que GitHub Pages la muestre
      try {
        const res = await github.guardarReceta({ id: it.id, receta: repo, bases });
        if (res.guardada) { await marcarPublicada(it.id, res.receta); conflictoConGitHub.delete(it.id); r.publicadas++; fijarEstadoGH('ok'); }
        else if (res.motivo === 'conflicto') { conflictoConGitHub.add(it.id); r.conflictos++; }
      } catch (e) {
        if (e && e.codigo === 'token') fijarEstadoGH('invalido', mensajeGH(e));
        r.error = mensajeGH(e); break;   // sin red, límite de GitHub, etc.: se reintenta más tarde
      }
    }
  } catch (e) { r.error = e && e.message; }
  return r;
}
// Retira las ediciones locales que ya coinciden con el catálogo publicado (y sus marcas). Devuelve los ids retirados.
async function limpiarPublicadas(locales) {
  const limpias = new Set();
  for (const local of locales) {
    if (!local || local.id == null || !idsCatalogoBase.has(String(local.id))) continue;
    const id = String(local.id), base = catalogoBase.get(id);
    if (!base || typeof local.titulo !== 'string') continue;
    if (resumirCambiosReceta(base, { ...base, ...desdeAlmacen(local), id: base.id }).length) continue;
    try {
      await ejecutarTransaccion(['recetas', 'meta'], 'readwrite', tx => {
        tx.objectStore('recetas').delete(local.id);
        tx.objectStore('meta').delete('base:' + id); tx.objectStore('meta').delete('pub:' + id);
      });
      limpias.add(id);
    } catch (_) {}
  }
  try {   // marcas de envío antiguas
    for (const m of await dbAll('meta')) if (m && String(m.key).startsWith('pub:') && !(Date.now() - new Date(m.fecha).getTime() < TUMBA_DIAS * 86400000)) dbDelete('meta', m.key).catch(() => {});
  } catch (_) {}
  return limpias;
}

/* ---------- Comparación catálogo ↔ versión local (Datos) ---------- */
const revisadasLegacy = new Set();   // ediciones antiguas cuya referencia se ha revisado en esta sesión
const CAMPOS_SIN_COMPARAR = new Set(['fechaActualizacion']);
function resumirCambiosReceta(base, receta) {
  const cambios = [], a = base || {}, b = receta || {};
  const tiene = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const objeto = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const recorrer = (campo, antes, despues) => {
    if (JSON.stringify(antes) === JSON.stringify(despues)) return;
    if (Array.isArray(antes) && Array.isArray(despues)) {
      for (let i = 0; i < Math.max(antes.length, despues.length); i++) {
        if (i >= antes.length) cambios.push({ campo: `${campo}[${i}]`, antes: undefined, despues: despues[i], añadido: true });
        else if (i >= despues.length) cambios.push({ campo: `${campo}[${i}]`, antes: antes[i], despues: undefined, eliminado: true });
        else recorrer(`${campo}[${i}]`, antes[i], despues[i]);
      }
    } else if (objeto(antes) && objeto(despues)) {
      for (const k of new Set([...Object.keys(antes), ...Object.keys(despues)])) {
        if (!tiene(antes, k)) cambios.push({ campo: `${campo}.${k}`, antes: undefined, despues: despues[k], añadido: true });
        else if (!tiene(despues, k)) cambios.push({ campo: `${campo}.${k}`, antes: antes[k], despues: undefined, eliminado: true });
        else recorrer(`${campo}.${k}`, antes[k], despues[k]);
      }
    } else cambios.push({ campo, antes, despues });
  };
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (CAMPOS_SIN_COMPARAR.has(k)) continue;
    if (!tiene(a, k)) cambios.push({ campo: k, antes: undefined, despues: b[k], añadido: true });
    else if (!tiene(b, k)) cambios.push({ campo: k, antes: a[k], despues: undefined, eliminado: true });
    else recorrer(k, a[k], b[k]);
  }
  return cambios;
}
const ETIQUETAS_CAMPO = { id: 'Identificador', titulo: 'Título', descripcion: 'Descripción', categoria: 'Categoría', volumen: 'Volumen', tipo: 'Tipo',
  imagen: 'Fotografía', imagenes: 'Fotografías', raciones: 'Raciones', racionesEstimadas: 'Raciones estimadas', racionesCalculadas: 'Raciones calculadas',
  etiquetas: 'Etiquetas', alergenos: 'Alérgenos', ingredientes: 'Ingredientes', pasos: 'Pasos', notas: 'Notas', fecha: 'Fecha' };
function etiquetaCampoHistorial(campo) {
  const c = String(campo ?? ''), top = c.split(/[.[]/)[0];
  const partes = [...c.slice(top.length).matchAll(/\[(\d+)\]|\.([^.[\]]+)/g)].map(m => (m[1] != null ? `n.º ${Number(m[1]) + 1}` : m[2]));
  return [ETIQUETAS_CAMPO[top] || top, ...partes].join(' · ');
}
function textoValorHistorial(v) {
  if (v === undefined || v === null) return '—';
  if (typeof v === 'string') return v.trim() === '' ? '(vacío)' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? v.map(textoValorHistorial).join(' · ') : '(vacío)';
  if (typeof v === 'object') {
    if (typeof v.grupo === 'string' && Object.keys(v).length === 1) return 'Grupo: ' + v.grupo;
    if (typeof v.nombre === 'string') return [v.cantidad, v.unidad, v.nombre, v.texto, v.gusto ? '(' + v.gusto + ')' : ''].filter(x => x !== undefined && x !== null && x !== '').join(' ');
    return JSON.stringify(v);
  }
  return String(v);
}
const mensajeGH = e => (globalThis.RecueilGitHub && e instanceof globalThis.RecueilGitHub.ErrorGitHub) ? e.message : 'Error inesperado. No se ha confirmado ningún cambio.';

function formularioToken(cont, alConectar) {
  cont.innerHTML = `<label class="campo">Token de acceso personal (fine-grained)<input id="gh-token" type="password" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="github_pat_…"></label><p id="gh-msg" class="dlg-texto" role="status" aria-live="polite"></p><div class="datos-acciones"><button id="gh-conectar" class="boton solido" type="button">Conectar</button></div>`;
  const campo = cont.querySelector('#gh-token'), msg = cont.querySelector('#gh-msg'), boton = cont.querySelector('#gh-conectar');
  const intentar = async () => {
    if (!campo.value.trim()) { msg.textContent = 'Introduce el token.'; return; }
    boton.disabled = true; msg.textContent = 'Comprobando con GitHub…';
    try {
      const tok = campo.value.trim();
      await github.conectar(tok);
      await conectadoGH(tok);
      campo.value = ''; msg.textContent = '';   // el token no permanece en pantalla
      alConectar();
    } catch (e) {
      campo.value = ''; msg.textContent = mensajeGH(e); boton.disabled = false;
    }
  };
  boton.onclick = intentar;
  campo.addEventListener('keydown', ev => { if (ev.key === 'Enter') { ev.preventDefault(); intentar(); } });
  campo.focus();
}

function mostrarGitHub() {
  if (!github) { alert('No se ha cargado github-sync.js. Recarga la aplicación.'); return; }
  const m = modalGH('github-overlay', 'Sincronización con GitHub', `<div class="cuerpo-filtros"><div class="sec"><i></i><h3>Sincronización con GitHub</h3><i></i></div>
    <p class="compra-intro">Conecta un token para publicar tus ediciones y eliminar recetas directamente en <b>${esc(GH_REPO.owner + '/' + GH_REPO.repo)}</b> (rama ${esc(GH_REPO.rama)}). Cada acción es un único commit.</p>
    <div id="gh-estado" aria-live="polite"></div><div id="gh-zona"></div>
    <details class="gh-ayuda"><summary>Seguridad del token</summary><p>El token se guarda cifrado en este dispositivo, fuera de las copias que descargas. Aun así, una web estática no puede garantizar que sea secreto: usa un token limitado a este repositorio, con caducidad corta, y revócalo en GitHub si pierdes el dispositivo.</p></details>
    <details class="gh-ayuda"><summary>Cómo crear el token</summary><ol>
      <li>En GitHub: Settings → Developer settings → <b>Fine-grained tokens</b> → Generate new token.</li>
      <li><b>Repository access</b>: solo <b>${esc(GH_REPO.owner + '/' + GH_REPO.repo)}</b>.</li>
      <li><b>Permissions</b> → <b>Contents: Read and write</b>.</li>
      <li>Caducidad corta (por ejemplo 7 días); copia el token y pégalo aquí.</li></ol></details></div>
    <div class="pie-filtros"><button class="texto" id="gh-cerrar" type="button">Cerrar</button></div>`);
  const estado = m.overlay.querySelector('#gh-estado'), zona = m.overlay.querySelector('#gh-zona');
  m.overlay.querySelector('#gh-cerrar').onclick = m.cerrar;
  const repoTxt = esc(GH_REPO.owner + '/' + GH_REPO.repo);
  const pintar = () => {
    if (!m.overlay.isConnected) { baja(); return; }
    const i = infoEstadoGH(), conectado = github.conectado();
    const sub = !conectado ? 'Pega un token para conectar.'
      : estadoGitHub === 'invalido' ? esc(detalleGitHub || 'GitHub no lo acepta.') + ' Pega uno nuevo o pulsa «Desconectar».'
      : estadoGitHub === 'sin-red' ? 'Sigue conectado; se comprobará cuando haya conexión.'
      : (conexionPersistente ? 'Se mantiene hasta que pulses «Desconectar».' : 'Este navegador no puede guardar la conexión: se perderá al cerrar.');
    estado.innerHTML = `<div class="gh-estado ${i.clase}" role="status"><span class="gh-punto" aria-hidden="true"></span><div><b>${esc(i.largo)}</b>${conectado && estadoGitHub !== 'invalido' ? ' en <b>' + repoTxt + '</b>' : ''}<small>${sub}</small></div></div>`;
    if (!conectado || estadoGitHub === 'invalido') {
      formularioToken(zona, () => {});
      if (conectado) zona.insertAdjacentHTML('beforeend', `<div class="datos-acciones"><button id="gh-desconectar" class="boton" type="button">Desconectar</button></div>`);
    } else {
      zona.innerHTML = `<div class="datos-acciones"><button id="gh-desconectar" class="boton" type="button">Desconectar</button></div>`;
    }
    const d = zona.querySelector('#gh-desconectar');
    if (d) d.onclick = () => { desconectarGH(); };
  };
  const baja = alEstadoGH(pintar);
  pintar();
  if (github.conectado() && estadoGitHub !== 'ok' && estadoGitHub !== 'comprobando') comprobarConexionGH();
  pintar();
}

function desvincularCompra(item, id, titulo) {
  const prefijo = id + ':';
  const aManual = n => { n.tipo = 'manual'; n.receta = 'Manual'; n.grupo = ''; n.origenes = [{ receta: 'Manual', grupo: '', ref: '' }]; return n; };
  if (Array.isArray(item.origenes) && item.origenes.length) {
    const resto = item.origenes.filter(o => !(typeof o?.ref === 'string' && o.ref.startsWith(prefijo)));
    if (resto.length === item.origenes.length) return null;
    const n = clonarDato(item);
    if (!resto.length) return aManual(n);
    n.origenes = resto;
    n.receta = [...new Set(resto.map(o => o.receta).filter(Boolean))].join(', ');
    n.grupo = resto.length === 1 ? (resto[0].grupo || '') : '';
    return n;
  }
  return (item.tipo === 'receta' && item.receta === titulo) ? aManual(clonarDato(item)) : null;
}

async function limpiarLocalTrasEliminar(r, res) {
  const id = String(r.id), avisos = [];
  // 1. Marca anti-reaparición (GitHub Pages tarda en publicar el nuevo catálogo).
  try { await dbPut('meta', { key: 'eliminada:' + id, id, fecha: new Date().toISOString(), commit: res.commit || null }); }
  catch (_) { avisos.push('No se pudo guardar la marca que evita que la receta reaparezca: si recargas antes de que GitHub Pages publique el cambio, podría verse unos minutos.'); }
  // 2. Memoria de la sesión.
  recetas = recetas.filter(x => String(x.id) !== id);
  idsCatalogoBase.delete(id); catalogoBase.delete(id); catalogoCrudo.delete(id); volumenBase.delete(id);
  huellasCatalogoSesion.clear();
  if (actual && String(actual.id) === id) actual = null;
  [...selVol].forEach(v => { if (!recetas.some(x => String(x.id) !== id && String(x.volumen) === v)) selVol.delete(v); });
  [...selCat].forEach(c => { if (!recetas.some(x => x.categoria === c)) selCat.delete(c); });
  // 3. IndexedDB: versión local, referencia de sincronización y referencias en la lista de la compra.
  try {
    await ejecutarTransaccion(['recetas', 'meta', 'compra'], 'readwrite', tx => {
      tx.objectStore('recetas').delete(r.id);
      tx.objectStore('meta').delete('base:' + id);
      tx.objectStore('meta').delete('pub:' + id);
      const compra = tx.objectStore('compra'), pedirC = compra.getAll();
      pedirC.onsuccess = () => (pedirC.result || []).forEach(it => { const n = desvincularCompra(it, id, r.titulo); if (n) compra.put(n); });
    });
  } catch (_) { avisos.push('No se pudieron limpiar por completo los datos locales (lista de la compra) de esta receta.'); }
  try { localStorage.removeItem('checks:' + id); localStorage.removeItem('pasos:' + id); } catch (_) {}
  // 4. Copias de las fotografías eliminadas en la caché sin conexión.
  try {
    if ('caches' in window && res.informe?.eliminadas?.length) {
      const nombres = await caches.keys();
      for (const n of nombres.filter(k => k.startsWith('recueil-'))) {
        const c = await caches.open(n);
        for (const ruta of res.informe.eliminadas) await c.delete(new URL(ruta, location.href).href, { ignoreSearch: true });
      }
    }
  } catch (_) {}
  // 5. Interfaz.
  if (location.hash) cerrarRutaReceta(); else cerrar();
  refrescar();
  return avisos;
}

function eliminarRecetaUI(r) {
  if (!github) { alert('No se ha cargado github-sync.js. Recarga la aplicación.'); return; }
  if (!r || !esRecetaExistente(r)) return;
  const titulo = esc(r.titulo), repoTxt = esc(GH_REPO.owner + '/' + GH_REPO.repo);
  const m = modalGH('github-overlay', 'Eliminar receta', `<div class="cuerpo-filtros"><div class="sec"><i></i><h3>Eliminar receta</h3><i></i></div><div id="el-cuerpo"></div></div><div class="pie-filtros" id="el-pie"></div>`);
  const cuerpo = m.overlay.querySelector('#el-cuerpo'), pie = m.overlay.querySelector('#el-pie');
  const botonCancelar = () => { const b = pie.querySelector('#el-cancelar'); if (b) b.onclick = m.cerrar; };
  const vistaConfirmar = () => {
    if (!github.conectado() || estadoGitHub === 'invalido') {
      cuerpo.innerHTML = `<p>${estadoGitHub === 'invalido' ? 'El token guardado ya no funciona. Introduce uno nuevo para eliminar' : 'Para eliminar'} «${titulo}»${estadoGitHub === 'invalido' ? '.' : ' tienes que conectar antes con GitHub.'}</p><p class="dlg-texto">El token se guarda cifrado en este dispositivo hasta que pulses «Desconectar» en «Sincronización con GitHub». Un token en una aplicación web estática no es completamente secreto frente a scripts comprometidos; usa uno limitado a este repositorio y con caducidad corta.</p><div id="el-token"></div>`;
      pie.innerHTML = `<button class="texto" id="el-cancelar" type="button">Cancelar</button>`;
      botonCancelar(); formularioToken(cuerpo.querySelector('#el-token'), vistaConfirmar); return;
    }
    cuerpo.innerHTML = `<p class="el-titulo">«${titulo}»</p><p>Se eliminará de forma definitiva:</p><ul class="el-lista"><li><code>recipes.json</code> en GitHub (${repoTxt}).</li><li>Su fotografía (original, WebP y miniatura) del repositorio, salvo que otra receta la utilice.</li><li>Sus cambios locales y marcas en este dispositivo.</li></ul><p class="dlg-texto">Todo se envía en un único commit: si GitHub lo rechaza, no se elimina nada. Desde la aplicación no se puede deshacer (el commit sí queda en el historial de GitHub).</p>`;
    pie.innerHTML = `<button class="texto" id="el-cancelar" type="button">Cancelar</button><button class="boton peligro" id="el-confirmar" type="button">Eliminar receta</button>`;
    botonCancelar();
    const confirmar = pie.querySelector('#el-confirmar');
    confirmar.onclick = ejecutar; confirmar.focus();
  };
  const vistaError = e => {
    if (e && e.codigo === 'token') fijarEstadoGH('invalido', mensajeGH(e));
    cuerpo.innerHTML = `<p class="gh-error" role="alert"><b>No se ha podido eliminar la receta.</b></p><p>${esc(mensajeGH(e))}</p><p class="dlg-texto">La aplicación no ha marcado «${titulo}» como eliminada. Puedes reintentarlo: si el cambio ya se había aplicado en GitHub, el reintento lo detectará.</p>`;
    pie.innerHTML = `<button class="texto" id="el-cancelar" type="button">Cerrar</button><button class="boton" id="el-reintentar" type="button">Volver a intentar</button>`;
    botonCancelar(); pie.querySelector('#el-reintentar').onclick = vistaConfirmar; pie.querySelector('#el-reintentar').focus();
  };
  const vistaExito = (res, avisosLocales) => {
    const i = res.informe || {}, lista = [];
    if (res.yaEliminada) lista.push('La receta ya no estaba en GitHub; se ha limpiado en este dispositivo.');
    else lista.push(`Commit creado en GitHub${res.commit ? ' (' + esc(res.commit.slice(0, 7)) + ')' : ''}${res.verificado ? ' y verificado' : ''}.`);
    if (i.eliminadas?.length) lista.push(`${i.eliminadas.length} ${i.eliminadas.length === 1 ? 'archivo de fotografía eliminado' : 'archivos de fotografía eliminados'} del repositorio (original, WebP y miniatura).`);
    if (i.conservadasPorCompartidas?.length) lista.push(`${i.conservadasPorCompartidas.length} fotografía(s) conservada(s) porque las usa otra receta.`);
    if (i.enlacesLimpiados?.length) lista.push(`Se ha quitado el enlace a esta receta en ${i.enlacesLimpiados.length === 1 ? 'otra receta' : i.enlacesLimpiados.length + ' recetas'} que la citaban como ingrediente.`);
    if (i.ausentes?.length) lista.push(`${i.ausentes.length} fotografía(s) que la receta citaba no existían en el repositorio.`);
    if (i.externas?.length) lista.push(`${i.externas.length} fotografía(s) alojada(s) en otra web: no se pueden borrar desde aquí.`);
    lista.push('Las cantidades de la lista de la compra no se recalculan: si había productos de esta receta, quedan como productos manuales.');
    const avisos = [...(res.advertencias || []), ...avisosLocales];
    cuerpo.innerHTML = `<p><b>Receta eliminada.</b></p><ul class="el-lista">${lista.map(x => `<li>${x.startsWith('Commit') ? x : esc(x)}</li>`).join('')}</ul>${avisos.length ? `<div class="aviso-referencia-antigua" role="note">${avisos.map(esc).join('<br>')}</div>` : ''}<p class="dlg-texto">GitHub Pages puede tardar uno o dos minutos en publicar el nuevo catálogo. Mientras tanto, esta receta no volverá a aparecer en este dispositivo.</p>`;
    pie.innerHTML = `<span></span><button class="boton solido" id="el-listo" type="button">Listo</button>`;
    pie.querySelector('#el-listo').onclick = m.cerrar; pie.querySelector('#el-listo').focus();
  };
  const ejecutar = async () => {
    m.ocupado(true);
    cuerpo.innerHTML = `<p role="status" aria-live="polite">Eliminando «${titulo}» en GitHub…</p><p class="dlg-texto">No cierres esta ventana.</p>`;
    pie.innerHTML = '';
    let res;
    try { res = await github.eliminarReceta(r.id); }
    catch (e) { m.ocupado(false); vistaError(e); return; }
    let avisos = [];
    try { avisos = await limpiarLocalTrasEliminar(r, res); }
    catch (e) { avisos = ['La receta se eliminó en GitHub, pero falló la limpieza local: recarga la aplicación.']; }
    m.ocupado(false); vistaExito(res, avisos);
  };
  vistaConfirmar();
}
