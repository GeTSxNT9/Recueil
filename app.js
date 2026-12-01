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
function esRecetaExistente(r) {
  return !!r && r.id != null && idsCatalogoBase.has(String(r.id));
}
if (!['volumen', 'az', 'nuevas'].includes(orden)) orden = 'az';
if (!['rejilla', 'lista'].includes(vista)) vista = 'rejilla';

/* ---------- Persistencia local-first ---------- */
const DB_NAME = 'recueil-local', DB_VERSION = 1;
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
async function guardarRecetaLocal(r, previo) {
  const indice = recetas.findIndex(x => String(x.id) === String(r?.id));
  if (!esRecetaExistente(r) || !previo || String(r.id) !== String(previo.id) ||
      indice < 0 || !esRecetaExistente(recetas[indice])) {
    throw new Error('Operación bloqueada: solo se pueden modificar recetas que ya existen en el catálogo original.');
  }
  const copiaPrevia = JSON.parse(JSON.stringify(previo));
  const copiaNueva = JSON.parse(JSON.stringify(r));
  const fecha = new Date().toISOString();
  const sufijo = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID() : Math.random().toString(36).slice(2);
  const entrada = { key: `${r.id}:${Date.now()}:${sufijo}`, id: r.id, fecha, receta: copiaPrevia };
  await ejecutarTransaccion(['recetas', 'historial'], 'readwrite', tx => {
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
        tx.objectStore('recetas').put(copiaNueva);
      } catch (_) {
        try { tx.abort(); } catch (_) {}
      }
    };
  });
  // Actualizar memoria únicamente después de confirmar toda la transacción.
  recetas[indice] = copiaNueva;
}
async function exportarJSON() {
  try {
    // La exportación es una copia de seguridad; nunca modifica IndexedDB ni el catálogo.
    const copia = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      recetas: JSON.parse(JSON.stringify(recetas)),
      historial: await dbAll('historial'),
      compra: await dbAll('compra')
    };
    const blob = new Blob([JSON.stringify(copia, null, 2)], {
      type: 'application/json;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = `recueil-copia-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(enlace);
    enlace.click();
    enlace.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    console.error('Recueil: no se pudo crear la copia de seguridad.', error);
    alert('No se pudo exportar la copia de seguridad: ' + (error?.message || error));
  }
}

$('#exportar').onclick=exportarJSON;
$('#importar').onclick=()=>$('#archivo-importar').click();
$('#archivo-importar').onchange=importarJSON;
$('#compra').onclick=mostrarCompra;

/* ---------- Tema ---------- */
function pintarTema() { $('#tema').textContent = document.documentElement.dataset.tema === 'oscuro' ? 'Modo claro' : 'Modo oscuro'; }
$('#tema').onclick = () => {
  const t = document.documentElement.dataset.tema === 'oscuro' ? 'claro' : 'oscuro';
  document.documentElement.dataset.tema = t; guardar('tema', t); pintarTema();
};
pintarTema();

/* ---------- Catálogo ---------- */
function foto(r) {
  const ph = `<div class="ph">${esc(r.titulo)}</div>`;
  if (!r.imagen) return ph;
  return `<img class="foto" src="${esc(r.imagen)}" alt="${esc(r.titulo)}" loading="lazy" onerror="this.outerHTML=this.dataset.ph" data-ph="${esc(ph)}">`;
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
    <span class="sello">— ${esc(r.categoria)} —</span>
    <h2>${esc(r.titulo)}</h2>${r.tipo ? `<p class="meta">${esc(r.tipo)}</p>` : ''}${meta ? `<p class="meta">${esc(meta)}</p>` : ''}</a>`;
};
const fila = r => {
  const sub = [r.categoria, r.tipo, ...(r.etiquetas || []).map(cap)].filter(Boolean).join(' / ');
  return `<a class="fila" href="#${esc(r.id)}"><span class="thumb">${r.imagen ? `<img src="${esc(r.imagen)}" alt="" loading="lazy" onerror="this.remove()">` : ''}</span>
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
  const f = { 0: '', .25: '¼', .5: '½', .75: '¾' }[fr];
  return String(ent || !f ? ent : '') + f;
}
const UNI = { bote: 'botes', bola: 'bolas', vaina: 'vainas', tira: 'tiras', rodaja: 'rodajas', hebra: 'hebras', diente: 'dientes', hoja: 'hojas', rama: 'ramas', loncha: 'lonchas', rebanada: 'rebanadas', vaso: 'vasos', lata: 'latas', sobre: 'sobres', taza: 'tazas', puñado: 'puñados', pizca: 'pizcas', chorro: 'chorros', manojo: 'manojos', ramillete: 'ramilletes', cabeza: 'cabezas', trozo: 'trozos', barra: 'barras', bote: 'botes' };
const PLU = Object.fromEntries(Object.entries(UNI).map(([s, p]) => [p, s]));
const unidad = (u, c) => { if (!u) return ''; const s = PLU[u] || u; return UNI[s] ? (c <= 1 ? s : UNI[s]) : u; };
function secciones(ings) {
  const out = []; let cur = { titulo: 'Ingredientes', items: [] };
  for (const i of ings) {
    if (i.grupo) { if (cur.items.length) out.push(cur); cur = { titulo: i.grupo, items: [] }; }
    else cur.items.push(i);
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
function pasosHTML(pasos) {
  const secs = []; let cur = { titulo: null, items: [] };
  for (const p of pasos) {
    if (typeof p === 'object') { if (cur.items.length) secs.push(cur); cur = { titulo: p.grupo, items: [] }; }
    else cur.items.push(p);
  }
  secs.push(cur);
  return secs.filter(s => s.items.length).map(s => (s.titulo ? sec(s.titulo) : '') + `<ol class="pasos">${s.items.map(p => `<li>${esc(p)}</li>`).join('')}</ol>`).join('');
}
const sec = t => `<div class="sec"><i></i><h3>${t}</h3><i></i></div>`;

/* ---------- Detalle ---------- */
function abrir(r) {
  actual = r; raciones = r.raciones || 0;
  const d = $('#detalle');
  d.innerHTML = `
    <div class="barra">
      <button id="cerrar" class="texto">← Volver</button>
      <button id="anadir-compra" class="texto">Añadir ingredientes a compra</button><button id="editar" class="texto">Editar</button><button id="historial" class="texto">Historial</button><button id="compartir-receta" class="texto">Compartir</button><button id="imprimir-receta" class="texto">Imprimir</button><button id="cocina" class="texto" aria-pressed="false">Modo cocina</button>
    </div>
    <div class="ficha">
      <span class="sello">— ${esc(r.categoria)} —</span>
      <h2>${esc(r.titulo)}</h2>
      <p class="datos">${esc(/^00\b/.test(r.volumen) ? 'Restaurantes' : r.volumen.replace(/^\d+\.\s*/, 'Volumen ' + r.volumen.slice(0, 2) + ': '))}${r.origen ? ' / ' + esc(r.origen) : ''}</p>
      ${r.tipo ? `<p class="datos">${esc(r.tipo)}</p>` : ''}
      ${r.etiquetas && r.etiquetas.length ? `<p class="datos">${esc(r.etiquetas.map(cap).join(' / '))}</p>` : ''}
      ${r.alergenos && r.alergenos.length ? `<p class="datos">Alérgenos: <b>${esc(r.alergenos.join(', '))}</b></p>` : ''}
      ${r.imagenTipo ? `<p class="datos">${r.imagenTipo === 'restaurante' ? 'Fotografía del menú de Camposanto' : 'Imagen ilustrativa de referencia; no corresponde necesariamente al emplatado de Camposanto'}</p>` : ''}
      ${marco(r, 'grande')}
      ${(r.imagenes || []).map(s => `<div class="marco grande"><div class="in"><img class="foto" src="${esc(s)}" alt="${esc(r.titulo)}" loading="lazy"></div></div>`).join('')}
      ${r.descripcion ? `<p class="descripcion">${esc(r.descripcion)}</p>` : ''}
      ${secciones(r.ingredientes).length ? sec(secciones(r.ingredientes)[0].titulo) : ''}
      ${r.raciones ? `<div class="escalador">Raciones <button id="menos" aria-label="Menos raciones">−</button><b id="n"></b><button id="mas" aria-label="Más raciones">+</button></div>` : ''}
      <div id="ings"></div>
      ${sec('Elaboración')}
      ${pasosHTML(r.pasos)}
      ${r.notas ? sec('Notas') + `<div class="notas"><p>${esc(Array.isArray(r.notas)?r.notas.join('\n'):r.notas)}</p></div>` : ''}
      ${(r.fuentes || r.fuente) ? sec('Fuentes y procedencia') + `<div class="notas"><p>${esc(Array.isArray(r.fuentes)?r.fuentes.map(f=>typeof f==='string'?f:[f.titulo,f.autor,f.url,f.pagina].filter(Boolean).join(' · ')).join('\n'):r.fuentes || r.fuente)}</p></div>` : ''}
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
  $('#cocina').onclick = alternarCocina;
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
function ruta() {
  const r = recetas.find(x => x.id === decodeURIComponent(location.hash.slice(1)));
  r ? abrir(r) : cerrar();
}
addEventListener('hashchange', ruta);
addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (!$('#panel').hidden) cerrarPanel(); else if (!$('#detalle').hidden) location.hash = '';
});

/* ---------- Modo cocina ---------- */
async function pedirWake() {
  try { if ('wakeLock' in navigator) wake = await navigator.wakeLock.request('screen'); } catch (e) {}
}
async function alternarCocina() {
  cocina = !cocina;
  document.documentElement.style.setProperty('--base', cocina ? '1.3rem' : '');
  const b = $('#cocina'); if (b) b.setAttribute('aria-pressed', cocina);
  if (cocina) await pedirWake();
  else if (wake) { try { await wake.release(); } catch (e) {} wake = null; }
}
document.addEventListener('visibilitychange', () => {
  if (cocina && document.visibilityState === 'visible') pedirWake();
});

/* ---------- Inicio ---------- */
Promise.all([
  fetch('recipes.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' en recipes.json'); return r.json(); }),
  fetch('volumes.json').then(r => r.ok ? r.json() : []).catch(() => [])
]).then(([data, vols]) => {
  if (!Array.isArray(data)) throw new Error('recipes.json no contiene una lista de recetas válida.');
  const nombres = {};
  (Array.isArray(vols) ? vols : []).forEach(v => { if (v && v.n != null) nombres[v.n] = v.nombre; });

  // El catálogo remoto es la fuente principal y se pinta sin esperar a IndexedDB.
  // Un fallo del almacenamiento local nunca debe dejar vacíos el catálogo y los filtros.
  data.forEach(r => {
    if (r && typeof r.volumen === 'number') {
      r.volumen = String(r.volumen).padStart(2, '0') + (nombres[r.volumen] ? '. ' + nombres[r.volumen] : '');
    }
  });
  idsCatalogoBase.clear();
  data.forEach(r => { if (r && r.id != null) idsCatalogoBase.add(String(r.id)); });
  recetas = data.slice();
  pintarFiltros();
  pintarPanel();
  pintarRejilla();
  ruta();

  // Incorporar únicamente cambios locales pertenecientes al catálogo original.
  dbAll('recetas').then(locales => {
    if (!Array.isArray(locales) || !locales.length) return;
    const mapa = new Map(data.map(r => [String(r.id), r]));
    locales.forEach(local => {
      if (!local || local.id == null || !idsCatalogoBase.has(String(local.id))) return;
      const base = mapa.get(String(local.id));
      if (!base) return;
      if (typeof local.titulo !== 'string') return;
      if (Object.prototype.hasOwnProperty.call(base, 'ingredientes') &&
          Array.isArray(local.ingredientes) !== Array.isArray(base.ingredientes)) return;
      if (Object.prototype.hasOwnProperty.call(base, 'pasos') &&
          Array.isArray(local.pasos) !== Array.isArray(base.pasos)) return;
      mapa.set(String(local.id), { ...base, ...local, id: base.id });
    });
    recetas = [...mapa.values()];
    pintarFiltros();
    pintarPanel();
    pintarRejilla();
    ruta();
  }).catch(error => {
    console.warn('Recueil: no se pudieron leer los cambios locales; se mantiene el catálogo remoto.', error);
  });
}).catch(e => {
  $('#vacio').hidden = false;
  $('#vacio').textContent = 'No se pudieron mostrar las recetas (' + e.message + '). Comprueba la conexión o vuelve a cargar la aplicación.';
});

/* ---------- Protección permanente de la colección ---------- */
// Recueil es un catálogo cerrado: la interfaz no puede crear ni eliminar recetas.

/* ---------- Editor, historial y lista de la compra ---------- */
function editarReceta(r) {
  // Editor exclusivamente para recetas existentes; los campos avanzados se editan como JSON
  // para preservar con exactitud grupos, cantidades, objetos heredados y estructuras mixtas.
  if (!r || !esRecetaExistente(r) || !recetas.some(x => String(x.id) === String(r.id))) return;
  const titulo=prompt('Título de la receta:',r.titulo||''); if(titulo===null)return;
  if(!titulo.trim()){alert('El título es obligatorio.');return;}
  const descripcion=prompt('Descripción breve (opcional):',r.descripcion||''); if(descripcion===null)return;
  const notasBase=Array.isArray(r.notas)?r.notas.join('\n'):typeof r.notas==='string'?r.notas:JSON.stringify(r.notas||'');
  const notas=prompt('Notas y consejos (opcional):',notasBase); if(notas===null)return;
  const editarJSON=(label,value)=>{const raw=prompt(label+'\nPuedes cancelar para conservar el contenido actual.',JSON.stringify(value??[],null,2));if(raw===null)return {cancelado:true};try{return {value:JSON.parse(raw)};}catch(e){throw new Error(label+': JSON no válido ('+e.message+'). No se ha guardado ningún cambio.');}};
  let ingredientes=r.ingredientes||[], pasos=r.pasos||[], fuentes=r.fuentes??r.fuente??[];
  try {
    if(confirm('¿Quieres editar también los ingredientes y sus grupos?')){const x=editarJSON('Ingredientes (array JSON)',ingredientes);if(x.cancelado)return; if(!Array.isArray(x.value))throw new Error('Los ingredientes deben ser una lista.');ingredientes=x.value;}
    if(confirm('¿Quieres editar los pasos y sus grupos?')){const x=editarJSON('Pasos (array JSON)',pasos);if(x.cancelado)return; if(!Array.isArray(x.value))throw new Error('Los pasos deben ser una lista.');pasos=x.value;}
    if(confirm('¿Quieres editar las fuentes y procedencia?')){const x=editarJSON('Fuentes (array u objeto JSON)',Array.isArray(fuentes)?fuentes:[fuentes]);if(x.cancelado)return; fuentes=x.value;}
    const nuevo={...r,id:r.id,titulo:titulo.trim(),descripcion:descripcion.trim(),notas:notas.trim(),ingredientes,pasos,fecha:r.fecha||new Date().toISOString().slice(0,10),fechaActualizacion:new Date().toISOString(),schemaVersion:r.schemaVersion||1};
    if(Array.isArray(fuentes)){nuevo.fuentes=fuentes;if(Object.prototype.hasOwnProperty.call(r,'fuente'))nuevo.fuente=r.fuente;}
    guardarRecetaLocal(nuevo,r).then(()=>{pintarFiltros();pintarRejilla();location.hash=r.id;}).catch(e=>alert('No se pudo guardar localmente: '+e.message));
  } catch(e){alert(e.message);}
}
async function anadirCompra(r) {
  const factor=r.raciones? raciones/r.raciones:1;
  for(const i of (r.ingredientes||[])){const id='c-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,7); await dbPut('compra',{id,nombre:i.nombre||i.texto||'Ingrediente',cantidad:i.cantidad==null?null:i.cantidad*factor,unidad:i.unidad||'',comprado:false,receta:r.titulo,grupo:i.grupo||''});}
  alert('Ingredientes añadidos a la lista de compra.');
}
async function mostrarCompra(){
  const items=await dbAll('compra'); const overlay=document.createElement('div'); overlay.className='panel'; overlay.style.zIndex='40'; overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros" role="dialog" aria-modal="true"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Lista de la compra</h3><i></i></div><div id="compra-items"></div><label class="campo">Añadir producto<input id="compra-nuevo" placeholder="Producto"></label><button id="compra-add" class="boton">Añadir</button><button id="compra-copiar" class="texto">Copiar lista</button></div><div class="pie-filtros"><button id="compra-cerrar" class="texto">Cerrar</button><button id="compra-limpiar" class="texto">Vaciar lista</button></div></section>`; document.body.append(overlay);
  const render=()=>{const cont=overlay.querySelector('#compra-items');cont.innerHTML=items.map(i=>`<label class="chk"><input type="checkbox" data-id="${esc(i.id)}" ${i.comprado?'checked':''}> ${esc(i.nombre)} ${i.cantidad!=null?esc(fmt(i.cantidad,i.unidad))+' ':''}${esc(i.unidad)} <small>— ${esc(i.receta||'Manual')}${i.grupo?' · '+esc(i.grupo):''}</small><button data-del="${esc(i.id)}" aria-label="Eliminar">×</button></label>`).join('')||'<p class="dlg-texto">La lista está vacía.</p>';}; render();
  overlay.querySelector('.velo').onclick=()=>overlay.remove(); overlay.querySelector('#compra-cerrar').onclick=()=>overlay.remove();
  overlay.querySelector('#compra-items').onchange=async e=>{if(e.target.dataset.id){const i=items.find(x=>x.id===e.target.dataset.id);i.comprado=e.target.checked;await dbPut('compra',i);}};
  overlay.querySelector('#compra-items').onclick=async e=>{if(e.target.dataset.del){await dbDelete('compra',e.target.dataset.del);items.splice(items.findIndex(x=>x.id===e.target.dataset.del),1);render();}};
  overlay.querySelector('#compra-add').onclick=async()=>{const n=overlay.querySelector('#compra-nuevo').value.trim();if(!n)return;const i={id:'manual-'+Date.now(),nombre:n,cantidad:null,unidad:'',comprado:false,receta:'Manual'};items.push(i);await dbPut('compra',i);render();overlay.querySelector('#compra-nuevo').value='';};
  overlay.querySelector('#compra-copiar').onclick=()=>{const text=items.map(i=>`${i.comprado?'[x]':'[ ]'} ${i.nombre}${i.cantidad!=null?' '+i.cantidad:''} ${i.unidad}`).join('\n');navigator.clipboard?.writeText(text).then(()=>alert('Lista copiada.')).catch(()=>prompt('Copia la lista:',text));};
  overlay.querySelector('#compra-limpiar').onclick=async()=>{for(const i of items)await dbDelete('compra',i.id);items.length=0;render();};
}


/* ---------- Copias de seguridad e historial recuperable ---------- */
async function importarJSON(e){
  const file=e.target.files?.[0]; e.target.value=''; if(!file)return;
  try{
    const parsed=JSON.parse(await file.text());
    const backup=Array.isArray(parsed)?{recetas:parsed}:parsed;
    const entrantes=backup?.recetas;
    if(!Array.isArray(entrantes)||!entrantes.every(r=>r&&typeof r==='object'&&r.id!=null&&typeof r.titulo==='string')) throw new Error('El archivo no parece una copia válida de Recueil.');
    const ids=new Set();for(const r of entrantes){const id=String(r.id);if(ids.has(id))throw new Error('El archivo contiene identificadores repetidos: '+id);ids.add(id);}
    const actuales=new Map(recetas.map(r=>[String(r.id),r]));
    const nuevas=entrantes.filter(r=>!actuales.has(String(r.id)));
    // La app no crea recetas: los IDs ausentes se informan y se omiten incluso al importar copias.
    const iguales=entrantes.filter(r=>actuales.has(String(r.id))&&JSON.stringify(actuales.get(String(r.id)))===JSON.stringify(r));
    const conflictos=entrantes.filter(r=>actuales.has(String(r.id))&&JSON.stringify(actuales.get(String(r.id)))!==JSON.stringify(r));
    const aceptar=confirm(`Copia analizada:\n${nuevas.length} recetas nuevas.\n${iguales.length} ya idénticas.\n${conflictos.length} con el mismo ID pero contenido diferente.\n\nNo se crearán recetas nuevas. Los IDs ausentes y los conflictos se omitirán para proteger los datos locales. ¿Continuar?`);if(!aceptar)return;
    // No se añaden recetas nuevas desde la interfaz. Solo se recuperan historial y compra.
    let h=0,c=0,hOmitidas=0,cOmitidos=0;
    if(Array.isArray(backup.historial)){
      for(const v of backup.historial){
        const id=v?.id==null?'':String(v.id);
        if(v?.key && id && idsCatalogoBase.has(id) && v.receta &&
           String(v.receta.id)===id && typeof v.fecha==='string'){
          await dbPut('historial',v);h++;
        } else hOmitidas++;
      }
    }
    if(Array.isArray(backup.compra)){
      for(const item of backup.compra){
        if(item?.id && typeof item.nombre==='string' && item.nombre.trim()){
          await dbPut('compra',item);c++;
        } else cOmitidos++;
      }
    }
    pintarFiltros();pintarRejilla();alert(`Importación terminada.\nRecetas nuevas omitidas (la app no permite crearlas): ${nuevas.length}.\nConflictos omitidos: ${conflictos.length}.\nVersiones de historial importadas: ${h} (omitidas por no pertenecer al catálogo: ${hOmitidas}).\nProductos de compra importados: ${c} (inválidos: ${cOmitidos}).\nNo se ha creado, sobrescrito ni eliminado ninguna receta existente.`);
  }catch(err){alert('No se pudo importar: '+err.message);}
}
async function mostrarHistorial(r){
  const versiones=(await dbAll('historial')).filter(v=>String(v.id)===String(r.id)).sort((a,b)=>b.fecha.localeCompare(a.fecha));
  const overlay=document.createElement('div');overlay.className='panel';overlay.style.zIndex='50';
  overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros" role="dialog" aria-modal="true"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Historial · ${esc(r.titulo)}</h3><i></i></div><div id="hist-list"></div></div><div class="pie-filtros"><button class="texto" id="hist-cerrar">Cerrar</button></div></section>`;document.body.append(overlay);
  const cont=overlay.querySelector('#hist-list');cont.innerHTML=versiones.map((v,i)=>`<div class="fila-hist"><p>${new Date(v.fecha).toLocaleString('es-ES')}</p><button class="texto" data-restaurar="${i}">Restaurar esta versión</button></div>`).join('')||'<p class="dlg-texto">Todavía no hay versiones anteriores guardadas.</p>';
  const cerrar=()=>overlay.remove();overlay.querySelector('.velo').onclick=cerrar;overlay.querySelector('#hist-cerrar').onclick=cerrar;
  cont.onclick=async ev=>{const b=ev.target.closest('[data-restaurar]');if(!b)return;const v=versiones[Number(b.dataset.restaurar)];if(!confirm('Se restaurará esta versión como una nueva edición. La versión actual quedará guardada en el historial.'))return;try{const restaurada={...v.receta,id:r.id,fechaActualizacion:new Date().toISOString()};await guardarRecetaLocal(restaurada,r);cerrar();pintarFiltros();pintarRejilla();location.hash=r.id;}catch(err){alert('No se pudo restaurar: '+err.message);}};
}
