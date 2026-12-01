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
let cargaCatalogoCompleta = Promise.resolve();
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
async function calcularSHA256(texto) {
  if (!globalThis.crypto?.subtle || !globalThis.TextEncoder) return null;
  const bytes = new TextEncoder().encode(texto);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
function clonarDato(valor) {
  return JSON.parse(JSON.stringify(valor));
}
async function exportarJSON() {
  try {
    await cargaCatalogoCompleta;
    if (!recetas.length || !idsCatalogoBase.size) {
      throw new Error('El catálogo todavía no está disponible. Espera a que aparezcan las recetas e inténtalo de nuevo.');
    }
    // Se leen las tres tiendas antes de exportar: nunca se genera una copia parcial silenciosamente.
    const [locales, historial, compra] = await Promise.all([
      dbAll('recetas'), dbAll('historial'), dbAll('compra')
    ]);
    const mapa = new Map(recetas.map(r => [String(r.id), clonarDato(r)]));
    for (const local of locales) {
      if (!local || local.id == null || !idsCatalogoBase.has(String(local.id))) continue;
      const base = mapa.get(String(local.id));
      if (!base || typeof local.titulo !== 'string') continue;
      mapa.set(String(local.id), { ...base, ...clonarDato(local), id: base.id });
    }
    const contenido = {
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      catalogoCount: idsCatalogoBase.size,
      recetas: [...mapa.values()],
      historial,
      compra
    };
    const contenidoTexto = JSON.stringify(contenido);
    const digest = await calcularSHA256(contenidoTexto);
    const copia = digest
      ? { ...contenido, integrity: { algorithm: 'SHA-256', digest } }
      : { ...contenido, integrity: { algorithm: 'unavailable', digest: null } };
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
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    if (!digest) alert('Copia exportada. Este navegador no permite calcular SHA-256, por lo que la copia no incluye una huella criptográfica.');
  } catch (error) {
    console.error('Recueil: no se pudo crear la copia de seguridad.', error);
    alert('No se pudo exportar la copia de seguridad completa: ' + (error?.message || error));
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
  fetch('recipes.json').then(r => { if (!r.ok) throw new Error('HTTP ' + r.status + ' en recipes.json'); return r.json(); }),
  fetch('volumes.json').then(r => r.ok ? r.json() : []).catch(() => [])
]).then(async ([data, vols]) => {
  if (!Array.isArray(data)) throw new Error('recipes.json no contiene una lista de recetas válida.');
  const nombres = {};
  (Array.isArray(vols) ? vols : []).forEach(v => { if (v && v.n != null) nombres[v.n] = v.nombre; });
  data.forEach(r => {
    if (r && typeof r.volumen === 'number') {
      r.volumen = String(r.volumen).padStart(2, '0') + (nombres[r.volumen] ? '. ' + nombres[r.volumen] : '');
    }
  });
  idsCatalogoBase.clear();
  data.forEach(r => { if (r && r.id != null) idsCatalogoBase.add(String(r.id)); });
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
        mapa.set(String(local.id), { ...base, ...local, id: base.id });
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
// Recueil es un catálogo cerrado: la interfaz no puede crear ni eliminar recetas.

/* ---------- Editor, historial y lista de la compra ---------- */
function editarReceta(r) {
  if (!r || !esRecetaExistente(r) || !recetas.some(x => String(x.id) === String(r.id))) return;
  const copia = JSON.parse(JSON.stringify(r));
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
          <label class="editor-field">Origen<input name="origen"></label><label class="editor-field">Tipo<input name="tipo"></label>
          <label class="editor-field">Etiquetas<input name="etiquetas" placeholder="Separadas por comas"></label><label class="editor-field">Alérgenos<input name="alergenos" placeholder="Separados por comas"></label></div>
        </section>
        <section class="editor-section"><div class="editor-section-head"><h3>Ingredientes</h3><div class="editor-actions"><button type="button" class="editor-add" data-add-ingredient>+ Añadir ingrediente</button><button type="button" class="editor-add" data-add-ingredient-group>+ Añadir grupo</button></div></div><p class="editor-help">Se conservan los campos adicionales de cada ingrediente, aunque no estén representados aquí.</p><div id="editor-ingredients"></div></section>
        <section class="editor-section"><div class="editor-section-head"><h3>Elaboración</h3><div class="editor-actions"><button type="button" class="editor-add" data-add-step>+ Añadir paso</button><button type="button" class="editor-add" data-add-group>+ Añadir grupo</button></div></div><div id="editor-steps"></div></section>
        <section class="editor-section"><h3>Notas y consejos</h3><label class="editor-field editor-wide"><textarea name="notas" rows="4" placeholder="Consejos, conservación, presentación…"></textarea></label></section>
        <section class="editor-section"><div class="editor-section-head"><h3>Fuentes y procedencia</h3><button type="button" class="editor-add" data-add-source>+ Añadir fuente</button></div><label class="editor-field editor-wide">Fuente heredada<input name="fuente" placeholder="Se conserva por compatibilidad"></label><div id="editor-sources"></div></section>
        <footer class="editor-footer"><span>El identificador de la receta no se puede modificar.</span><div><button type="button" class="editor-cancel" data-editor-close>Cancelar</button><button type="submit" class="editor-save">Guardar cambios</button></div></footer>
      </form>
    </section>`;
  document.body.append(overlay);
  const form=overlay.querySelector('#editor-form');
  const set=(name,value)=>{const el=form.elements.namedItem(name);if(el)el.value=value==null?'':String(value);};
  set('titulo',copia.titulo);set('descripcion',copia.descripcion);set('categoria',copia.categoria);set('volumen',copia.volumen);set('imagen',copia.imagen);set('raciones',copia.raciones);set('origen',copia.origen);set('tipo',copia.tipo);
  set('etiquetas',Array.isArray(copia.etiquetas)?copia.etiquetas.join(', '):'');set('alergenos',Array.isArray(copia.alergenos)?copia.alergenos.join(', '):'');
  set('notas',Array.isArray(copia.notas)?copia.notas.join('\n'):copia.notas);set('fuente',typeof copia.fuente==='string'?copia.fuente:'');
  const ingBox=overlay.querySelector('#editor-ingredients'),stepBox=overlay.querySelector('#editor-steps'),srcBox=overlay.querySelector('#editor-sources');
  let ingredientes=Array.isArray(copia.ingredientes)?copia.ingredientes:[];
  let pasos=Array.isArray(copia.pasos)?copia.pasos:[];
  let fuentes=Array.isArray(copia.fuentes)?copia.fuentes:[];
  const move=(arr,i,delta)=>{const j=i+delta;if(j<0||j>=arr.length)return;[arr[i],arr[j]]=[arr[j],arr[i]];};
  const renderIngredients=()=>{ingBox.innerHTML=ingredientes.map((v,i)=>{const x=v&&typeof v==='object'?v:{nombre:String(v??'')};const marker=!!(x.grupo&&!x.nombre&&!x.texto&&x.cantidad==null&&!x.unidad);return `<article class="editor-item editor-ingredient" data-index="${i}" data-group-marker="${marker}"><div class="editor-item-head"><b>${marker?'Grupo de ingredientes':'Ingrediente'} ${i+1}</b><div><button type="button" data-up="ingredient" data-index="${i}" aria-label="Subir">↑</button><button type="button" data-down="ingredient" data-index="${i}" aria-label="Bajar">↓</button><button type="button" data-remove="ingredient" data-index="${i}" aria-label="Eliminar">×</button></div></div>${marker?`<label class="editor-field editor-wide">Nombre del grupo<input data-field="grupo" value="${esc(x.grupo)}"></label>`:`<div class="editor-grid"><label class="editor-field editor-wide">Nombre<input data-field="nombre" value="${esc(x.nombre??'')}"></label><label class="editor-field">Cantidad<input data-field="cantidad" inputmode="decimal" value="${esc(x.cantidad??'')}"></label><label class="editor-field">Unidad<input data-field="unidad" value="${esc(x.unidad??'')}"></label><label class="editor-field">Texto original<input data-field="texto" value="${esc(x.texto??'')}"></label><label class="editor-field">Grupo<input data-field="grupo" value="${esc(x.grupo??'')}"></label><label class="editor-field editor-wide">Nota<input data-field="nota" value="${esc(x.nota??'')}"></label><label class="editor-check"><input type="checkbox" data-field="gusto" ${x.gusto?'checked':''}> Al gusto</label><label class="editor-check"><input type="checkbox" data-field="opcional" ${x.opcional?'checked':''}> Opcional</label><label class="editor-check"><input type="checkbox" data-field="escalable" ${x.escalable?'checked':''}> Escalable</label><label class="editor-check"><input type="checkbox" data-field="estimada" ${x.estimada?'checked':''}> Cantidad estimada</label></div>`}</article>`;}).join('')||'<p class="editor-empty">Todavía no hay ingredientes.</p>';};
  const renderSteps=()=>{stepBox.innerHTML=pasos.map((v,i)=>{const isGroup=v&&typeof v==='object';const value=isGroup?(v.grupo??''):String(v??'');return `<article class="editor-item editor-step" data-index="${i}" data-group="${isGroup}"><div class="editor-item-head"><b>${isGroup?'Grupo':'Paso'} ${i+1}</b><div><button type="button" data-up="step" data-index="${i}" aria-label="Subir">↑</button><button type="button" data-down="step" data-index="${i}" aria-label="Bajar">↓</button><button type="button" data-remove="step" data-index="${i}" aria-label="Eliminar">×</button></div></div><label class="editor-field editor-wide">${isGroup?'Nombre del grupo':'Instrucción'}${isGroup?`<input data-step-value value="${esc(value)}">`:`<textarea data-step-value rows="2">${esc(value)}</textarea>`}</label></article>`;}).join('')||'<p class="editor-empty">Todavía no hay pasos.</p>';};
  const renderSources=()=>{srcBox.innerHTML=fuentes.map((v,i)=>{const obj=v&&typeof v==='object';const x=obj?v:{};return `<article class="editor-item editor-source" data-index="${i}" data-object="${obj}"><div class="editor-item-head"><b>Fuente ${i+1}</b><button type="button" data-remove="source" data-index="${i}" aria-label="Eliminar">×</button></div>${obj?`<div class="editor-grid">${['tipo','titulo','autor','url','libro','pagina','capitulo','procedencia','notas'].map(k=>`<label class="editor-field">${({tipo:'Tipo',titulo:'Título',autor:'Autor',url:'URL',libro:'Libro',pagina:'Página',capitulo:'Capítulo',procedencia:'Procedencia',notas:'Notas'})[k]}<input data-source-field="${k}" value="${esc(x[k]??'')}"></label>`).join('')}</div>`:`<label class="editor-field editor-wide">Referencia<input data-source-text value="${esc(String(v??''))}"></label>`}</article>`;}).join('')||'<p class="editor-empty">No hay fuentes adicionales.</p>';};
  renderIngredients();renderSteps();renderSources();
  const focoAnterior = document.activeElement;
  let editorModificado = false;
  const close = (forzar = false) => {
    if (editorModificado && !forzar && !confirm('Hay cambios sin guardar. ¿Cerrar el editor y descartarlos?')) return;
    overlay.remove();
    document.body.classList.remove('editor-abierto');
    if (focoAnterior && typeof focoAnterior.focus === 'function') focoAnterior.focus();
  };
  document.body.classList.add('editor-abierto');
  form.addEventListener('input', () => { editorModificado = true; });
  overlay.addEventListener('click', e => {
    if (e.target.closest('[data-add-ingredient],[data-add-ingredient-group],[data-add-step],[data-add-group],[data-add-source],[data-remove],[data-up],[data-down]')) editorModificado = true;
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
  overlay.querySelector('[data-add-ingredient]').onclick=()=>{ingredientes.push({nombre:'',cantidad:null,unidad:''});renderIngredients();};
  overlay.querySelector('[data-add-ingredient-group]').onclick=()=>{ingredientes.push({grupo:'Nuevo grupo'});renderIngredients();};
  overlay.querySelector('[data-add-step]').onclick=()=>{pasos.push('');renderSteps();};
  overlay.querySelector('[data-add-group]').onclick=()=>{pasos.push({grupo:'Nuevo grupo'});renderSteps();};
  overlay.querySelector('[data-add-source]').onclick=()=>{fuentes.push('');renderSources();};
  overlay.addEventListener('click',e=>{const b=e.target.closest('button[data-remove],button[data-up],button[data-down]');if(!b)return;const kind=b.dataset.remove||b.dataset.up||b.dataset.down;const type=b.dataset.remove||b.dataset.up||b.dataset.down;const index=Number(b.dataset.index);const arr=type==='ingredient'?ingredientes:type==='step'?pasos:fuentes;if(b.dataset.remove)arr.splice(index,1);else move(arr,index,b.dataset.up?-1:1);type==='ingredient'?renderIngredients():type==='step'?renderSteps():renderSources();});
  form.onsubmit=async e=>{e.preventDefault();const value=name=>form.elements.namedItem(name)?.value??'';const parseNum=v=>{if(String(v).trim()==='')return null;const n=Number(String(v).replace(',','.'));if(!Number.isFinite(n))throw new Error('Hay una cantidad o número de raciones no válido.');return n;};
    try{
      const ing=[];for(const el of ingBox.querySelectorAll('.editor-ingredient')){const i=Number(el.dataset.index),base=ingredientes[i],x=base&&typeof base==='object'?{...base}:{nombre:String(base??'')};if(el.dataset.groupMarker==='true'){x.grupo=el.querySelector('[data-field="grupo"]').value.trim();if(!x.grupo)throw new Error(`El grupo ${i+1} necesita un nombre.`);ing.push(x);continue;}for(const field of ['nombre','unidad','texto','grupo','nota']){const v=el.querySelector(`[data-field="${field}"]`)?.value??'';if(v.trim()||Object.prototype.hasOwnProperty.call(x,field))x[field]=v.trim();}const qty=parseNum(el.querySelector('[data-field="cantidad"]').value);if(qty!==null||Object.prototype.hasOwnProperty.call(x,'cantidad'))x.cantidad=qty;for(const field of ['gusto','opcional','escalable','estimada']){const cb=el.querySelector(`[data-field="${field}"]`);if(cb.checked||Object.prototype.hasOwnProperty.call(x,field))x[field]=cb.checked;}if(!x.nombre?.trim()&&!x.texto?.trim())throw new Error(`El ingrediente ${i+1} necesita un nombre o texto.`);ing.push(x);}
      const steps=[];for(const el of stepBox.querySelectorAll('.editor-step')){const i=Number(el.dataset.index),base=pasos[i],v=el.querySelector('[data-step-value]').value.trim();if(!v)throw new Error(`El paso o grupo ${i+1} está vacío.`);if(el.dataset.group==='true')steps.push({...base,grupo:v});else steps.push(v);}
      const src=[];for(const el of srcBox.querySelectorAll('.editor-source')){const i=Number(el.dataset.index),base=fuentes[i];if(el.dataset.object==='true'){const obj={...base};el.querySelectorAll('[data-source-field]').forEach(inp=>{const v=inp.value.trim();if(v||Object.prototype.hasOwnProperty.call(obj,inp.dataset.sourceField))obj[inp.dataset.sourceField]=v;});src.push(obj);}else{const v=el.querySelector('[data-source-text]').value.trim();if(v)src.push(v);}}
      const nuevo={...copia,id:copia.id,titulo:value('titulo').trim(),descripcion:value('descripcion').trim(),categoria:value('categoria').trim(),volumen:value('volumen').trim(),imagen:value('imagen').trim(),origen:value('origen').trim(),tipo:value('tipo').trim(),ingredientes:ing,pasos,notas:value('notas').trim(),raciones:parseNum(value('raciones'))};
      const tags=value('etiquetas').split(',').map(x=>x.trim()).filter(Boolean),allergens=value('alergenos').split(',').map(x=>x.trim()).filter(Boolean);
      if(tags.length||Object.prototype.hasOwnProperty.call(copia,'etiquetas'))nuevo.etiquetas=tags;if(allergens.length||Object.prototype.hasOwnProperty.call(copia,'alergenos'))nuevo.alergenos=allergens;
      if(src.length||Object.prototype.hasOwnProperty.call(copia,'fuentes'))nuevo.fuentes=src;
      const legacy=value('fuente').trim();if(legacy||Object.prototype.hasOwnProperty.call(copia,'fuente'))nuevo.fuente=legacy;
      if(!nuevo.titulo)throw new Error('El título es obligatorio.');
      if(nuevo.raciones!==null&&nuevo.raciones<0)throw new Error('Las raciones no pueden ser negativas.');
      nuevo.fechaActualizacion=new Date().toISOString();
      const save=overlay.querySelector('.editor-save');save.disabled=true;save.textContent='Guardando…';
      await guardarRecetaLocal(nuevo,copia);editorModificado=false;close(true);pintarFiltros();pintarRejilla();location.hash=copia.id;
    }catch(err){alert('No se han guardado los cambios: '+err.message);const save=overlay.querySelector('.editor-save');save.disabled=false;save.textContent='Guardar cambios';}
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
    const cantidad=ing?.cantidad==null?null:Number(ing.cantidad)*factor;
    if(cantidad!==null && !Number.isFinite(cantidad)){omitidos++;continue;}
    const ref=`${r.id}:${indice}`;
    const origen={ref,receta:r.titulo,grupo:String(ing?.grupo||''),nota:String(ing?.nota||''),gusto:!!ing?.gusto};
    const key=claveIngredienteCompra(nombre,unidadIng);
    const existentes=items.filter(x=>claveIngredienteCompra(x.nombre,x.unidad)===key && x.tipo!=='manual' && x.receta!=='Manual');
    const ya=existentes.find(x=>fuentesCompra(x).some(o=>o.ref===ref) || (!Array.isArray(x.origenes) && x.receta===r.titulo && String(x.grupo||'')===origen.grupo));
    if(ya){yaIncluidos++;continue;}
    // Solo se suman cantidades cuando nombre y unidad coinciden exactamente y ambas cantidades son conocidas.
    const compatible=existentes.find(x=>(x.cantidad==null && cantidad==null) || (x.cantidad!=null && Number.isFinite(Number(x.cantidad)) && cantidad!==null));
    if(compatible){
      if(cantidad!==null) compatible.cantidad=Number(compatible.cantidad)+cantidad;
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
  overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros compra-dialog" role="dialog" aria-modal="true" aria-label="Lista de la compra"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Lista de la compra</h3><i></i></div><p class="compra-intro">Los ingredientes se agrupan únicamente cuando coinciden el nombre y la unidad. Las recetas de procedencia se conservan.</p><div id="compra-items"></div><section class="compra-nuevo"><h4>Añadir producto manual</h4><div class="compra-nuevo-grid"><label>Producto<input id="compra-nuevo" placeholder="Producto" maxlength="180"></label><label>Cantidad<input id="compra-cantidad" inputmode="decimal" placeholder="Opcional"></label><label>Unidad<input id="compra-unidad" placeholder="g, ml, ud…"></label></div><button id="compra-add" class="boton">Añadir producto</button></section><div class="compra-herramientas"><button id="compra-copiar" class="texto">Copiar</button><button id="compra-compartir" class="texto">Compartir</button><button id="compra-imprimir" class="texto">Imprimir</button></div></div><div class="pie-filtros"><button id="compra-cerrar" class="texto">Cerrar</button><button id="compra-limpiar" class="texto">Vaciar lista</button></div></section>`;
  document.body.append(overlay);document.body.classList.add('compra-abierta');
  const cont=overlay.querySelector('#compra-items');
  const fuentesTexto=i=>fuentesCompra(i).map(o=>`${o.receta||'Manual'}${o.grupo?' · '+o.grupo:''}`).filter(Boolean).join(' / ');
  const render=()=>{
    items.sort((a,b)=>(Number(a.orden)||0)-(Number(b.orden)||0));
    cont.innerHTML=items.map((i,n)=>`<article class="compra-fila ${i.comprado?'esta-comprado':''}" data-item="${esc(i.id)}"><div class="compra-fila-check"><input type="checkbox" data-check="${esc(i.id)}" aria-label="Marcar ${esc(i.nombre)} como comprado" ${i.comprado?'checked':''}></div><div class="compra-fila-contenido"><input class="compra-editar-nombre" data-name="${esc(i.id)}" aria-label="Nombre del producto" value="${esc(i.nombre)}" maxlength="180"><div class="compra-cantidades"><label>Cantidad<input data-quantity="${esc(i.id)}" inputmode="decimal" aria-label="Cantidad de ${esc(i.nombre)}" value="${i.cantidad==null?'':esc(i.cantidad)}" placeholder="—"></label><label>Unidad<input data-unit="${esc(i.id)}" aria-label="Unidad de ${esc(i.nombre)}" value="${esc(i.unidad||'')}" placeholder="—"></label></div><small>${esc(fuentesTexto(i))}</small></div><div class="compra-fila-acciones"><button type="button" data-move="up" data-id="${esc(i.id)}" aria-label="Subir producto" ${n===0?'disabled':''}>↑</button><button type="button" data-move="down" data-id="${esc(i.id)}" aria-label="Bajar producto" ${n===items.length-1?'disabled':''}>↓</button><button type="button" data-del="${esc(i.id)}" aria-label="Eliminar producto">×</button></div></article>`).join('')||'<p class="dlg-texto">La lista está vacía.</p>';
  };
  const persistirOrden=async()=>{for(let i=0;i<items.length;i++){items[i].orden=i;await dbPut('compra',items[i]);}};
  const cerrar=()=>{overlay.remove();document.body.classList.remove('compra-abierta');};
  render();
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
      await dbPut('compra',item);render();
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
  const textoLista=()=>items.map(i=>`${i.comprado?'[x]':'[ ]'} ${i.nombre}${i.cantidad!=null?' · '+i.cantidad:''}${i.unidad?' '+i.unidad:''}${fuentesTexto(i)?' — '+fuentesTexto(i):''}`).join('\n');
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
  if (Object.prototype.hasOwnProperty.call(base, 'fuentes') && !Array.isArray(r.fuentes)) return false;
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
            storeRecetas.put({ ...clonarDato(previo), ...clonarDato(r), id: base.id });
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
  const a = aplanarParaComparacion(anterior || {});
  const b = aplanarParaComparacion(actual || {});
  const claves = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort((x, y) => x.localeCompare(y, 'es'));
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
    imagen: 'Fotografía', raciones: 'Raciones', origen: 'Origen', tipo: 'Tipo',
    ingredientes: 'Ingredientes', pasos: 'Elaboración', notas: 'Notas', fuentes: 'Fuentes',
    fuente: 'Fuente heredada', etiquetas: 'Etiquetas', alergenos: 'Alérgenos', fechaActualizacion: 'Fecha de actualización'
  };
  const raiz = campo.split(/[.[]/)[0];
  return (etiquetas[raiz] || raiz) + (campo === raiz ? '' : ` · ${campo.slice(raiz.length).replace(/^\./, '')}`);
}
async function mostrarHistorial(r){
  if (!r || !esRecetaExistente(r)) return;
  const versiones=(await dbAll('historial'))
    .filter(v=>String(v.id)===String(r.id) && v.receta && String(v.receta.id)===String(r.id))
    .sort((a,b)=>String(b.fecha||'').localeCompare(String(a.fecha||'')));
  const overlay=document.createElement('div');overlay.className='panel';overlay.style.zIndex='50';
  overlay.innerHTML=`<div class="velo"></div><section class="hoja-filtros historial-dialog" role="dialog" aria-modal="true" aria-label="Historial de receta"><div class="cuerpo-filtros"><div class="sec"><i></i><h3>Historial · ${esc(r.titulo)}</h3><i></i></div><p class="historial-intro">Se conservan hasta 20 versiones anteriores. Puedes comparar cada una con la receta actual antes de restaurarla.</p><div class="historial-actual"><div><span class="historial-kicker">VERSIÓN ACTUAL</span><strong>${esc(r.titulo)}</strong><small>Estado guardado actualmente</small></div><span class="historial-badge">Actual</span></div><div id="hist-list"></div><div id="hist-comparacion" class="historial-comparacion" aria-live="polite"><p class="dlg-texto">Selecciona «Comparar» en una versión para revisar sus diferencias.</p></div></div><div class="pie-filtros"><button class="texto" id="hist-cerrar">Cerrar</button></div></section>`;
  document.body.append(overlay);
  const cont=overlay.querySelector('#hist-list');
  const comparacion=overlay.querySelector('#hist-comparacion');
  const fecha=v=>{const d=new Date(v);return Number.isNaN(d.getTime())?'Fecha desconocida':d.toLocaleString('es-ES');};
  cont.innerHTML=versiones.map((v,i)=>{
    const cambios=resumirCambiosReceta(v.receta,r);
    const cantidad=cambios.length;
    return `<article class="fila-historial-avanzada"><div class="fila-historial-info"><span class="historial-kicker">VERSIÓN ANTERIOR ${versiones.length-i}</span><strong>${esc(fecha(v.fecha))}</strong><small>${cantidad===0?'Sin diferencias detectadas':`${cantidad} ${cantidad===1?'campo modificado':'campos modificados'} respecto a la versión actual`}</small></div><div class="fila-historial-acciones"><button class="texto" data-comparar="${i}" type="button">Comparar</button><button class="texto" data-restaurar="${i}" type="button">Restaurar</button></div></article>`;
  }).join('')||'<p class="dlg-texto">Todavía no hay versiones anteriores guardadas. Cuando edites una receta, su versión previa aparecerá aquí.</p>';
  const cerrar=()=>overlay.remove();
  overlay.querySelector('.velo').onclick=cerrar;
  overlay.querySelector('#hist-cerrar').onclick=cerrar;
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
      const restaurada={...r,...v.receta,id:r.id,fechaActualizacion:new Date().toISOString()};
      await guardarRecetaLocal(restaurada,r);
      cerrar();
      pintarFiltros();pintarRejilla();
      if(actual && String(actual.id)===String(r.id)) actual=recetas.find(x=>String(x.id)===String(r.id))||restaurada;
      location.hash=r.id;
    }catch(err){alert('No se pudo restaurar: '+err.message);}
  };
}
