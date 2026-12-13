/* Recueil · Sincronización con GitHub (publicar cada edición de una receta, con renombrado de id y foto si cambia el título, y eliminar recetas).
 *
 * Este módulo no toca la interfaz: solo habla con la API REST de GitHub.
 * El token vive únicamente en una variable privada de este módulo (memoria de la sesión):
 * no se escribe en localStorage, sessionStorage, IndexedDB, caché, registros ni mensajes de error.
 *
 * AVISO: en una aplicación web estática, un token introducido por la persona puede ser leído por
 * cualquier script que se ejecute en la página (por ejemplo, uno comprometido o una extensión maliciosa).
 * Esto NO ofrece la seguridad de un servidor intermediario. Usa un token de granularidad fina,
 * limitado a este repositorio, con caducidad corta, y revócalo desde GitHub cuando termines.
 */
(function (global) {
  'use strict';

  const API = 'https://api.github.com';
  const MAX_REINTENTOS = 3;
  const TIEMPO_ESPERA_MS = 30000;   // una petición que no responde nunca no debe dejar la interfaz bloqueada
  const esperar = ms => new Promise(r => setTimeout(r, ms));

  class ErrorGitHub extends Error {
    constructor(mensaje, codigo, extra) {
      super(mensaje);
      this.name = 'ErrorGitHub';
      this.codigo = codigo || 'error';
      if (extra) Object.assign(this, extra);
    }
  }

  /* ---------- Utilidades puras (exportadas para las pruebas) ---------- */
  function aBase64(texto) {
    const bytes = new TextEncoder().encode(texto);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function deBase64(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  // Devuelve una ruta del repositorio dentro de img/ o null si no es un archivo propio del repositorio.
  function rutaImagenRepositorio(valor) {
    if (typeof valor !== 'string') return null;
    let r = valor.trim();
    if (!r || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith('//')) return null;   // URL externa: no es nuestra
    r = r.split('#')[0].split('?')[0].replace(/^\.\//, '');
    try { r = decodeURIComponent(r); } catch (_) { return null; }
    if (r.startsWith('/') || r.includes('\\') || r.split('/').some(p => p === '..' || p === '.' || p === '')) return null;
    return r.startsWith('img/') && r.length > 4 ? r : null;
  }
  function imagenesDeReceta(r) {
    const lista = [r && r.imagen, ...(Array.isArray(r && r.imagenes) ? r.imagenes : [])];
    return lista.filter(x => typeof x === 'string' && x.trim());
  }

  // Quita solo el bloque de la receta del texto, para que Git solo muestre esa receta como eliminada.
  // Si el archivo no tiene el formato esperado (2 espacios), se reserializa entero y se verifica.
  function quitarRecetaDelTexto(texto, id) {
    const lista = JSON.parse(texto);
    if (!Array.isArray(lista)) throw new ErrorGitHub('recipes.json no contiene una lista de recetas.', 'formato');
    const idx = lista.findIndex(r => r && String(r.id) === String(id));
    if (idx < 0) return { encontrada: false, receta: null, texto };
    const receta = lista[idx];
    const esperado = lista.filter((_, i) => i !== idx);
    const lineas = texto.split('\n'), bloques = [];
    let cur = null;
    for (const l of lineas) {
      if (cur === null) { if (l === '  {') cur = [l]; continue; }
      cur.push(l);
      if (l === '  }' || l === '  },') { bloques.push(cur.join('\n').replace(/,$/, '')); cur = null; }
    }
    let nuevo = null;
    if (cur === null && bloques.length === lista.length) {
      try {
        if (bloques.every((b, i) => JSON.stringify(JSON.parse(b)) === JSON.stringify(lista[i]))) {
          const resto = bloques.filter((_, i) => i !== idx);
          const cola = texto.endsWith('\n') ? '\n' : '';
          nuevo = (resto.length ? '[\n' + resto.join(',\n') + '\n]' : '[]') + cola;
        }
      } catch (_) { nuevo = null; }
    }
    if (nuevo === null) nuevo = JSON.stringify(esperado, null, 2) + (texto.endsWith('\n') ? '\n' : '');
    if (JSON.stringify(JSON.parse(nuevo)) !== JSON.stringify(esperado)) {
      throw new ErrorGitHub('La verificación del nuevo recipes.json ha fallado; no se ha enviado nada.', 'verificacion');
    }
    return { encontrada: true, receta, texto: nuevo, restantes: esperado };
  }

  // «Fritada aragonesa» -> 'fritada-aragonesa' (sin acentos, minúsculas, guiones).
  function slugTitulo(titulo) {
    return String(titulo == null ? '' : titulo).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
  }
  // Identificador nuevo a partir del título nuevo. Si el id actual era «prefijo + título» (p. ej. «camposanto-» + «chicharron-soriano»),
  // se conserva el prefijo. Devuelve null si el título no da un identificador válido.
  function nuevoIdDesdeTitulo(idActual, tituloActual, tituloNuevo) {
    const nuevo = slugTitulo(tituloNuevo);
    if (!nuevo) return null;
    const viejo = slugTitulo(tituloActual), id = String(idActual == null ? '' : idActual);
    const prefijo = viejo && id.length > viejo.length && id.endsWith(viejo) ? id.slice(0, id.length - viejo.length) : '';
    const r = prefijo + nuevo;
    return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(r) ? r : null;
  }
  // Ruta de la foto con el nombre del id: misma carpeta y misma extensión.
  function rutaFotoParaId(ruta, id) {
    const p = rutaImagenRepositorio(ruta);
    if (!p || !id) return null;
    const i = p.lastIndexOf('/'), m = /\.[A-Za-z0-9]+$/.exec(p.slice(i + 1));
    return rutaImagenRepositorio(p.slice(0, i + 1) + id + (m ? m[0].toLowerCase() : '.jpg'));
  }
  // «img/a/foto.jpg», «img/a/foto.png» y «img/a/foto.webp» comparten raíz: el optimizador genera foto.webp desde cualquiera de los originales.
  // Por eso un nombre nuevo no puede coincidir en raíz con ningún archivo existente, ni siquiera con un WebP huérfano.
  const raizImagen = ruta => String(ruta).replace(/\.[A-Za-z0-9]+$/, '').toLowerCase();
  function raicesOcupadas(entradas) {
    const r = new Set();
    for (const k of entradas.keys()) if (/\.(?:jpe?g|png|webp)$/i.test(k)) r.add(raizImagen(k));
    return r;
  }
  function conSufijo(ruta, n) {
    const m = /(\.[A-Za-z0-9]+)$/.exec(ruta);
    return m ? ruta.slice(0, -m[1].length) + '-' + n + m[1] : ruta + '-' + n;
  }

  // JSON con las claves ordenadas: sirve para comparar dos recetas sin depender del orden de sus campos.
  function canonico(v) {
    if (Array.isArray(v)) return '[' + v.map(canonico).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonico(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }

  // Sustituye una receta de recipes.json tocando solo su bloque (Git solo verá las líneas realmente cambiadas).
  // Si el archivo no tiene el formato esperado (2 espacios), se reserializa entero. Siempre se verifica el resultado.
  function reemplazarRecetaEnTexto(texto, id, nueva) {
    const lista = JSON.parse(texto);
    if (!Array.isArray(lista)) throw new ErrorGitHub('recipes.json no contiene una lista de recetas.', 'formato');
    const idx = lista.findIndex(r => r && String(r.id) === String(id));
    if (idx < 0) return { encontrada: false, receta: null, texto };
    const receta = lista[idx];
    const esperado = lista.map((r, i) => (i === idx ? nueva : r));
    const lineas = texto.split('\n'), bloques = [];
    let cur = null;
    for (const l of lineas) {
      if (cur === null) { if (l === '  {') cur = [l]; continue; }
      cur.push(l);
      if (l === '  }' || l === '  },') { bloques.push(cur.join('\n').replace(/,$/, '')); cur = null; }
    }
    const cola = texto.endsWith('\n') ? '\n' : '';
    let nuevo = null;
    if (cur === null && bloques.length === lista.length) {
      try {
        if (bloques.every((b, i) => JSON.stringify(JSON.parse(b)) === JSON.stringify(lista[i]))) {
          const copia = bloques.slice();
          copia[idx] = JSON.stringify(nueva, null, 2).split('\n').map(l => '  ' + l).join('\n');
          nuevo = '[\n' + copia.join(',\n') + '\n]' + cola;
        }
      } catch (_) { nuevo = null; }
    }
    const coincide = t => { try { return JSON.stringify(JSON.parse(t)) === JSON.stringify(esperado); } catch (_) { return false; } };
    if (nuevo === null || !coincide(nuevo)) nuevo = JSON.stringify(esperado, null, 2) + cola;
    if (!coincide(nuevo)) throw new ErrorGitHub('La verificación del nuevo recipes.json ha fallado; no se ha enviado nada.', 'verificacion');
    return { encontrada: true, receta, texto: nuevo };
  }

  /* ---------- Cliente ---------- */
  function crearCliente(opciones) {
    const owner = opciones.owner, repo = opciones.repo, rama = opciones.rama || 'main';
    const fetchImpl = opciones.fetch || ((...a) => global.fetch(...a));
    const archivoCatalogo = opciones.archivoCatalogo || 'recipes.json';
    let token = null;   // el módulo solo lo guarda en memoria; si debe persistir, lo decide y lo cifra la aplicación

    const limpiar = t => {
      let s = String(t == null ? '' : t);
      if (token) s = s.split(token).join('[token]');
      return s.replace(/(github_pat_|ghp_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9_]+/g, '[token]');
    };

    async function pedir(metodo, ruta, cuerpo) {
      if (!token) throw new ErrorGitHub('No hay una sesión de GitHub conectada.', 'sin-sesion');
      let resp, abortado = false;
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const reloj = ctl ? setTimeout(() => { abortado = true; ctl.abort(); }, TIEMPO_ESPERA_MS) : null;
      try {
        resp = await fetchImpl(API + ruta, {
          method: metodo,
          cache: 'no-store',
          ...(ctl ? { signal: ctl.signal } : {}),
          headers: {
            'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(cuerpo ? { 'Content-Type': 'application/json' } : {})
          },
          body: cuerpo ? JSON.stringify(cuerpo) : undefined
        });
      } catch (_) {
        if (reloj) clearTimeout(reloj);
        throw new ErrorGitHub(abortado ? 'GitHub no ha respondido a tiempo. Comprueba la conexión.' : 'No se pudo contactar con GitHub. Comprueba la conexión.', 'red');
      }
      let datos = null;
      try { datos = await resp.json(); } catch (_) { datos = null; }
      if (reloj) clearTimeout(reloj);
      // Una respuesta correcta cuyo cuerpo se cortó por el tiempo máximo no es fiable: se trata como fallo de red.
      if (resp.ok && datos === null && abortado) throw new ErrorGitHub('GitHub no ha respondido a tiempo. Comprueba la conexión.', 'red');
      if (resp.ok) return datos;
      const detalle = limpiar(datos && datos.message ? datos.message : '');
      const estado = resp.status;
      if (estado === 401) throw new ErrorGitHub('GitHub ha rechazado el token (no es válido o ha caducado). Introduce uno nuevo.', 'token', { estado });
      if (estado === 403 || estado === 429) {
        const h = resp.headers && resp.headers.get ? n => resp.headers.get(n) : () => null;
        const limite = h('x-ratelimit-remaining') === '0' || !!h('retry-after');   // límite primario o secundario (abuso)
        throw new ErrorGitHub(limite || estado === 429
          ? 'GitHub ha limitado temporalmente las peticiones. Espera unos minutos y reinténtalo.'
          : 'El token no tiene permiso para esta operación. Necesita «Contents: Read and write» sobre ' + owner + '/' + repo + '.', 'permisos', { estado });
      }
      if (estado === 404) throw new ErrorGitHub('GitHub no encuentra el recurso (o el token no tiene acceso a ' + owner + '/' + repo + ').', 'no-encontrado', { estado });
      if (estado === 409) throw new ErrorGitHub('Conflicto en GitHub: ' + detalle, 'conflicto', { estado });
      if (estado === 422) throw new ErrorGitHub('GitHub rechazó la operación: ' + detalle, 'rechazada', { estado });
      throw new ErrorGitHub('Error de GitHub (' + estado + ')' + (detalle ? ': ' + detalle : '.'), 'http', { estado });
    }

    const rutaRepo = '/repos/' + encodeURIComponent(owner) + '/' + encodeURIComponent(repo);
    const rutaRama = () => rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama);

    // ¿Contiene la rama este commit (como cabeza o como antecesor)? Solo «ahead» e «identical» lo confirman:
    // «behind» (la rama retrocedió y no lo incluye) y «diverged» (historia distinta) no son un cambio aceptado.
    async function ramaContiene(sha) {
      const ref = await pedir('GET', rutaRama());
      if (ref.object.sha === sha) return true;
      const c = await pedir('GET', rutaRepo + '/compare/' + sha + '...' + ref.object.sha);
      return c.status === 'ahead' || c.status === 'identical';
    }
    // Mueve la rama al commit nuevo sin forzar. Si la respuesta se pierde por la red, GitHub puede haber aplicado el cambio:
    // se comprueba antes de darlo por fallido, para no dejar este dispositivo y el repositorio en estados distintos.
    async function moverRama(commitSha) {
      try {
        // OJO: leer una rama usa «git/ref/…» (singular) y actualizarla «git/refs/…» (plural).
        await pedir('PATCH', rutaRepo + '/git/refs/heads/' + encodeURIComponent(rama), { sha: commitSha, force: false });
      } catch (e) {
        if (e.codigo === 'rechazada' || e.codigo === 'conflicto') throw new ErrorGitHub('La rama cambió mientras se preparaba el commit.', 'carrera');
        if (e.codigo !== 'red') throw e;
        let aplicado = null;
        for (let n = 1; n <= 3 && aplicado === null; n++) {
          try { aplicado = await ramaContiene(commitSha); }
          catch (_) { if (n < 3) await esperar(1000 * n); }
        }
        if (aplicado === true) return;
        if (aplicado === null) throw new ErrorGitHub('Se perdió la conexión justo al enviar el cambio y no se ha podido comprobar si GitHub lo aplicó. No repitas la operación todavía: recarga la aplicación cuando haya conexión y revisa el repositorio.', 'incierto');
        throw e;   // GitHub confirma que NO se aplicó: es seguro reintentar
      }
    }

    // Comprueba con GitHub que el token actual sirve para leer y escribir en el repositorio.
    async function verificarActual() {
      const info = await pedir('GET', rutaRepo);
      if (info && info.permissions && info.permissions.push === false) {
        throw new ErrorGitHub('El token puede ver el repositorio pero no escribir en él. Necesita «Contents: Read and write».', 'permisos');
      }
      await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      return { repositorio: owner + '/' + repo, rama };
    }
    async function conectar(nuevo) {
      const t = String(nuevo || '').trim();
      if (!t) throw new ErrorGitHub('Introduce un token.', 'sin-token');
      const anterior = token;
      token = t;
      try {
        return await verificarActual();
      } catch (e) {
        token = anterior;
        throw e;
      }
    }
    // Recupera un token guardado por la aplicación sin llamar a GitHub (se comprobará después con verificar()).
    function restaurar(guardado) {
      const t = String(guardado || '').trim();
      if (!t) return false;
      token = t;
      return true;
    }
    async function comprobarConexion() {
      if (!token) throw new ErrorGitHub('No hay una conexión con GitHub.', 'sin-sesion');
      return verificarActual();
    }
    function desconectar() { token = null; }
    function conectado() { return !!token; }

    async function leerBlobTexto(sha) {
      const b = await pedir('GET', rutaRepo + '/git/blobs/' + sha);
      if (!b || b.encoding !== 'base64') throw new ErrorGitHub('Formato de archivo inesperado en GitHub.', 'formato');
      return deBase64(b.content);
    }

    async function intento(id) {
      // 1. Estado actual de la rama y de su árbol.
      const ref = await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const cabeza = ref.object.sha;
      const commit = await pedir('GET', rutaRepo + '/git/commits/' + cabeza);
      const arbolBase = commit.tree.sha;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + arbolBase + '?recursive=1');
      if (arbol.truncated) throw new ErrorGitHub('El repositorio es demasiado grande para listarlo de una vez; no se ha cambiado nada.', 'formato');
      const entradas = new Map(arbol.tree.filter(e => e.type === 'blob').map(e => [e.path, e]));
      const cat = entradas.get(archivoCatalogo);
      if (!cat) throw new ErrorGitHub('No existe ' + archivoCatalogo + ' en la rama ' + rama + '.', 'no-encontrado');

      // 2. Versión actual de recipes.json y receta a eliminar.
      const textoActual = await leerBlobTexto(cat.sha);
      const cambio = quitarRecetaDelTexto(textoActual, id);
      if (!cambio.encontrada) return { yaEliminada: true };

      // 3. Fotografías: se elimina todo lo que pertenece solo a esta receta: el original, su WebP y su miniatura (img/thumbs/).
      // Lo que otra receta también usa (misma foto con cualquier extensión) se conserva. Los archivos se borran en el mismo commit.
      const raicesDeOtras = new Set();
      cambio.restantes.forEach(r => imagenesDeReceta(r).forEach(i => { const p = rutaImagenRepositorio(i); if (p) raicesDeOtras.add(raizImagen(p)); }));
      const informe = { eliminadas: [], conservadasPorCompartidas: [], conservadasPorSeguridad: [], ausentes: [], externas: [], enlacesLimpiados: [] };
      const borrar = new Set();
      for (const original of imagenesDeReceta(cambio.receta)) {
        const p = rutaImagenRepositorio(original);
        if (!p) { if (typeof original === 'string' && original.trim()) informe.externas.push(original); continue; }
        const raiz = raizImagen(p);
        if (raicesDeOtras.has(raiz)) { informe.conservadasPorCompartidas.push(p); continue; }
        const miniatura = p.replace(/^img\//, 'img/thumbs/').replace(/\.[A-Za-z0-9]+$/, '.webp');
        const archivos = [...entradas.keys()].filter(k => (/\.(?:jpe?g|png|webp)$/i.test(k) && raizImagen(k) === raiz) || k === miniatura);
        if (!archivos.length) { informe.ausentes.push(p); continue; }
        archivos.forEach(k => borrar.add(k));
      }
      informe.eliminadas = [...borrar].sort();

      // Otras recetas que enlazaban a esta como ingrediente (campo «enlace») pierden ese enlace: si no, quedaría apuntando a una receta que ya no existe.
      let textoFinal = cambio.texto;
      for (const otra of cambio.restantes) {
        if (!Array.isArray(otra.ingredientes) || !otra.ingredientes.some(i => i && typeof i === 'object' && i.enlace === String(id))) continue;
        const copia = JSON.parse(JSON.stringify(otra));
        copia.ingredientes.forEach(i => { if (i && typeof i === 'object' && i.enlace === String(id)) delete i.enlace; });
        textoFinal = reemplazarRecetaEnTexto(textoFinal, otra.id, copia).texto;
        informe.enlacesLimpiados.push(String(otra.id));
      }

      // 4. Referencias restantes en otros archivos JSON de la raíz (se avisa; no se editan formatos desconocidos).
      const advertencias = [];
      const otros = [...entradas.values()].filter(e => /^[^/]+\.json$/.test(e.path) && e.path !== archivoCatalogo &&
        e.path !== 'manifest.webmanifest' && (e.size == null || e.size < 1024 * 1024));
      for (const e of otros) {
        try {
          const t = await leerBlobTexto(e.sha);
          if (t.includes(JSON.stringify(String(id))) || informe.eliminadas.some(p => t.includes(p))) {
            advertencias.push('El archivo ' + e.path + ' todavía menciona esta receta o sus fotografías; revísalo a mano.');
          }
        } catch (_) { advertencias.push('No se pudo revisar ' + e.path + ' en busca de referencias.'); }
      }

      // 5. Un único commit: recipes.json sin la receta y, en el mismo árbol, sin sus fotografías (sha null = archivo eliminado).
      const blob = await pedir('POST', rutaRepo + '/git/blobs', { content: aBase64(textoFinal), encoding: 'base64' });
      const elementos = [{ path: archivoCatalogo, mode: cat.mode || '100644', type: 'blob', sha: blob.sha },
        ...informe.eliminadas.map(path => ({ path, mode: '100644', type: 'blob', sha: null }))];
      const nuevoArbol = await pedir('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const titulo = cambio.receta.titulo ? String(cambio.receta.titulo) : String(id);
      const nuevoCommit = await pedir('POST', rutaRepo + '/git/commits', {
        message: 'Eliminar receta: ' + titulo + ' (' + id + ')',
        tree: nuevoArbol.sha,
        parents: [cabeza]
      });
      // force:false → si la rama avanzó mientras tanto, GitHub lo rechaza y se vuelve a empezar con los datos nuevos.
      await moverRama(nuevoCommit.sha);
      return { commit: nuevoCommit.sha, arbol: nuevoArbol.sha, blob: blob.sha, informe, advertencias, texto: textoFinal, titulo };
    }

    async function verificar(r) {
      // La rama puede haber avanzado después de nuestro commit: basta con que lo contenga como cabeza o antecesor.
      if (!(await ramaContiene(r.commit))) return false;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + r.arbol + '?recursive=1');
      const mapa = new Map(arbol.tree.map(e => [e.path, e.sha]));
      return mapa.get(archivoCatalogo) === r.blob && r.informe.eliminadas.every(p => !mapa.has(p));
    }

    async function eliminarReceta(id) {
      if (!id) throw new ErrorGitHub('Falta el identificador de la receta.', 'sin-id');
      let ultimo = null;
      for (let n = 1; n <= MAX_REINTENTOS; n++) {
        try {
          const r = await intento(String(id));
          if (r.yaEliminada) return { yaEliminada: true, verificado: true, advertencias: [], informe: { eliminadas: [], conservadasPorCompartidas: [], conservadasPorSeguridad: [], ausentes: [], externas: [], enlacesLimpiados: [] } };
          let verificado = false;
          try { verificado = await verificar(r); } catch (_) { verificado = null; }
          if (verificado === false) throw new ErrorGitHub('GitHub no confirma que el cambio esté en la rama. No se ha modificado nada en este dispositivo; vuelve a intentarlo.', 'sin-confirmar');
          const advertencias = r.advertencias.slice();
          if (verificado === null) advertencias.push('El commit fue aceptado, pero no se pudo releer para confirmarlo por una incidencia de red.');
          return { yaEliminada: false, verificado: verificado === true, commit: r.commit, informe: r.informe, advertencias, texto: r.texto, titulo: r.titulo };
        } catch (e) {
          ultimo = e;
          if (!(e instanceof ErrorGitHub) || e.codigo !== 'carrera') break;
        }
      }
      if (ultimo instanceof ErrorGitHub && ultimo.codigo === 'carrera') {
        throw new ErrorGitHub('La rama de GitHub sigue cambiando (' + MAX_REINTENTOS + ' intentos). No se ha eliminado nada; vuelve a intentarlo.', 'carrera');
      }
      if (ultimo instanceof ErrorGitHub) { ultimo.message = limpiar(ultimo.message); throw ultimo; }
      throw new ErrorGitHub('Error inesperado: ' + limpiar(ultimo && ultimo.message), 'inesperado');
    }

    /* ----- Guardar una receta: contenido completo y, si cambia el título, nuevo id + foto con el nombre del id; todo en un único commit ----- */
    async function intentoGuardar(datos, id, nuevoIdDeseado, de) {
      const ref = await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const cabeza = ref.object.sha;
      const commit = await pedir('GET', rutaRepo + '/git/commits/' + cabeza);
      const arbolBase = commit.tree.sha;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + arbolBase + '?recursive=1');
      if (arbol.truncated) throw new ErrorGitHub('El repositorio es demasiado grande para listarlo de una vez; no se ha cambiado nada.', 'formato');
      const entradas = new Map(arbol.tree.filter(e => e.type === 'blob').map(e => [e.path, e]));
      const cat = entradas.get(archivoCatalogo);
      if (!cat) throw new ErrorGitHub('No existe ' + archivoCatalogo + ' en la rama ' + rama + '.', 'no-encontrado');
      const texto = await leerBlobTexto(cat.sha);
      const lista = JSON.parse(texto);
      const idx = Array.isArray(lista) ? lista.findIndex(r => r && String(r.id) === id) : -1;
      if (idx < 0) return { guardada: false, motivo: 'receta-ausente' };
      const remota = lista[idx];

      // 1. Identificador final (nunca se reutiliza el de otra receta: se añade -2, -3…).
      let idFinal = id;
      if (nuevoIdDeseado && nuevoIdDeseado !== id) {
        const usados = new Set(lista.map(r => String(r && r.id)));
        idFinal = nuevoIdDeseado;
        for (let n = 2; usados.has(idFinal); n++) {
          if (n > 99) throw new ErrorGitHub('Ya existen demasiadas recetas con un identificador parecido.', 'rechazada');
          idFinal = nuevoIdDeseado + '-' + n;
        }
      }
      // 2. Foto: mismo nombre que el id, en la misma carpeta. Nunca se pisa otro archivo ni se elimina el original.
      let fotoDe = null, fotoA = null, mover = false, motivoFoto = null;
      const rutaDe = rutaImagenRepositorio(de);
      if (rutaDe) {
        const usa = r => imagenesDeReceta(r).some(x => rutaImagenRepositorio(x) === rutaDe);
        if (!usa(remota)) motivoFoto = 'distinta';
        else if (lista.some((r, i) => i !== idx && usa(r))) motivoFoto = 'compartida';
        else {
          let destino = rutaFotoParaId(rutaDe, idFinal);
          // Si solo cambia la mayúscula de la extensión (.JPG → .jpg), la foto ya tiene el nombre correcto: no se copia.
          if (destino && destino !== rutaDe && raizImagen(destino) !== raizImagen(rutaDe)) {
            const raices = raicesOcupadas(entradas);
            if (entradas.has(rutaDe)) {
              const base = destino;
              for (let n = 2; raices.has(raizImagen(destino)); n++) {
                if (n > 99) throw new ErrorGitHub('Ya existen demasiados archivos con ese nombre en el repositorio.', 'rechazada');
                destino = conSufijo(base, n);
              }
              fotoDe = rutaDe; fotoA = destino; mover = true;
            } else if (raices.has(raizImagen(destino))) motivoFoto = 'ocupada';
            else { fotoDe = rutaDe; fotoA = destino; motivoFoto = 'ausente'; }   // la foto aún no está subida: solo se actualiza su ruta
          }
        }
      }
      // 3. Receta final: el contenido editado con el id y la ruta de foto definitivos.
      const final = JSON.parse(JSON.stringify(datos.receta));
      final.id = idFinal;
      if (fotoA) {
        if (typeof final.imagen === 'string' && rutaImagenRepositorio(final.imagen) === fotoDe) final.imagen = fotoA;
        if (Array.isArray(final.imagenes)) final.imagenes = final.imagenes.map(x => (typeof x === 'string' && rutaImagenRepositorio(x) === fotoDe ? fotoA : x));
      }
      const resultadoBase = { id: idFinal, idAnterior: id, de: fotoDe, a: fotoA, fotoMovida: mover, motivoFoto };
      // 4. ¿Ya está publicada tal cual? (p. ej. el cambio se envió y la respuesta se perdió, o se reintenta una edición ya publicada)
      if (canonico(remota) === canonico(final) && idFinal === id) return { guardada: true, sinCambios: true, ...resultadoBase, receta: final };
      // 5. ¿Cambió la receta en GitHub desde la versión sobre la que se editó? Entonces no se pisa.
      const bases = (Array.isArray(datos.bases) ? datos.bases : []).filter(b => b && typeof b === 'object');
      if (bases.length && !bases.some(b => canonico(b) === canonico(remota))) return { guardada: false, motivo: 'conflicto' };

      const cambio = reemplazarRecetaEnTexto(texto, id, final);
      if (!cambio.encontrada) return { guardada: false, motivo: 'receta-ausente' };

      const advertencias = [];
      if (fotoDe) {
        const otros = [...entradas.values()].filter(e => /^[^/]+\.json$/.test(e.path) && e.path !== archivoCatalogo &&
          e.path !== 'manifest.webmanifest' && (e.size == null || e.size < 1024 * 1024));
        for (const e of otros) {
          try { if ((await leerBlobTexto(e.sha)).includes(fotoDe)) advertencias.push('El archivo ' + e.path + ' todavía menciona ' + fotoDe + '; revísalo a mano.'); }
          catch (_) { advertencias.push('No se pudo revisar ' + e.path + ' en busca de referencias.'); }
        }
      }
      const blob = await pedir('POST', rutaRepo + '/git/blobs', { content: aBase64(cambio.texto), encoding: 'base64' });
      const elementos = [{ path: archivoCatalogo, mode: cat.mode || '100644', type: 'blob', sha: blob.sha }];
      let shaFoto = null;
      if (mover) {
        const origen = entradas.get(fotoDe); shaFoto = origen.sha;
        elementos.push({ path: fotoA, mode: origen.mode || '100644', type: 'blob', sha: origen.sha });
      }
      const nuevoArbol = await pedir('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const extra = (idFinal !== id ? '; id ' + id + ' -> ' + idFinal : '') + (mover ? '; foto ' + fotoDe + ' -> ' + fotoA : (fotoA ? '; ruta de foto ' + fotoDe + ' -> ' + fotoA : ''));
      const nuevoCommit = await pedir('POST', rutaRepo + '/git/commits', {
        message: 'Editar receta: ' + (final.titulo || id) + '\n\nId: ' + id + extra.replace(/^; /, '\n').replace(/; /g, '\n'),
        tree: nuevoArbol.sha,
        parents: [cabeza]
      });
      await moverRama(nuevoCommit.sha);
      return { guardada: true, sinCambios: false, ...resultadoBase, receta: final, commit: nuevoCommit.sha, arbol: nuevoArbol.sha, blob: blob.sha, shaFoto, advertencias };
    }

    async function verificarGuardado(r) {
      if (!(await ramaContiene(r.commit))) return false;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + r.arbol + '?recursive=1');
      const mapa = new Map(arbol.tree.map(e => [e.path, e.sha]));
      if (mapa.get(archivoCatalogo) !== r.blob) return false;
      return !r.fotoMovida || (mapa.get(r.a) === r.shaFoto && mapa.get(r.de) === r.shaFoto);
    }

    // datos = { id, receta (contenido completo, tal como va en recipes.json), bases?: [versiones sobre las que se editó], nuevoId?, de? }
    async function guardarReceta(datos) {
      const id = datos && datos.id;
      if (id == null || id === '') throw new ErrorGitHub('Falta el identificador de la receta.', 'sin-id');
      if (!datos.receta || typeof datos.receta !== 'object' || Array.isArray(datos.receta)) throw new ErrorGitHub('Falta el contenido de la receta.', 'sin-id');
      const nuevoId = datos.nuevoId == null || datos.nuevoId === '' ? null : String(datos.nuevoId);
      if (nuevoId && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(nuevoId)) throw new ErrorGitHub('El identificador nuevo solo puede tener letras minúsculas, números y guiones.', 'id');
      const de = datos.de ? rutaImagenRepositorio(datos.de) : null;
      let ultimo = null;
      for (let n = 1; n <= MAX_REINTENTOS; n++) {
        try {
          const r = await intentoGuardar(datos, String(id), nuevoId, de);
          if (!r.guardada || r.sinCambios) return r;
          let verificado = false;
          try { verificado = await verificarGuardado(r); } catch (_) { verificado = null; }
          if (verificado === false) throw new ErrorGitHub('GitHub no confirma que el cambio esté en la rama. No se ha modificado nada en este dispositivo; vuelve a intentarlo.', 'sin-confirmar');
          const advertencias = r.advertencias.slice();
          if (verificado === null) advertencias.push('El commit fue aceptado, pero no se pudo releer para confirmarlo por una incidencia de red.');
          return { guardada: true, sinCambios: false, id: r.id, idAnterior: r.idAnterior, de: r.de, a: r.a, fotoMovida: r.fotoMovida, motivoFoto: r.motivoFoto,
            receta: r.receta, commit: r.commit, verificado: verificado === true, advertencias };
        } catch (e) {
          ultimo = e;
          if (!(e instanceof ErrorGitHub) || e.codigo !== 'carrera') break;
        }
      }
      if (ultimo instanceof ErrorGitHub && ultimo.codigo === 'carrera') {
        throw new ErrorGitHub('La rama de GitHub sigue cambiando (' + MAX_REINTENTOS + ' intentos). No se ha guardado nada; vuelve a intentarlo.', 'carrera');
      }
      if (ultimo instanceof ErrorGitHub) { ultimo.message = limpiar(ultimo.message); throw ultimo; }
      throw new ErrorGitHub('Error inesperado: ' + limpiar(ultimo && ultimo.message), 'inesperado');
    }

    return Object.freeze({ conectar, restaurar, verificar: comprobarConexion, desconectar, conectado, eliminarReceta, guardarReceta, repositorio: owner + '/' + repo, rama });
  }

  const api = { crearCliente, ErrorGitHub, quitarRecetaDelTexto, reemplazarRecetaEnTexto, canonico, nuevoIdDesdeTitulo, rutaFotoParaId, slugTitulo, rutaImagenRepositorio, imagenesDeReceta, aBase64, deBase64 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.RecueilGitHub = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
