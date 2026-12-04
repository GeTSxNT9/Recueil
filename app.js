const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const cap = s => { s = String(s ?? ''); return s.charAt(0).toUpperCase() + s.slice(1); };
const es = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { numeric: true });
const leer = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
const guardar = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };

let recetas = [], selVol = new Set(), selCat = new Set(), selEtq = new Set(), busqueda = '', actual = null, raciones = 0, cocina = false, wake = null;
let orden = leer('orden', 'volumen'), vista = leer('vista', 'rejilla');
// IDs permitidos: únicamente los que llegan en el catálogo oficial.
const idsCatalogoBase = new Set();
const catalogoCrudo = new Map();   // id -> JSON exacto de recipes.json (antes de cualquier transformación)
const catalogoBase = new Map();    // id -> receta del catálogo tal como se muestra
const volumenBase = new Map();     // id -> { raw, texto }: el volumen numérico original y su texto visible
let nombresVol = {};
let catalogoTexto = '';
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
if (!['volumen', 'az', 'nuevas'].includes(orden)) orden = 'az';
if (!['rejilla', 'lista'].includes(vista)) vista = 'rejilla';

/* ---------- Persistencia local-first ---------- */
const DB_NAME = 'recueil-local', DB_VERSION = 2;
function abrirDB() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB no disponible'));
    let req, bloqueada = false;
    try { req = indexedDB.open(DB_NAME, DB_VERSION); }
    catch (error) { reject(error); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('recetas')) db.createObjectStore('recetas', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('historial')) db.createObjectStore('historial', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('compra')) db.createObjectStore('compra', { keyPath: 'id' });
      // v2 (migración solo aditiva: no toca ni borra los datos existentes).
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('respaldos')) db.createObjectStore('respaldos', { keyPath: 'key' });
    };
    req.onblocked = () => {
      bloqueada = true;
      reject(new Error('La base de datos está bloqueada por otra pestaña. Cierra las demás pestañas de Recueil e inténtalo de nuevo.'));
    };
    req.onerror = () => reject(req.error || new Error('No se pudo abrir la base de datos local.'));
    req.onsuccess = () => {
      const db = req.result;
      if (bloqueada) { db.close(); return; }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}
function ejecutarTransaccion(storeNames, mode, configurar) {
  return abrirDB().then(db => new Promise((resolve, reject) => {
    let tx, resultado;
    try {
      tx = db.transaction(storeNames, mode);
      configurar(tx, value => { resultado = value; });
    } catch (error) {
      db.close();
      reject(error);
      return;
    }
    let terminado = false;
    const fallar = error => {
      if (terminado) return;
      terminado = true;
      db.close();
      reject(error || new Error('La operación local no se ha completado.'));
    };
    tx.oncomplete = () => {
      if (terminado) return;
      terminado = true;
      db.close();
      resolve(resultado);
    };
    tx.onerror = () => fallar(tx.error);
    tx.onabort = () => fallar(tx.error || new Error('La operación local se ha cancelado.'));
  }));
}
async function dbAll(store) {
  return ejecutarTransaccion(store, 'readonly', (tx, setResult) => {
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => setResult(req.result || []);
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
  });
}
async function dbPut(store, value) {
  return ejecutarTransaccion(store, 'readwrite', tx => {
    const req = tx.objectStore(store).put(value);
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
  });
}
async function dbDelete(store, key) {
  return ejecutarTransaccion(store, 'readwrite', tx => {
    const req = tx.objectStore(store).delete(key);
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
  });
}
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
  const sufijo = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  const entrada = { key: `${r.id}:${Date.now()}:${sufijo}`, id: r.id, fecha, receta: copiaPrevia };
  // Referencia para sincronizar: huella de la versión del catálogo sobre la que empieza la edición local.
  const metaBase = { key: 'base:' + r.id, id: r.id, baseHash: await huellaCatalogoSesion(String(r.id)), fecha };
  await ejecutarTransaccion(['recetas', 'historial', 'meta'], 'readwrite', tx => {
    const storeHist = tx.objectStore('historial');
    const req = storeHist.getAll();
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
    req.onsuccess = () => {
      try {
        const anteriores = (req.result || [])
          .filter(v => String(v.id) === String(r.id))
          .sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
        storeHist.put(entrada);
        for (const v of anteriores.slice(19)) storeHist.delete(v.key);
        tx.objectStore('recetas').put(aGuardar);
        const metaStore = tx.objectStore('meta');
        const gm = metaStore.get(metaBase.key);
        gm.onsuccess = () => { if (!gm.result) metaStore.put(metaBase); };
      } catch (_) {
        try { tx.abort(); } catch (_) {}
      }
    };
  });
  // Verificación posterior: lo leído de IndexedDB debe coincidir con lo que se quería guardar.
  const leidas = (await dbAll('recetas')).filter(x => String(x.id) === String(r.id));
  const guardada = leidas[0];
  if (!guardada || JSON.stringify(guardada) !== JSON.stringify(aGuardar)) {
    throw new Error('La comprobación posterior al guardado ha fallado. La receta en pantalla no se ha modificado; vuelve a intentarlo.');
  }
  // Actualizar memoria únicamente después de confirmar y verificar toda la operación.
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
  const [locales, historial, compra] = await Promise.all([dbAll('recetas'), dbAll('historial'), dbAll('compra')]);
  const mapa = new Map(recetas.map(r => [String(r.id), clonarDato(r)]));
  for (const local of locales) {
    if (!local || local.id == null || !idsCatalogoBase.has(String(local.id))) continue;
    const base = mapa.get(String(local.id));
    if (!base || typeof local.titulo !== 'string') continue;
    mapa.set(String(local.id), { ...base, ...desdeAlmacen(local), id: base.id });
  }
  const contenido = {
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    catalogoCount: idsCatalogoBase.size,
    recetas: [...mapa.values()],
    historial,
    compra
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

$('#exportar').onclick=exportarJSON;
$('#importar').onclick=()=>$('#archivo-importar').click();
$('#archivo-importar').onchange=importarJSON;
$('#compra').onclick=mostrarCompra;
if ($('#github')) $('#github').onclick = () => mostrarGitHub();

/* ---------- Tema ---------- */
function pintarTema() { $('#tema').textContent = document.documentElement.dataset.tema === 'oscuro' ? 'Modo claro' : 'Modo oscuro'; }
$('#tema').onclick = () => {
  const t = document.documentElement.dataset.tema === 'oscuro' ? 'claro' : 'oscuro';
  document.documentElement.dataset.tema = t; guardar('tema', t); pintarTema();
};
pintarTema();

// Sustituye los manejadores inline de imágenes; listener delegado compatible con CSP más estricta.
document.addEventListener('error', ev => {
  const img = ev.target;
  if (!(img instanceof HTMLImageElement)) return;
  if (img.dataset.ph) { const plantilla = document.createElement('template'); plantilla.innerHTML = img.dataset.ph; img.replaceWith(plantilla.content.cloneNode(true)); }
  else img.remove();
}, true);

/* ---------- Catálogo ---------- */
function foto(r) {
  const ph = `<div class="ph">${esc(r.titulo)}</div>`;
  if (!r.imagen) return ph;
  return `<img class="foto" src="${esc(r.imagen)}" alt="${esc(r.titulo)}" loading="lazy" data-ph="${esc(ph)}">`;
}
const marco = (r, extra = '') => `<div class="marco ${extra}"><div class="in">${foto(r)}</div></div>`;
function filtradas() {
  const q = norm(busqueda.trim());
  return recetas.filter(r =>
    (!selVol.size || selVol.has(String(r.volumen))) &&
    (!selCat.size || selCat.has(r.categoria)) &&
    [...selEtq].every(t => (r.etiquetas || []).includes(t)) &&
    (!q || norm(r.titulo).includes(q) || (r.ingredientes || []).some(i => i.nombre && norm(i.nombre).includes(q))));
}
function ordenadas(l) {
  const c = [...l];
  if (orden === 'volumen') c.sort((a, b) => es(a.volumen, b.volumen) || es(a.categoria, b.categoria) || es(a.titulo, b.titulo));
  else if (orden === 'az') c.sort((a, b) => es(a.titulo, b.titulo));
  else c.sort((a, b) => (b.fecha || '9999').localeCompare(a.fecha || '9999') || recetas.indexOf(b) - recetas.indexOf(a));
  return c;
}
const tarjeta = r => {
  const meta = r.raciones ? r.raciones + (r.raciones === 1 ? ' ración' : ' raciones') : '';
  return `<a class="tarjeta" href="#${esc(r.id)}">${marco(r)}
    ${selloFicha(r)}
    <h2>${esc(r.titulo)}</h2>${r.tipo ? `<p class="meta">${esc(r.tipo)}</p>` : ''}${meta ? `<p class="meta">${esc(meta)}</p>` : ''}</a>`;
};
const fila = r => {
  const sub = [r.categoria, r.tipo, ...(r.etiquetas || []).map(cap)].filter(Boolean).join(' / ');
  return `<a class="fila" href="#${esc(r.id)}"><span class="thumb">${r.imagen ? `<img src="${esc(r.imagen)}" alt="" loading="lazy">` : ''}</span>
    <span class="txt"><span class="l1"><b>${esc(r.titulo)}</b></span><span class="l2">${esc(sub)}</span></span></a>`;
};
function pintarRejilla() {
  const lista = ordenadas(filtradas());
  $('#vacio').hidden = lista.length > 0;
  $('#cuenta').textContent = `${lista.length} ${lista.length === 1 ? 'receta' : 'recetas'}`;
  const g = $('#rejilla'); g.className = vista === 'lista' ? 'lista' : 'rejilla';
  g.innerHTML = lista.map(vista === 'lista' ? fila : tarjeta).join('');
}
const chip = (k, v) => `<button data-k="${k}" data-v="${esc(v)}" aria-label="Quitar filtro ${esc(v)}">${esc(k === 'v' ? v.replace(/^\d+\.\s*/, '') : cap(v))}</button>`;
function pintarFiltros() {
  const n = selVol.size + selCat.size + selEtq.size;
  $('#abrir-filtros').textContent = 'Filtrar' + (n ? ` (${n})` : '');
  $('#chips').innerHTML = [...[...selVol].map(v => chip('v', v)), ...[...selCat].map(c => chip('c', c)), ...[...selEtq].map(t => chip('e', t))].join('');
}
$('#buscar').oninput = e => { busqueda = e.target.value; pintarRejilla(); };
$('#chips').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  (b.dataset.k === 'v' ? selVol : b.dataset.k === 'c' ? selCat : selEtq).delete(b.dataset.v); pintarFiltros(); pintarRejilla();
};
$('#orden').value = orden;
$('#orden').onchange = e => { orden = e.target.value; guardar('orden', orden); pintarRejilla(); };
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
function fmt(n, u) {
  if (n >= 10) return String(Math.round(n));
  if (u === 'g' || u === 'ml') return String(Math.round(n * 10) / 10).replace('.', ',');
  const q = Math.round(n * 4) / 4, ent = Math.floor(q), fr = q - ent;
  if (n > 0 && q === 0) return String(Math.round(n * 100) / 100).replace('.', ',');
  const f = { 0: '', .25: '¼', .5: '½', .75: '¾' }[fr];
  return String(ent || !f ? ent : '') + f;
}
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
function pintarIngredientes() {
  const k = actual.raciones ? raciones / actual.raciones : 1;
  const checks = leer('checks:'+actual.id, '{}'); let marcados={}; try{marcados=JSON.parse(checks)}catch(e){}
  let indice=0;
  $('#ings').innerHTML = secciones(actual.ingredientes).map((s, n) => (n ? sec(s.titulo) : '') + '<ul class="ingredientes">' + s.items.map(i => {
    const idx=indice++, c = i.cantidad == null ? null : i.cantidad * k;
    const q = c == null ? (i.texto || (i.pendiente ? 'por confirmar' : 'al gusto')) : fmt(c, i.unidad) + (i.unidad ? ' ' + unidad(i.unidad, c) : '');
    return `<li><label><input type="checkbox" data-check="${idx}" ${marcados[idx]?'checked':''}><span class="n">${esc(cap(i.nombre || i.texto || 'Ingrediente'))}</span><i class="l"></i><b>${esc(q)}</b></label></li>`;
  }).join('') + '</ul>').join('');
  $('#ings').onchange=e=>{const el=e.target.closest('input[data-check]');if(!el)return;marcados[el.dataset.check]=el.checked;guardar('checks:'+actual.id,JSON.stringify(marcados));};
  const n = $('#n'); if (n) n.textContent = raciones;
}
function leerPasosMarcados(id) {
  try {
    const valor = JSON.parse(leer('pasos:' + id, '{}'));
    return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {};
  } catch (_) { return {}; }
}
function pasosHTML(pasos) {
  const secs = []; let cur = { titulo: null, items: [] };
  for (const p of pasos || []) {
    if (p && typeof p === 'object') {
      if (cur.items.length) secs.push(cur);
      cur = { titulo: p.grupo || '', items: [] };
    } else cur.items.push(p);
  }
  secs.push(cur);
  const marcados = leerPasosMarcados(actual.id);
  let indice = 0;
  const total = secs.reduce((n, s) => n + s.items.length, 0);
  const contenido = secs.filter(s => s.items.length).map(s =>
    (s.titulo ? sec(s.titulo) : '') +
    `<ol class="pasos">${s.items.map(p => {
      const i = indice++;
      return `<li><label class="paso-check"><input type="checkbox" data-step-check="${i}" aria-label="Marcar paso ${i + 1} como completado" ${marcados[i] ? 'checked' : ''}><span class="sr">Paso ${i + 1} completado</span></label><span class="paso-text">${esc(p)}</span></li>`;
    }).join('')}</ol>`
  ).join('');
  return total
    ? `<div class="progreso-cocina" id="progreso-cocina"><div class="progreso-cocina-texto"><strong id="progreso-cocina-label">0 de ${total} pasos completados</strong><span>Progreso de preparación</span></div><progress id="progreso-cocina-barra" max="${total}" value="${Array.from({ length: total }, (_, i) => !!marcados[i]).filter(Boolean).length}">0%</progress></div>${contenido}`
    : contenido;
}
function actualizarProgresoCocina() {
  const checks = [...document.querySelectorAll('#detalle input[data-step-check]')];
  const total = checks.length;
  const hechos = checks.filter(c => c.checked).length;
  const label = $('#progreso-cocina-label');
  const barra = $('#progreso-cocina-barra');
  if (label) label.textContent = `${hechos} de ${total} pasos completados`;
  if (barra) { barra.max = total || 1; barra.value = hechos; }
}
const sec = t => `<div class="sec"><i></i><h3>${esc(t)}</h3><i></i></div>`;

/* ---------- Detalle ---------- */
// Cabecera de la ficha sin repeticiones: solo se muestra lo que aporta algo distinto del título y la categoría.
function lineaVolumen(r) {
  const v = String(r.volumen ?? '');
  if (!v || /^00\b/.test(v)) return '';                       // Restaurantes: la categoría ya nombra el establecimiento
  const nombre = v.replace(/^\d+\.\s*/, '');
  if (norm(nombre) === norm(r.categoria)) return '';          // volumen y categoría coinciden
  return v.replace(/^\d+\.\s*/, 'Volumen ' + v.slice(0, 2) + ': ');
}
function tipoUtil(r) {
  const nombreVol = String(r.volumen ?? '').replace(/^\d+\.\s*/, '');
  const vistos = new Set([norm(r.categoria), norm(nombreVol), norm(r.titulo)]);
  return String(r.tipo ?? '').split(' / ').map(x => x.trim()).filter(x => x && !vistos.has(norm(x))).join(' / ');
}
const selloFicha = r => (!r.categoria || norm(r.categoria) === norm(r.titulo)) ? '' : `<span class="sello">${esc(r.categoria)}</span>`;
function abrir(r) {
  actual = r; raciones = r.raciones || 0;
  const d = $('#detalle');
  d.innerHTML = `
    <div class="barra">
      <button id="cerrar" class="texto">← Volver</button>
      <button id="anadir-compra" class="texto">Añadir ingredientes a compra</button><button id="ver-compra-receta" class="texto">Ver lista de compra</button><button id="editar" class="texto">Editar</button><button id="historial" class="texto">Historial</button><button id="compartir-receta" class="texto">Compartir</button><button id="imprimir-receta" class="texto">Imprimir</button><button id="cocina" class="texto" aria-pressed="false">Modo cocina</button>
    </div>
    <div class="ficha">
      ${selloFicha(r)}
      <h2>${esc(r.titulo)}</h2>
      ${lineaVolumen(r) ? `<p class="datos">${esc(lineaVolumen(r))}</p>` : ''}
      ${tipoUtil(r) ? `<p class="datos">${esc(tipoUtil(r))}</p>` : ''}
      ${r.etiquetas && r.etiquetas.length ? `<p class="datos">${esc(r.etiquetas.map(cap).join(' / '))}</p>` : ''}
      ${r.alergenos && r.alergenos.length ? `<p class="datos">Alérgenos: <b>${esc(r.alergenos.join(', '))}</b></p>` : ''}
      ${marco(r, 'grande')}
      ${(r.imagenes || []).map(s => `<div class="marco grande"><div class="in"><img class="foto" src="${esc(s)}" alt="${esc(r.titulo)}" loading="lazy"></div></div>`).join('')}
      ${r.descripcion ? `<p class="descripcion">${esc(r.descripcion)}</p>` : ''}
      ${secciones(r.ingredientes).length ? sec(secciones(r.ingredientes)[0].titulo) : ''}
      ${r.raciones ? `<div class="escalador">Raciones <button id="menos" aria-label="Menos raciones">−</button><b id="n"></b><button id="mas" aria-label="Más raciones">+</button></div>` : ''}
      <div id="ings"></div>
      ${sec('Elaboración')}
      ${pasosHTML(r.pasos)}
      ${r.notas ? sec('Notas') + `<div class="notas"><p>${esc(Array.isArray(r.notas)?r.notas.join('\n'):r.notas)}</p></div>` : ''}
      <div class="zona-borrar"><button id="eliminar" class="peligro" type="button">Eliminar receta</button></div>
    </div>`;
  d.hidden = false; d.scrollTop = 0;
  document.body.classList.add('bloqueado');
  pintarIngredientes();
  const menos = $('#menos'), mas = $('#mas');
  if (menos) {
    menos.onclick = () => { if (raciones > 1) { raciones--; pintarIngredientes(); } };
    mas.onclick = () => { if (raciones < 40) { raciones++; pintarIngredientes(); } };
  }
  $('#cerrar').onclick = () => { location.hash = ''; };
  $('#editar').onclick=()=>editarReceta(r);
  $('#historial').onclick=()=>mostrarHistorial(r);
  $('#imprimir-receta').onclick=()=>window.print();
  $('#compartir-receta').onclick=()=>compartirReceta(r);
  $('#anadir-compra').onclick=()=>anadirCompra(r);
  $('#ver-compra-receta').onclick=mostrarCompra;
  $('#cocina').onclick = alternarCocina;
  $('#eliminar').onclick = () => eliminarRecetaUI(r);
  d.querySelectorAll('.pasos').forEach(lista => {
    lista.addEventListener('change', e => {
      const input = e.target.closest('input[data-step-check]');
      if (!input) return;
      const estado = leerPasosMarcados(r.id);
      estado[input.dataset.stepCheck] = input.checked;
      guardar('pasos:' + r.id, JSON.stringify(estado));
      actualizarProgresoCocina();
    });
  });
  const botonCocina = $('#cocina');
  if (botonCocina && cocina) { botonCocina.setAttribute('aria-pressed', 'true'); botonCocina.textContent = 'Salir del modo cocina'; }
  actualizarProgresoCocina();
}
async function compartirReceta(r){
  const url=location.href.split('#')[0]+'#'+encodeURIComponent(r.id);
  const texto=`${r.titulo}\n${url}`;
  try{if(navigator.share){await navigator.share({title:r.titulo,text:r.descripcion||r.titulo,url});}else if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(texto);alert('Enlace copiado.');}else prompt('Copia el enlace de la receta:',url);}catch(e){if(e.name!=='AbortError')prompt('Copia el enlace de la receta:',url);}
}
function cerrar() {
  $('#detalle').hidden = true;
  document.body.classList.remove('bloqueado');
  if (cocina) alternarCocina();
}
function idDesdeHash() {
  const crudo = location.hash.slice(1);
  try { return decodeURIComponent(crudo); } catch (_) { return crudo; }
}
function ruta() {
  const id = idDesdeHash();
  const r = recetas.find(x => String(x.id) === id);
  r ? abrir(r) : cerrar();
}
addEventListener('hashchange', ruta);
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (document.querySelector('.editor-overlay,.compra-overlay,.historial-overlay,.datos-overlay,.github-overlay')) return;
  if (!$('#panel').hidden) cerrarPanel(); else if (!$('#detalle').hidden) location.hash = '';
});

/* ---------- Modo cocina ---------- */
async function pedirWake() {
  try { if ('wakeLock' in navigator) wake = await navigator.wakeLock.request('screen'); } catch (e) {}
}
async function alternarCocina() {
  cocina = !cocina;
  document.documentElement.classList.toggle('modo-cocina', cocina);
  document.documentElement.style.setProperty('--base', cocina ? '1.3rem' : '');
  const b = $('#cocina');
  if (b) {
    b.setAttribute('aria-pressed', String(cocina));
    b.textContent = cocina ? 'Salir del modo cocina' : 'Modo cocina';
  }
  actualizarProgresoCocina();
  if (cocina) await pedirWake();
  else if (wake) { try { await wake.release(); } catch (e) {} wake = null; }
}
document.addEventListener('visibilitychange', () => {
  if (cocina && document.visibilityState === 'visible') pedirWake();
});

/* ---------- Inicio ---------- */
cargaCatalogoCompleta = Promise.all([
  fetch('recipes.json').then(async r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' en recipes.json'); catalogoTexto = await r.text(); return JSON.parse(catalogoTexto); }),
  fetch('volumes.json').then(r => r.ok ? r.json() : []).catch(() => [])
]).then(async ([data, vols]) => {
  if (!Array.isArray(data)) throw new Error('recipes.json no contiene una lista de recetas válida.');
  data = await ocultarEliminadas(data);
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
  try {
    const locales = await dbAll('recetas');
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

/* ---------- Editor, historial y lista de la compra ---------- */
function refrescarTrasGuardar(id) {
  pintarFiltros(); pintarPanel(); pintarRejilla();
  const nueva = recetas.find(x => String(x.id) === String(id));
  if (!nueva) return;
  // Si la ficha ya está abierta no habrá 'hashchange': se vuelve a pintar con los datos guardados.
  if (idDesdeHash() === String(id)) abrir(nueva); else location.hash = encodeURIComponent(id);
}

function editarReceta(r) {
  if (!r || !esRecetaExistente(r) || !recetas.some(x => String(x.id) === String(r.id))) return;
  const original = clonarDato(r);   // versión previa intacta: es la que se guarda en el historial
  const copia = clonarDato(r);      // solo para rellenar el formulario
  const overlay = document.createElement('div');
  overlay.className = 'editor-overlay';
  overlay.innerHTML = `
    <section class="editor-dialog" role="dialog" aria-modal="true" aria-labelledby="editor-titulo">
      <header class="editor-header"><div><span class="editor-kicker">RECUEIL · EDICIÓN</span><h2 id="editor-titulo">Editar receta</h2><p>Los cambios se guardan en este dispositivo. La receta original se conserva en el historial.</p></div><button type="button" class="editor-close" data-editor-close aria-label="Cerrar">×</button></header>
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
        <section class="editor-section"><h3>Notas y consejos</h3><label class="editor-field editor-wide"><textarea name="notas" rows="4" placeholder="Consejos, conservación, presentación…"></textarea></label></section>
        <footer class="editor-footer"><span>El identificador de la receta no se puede modificar.</span><div><button type="button" class="editor-cancel" data-editor-close>Cancelar</button><button type="submit" class="editor-save">Guardar cambios</button></div></footer>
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
      await guardarRecetaLocal(nuevo, original);
      editorModificado = false; close(true);
      refrescarTrasGuardar(original.id);
    } catch (err) {
      alert('No se han guardado los cambios: ' + err.message);
      botonGuardar.disabled = false; botonGuardar.textContent = 'Guardar cambios';
    }
  };
}

function claveIngredienteCompra(nombre, unidadCompra) {
  return `${norm(String(nombre || '').trim())}::${String(unidadCompra || '').trim().toLocaleLowerCase('es')}`;
}
function fuentesCompra(item) {
  if (Array.isArray(item.origenes) && item.origenes.length) return item.origenes;
  return [{ receta: item.receta || 'Manual', grupo: item.grupo || '', ref: '' }];
}
async function anadirCompra(r) {
  if (!r || !esRecetaExistente(r)) return;
  const factor=r.raciones ? (raciones || r.raciones)/r.raciones : 1;
  const items=await dbAll('compra');
  let anadidos=0, agrupados=0, yaIncluidos=0, omitidos=0;
  for (let indice=0; indice<(r.ingredientes||[]).length; indice++) {
    const ing=r.ingredientes[indice];
    const marcador=ing && typeof ing==='object' && ing.grupo && !ing.nombre && !ing.texto && ing.cantidad==null && !ing.unidad;
    if(marcador) continue;
    const nombre=String(ing?.nombre || ing?.texto || '').trim();
    if(!nombre){omitidos++;continue;}
    const unidadIng=String(ing?.unidad||'').trim();
    const cantidad=ing?.cantidad==null?null:Math.round(Number(ing.cantidad)*factor*10000)/10000;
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
      await dbPut('compra',compatible);
      agrupados++;
      continue;
    }
    const id=`rec-${String(r.id)}-${indice}`;
    const item={id,nombre,cantidad,unidad:unidadIng,comprado:false,receta:r.titulo,grupo:origen.grupo,tipo:'receta',origenes:[origen],orden:items.length};
    await dbPut('compra',item);items.push(item);anadidos++;
  }
  const partes=[];
  if(anadidos)partes.push(`${anadidos} añadidos`);
  if(agrupados)partes.push(`${agrupados} agrupados con ingredientes compatibles`);
  if(yaIncluidos)partes.push(`${yaIncluidos} ya estaban incluidos`);
  if(omitidos)partes.push(`${omitidos} omitidos por datos incompletos`);
  alert(partes.length?'Lista actualizada: '+partes.join(', ')+'.':'No había ingredientes que añadir.');
}
async function mostrarCompra(){
  const items=(await dbAll('compra')).sort((a,b)=>(Number(a.orden)||0)-(Number(b.orden)||0));
  const overlay=document.createElement('div');overlay.className='panel compra-overlay';overlay.style.zIndex='40';
  overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros compra-dialog" role="dialog" aria-modal="true" aria-label="Lista de la compra"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Lista de la compra</h3><i></i></div><p class="compra-intro">Los ingredientes se agrupan únicamente cuando coinciden el nombre y la unidad. Se conserva la receta de la que viene cada producto.</p><div id="compra-items"></div><section class="compra-nuevo"><h4>Añadir producto manual</h4><div class="compra-nuevo-grid"><label>Producto<input id="compra-nuevo" placeholder="Producto" maxlength="180"></label><label>Cantidad<input id="compra-cantidad" inputmode="decimal" placeholder="Opcional"></label><label>Unidad<input id="compra-unidad" placeholder="g, ml, ud…"></label></div><button id="compra-add" class="boton">Añadir producto</button></section><div class="compra-herramientas"><button id="compra-copiar" class="texto">Copiar</button><button id="compra-compartir" class="texto">Compartir</button><button id="compra-imprimir" class="texto">Imprimir</button></div></div><div class="pie-filtros"><button id="compra-cerrar" class="texto">Cerrar</button><button id="compra-limpiar" class="texto">Vaciar lista</button></div></section>`;
  document.body.append(overlay);document.body.classList.add('compra-abierta');
  const cont=overlay.querySelector('#compra-items');
  const fuentesTexto=i=>fuentesCompra(i).map(o=>`${o.receta||'Manual'}${o.grupo?' · '+o.grupo:''}`).filter(Boolean).join(' / ');
  const render=()=>{
    items.sort((a,b)=>(Number(a.orden)||0)-(Number(b.orden)||0));
    cont.innerHTML=items.map((i,n)=>`<article class="compra-fila ${i.comprado?'esta-comprado':''}" data-item="${esc(i.id)}"><div class="compra-fila-check"><input type="checkbox" data-check="${esc(i.id)}" aria-label="Marcar ${esc(i.nombre)} como comprado" ${i.comprado?'checked':''}></div><div class="compra-fila-contenido"><input class="compra-editar-nombre" data-name="${esc(i.id)}" aria-label="Nombre del producto" value="${esc(i.nombre)}" maxlength="180"><div class="compra-cantidades"><label>Cantidad<input data-quantity="${esc(i.id)}" inputmode="decimal" aria-label="Cantidad de ${esc(i.nombre)}" value="${i.cantidad==null?'':esc(Math.round(Number(i.cantidad)*10000)/10000)}" placeholder="—"></label><label>Unidad<input data-unit="${esc(i.id)}" aria-label="Unidad de ${esc(i.nombre)}" value="${esc(i.unidad||'')}" placeholder="—"></label></div><small>${esc(fuentesTexto(i))}</small></div><div class="compra-fila-acciones"><button type="button" data-move="up" data-id="${esc(i.id)}" aria-label="Subir producto" ${n===0?'disabled':''}>↑</button><button type="button" data-move="down" data-id="${esc(i.id)}" aria-label="Bajar producto" ${n===items.length-1?'disabled':''}>↓</button><button type="button" data-del="${esc(i.id)}" aria-label="Eliminar producto">×</button></div></article>`).join('')||'<p class="dlg-texto">La lista está vacía.</p>';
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
    try{
      if(e.target.dataset.check){item.comprado=e.target.checked;}
      if(e.target.dataset.name){const v=e.target.value.trim();if(!v)throw new Error('El nombre no puede quedar vacío.');item.nombre=v;}
      if(e.target.dataset.quantity){const raw=e.target.value.trim();if(!raw)item.cantidad=null;else{const n=Number(raw.replace(',','.'));if(!Number.isFinite(n)||n<0)throw new Error('Introduce una cantidad válida y no negativa.');item.cantidad=n;}}
      if(e.target.dataset.unit)item.unidad=e.target.value.trim();
      await dbPut('compra',item);
      if(e.target.dataset.check){const fila=e.target.closest('.compra-fila');if(fila)fila.classList.toggle('esta-comprado',!!item.comprado);}
    }catch(err){alert(err.message);render();}
  };
  cont.onclick=async e=>{
    const del=e.target.closest('[data-del]');
    if(del){const id=del.dataset.del;await dbDelete('compra',id);items.splice(items.findIndex(x=>String(x.id)===String(id)),1);await persistirOrden();render();return;}
    const move=e.target.closest('[data-move]');
    if(move){const index=items.findIndex(x=>String(x.id)===String(move.dataset.id));const next=index+(move.dataset.move==='up'?-1:1);if(index<0||next<0||next>=items.length)return;[items[index],items[next]]=[items[next],items[index]];await persistirOrden();render();}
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
  const textoLista=()=>items.map(i=>`${i.comprado?'[x]':'[ ]'} ${i.nombre}${i.cantidad!=null?' · '+String(Math.round(Number(i.cantidad)*1000)/1000).replace('.',','):''}${i.unidad?' '+i.unidad:''}${fuentesTexto(i)?' — '+fuentesTexto(i):''}`).join('\n');
  overlay.querySelector('#compra-copiar').onclick=async()=>{const text=textoLista();try{await navigator.clipboard.writeText(text);alert('Lista copiada.');}catch(_){prompt('Copia la lista:',text);}};
  overlay.querySelector('#compra-compartir').onclick=async()=>{const text=textoLista();try{if(navigator.share)await navigator.share({title:'Lista de la compra · Recueil',text});else{await navigator.clipboard.writeText(text);alert('Lista copiada para compartir.');}}catch(err){if(err?.name!=='AbortError')prompt('Copia la lista para compartir:',text);}};
  overlay.querySelector('#compra-imprimir').onclick=()=>window.print();
  overlay.querySelector('#compra-limpiar').onclick=async()=>{if(!items.length)return;if(!confirm('¿Vaciar toda la lista de la compra? Esta acción no se puede deshacer desde la lista.'))return;for(const i of items)await dbDelete('compra',i.id);items.length=0;render();};
}


/* ---------- Copias de seguridad e historial recuperable ---------- */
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
    if (Array.isArray(backup.historial)) backup.historial.forEach(v => { if (v && v.receta) limpiarObsoletos(v.receta); });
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
    const historialesEntrantes = Array.isArray(backup.historial) ? backup.historial.filter(v => {
      const base = v?.id == null ? null : bases.get(String(v.id));
      return !!(v?.key && base && v.receta && String(v.receta.id) === String(v.id) &&
        typeof v.fecha === 'string' && esRecetaImportable(v.receta, base));
    }) : [];
    const comprasEntrantes = Array.isArray(backup.compra) ? backup.compra.filter(item =>
      item?.id != null && typeof item.nombre === 'string' && item.nombre.trim() &&
      (item.cantidad == null || (Number.isFinite(Number(item.cantidad)) && Number(item.cantidad) >= 0)) &&
      (item.unidad == null || typeof item.unidad === 'string')
    ) : [];
    const resumen = `Copia analizada:\n${entrantes.length} recetas revisadas.\n${cambios.length} recetas con cambios que se pueden restaurar.\n${iguales} recetas idénticas.\n${desconocidas.length} IDs ajenos al catálogo (se omitirán).\n${historialesEntrantes.length} versiones de historial.\n${comprasEntrantes.length} productos de compra.\n\nLas recetas desconocidas nunca se crearán. Las recetas modificadas guardarán primero su versión local en el historial. Los productos con IDs en conflicto no sobrescribirán los existentes. ¿Continuar?`;
    if (!confirm(resumen)) return;
    try { await crearRespaldoAutomatico('Antes de importar una copia'); }
    catch (errRespaldo) { throw new Error('No se importó nada porque no se pudo crear el respaldo automático previo: ' + (errRespaldo?.message || errRespaldo)); }

    const fechaImportacion = new Date().toISOString();
    let resultado = { recetas: 0, historial: 0, compra: 0 };
    await ejecutarTransaccion(['recetas', 'historial', 'compra'], 'readwrite', (tx, setResult) => {
      const storeRecetas = tx.objectStore('recetas');
      const storeHistorial = tx.objectStore('historial');
      const storeCompra = tx.objectStore('compra');
      const reqHistorial = storeHistorial.getAll();
      const reqCompra = storeCompra.getAll();
      let historialListo = false, compraLista = false;
      let existentesHistorial = [], existentesCompra = [];
      const aplicar = () => {
        if (!historialListo || !compraLista) return;
        try {
          const historialMap = new Map(existentesHistorial.map(v => [String(v.key), v]));
          for (const r of cambios) {
            const id = String(r.id);
            const base = bases.get(id);
            const previo = actuales.get(id);
            const key = `${id}:${Date.now()}:${hashSimple(JSON.stringify(previo))}`;
            const snapshot = { key, id: base.id, fecha: fechaImportacion, receta: clonarDato(previo) };
            historialMap.set(String(key), snapshot);
            storeHistorial.put(snapshot);
            // Restaurar los campos de la copia sin eliminar campos adicionales locales ausentes en copias antiguas.
            storeRecetas.put(paraAlmacen({ ...clonarDato(previo), ...clonarDato(r), id: base.id }));
            resultado.recetas++;
          }
          for (const v of historialesEntrantes) {
            const id = String(v.id);
            const contenido = JSON.stringify(v.receta);
            const duplicado = [...historialMap.values()].some(x => String(x.id) === id && String(x.fecha) === String(v.fecha) && JSON.stringify(x.receta) === contenido);
            if (duplicado) continue;
            const originalKey = String(v.key);
            const colision = historialMap.has(originalKey);
            const key = colision ? `${originalKey}:import-${hashSimple(contenido + String(v.fecha))}` : originalKey;
            if (historialMap.has(key)) continue;
            const item = { ...clonarDato(v), key };
            historialMap.set(key, item);
            storeHistorial.put(item);
            resultado.historial++;
          }
          // Mantener como máximo 20 versiones por receta, sin tocar las recetas ni las versiones de otras IDs.
          const porReceta = new Map();
          for (const v of historialMap.values()) {
            const id = String(v.id);
            if (!porReceta.has(id)) porReceta.set(id, []);
            porReceta.get(id).push(v);
          }
          for (const versiones of porReceta.values()) {
            versiones.sort((a, b) => String(b.fecha || '').localeCompare(String(a.fecha || '')));
            versiones.slice(20).forEach(v => { storeHistorial.delete(v.key); historialMap.delete(String(v.key)); });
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
      reqHistorial.onerror = () => { try { tx.abort(); } catch (_) {} };
      reqHistorial.onsuccess = () => { existentesHistorial = reqHistorial.result || []; historialListo = true; aplicar(); };
      reqCompra.onerror = () => { try { tx.abort(); } catch (_) {} };
      reqCompra.onsuccess = () => { existentesCompra = reqCompra.result || []; compraLista = true; aplicar(); };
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
    alert(`Importación terminada.\nRecetas restauradas: ${resultado.recetas}.\nVersiones de historial añadidas: ${resultado.historial}.\nProductos de compra añadidos: ${resultado.compra}.\nIDs ajenos omitidos: ${desconocidas.length}.\nNo se ha creado ni eliminado ninguna receta.`);
  } catch (err) {
    console.error('Recueil: importación cancelada o fallida.', err);
    alert('No se pudo importar la copia: ' + (err?.message || err));
  }
}
function aplanarParaComparacion(valor, ruta = '', salida = {}, profundidad = 0) {
  if (profundidad > 8) {
    salida[ruta || 'contenido'] = '[estructura profunda]';
    return salida;
  }
  if (valor === null || typeof valor !== 'object') {
    salida[ruta || 'valor'] = valor;
    return salida;
  }
  if (Array.isArray(valor)) {
    if (!valor.length) salida[ruta || 'valor'] = [];
    valor.forEach((item, i) => aplanarParaComparacion(item, `${ruta}[${i + 1}]`, salida, profundidad + 1));
    return salida;
  }
  const claves = Object.keys(valor).sort((a, b) => a.localeCompare(b, 'es'));
  if (!claves.length) salida[ruta || 'valor'] = {};
  claves.forEach(k => aplanarParaComparacion(valor[k], ruta ? `${ruta}.${k}` : k, salida, profundidad + 1));
  return salida;
}
function resumirCambiosReceta(anterior, actual) {
  const a = aplanarParaComparacion(limpiarObsoletos(clonarDato(anterior || {})));
  const b = aplanarParaComparacion(limpiarObsoletos(clonarDato(actual || {})));
  const claves = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => k !== 'fechaActualizacion').sort((x, y) => x.localeCompare(y, 'es'));
  return claves.filter(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])).map(k => ({
    campo: k,
    antes: Object.prototype.hasOwnProperty.call(a, k) ? a[k] : undefined,
    despues: Object.prototype.hasOwnProperty.call(b, k) ? b[k] : undefined,
    añadido: !Object.prototype.hasOwnProperty.call(a, k),
    eliminado: !Object.prototype.hasOwnProperty.call(b, k)
  }));
}
function textoValorHistorial(valor) {
  if (valor === undefined) return '—';
  if (valor === null) return 'null';
  if (typeof valor === 'string') return valor || '(vacío)';
  if (typeof valor === 'object') return JSON.stringify(valor);
  return String(valor);
}
function etiquetaCampoHistorial(campo) {
  const etiquetas = {
    titulo: 'Título', descripcion: 'Descripción', categoria: 'Categoría', volumen: 'Volumen',
    imagen: 'Fotografía', raciones: 'Raciones', tipo: 'Tipo',
    ingredientes: 'Ingredientes', pasos: 'Elaboración', notas: 'Notas',
    etiquetas: 'Etiquetas', alergenos: 'Alérgenos', fechaActualizacion: 'Fecha de actualización'
  };
  const raiz = campo.split(/[.[]/)[0];
  return (etiquetas[raiz] || raiz) + (campo === raiz ? '' : ` · ${campo.slice(raiz.length).replace(/^\./, '')}`);
}
async function mostrarHistorial(r){
  if (!r || !esRecetaExistente(r)) return;
  const versiones=(await dbAll('historial'))
    .filter(v=>String(v.id)===String(r.id) && v.receta && String(v.receta.id)===String(r.id))
    .sort((a,b)=>String(b.fecha||'').localeCompare(String(a.fecha||'')));
  const baseCatalogo=catalogoBase.get(String(r.id));
  const diferenciasConCatalogo=baseCatalogo?resumirCambiosReceta(baseCatalogo,r).length:0;
  const focoPrevio=document.activeElement;
  const overlay=document.createElement('div');overlay.className='panel historial-overlay';overlay.style.zIndex='50';
  overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros historial-dialog" role="dialog" aria-modal="true" aria-label="Historial de receta"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Historial · ${esc(r.titulo)}</h3><i></i></div><p class="historial-intro">Se conservan hasta 20 versiones anteriores. Puedes comparar cada una con la receta actual antes de restaurarla.</p><div class="historial-actual"><div><span class="historial-kicker">VERSIÓN ACTUAL</span><strong>${esc(r.titulo)}</strong><small>Estado guardado actualmente</small></div><span class="historial-badge">Actual</span></div>${diferenciasConCatalogo>0?`<div class="historial-original"><small>${diferenciasConCatalogo} ${diferenciasConCatalogo===1?'campo difiere':'campos difieren'} de la receta original del catálogo.</small><button class="texto" id="hist-original" type="button">Restaurar original del catálogo</button></div>`:''}<div id="hist-list"></div><div id="hist-comparacion" class="historial-comparacion" aria-live="polite"><p class="dlg-texto">Selecciona «Comparar» en una versión para revisar sus diferencias.</p></div></div><div class="pie-filtros"><button class="texto" id="hist-cerrar">Cerrar</button></div></section>`;
  document.body.append(overlay);
  const cont=overlay.querySelector('#hist-list');
  const comparacion=overlay.querySelector('#hist-comparacion');
  const fecha=v=>{const d=new Date(v);return Number.isNaN(d.getTime())?'Fecha desconocida':d.toLocaleString('es-ES');};
  cont.innerHTML=versiones.map((v,i)=>{
    const cambios=resumirCambiosReceta(v.receta,r);
    const cantidad=cambios.length;
    return `<article class="fila-historial-avanzada"><div class="fila-historial-info"><span class="historial-kicker">VERSIÓN ANTERIOR ${versiones.length-i}</span><strong>${esc(fecha(v.fecha))}</strong><small>${cantidad===0?'Sin diferencias detectadas':`${cantidad} ${cantidad===1?'campo modificado':'campos modificados'} respecto a la versión actual`}</small></div><div class="fila-historial-acciones"><button class="texto" data-comparar="${i}" type="button">Comparar</button><button class="texto" data-restaurar="${i}" type="button">Restaurar</button></div></article>`;
  }).join('')||'<p class="dlg-texto">Todavía no hay versiones anteriores guardadas. Cuando edites una receta, su versión previa aparecerá aquí.</p>';
  const alTeclear=ev=>{if(ev.key==='Escape'){const ds=[...document.querySelectorAll('[role="dialog"]')].filter(el=>el.getClientRects().length);if(ds[ds.length-1]!==overlay.querySelector('[role="dialog"]'))return;ev.preventDefault();cerrar();}};
  let restaurarAccesibilidad=()=>{};
  const cerrar=()=>{restaurarAccesibilidad();overlay.remove();removeEventListener('keydown',alTeclear);if(focoPrevio&&focoPrevio.focus)focoPrevio.focus();};
  addEventListener('keydown',alTeclear);
  restaurarAccesibilidad=activarDialogoAccesible(overlay,cerrar);
  overlay.querySelector('.velo').onclick=cerrar;
  overlay.querySelector('#hist-cerrar').onclick=cerrar;
  overlay.querySelector('#hist-cerrar').focus();
  const botonOriginal=overlay.querySelector('#hist-original');
  if(botonOriginal)botonOriginal.onclick=async()=>{
    if(!confirm('Se restaurará la receta original del catálogo. Tu versión actual se guardará como una nueva entrada del historial y no se perderá. ¿Continuar?'))return;
    try{
      await guardarRecetaLocal(clonarDato(baseCatalogo),r);
      cerrar();refrescarTrasGuardar(r.id);
    }catch(err){alert('No se pudo restaurar el original: '+err.message);}
  };
  cont.onclick=async ev=>{
    const comparar=ev.target.closest('[data-comparar]');
    if(comparar){
      const v=versiones[Number(comparar.dataset.comparar)];
      if(!v)return;
      const cambios=resumirCambiosReceta(v.receta,r);
      comparacion.innerHTML=`<div class="historial-comparacion-head"><div><span class="historial-kicker">COMPARACIÓN</span><h4>Versión anterior frente a versión actual</h4><p>${esc(fecha(v.fecha))} → Actual</p></div><span class="historial-total">${cambios.length} cambios</span></div>${cambios.length?`<div class="historial-cambios">${cambios.slice(0,100).map(c=>`<article class="historial-cambio"><strong>${esc(etiquetaCampoHistorial(c.campo))}</strong><div class="historial-valores"><div><small>${c.añadido?'No existía':'Antes'}</small><p>${esc(textoValorHistorial(c.antes).slice(0,700))}</p></div><div><small>${c.eliminado?'Ya no existe':'Ahora'}</small><p>${esc(textoValorHistorial(c.despues).slice(0,700))}</p></div></div></article>`).join('')}</div>${cambios.length>100?'<p class="historial-mas">Se muestran los primeros 100 cambios. La comparación completa sigue disponible en la copia exportada.</p>':''}`:'<p class="dlg-texto">No se han detectado diferencias entre esta versión y la actual.</p>'}`;
      comparacion.scrollIntoView({behavior:'smooth',block:'nearest'});
      return;
    }
    const restaurar=ev.target.closest('[data-restaurar]');
    if(!restaurar)return;
    const v=versiones[Number(restaurar.dataset.restaurar)];
    if(!v || !v.receta || String(v.receta.id)!==String(r.id))return;
    if(!confirm(`Se restaurará la versión del ${fecha(v.fecha)}. La versión actual se guardará como una nueva entrada del historial. Las versiones posteriores no se eliminarán. ¿Continuar?`))return;
    try{
      // Restauración fiel: la versión guardada completa (con sus campos desconocidos), no una mezcla con la actual.
      const restaurada={...clonarDato(v.receta),id:r.id,fechaActualizacion:new Date().toISOString()};
      await guardarRecetaLocal(restaurada,r);
      cerrar();
      refrescarTrasGuardar(r.id);
    }catch(err){alert('No se pudo restaurar: '+err.message);}
  };
}


/* ---------- Datos, sincronización preparada y uso sin conexión ---------- */
// Las ediciones no se envían a GitHub (solo la eliminación de recetas, ver más abajo). Esta sección compara el catálogo del repositorio con los cambios locales,
// detecta conflictos (el catálogo cambió después de editar aquí) y genera un recipes.json listo para subir manualmente.
function trocearCatalogo(texto, esperados) {
  // El archivo está formateado con 2 espacios: cada receta es un bloque entre «  {» y «  }».
  const lineas = texto.split('\n'), bloques = [];
  let actual = null;
  for (const l of lineas) {
    if (actual === null) { if (l === '  {') actual = [l]; continue; }
    actual.push(l);
    if (l === '  }' || l === '  },') { bloques.push(actual.join('\n').replace(/,$/, '')); actual = null; }
  }
  if (actual !== null || bloques.length !== esperados) return null;
  return bloques;
}
function catalogoParaRepositorio() {
  const porId = new Map(recetas.map(r => [String(r.id), r]));
  const ids = [...catalogoCrudo.keys()];
  const salida = [], modificadas = [];
  for (const id of ids) {
    const orig = JSON.parse(catalogoCrudo.get(id));
    const actual = porId.get(id);
    if (!actual) throw new Error('Falta la receta ' + id + ': la exportación se ha cancelado.');
    const candidata = paraAlmacen(actual);
    if (JSON.stringify(candidata) === JSON.stringify(orig)) { salida.push({ id, cambiada: false }); continue; }
    const perdidas = Object.keys(orig).filter(k => !CAMPOS_OBSOLETOS.includes(k) && !Object.prototype.hasOwnProperty.call(candidata, k));
    if (perdidas.length) throw new Error(`La receta ${id} perdería campos (${perdidas.join(', ')}). Exportación cancelada para proteger los datos.`);
    salida.push({ id, cambiada: true, receta: candidata });
    modificadas.push(id);
  }
  if (salida.length !== idsCatalogoBase.size || salida.some((x, i) => x.id !== ids[i])) throw new Error('El inventario de recetas no coincide con el catálogo original. Exportación cancelada.');
  const bloques = catalogoTexto ? trocearCatalogo(catalogoTexto, ids.length) : null;
  let texto;
  if (bloques && bloques.every((b, i) => { try { return JSON.stringify(JSON.parse(b)) === JSON.stringify(JSON.parse(catalogoCrudo.get(ids[i]))); } catch (_) { return false; } })) {
    // Las recetas sin cambios conservan exactamente su texto original, para que Git solo muestre lo realmente modificado.
    texto = '[\n' + salida.map((x, i) => x.cambiada ? JSON.stringify(x.receta, null, 2).split('\n').map(l => '  ' + l).join('\n') : bloques[i]).join(',\n') + '\n]';
  } else {
    texto = JSON.stringify(salida.map(x => x.cambiada ? x.receta : JSON.parse(catalogoCrudo.get(x.id))), null, 2);
  }
  const verificacion = JSON.parse(texto);
  if (!Array.isArray(verificacion) || verificacion.length !== ids.length || verificacion.some((r, i) => String(r.id) !== ids[i])) throw new Error('La verificación del archivo generado ha fallado. No se ha descargado nada.');
  return { texto, modificadas };
}
const huellasCatalogoSesion = new Map();
async function huellaCatalogoSesion(id, algoritmo) {
  const clave = `${id}::${algoritmo || 'sha256'}`;
  if (!huellasCatalogoSesion.has(clave)) huellasCatalogoSesion.set(clave, huella(catalogoCrudo.get(String(id)) || '', algoritmo));
  return huellasCatalogoSesion.get(clave);
}
async function calcularEstadoSync() {
  await cargaCatalogoCompleta;
  const [locales, metas] = await Promise.all([dbAll('recetas'), dbAll('meta')]);
  const metaPorId = new Map(metas.filter(m => m && m.id != null).map(m => [String(m.id), m]));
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
  const cache = await caches.open('recueil-images-v1');
  const rutas = [...new Set(recetas.flatMap(r => [r.imagen, ...(Array.isArray(r.imagenes) ? r.imagenes : [])])
    .filter(x => typeof x === 'string' && x && !/^[a-z][a-z0-9+.-]*:/i.test(x)))];
  const r = { total: rutas.length, guardadas: 0, yaGuardadas: 0, noEncontradas: 0, errores: 0, procesadas: 0 };
  let cursor = 0;
  const trabajador = async () => {
    while (cursor < rutas.length) {
      const ruta = rutas[cursor++];
      try {
        const url = new URL(ruta, location.href).href;
        if (await cache.match(url)) r.yaGuardadas++;
        else {
          const resp = await fetch(url, { cache: 'reload' });
          if (resp.ok && resp.type === 'basic') { await cache.put(url, resp); r.guardadas++; }
          else if (resp.status === 404) r.noEncontradas++;
          else r.errores++;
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
  overlay.innerHTML = `<div class="velo"></div><section class="hoja-filtros datos-dialog" role="dialog" aria-modal="true" aria-label="Datos y sincronización"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Datos y sincronización</h3><i></i></div><p class="compra-intro">Todo se guarda en este dispositivo. Para publicar tus ediciones, descarga el catálogo con tus cambios y súbelo al repositorio. Eliminar una receta, en cambio, se sincroniza directamente con GitHub desde «Sincronización con GitHub».</p><div id="datos-estado" aria-live="polite"><p class="dlg-texto">Comprobando…</p></div><div id="datos-detalle" class="historial-comparacion" aria-live="polite"></div><div class="datos-acciones"><button id="datos-catalogo" class="boton" type="button">Descargar recipes.json con mis cambios</button><button id="datos-copia" class="texto" type="button">Descargar copia completa (con historial y compra)</button><button id="datos-github" class="texto" type="button">Sincronización con GitHub</button></div><div class="sec"><i></i><h3>Uso sin conexión</h3><i></i></div><p class="compra-intro">Las recetas y la lista funcionan sin conexión. Las fotografías solo se guardan cuando las ves; aquí puedes guardarlas todas de una vez. Las 19 imágenes externas de Camposanto no se incluyen en la caché sin conexión y pueden no estar disponibles sin red.</p><div class="datos-acciones"><button id="datos-imagenes" class="boton" type="button">Guardar fotografías para uso sin conexión</button></div><p id="datos-imagenes-estado" class="dlg-texto" aria-live="polite"></p><p id="datos-persist" class="dlg-texto"></p><div class="sec"><i></i><h3>Respaldos automáticos</h3><i></i></div><p class="compra-intro">Antes de importar una copia se guarda un respaldo en este dispositivo (se conservan los 3 últimos).</p><div id="datos-respaldos"></div></div><div class="pie-filtros"><button class="texto" id="datos-cerrar" type="button">Cerrar</button></div></section>`;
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
    const conflictos = datos.items.filter(x => x.conflicto).length;
    const pendientes = datos.items.filter(x => x.referenciaPendiente).length;
    const resumen = `${datos.total} recetas en el catálogo · ${datos.items.length} con cambios locales${conflictos ? ` · <b>${conflictos} en conflicto</b>` : ''}`;
    estado.innerHTML = `<p class="datos-resumen">${resumen}</p>` + (pendientes ? `<p class="aviso-referencia-antigua" role="note">Aviso: ${pendientes} receta(s) tienen cambios anteriores a la actualización 08 y no conservan una huella de referencia. No es posible saber si el catálogo cambió antes de esas ediciones. Revisa cada comparación con el catálogo actual y adopta la referencia solo después de comprobarla.</p>` : '') + (datos.sinComprobar ? '<p class="dlg-texto">En este navegador no se puede comprobar si el catálogo cambió (falta SHA-256).</p>' : '') +
      (datos.items.length ? datos.items.map(x => `<article class="fila-historial-avanzada" data-id="${esc(x.id)}"><div class="fila-historial-info"><span class="historial-kicker">${x.conflicto ? 'CONFLICTO: EL CATÁLOGO CAMBIÓ DESPUÉS DE TU EDICIÓN' : 'CAMBIOS LOCALES'}</span><strong>${esc(x.receta.titulo)}</strong><small>${x.cambios.length} ${x.cambios.length === 1 ? 'campo' : 'campos'}${x.receta.fechaActualizacion ? ' · ' + esc(fechaTxt(x.receta.fechaActualizacion)) : ''}</small></div><div class="fila-historial-acciones"><button class="texto" type="button" data-ver="${esc(x.id)}">Ver cambios</button>${x.referenciaPendiente ? `<button class="texto" type="button" data-adoptar="${esc(x.id)}" ${revisadasLegacy.has(x.id)?'':'disabled'}>Adoptar referencia tras revisar</button>` : ''}${x.conflicto ? `<button class="texto" type="button" data-resolver="${esc(x.id)}">Resolver campo a campo</button><button class="texto" type="button" data-conservar="${esc(x.id)}">Conservar la mía</button><button class="texto" type="button" data-catalogo="${esc(x.id)}">Usar catálogo</button>` : ''}</div></article>`).join('') : '<p class="dlg-texto">No hay cambios locales respecto al catálogo.</p>');
  };
  estado.onclick = async ev => {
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
        if(!confirm('Se guardará la combinación elegida. La versión local actual quedará registrada en el historial. ¿Aplicar la resolución?'))return;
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
          detalle.innerHTML='<p class="dlg-texto">Resolución guardada en el dispositivo y versión anterior conservada en el historial.</p>';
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
      detalle.innerHTML = `<div class="historial-comparacion-head"><div><span class="historial-kicker">${x.conflicto ? 'DIFERENCIAS CON EL CATÁLOGO ACTUAL' : 'CAMBIOS RESPECTO AL CATÁLOGO'}</span><h4>${esc(x.receta.titulo)}</h4></div><span class="historial-total">${x.cambios.length} cambios</span></div>${pintarCambios(x.cambios)}`;
      detalle.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } else if (conservar) {
      const x = item(conservar.dataset.conservar); if (!x) return;
      if (!confirm('Se conservará tu versión y se tomará el catálogo actual como nueva referencia. No se modifica ninguna receta. ¿Continuar?')) return;
      try { await dbPut('meta', { key: 'base:' + x.id, id: x.id, baseHash: await huellaCatalogoSesion(x.id), fecha: new Date().toISOString() }); detalle.innerHTML = ''; await pintarEstado(); }
      catch (err) { alert('No se pudo registrar la decisión: ' + err.message); }
    } else if (usarCat) {
      const x = item(usarCat.dataset.catalogo); if (!x) return;
      if (!confirm('Se usará la versión del catálogo. Tu versión actual se guardará en el historial de la receta y podrás recuperarla. ¿Continuar?')) return;
      try {
        const actualReceta = recetas.find(r => String(r.id) === x.id);
        await guardarRecetaLocal(clonarDato(x.base), actualReceta);
        await dbPut('meta', { key: 'base:' + x.id, id: x.id, baseHash: await huellaCatalogoSesion(x.id), fecha: new Date().toISOString() });
        detalle.innerHTML = ''; refrescarTrasGuardar(x.id); await pintarEstado();
      } catch (err) { alert('No se pudo aplicar el catálogo: ' + err.message); }
    }
  };
  overlay.querySelector('#datos-catalogo').onclick = () => {
    try {
      const { texto, modificadas } = catalogoParaRepositorio();
      if (!modificadas.length && !confirm('No hay cambios locales: el archivo será idéntico al actual. ¿Descargarlo igualmente?')) return;
      descargarTexto('recipes.json', texto);
      detalle.innerHTML = `<p class="dlg-texto">Se ha descargado recipes.json con ${idsCatalogoBase.size} recetas (${modificadas.length} modificadas). Sustituye el archivo en tu repositorio, revisa la diferencia en GitHub antes de confirmar el cambio y recarga la aplicación.</p>`;
    } catch (err) { alert('No se pudo generar el catálogo: ' + (err?.message || err)); }
  };
  overlay.querySelector('#datos-copia').onclick = exportarJSON;
  overlay.querySelector('#datos-github').onclick = mostrarGitHub;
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
      overlay.querySelector('#datos-persist').textContent = ok ? 'Almacenamiento protegido: el navegador no borrará tus cambios por falta de espacio.' : 'El navegador no ha concedido almacenamiento protegido; haz copias de seguridad de vez en cuando.';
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
if ($('#datos')) $('#datos').onclick = mostrarDatos;


/* ---------- Eliminación de recetas y sincronización con GitHub ---------- */
// La eliminación es real: se borra de recipes.json y del repositorio de GitHub (un único commit) y de este dispositivo.
// El token se pide en pantalla, vive solo en la memoria del módulo github-sync.js y nunca se guarda en ningún almacenamiento.
const GH_REPO = { owner: 'GeTSxNT9', repo: 'Recueil', rama: 'main' };
const github = globalThis.RecueilGitHub ? globalThis.RecueilGitHub.crearCliente(GH_REPO) : null;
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
const mensajeGH = e => (globalThis.RecueilGitHub && e instanceof globalThis.RecueilGitHub.ErrorGitHub) ? e.message : 'Error inesperado. No se ha confirmado ningún cambio.';

function formularioToken(cont, alConectar) {
  cont.innerHTML = `<label class="campo">Token de acceso personal (fine-grained)<input id="gh-token" type="password" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="github_pat_…"></label><p id="gh-msg" class="dlg-texto" role="status" aria-live="polite"></p><div class="datos-acciones"><button id="gh-conectar" class="boton solido" type="button">Conectar</button></div>`;
  const campo = cont.querySelector('#gh-token'), msg = cont.querySelector('#gh-msg'), boton = cont.querySelector('#gh-conectar');
  const intentar = async () => {
    if (!campo.value.trim()) { msg.textContent = 'Introduce el token.'; return; }
    boton.disabled = true; msg.textContent = 'Comprobando con GitHub…';
    try {
      await github.conectar(campo.value);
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
    <p class="compra-intro">Permite que «Eliminar receta» borre la receta y sus fotografías exclusivas directamente en <b>${esc(GH_REPO.owner + '/' + GH_REPO.repo)}</b> (rama ${esc(GH_REPO.rama)}), en un único commit. No se envía nada más a GitHub y no se usa ningún otro servicio.</p>
    <p class="aviso-referencia-antigua" role="note"><b>Sobre la seguridad.</b> El token solo se guarda en la memoria de esta pestaña: no se escribe en el código, en el repositorio, ni en localStorage, sessionStorage o IndexedDB, y se pierde al recargar o al desconectar. Aun así, una aplicación web estática <b>no puede garantizar</b> que un token sea secreto: un script comprometido o una extensión maliciosa que se ejecute en esta página podría leerlo. Esta solución <b>no ofrece la misma seguridad</b> que un servidor intermediario. Para reducir el riesgo, usa un token de granularidad fina limitado a este repositorio, con caducidad corta, y revócalo en GitHub cuando termines.</p>
    <div id="gh-estado" aria-live="polite"></div><div id="gh-zona"></div>
    <details class="gh-ayuda"><summary>Cómo crear el token</summary><ol>
      <li>En GitHub: Settings → Developer settings → Personal access tokens → <b>Fine-grained tokens</b> → Generate new token.</li>
      <li><b>Repository access</b>: «Only select repositories» → <b>${esc(GH_REPO.owner + '/' + GH_REPO.repo)}</b>.</li>
      <li><b>Permissions</b> → Repository permissions: <b>Contents: Read and write</b> (Metadata: Read-only se añade solo).</li>
      <li>Pon una caducidad corta (por ejemplo 7 días), genera el token, cópialo y pégalo aquí.</li></ol></details></div>
    <div class="pie-filtros"><button class="texto" id="gh-cerrar" type="button">Cerrar</button></div>`);
  const estado = m.overlay.querySelector('#gh-estado'), zona = m.overlay.querySelector('#gh-zona');
  m.overlay.querySelector('#gh-cerrar').onclick = m.cerrar;
  const pintar = () => {
    if (github.conectado()) {
      estado.innerHTML = `<p class="datos-resumen">Conectado a <b>${esc(GH_REPO.owner + '/' + GH_REPO.repo)}</b>. El token no se muestra.</p>`;
      zona.innerHTML = `<div class="datos-acciones"><button id="gh-desconectar" class="boton" type="button">Desconectar</button></div>`;
      zona.querySelector('#gh-desconectar').onclick = () => { github.desconectar(); pintar(); };
    } else {
      estado.innerHTML = `<p class="datos-resumen">Sin conexión con GitHub.</p>`;
      formularioToken(zona, pintar);
    }
  };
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
  catalogoTexto = res.texto || '';
  if (actual && String(actual.id) === id) actual = null;
  [...selVol].forEach(v => { if (!recetas.some(x => String(x.id) !== id && String(x.volumen) === v)) selVol.delete(v); });
  [...selCat].forEach(c => { if (!recetas.some(x => x.categoria === c)) selCat.delete(c); });
  // 3. IndexedDB: versión local, historial, referencia de sincronización y referencias en la lista de la compra.
  try {
    await ejecutarTransaccion(['recetas', 'historial', 'meta', 'compra'], 'readwrite', tx => {
      tx.objectStore('recetas').delete(r.id);
      const hist = tx.objectStore('historial'), pedirH = hist.getAll();
      pedirH.onsuccess = () => (pedirH.result || []).filter(v => String(v.id) === id).forEach(v => hist.delete(v.key));
      tx.objectStore('meta').delete('base:' + id);
      const compra = tx.objectStore('compra'), pedirC = compra.getAll();
      pedirC.onsuccess = () => (pedirC.result || []).forEach(it => { const n = desvincularCompra(it, id, r.titulo); if (n) compra.put(n); });
    });
  } catch (_) { avisos.push('No se pudieron limpiar por completo los datos locales (historial o lista de la compra) de esta receta.'); }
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
  if (location.hash) location.hash = ''; else cerrar();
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
    if (!github.conectado()) {
      cuerpo.innerHTML = `<p>Para eliminar «${titulo}» tienes que conectar antes con GitHub.</p><p class="dlg-texto">El token solo se guarda en la memoria de esta pestaña. Un token en una aplicación web estática no es completamente secreto frente a scripts comprometidos; usa uno limitado a este repositorio y con caducidad corta.</p><div id="el-token"></div>`;
      pie.innerHTML = `<button class="texto" id="el-cancelar" type="button">Cancelar</button>`;
      botonCancelar(); formularioToken(cuerpo.querySelector('#el-token'), vistaConfirmar); return;
    }
    cuerpo.innerHTML = `<p class="el-titulo">«${titulo}»</p><p>Se eliminará de forma definitiva:</p><ul class="el-lista"><li><code>recipes.json</code> en GitHub (${repoTxt}).</li><li>Sus fotografías propias del repositorio. Las que use otra receta se conservan.</li><li>Sus cambios locales, historial y marcas en este dispositivo.</li></ul><p class="dlg-texto">Todo se envía en un único commit: si GitHub lo rechaza, no se elimina nada. Desde la aplicación no se puede deshacer (el commit sí queda en el historial de GitHub).</p>`;
    pie.innerHTML = `<button class="texto" id="el-cancelar" type="button">Cancelar</button><button class="boton peligro" id="el-confirmar" type="button">Eliminar receta</button>`;
    botonCancelar();
    const confirmar = pie.querySelector('#el-confirmar');
    confirmar.onclick = ejecutar; confirmar.focus();
  };
  const vistaError = e => {
    if (e && (e.codigo === 'token' || e.codigo === 'sin-sesion')) github.desconectar();
    cuerpo.innerHTML = `<p class="gh-error" role="alert"><b>No se ha podido eliminar la receta.</b></p><p>${esc(mensajeGH(e))}</p><p class="dlg-texto">La aplicación no ha marcado «${titulo}» como eliminada. Puedes reintentarlo: si el cambio ya se había aplicado en GitHub, el reintento lo detectará.</p>`;
    pie.innerHTML = `<button class="texto" id="el-cancelar" type="button">Cerrar</button><button class="boton" id="el-reintentar" type="button">Volver a intentar</button>`;
    botonCancelar(); pie.querySelector('#el-reintentar').onclick = vistaConfirmar; pie.querySelector('#el-reintentar').focus();
  };
  const vistaExito = (res, avisosLocales) => {
    const i = res.informe || {}, lista = [];
    if (res.yaEliminada) lista.push('La receta ya no estaba en GitHub; se ha limpiado en este dispositivo.');
    else lista.push(`Commit creado en GitHub${res.commit ? ' (' + esc(res.commit.slice(0, 7)) + ')' : ''}${res.verificado ? ' y verificado' : ''}.`);
    if (i.eliminadas?.length) lista.push(`${i.eliminadas.length} ${i.eliminadas.length === 1 ? 'fotografía eliminada' : 'fotografías eliminadas'} del repositorio.`);
    if (i.conservadasPorCompartidas?.length) lista.push(`${i.conservadasPorCompartidas.length} fotografía(s) conservada(s) porque las usa otra receta.`);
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

/* ---------- Menú «Más» de la cabecera ---------- */
(function () {
  const menu = $('#menu-mas'); if (!menu) return;
  const cerrarMenu = () => { menu.open = false; };
  document.addEventListener('click', e => { if (menu.open && (!menu.contains(e.target) || e.target.closest('.mas-menu button'))) cerrarMenu(); });
  menu.addEventListener('keydown', e => { if (e.key === 'Escape' && menu.open) { cerrarMenu(); menu.querySelector('summary').focus(); } });
})();
