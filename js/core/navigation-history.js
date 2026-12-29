/* Navegación con el historial del navegador.
 *
 * Hace que el botón (o gesto) «Atrás» de Android, el gesto de retroceso de Safari y los botones del navegador de escritorio recorran
 * la aplicación paso a paso en lugar de sacar al usuario de ella:
 *
 *   Portada → volumen → categoría → ficha de receta → (receta enlazada) → …   y encima de todo, las capas (compra, ajustes, filtros…)
 *
 * Cada pantalla es una entrada del historial con su propio estado (history.state):
 *   { rv, t, n, rd, snap?, id?, b? }
 *   t  : 'inicio' | 'nivel' | 'receta' | 'capa'
 *   n  : posición (0 = primera entrada de la aplicación)
 *   rd : cuántas fichas de receta seguidas hay hasta aquí (para cerrarlas todas de una vez)
 *   snap: fotografía de la lista (nivel, filtros y búsqueda) para restaurarla al volver
 *   b  : la entrada la creó una búsqueda
 *
 * Reglas importantes:
 *  - Todo cambio del historial pasa por una cola: «atrás» es asíncrono y, si se mezclara con un pushState inmediato,
 *    se borraría la entrada equivocada.
 *  - Al volver desde una ficha o una capa NO se restaura la lista: se conserva tal como estaba.
 *  - Las entradas se crean siempre dentro de un gesto del usuario (Chrome salta al retroceder las entradas que una página añade
 *    sin interacción). Por eso, al abrir un enlace directo a una receta, la entrada «portada» se crea con el primer toque.
 *  - Una capa que no se cierra al pulsar Atrás (por ejemplo, un aviso de cambios sin guardar) recupera su entrada.
 */
export const VERSION = 2;

export function crearNavegacion(opc) {
  const {
    win,
    instantanea,                // () => snapshot serializable de la lista
    instantaneaVacia,           // () => snapshot de la portada sin filtros ni búsqueda
    aplicar,                    // (snapshot) => restaura la lista
    repintarReceta,             // () => abre o cierra la ficha según location.hash
    idDeHash,                   // () => id de receta en la URL o ''
    contarCapas,                // () => número de capas abiertas (diálogos, panel, menú)
    cerrarCapaSuperior,         // () => cierra la capa de más arriba (como Escape)
    esperaMax = 600,            // ms máximos esperando el evento popstate de un retroceso
    observar = true,
  } = opc;
  const doc = win.document, hist = win.history, loc = win.location;

  let actual = null;            // estado de la entrada visible
  let capasHist = 0;            // capas abiertas que tienen su entrada en el historial
  let pendienteBase = false;    // enlace directo a una receta: falta crear la entrada «portada» por debajo
  let esperando = null;         // retroceso en curso: { res, silencioso }
  let busqPush = false;
  let cola = Promise.resolve();
  let iniciado = false;

  const urlBase = () => loc.pathname + loc.search;
  const hashDe = id => '#' + encodeURIComponent(String(id));
  const valido = s => !!s && s.rv === VERSION && Number.isInteger(s.n) && typeof s.t === 'string';
  const clonar = o => JSON.parse(JSON.stringify(o));
  const encolar = fn => (cola = cola.then(() => fn()).catch(e => { try { console.warn('Recueil: historial', e); } catch (_) {} }));
  const esLista = s => !!s && (s.t === 'inicio' || s.t === 'nivel');

  function empujar(estado, url) {
    try { hist.pushState(estado, '', url === undefined ? loc.href : url); } catch (_) { return false; }
    actual = estado; return true;
  }
  function reemplazar(estado, url) {
    try { hist.replaceState(estado, '', url === undefined ? loc.href : url); } catch (_) { return false; }
    actual = estado; return true;
  }

  // Retrocede (o avanza) y espera a que el navegador avise con popstate.
  function recorrer(delta, silencioso = false) {
    return new Promise(res => {
      const temporizador = win.setTimeout(() => { if (esperando) { esperando = null; resincronizar(); } res(); }, esperaMax);
      esperando = { silencioso, res: () => { win.clearTimeout(temporizador); res(); } };
      try { hist.go(delta); } catch (_) { win.clearTimeout(temporizador); esperando = null; res(); }
    });
  }
  // Si el navegador no avisó, se lee el estado real para no quedar desfasados.
  function resincronizar() { if (valido(hist.state)) actual = hist.state; }

  function normalizar(estado) {
    if (valido(estado)) return estado.t === 'capa' ? { ...estado } : estado;
    // Entrada que no creamos nosotros (hash escrito a mano, otra versión de la app…): se adopta.
    const id = idDeHash();
    const e = { rv: VERSION, t: id ? 'receta' : 'nivel', n: (actual ? actual.n : 0) + 1, rd: id ? 1 : 0 };
    if (id) e.id = id; else e.snap = instantanea();
    try { hist.replaceState(e, '', loc.href); } catch (_) {}
    return e;
  }

  /* ---------- Entrada «portada» bajo un enlace directo ---------- */
  function crearBase() {
    if (!pendienteBase || !actual || actual.t !== 'receta' || actual.n !== 0) { pendienteBase = false; return; }
    pendienteBase = false;
    const rec = actual;
    try {
      hist.replaceState({ rv: VERSION, t: 'inicio', n: 0, rd: 0, snap: instantaneaVacia() }, '', urlBase());
      hist.pushState({ ...rec, n: 1 }, '', urlBase() + hashDe(rec.id));
      actual = { ...rec, n: 1 };
    } catch (_) { actual = rec; }
  }

  /* ---------- Capas (diálogos, panel de filtros, menú de la ficha) ---------- */
  function revisarCapas() {
    const n = contarCapas();
    if (n > capasHist) {
      const nuevas = n - capasHist; capasHist = n;
      encolar(() => {
        crearBase();
        for (let i = 0; i < nuevas; i++) {
          const b = actual;
          const base = b.t === 'capa' ? b.bt : b.t;
          empujar({ ...clonar(b), t: 'capa', bt: base, n: b.n + 1 });
        }
      });
    } else if (n < capasHist) {          // cerradas desde la propia interfaz: se retira su entrada
      const k = capasHist - n; capasHist = n;
      encolar(async () => {
        if (actual && actual.t === 'capa') await recorrer(-Math.min(k, actual.n), true);
        sincronizarAhora();                                      // los cambios hechos en el panel de filtros quedan en la entrada
      });
    }
  }

  /* ---------- Atrás / adelante ---------- */
  function procesar(prev, s) {
    if (prev.t === 'capa' && s.n < prev.n) {                    // Atrás con capas abiertas: se cierran una a una
      const k = prev.n - s.n;
      capasHist = Math.max(0, capasHist - k);
      for (let i = 0; i < k; i++) cerrarCapaSuperior();
      win.setTimeout(() => {
        revisarCapas();                                          // si alguna no se cerró, recupera su entrada
        if (esLista(actual) && capasHist === 0) sincronizar();   // cambios hechos en el panel de filtros
      }, 0);
      return;
    }
    if (s.t === 'capa') {                                        // «adelante» hacia una capa que ya no existe: se salta
      encolar(() => recorrer(-1, true));
      return;
    }
    if (s.t === 'receta' || prev.t === 'receta') { repintarReceta(); return; }
    if (s.snap) aplicar(s.snap);                                 // entre niveles de la lista
  }
  function alPopstate(ev) {
    const prev = actual || { t: 'inicio', n: 0 };
    const s = normalizar(ev.state);
    actual = s;
    const esp = esperando; esperando = null;
    try { if (!(esp && esp.silencioso)) procesar(prev, s); }
    finally { if (esp) esp.res(); }
  }

  /* ---------- API ---------- */
  function iniciar() {
    if (iniciado) return; iniciado = true;
    const s = hist.state;
    if (valido(s)) {
      actual = s.t === 'capa' ? { ...s, t: s.bt } : { ...s };
      delete actual.bt;
      if (s.t === 'capa') { try { hist.replaceState(actual, '', loc.href); } catch (_) {} }
      if (esLista(actual) && actual.snap) aplicar(actual.snap);   // recarga: se recupera la posición en la lista
    } else {
      const id = idDeHash();
      if (id) { reemplazar({ rv: VERSION, t: 'receta', n: 0, rd: 1, id }); pendienteBase = true; }
      else reemplazar({ rv: VERSION, t: 'inicio', n: 0, rd: 0, snap: instantanea() });
    }
    win.addEventListener('popstate', alPopstate);
    const primerGesto = () => { encolar(crearBase); };
    for (const t of ['pointerdown', 'touchstart', 'keydown']) doc.addEventListener(t, primerGesto, { capture: true, once: true, passive: true });
    if (observar && win.MutationObserver) {
      new win.MutationObserver(() => revisarCapas()).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
    }
  }

  function abrirReceta(id) {
    const clave = String(id);
    revisarCapas();                                              // capas ya cerradas por la interfaz: primero se retiran
    return encolar(async () => {
      crearBase();
      if (actual && actual.t === 'receta' && actual.id === clave) { repintarReceta(); return; }
      const b = actual || { n: 0, rd: 0, t: 'inicio' };
      const hayReceta = b.t === 'receta' || (b.t === 'capa' && b.bt === 'receta');
      const ok = empujar({ rv: VERSION, t: 'receta', n: b.n + 1, rd: (hayReceta ? b.rd : 0) + 1, id: clave }, urlBase() + hashDe(clave));
      if (!ok) { loc.hash = encodeURIComponent(clave); return; }
      repintarReceta();
    });
  }

  // Cierra la ficha visible (vuelve a la receta anterior, si se llegó desde otra, o a la lista).
  function cerrarReceta() {
    revisarCapas();
    return encolar(async () => {
      if (actual && actual.t === 'receta' && actual.n > 0) { await recorrer(-1); return; }
      reemplazar({ rv: VERSION, t: 'inicio', n: 0, rd: 0, snap: instantanea() }, urlBase());
      pendienteBase = false; repintarReceta();
    });
  }
  // Cierra todas las fichas encadenadas de una vez (p. ej. tras eliminar la receta).
  function cerrarTodasLasRecetas() {
    revisarCapas();
    return encolar(async () => {
      if (actual && actual.t === 'receta' && actual.n >= actual.rd) { await recorrer(-actual.rd); return; }
      reemplazar({ rv: VERSION, t: 'inicio', n: 0, rd: 0, snap: instantanea() }, urlBase());
      pendienteBase = false; repintarReceta();
    });
  }
  // La receta abierta cambia de identificador (se ha renombrado): misma entrada, nueva URL.
  function reemplazarReceta(id) {
    return encolar(async () => {
      if (actual && actual.t === 'receta') reemplazar({ ...actual, id: String(id) }, urlBase() + hashDe(id));
    });
  }

  function empujarNivel() {
    revisarCapas();
    return encolar(async () => {
      crearBase();
      const b = actual || { n: 0 };
      empujar({ rv: VERSION, t: 'nivel', n: b.n + 1, rd: 0, snap: instantanea() }, urlBase());
    });
  }
  // «Atrás» de la propia aplicación: devuelve true si lo ha gestionado el historial.
  function atrasNivel() {
    if (!actual || actual.t !== 'nivel') return false;
    encolar(() => recorrer(-1));
    return true;
  }
  // Toca «Recetas» o el logo: vuelve a la portada de golpe (un solo salto por encima de todo lo abierto).
  function volverAlInicio() {
    if (!actual || actual.n === 0 || actual.t === 'inicio') return false;
    revisarCapas();
    encolar(async () => {
      if (!actual || actual.n === 0) return;
      await recorrer(-actual.n, true);
      aplicar(instantaneaVacia()); repintarReceta(); sincronizar();
    });
    return true;
  }

  // Búsqueda: la primera letra crea una entrada, las siguientes la actualizan y borrar todo el texto la retira.
  function busqueda(texto) {
    const vacio = !String(texto).trim();
    if (!actual || !esLista(actual)) return;
    if (!vacio && !actual.b && !busqPush) {
      busqPush = true;
      encolar(async () => {
        try { crearBase(); const b = actual; empujar({ rv: VERSION, t: 'nivel', n: b.n + 1, rd: 0, b: 1, snap: instantanea() }, urlBase()); }
        finally { busqPush = false; }
      });
    } else if (vacio && (actual.b || busqPush)) {
      encolar(async () => { if (actual && actual.b && !String(instantanea().q || '').trim()) await recorrer(-1); });
    } else sincronizar();
  }

  // Mantiene la fotografía de la entrada actual al día cuando la lista cambia sin cambiar de nivel (chips, panel de filtros…).
  function sincronizarAhora() {
    if (!actual || !esLista(actual) || capasHist > 0) return;
    const nuevo = { ...actual, snap: instantanea() };
    try { hist.replaceState(nuevo, '', loc.href); actual = nuevo; } catch (_) {}
  }
  function sincronizar() { encolar(async () => sincronizarAhora()); }

  return { iniciar, abrirReceta, cerrarReceta, cerrarTodasLasRecetas, reemplazarReceta, empujarNivel, atrasNivel, volverAlInicio, busqueda, sincronizar,
    revisarCapas, estado: () => actual, inactiva: () => cola, capas: () => capasHist };
}
