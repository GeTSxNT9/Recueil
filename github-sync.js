/* Recueil · Sincronización con GitHub (eliminar recetas y renombrar una receta: id + foto).
 *
 * Este módulo no toca la interfaz: solo habla con la API REST de GitHub.
 * El cliente conserva el token en una variable privada en memoria. La interfaz puede persistirlo
 * cifrado (AES-GCM) en una IndexedDB separada; nunca se guarda en claro en localStorage,
 * sessionStorage, caché, registros ni mensajes de error.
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
  function conSufijo(ruta, n) {
    const m = /(\.[A-Za-z0-9]+)$/.exec(ruta);
    return m ? ruta.slice(0, -m[1].length) + '-' + n + m[1] : ruta + '-' + n;
  }

  // Cambia el id y/o la ruta de la foto de una receta en recipes.json tocando solo su bloque (Git solo verá esas líneas).
  // cambios = { nuevoId?, de?, a? }. Devuelve { encontrada, modificada, compartida, idOcupado, receta, texto }.
  function modificarRecetaEnTexto(texto, id, cambios) {
    const { nuevoId, de, a } = cambios || {};
    const lista = JSON.parse(texto);
    if (!Array.isArray(lista)) throw new ErrorGitHub('recipes.json no contiene una lista de recetas.', 'formato');
    const idx = lista.findIndex(r => r && String(r.id) === String(id));
    if (idx < 0) return { encontrada: false, modificada: false, compartida: false, idOcupado: false, receta: null, texto };
    const receta = lista[idx];
    const usa = r => !!de && imagenesDeReceta(r).some(x => rutaImagenRepositorio(x) === de);
    const compartida = lista.some((r, i) => i !== idx && usa(r));
    const idOcupado = !!nuevoId && lista.some((r, i) => i !== idx && r && String(r.id) === String(nuevoId));
    const cambiaId = !!nuevoId && String(nuevoId) !== String(id), cambiaFoto = !!(de && a && de !== a && usa(receta));
    if (idOcupado || (!cambiaId && !cambiaFoto)) return { encontrada: true, modificada: false, compartida, idOcupado, receta, texto };
    const nuevaReceta = JSON.parse(JSON.stringify(receta));
    if (cambiaId) nuevaReceta.id = String(nuevoId);
    if (cambiaFoto) {
      if (typeof nuevaReceta.imagen === 'string' && rutaImagenRepositorio(nuevaReceta.imagen) === de) nuevaReceta.imagen = a;
      if (Array.isArray(nuevaReceta.imagenes)) nuevaReceta.imagenes = nuevaReceta.imagenes.map(x => (typeof x === 'string' && rutaImagenRepositorio(x) === de ? a : x));
    }
    const esperado = lista.map((r, i) => (i === idx ? nuevaReceta : r));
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
          let bloque = bloques[idx], ok = true;
          if (cambiaId) {
            const re = /^(    "id": )("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?)(,?)$/m, m = re.exec(bloque);
            if (m && String(JSON.parse(m[2])) === String(id)) bloque = bloque.replace(re, (_, p, _v, c) => p + JSON.stringify(String(nuevoId)) + c);
            else ok = false;
          }
          if (ok && cambiaFoto) {
            const viejo = JSON.stringify(de);
            if (bloque.includes(viejo)) bloque = bloque.split(viejo).join(JSON.stringify(a)); else ok = false;
          }
          if (ok) {
            const copia = bloques.slice(); copia[idx] = bloque;
            nuevo = '[\n' + copia.join(',\n') + '\n]' + (texto.endsWith('\n') ? '\n' : '');
          }
        }
      } catch (_) { nuevo = null; }
    }
    const coincide = t => { try { return JSON.stringify(JSON.parse(t)) === JSON.stringify(esperado); } catch (_) { return false; } };
    if (nuevo === null || !coincide(nuevo)) nuevo = JSON.stringify(esperado, null, 2) + (texto.endsWith('\n') ? '\n' : '');
    if (!coincide(nuevo)) throw new ErrorGitHub('La verificación del nuevo recipes.json ha fallado; no se ha enviado nada.', 'verificacion');
    return { encontrada: true, modificada: true, compartida, idOcupado: false, receta, texto: nuevo };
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
      let resp;
      try {
        resp = await fetchImpl(API + ruta, {
          method: metodo,
          cache: 'no-store',
          headers: {
            'Authorization': 'Bearer ' + token,
            'Accept': 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            ...(cuerpo ? { 'Content-Type': 'application/json' } : {})
          },
          body: cuerpo ? JSON.stringify(cuerpo) : undefined
        });
      } catch (_) {
        throw new ErrorGitHub('No se pudo contactar con GitHub. Comprueba la conexión.', 'red');
      }
      let datos = null;
      try { datos = await resp.json(); } catch (_) { datos = null; }
      if (resp.ok) return datos;
      const detalle = limpiar(datos && datos.message ? datos.message : '');
      const estado = resp.status;
      if (estado === 401) throw new ErrorGitHub('GitHub ha rechazado el token (no es válido o ha caducado). Introduce uno nuevo.', 'token', { estado });
      if (estado === 403 || estado === 429) {
        const limite = resp.headers && resp.headers.get && resp.headers.get('x-ratelimit-remaining') === '0';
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

      // 3. Fotografías: solo las de img/ que existan en el repositorio y no use ninguna otra receta.
      const usadasPorOtras = new Set();
      cambio.restantes.forEach(r => imagenesDeReceta(r).forEach(i => { const p = rutaImagenRepositorio(i); if (p) usadasPorOtras.add(p); }));
      const informe = { eliminadas: [], conservadasPorCompartidas: [], ausentes: [], externas: [] };
      const aBorrar = new Set();
      for (const original of imagenesDeReceta(cambio.receta)) {
        const p = rutaImagenRepositorio(original);
        if (!p) { informe.externas.push(original); continue; }
        if (usadasPorOtras.has(p)) { informe.conservadasPorCompartidas.push(p); continue; }
        if (!entradas.has(p)) { informe.ausentes.push(p); continue; }
        aBorrar.add(p);
      }
      informe.eliminadas = [...aBorrar];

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

      // 5. Un único commit: nuevo recipes.json + borrado de fotografías exclusivas.
      const blob = await pedir('POST', rutaRepo + '/git/blobs', { content: aBase64(cambio.texto), encoding: 'base64' });
      const elementos = [{ path: archivoCatalogo, mode: cat.mode || '100644', type: 'blob', sha: blob.sha },
        ...informe.eliminadas.map(p => ({ path: p, mode: '100644', type: 'blob', sha: null }))];
      const nuevoArbol = await pedir('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const titulo = cambio.receta.titulo ? String(cambio.receta.titulo) : String(id);
      const nuevoCommit = await pedir('POST', rutaRepo + '/git/commits', {
        message: 'Eliminar receta: ' + titulo + ' (' + id + ')' + (informe.eliminadas.length ? '\n\nFotografías eliminadas:\n' + informe.eliminadas.map(p => '- ' + p).join('\n') : ''),
        tree: nuevoArbol.sha,
        parents: [cabeza]
      });
      // force:false → si la rama avanzó mientras tanto, GitHub lo rechaza y se vuelve a empezar con los datos nuevos.
      try {
        await pedir('PATCH', rutaRepo + '/git/refs/heads/' + encodeURIComponent(rama), { sha: nuevoCommit.sha, force: false });
      } catch (e) {
        if (e.codigo === 'rechazada' || e.codigo === 'conflicto') throw new ErrorGitHub('La rama cambió mientras se preparaba el commit.', 'carrera');
        throw e;
      }
      return { commit: nuevoCommit.sha, arbol: nuevoArbol.sha, blob: blob.sha, informe, advertencias, texto: cambio.texto, titulo };
    }

    async function verificar(r) {
      const ref = await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      // La rama puede haber avanzado después de nuestro commit: basta con que lo contenga como cabeza o antecesor directo.
      const aceptado = ref.object.sha === r.commit ||
        (await pedir('GET', rutaRepo + '/compare/' + r.commit + '...' + ref.object.sha)).status !== 'diverged';
      if (!aceptado) return false;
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
          if (r.yaEliminada) return { yaEliminada: true, verificado: true, advertencias: [], informe: { eliminadas: [], conservadasPorCompartidas: [], ausentes: [], externas: [] } };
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

    /* ----- Renombrar una receta: nuevo id + foto con el nombre del id, todo en un único commit ----- */
    async function intentoRenombrar(id, nuevoIdDeseado, de, tituloReceta) {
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
      if (idx < 0) return { renombrada: false, motivo: 'receta-ausente' };
      const receta = lista[idx];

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
      // 2. Foto: mismo nombre que el id, en la misma carpeta. Nunca se pisa otro archivo.
      let fotoDe = null, fotoA = null, mover = false, motivoFoto = null;
      const rutaDe = rutaImagenRepositorio(de);
      if (rutaDe) {
        const usa = r => imagenesDeReceta(r).some(x => rutaImagenRepositorio(x) === rutaDe);
        if (!usa(receta)) motivoFoto = 'distinta';
        else if (lista.some((r, i) => i !== idx && usa(r))) motivoFoto = 'compartida';
        else {
          let destino = rutaFotoParaId(rutaDe, idFinal);
          if (destino && destino !== rutaDe) {
            if (entradas.has(rutaDe)) {
              const base = destino;
              for (let n = 2; entradas.has(destino); n++) {
                if (n > 99) throw new ErrorGitHub('Ya existen demasiados archivos con ese nombre en el repositorio.', 'rechazada');
                destino = conSufijo(base, n);
              }
              fotoDe = rutaDe; fotoA = destino; mover = true;
            } else if (entradas.has(destino)) motivoFoto = 'ocupada';
            else { fotoDe = rutaDe; fotoA = destino; motivoFoto = 'ausente'; }   // la foto aún no está subida: solo se actualiza su ruta
          }
        }
      }
      if (idFinal === id && !fotoA) return { renombrada: false, motivo: motivoFoto && motivoFoto !== 'ausente' ? motivoFoto : 'sin-cambios' };
      const cambio = modificarRecetaEnTexto(texto, id, { nuevoId: idFinal !== id ? idFinal : undefined, de: fotoDe, a: fotoA });
      if (!cambio.encontrada) return { renombrada: false, motivo: 'receta-ausente' };
      if (!cambio.modificada) return { renombrada: false, motivo: cambio.idOcupado ? 'id-ocupado' : 'sin-cambios' };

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
        elementos.push({ path: fotoA, mode: origen.mode || '100644', type: 'blob', sha: origen.sha }, { path: fotoDe, mode: origen.mode || '100644', type: 'blob', sha: null });
      }
      const nuevoArbol = await pedir('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const resumen = (idFinal !== id ? 'id ' + id + ' -> ' + idFinal : 'id sin cambios') + (mover ? '; foto ' + fotoDe + ' -> ' + fotoA : (fotoA ? '; ruta de foto ' + fotoDe + ' -> ' + fotoA : ''));
      const nuevoCommit = await pedir('POST', rutaRepo + '/git/commits', {
        message: 'Renombrar receta: ' + resumen + '\n\nReceta: ' + (tituloReceta || id),
        tree: nuevoArbol.sha,
        parents: [cabeza]
      });
      try {
        await pedir('PATCH', rutaRepo + '/git/refs/heads/' + encodeURIComponent(rama), { sha: nuevoCommit.sha, force: false });
      } catch (e) {
        if (e.codigo === 'rechazada' || e.codigo === 'conflicto') throw new ErrorGitHub('La rama cambió mientras se preparaba el commit.', 'carrera');
        throw e;
      }
      return { renombrada: true, id: idFinal, idAnterior: id, de: fotoDe, a: fotoA, fotoMovida: mover, motivoFoto, texto: cambio.texto,
        commit: nuevoCommit.sha, arbol: nuevoArbol.sha, blob: blob.sha, shaFoto, advertencias };
    }

    async function verificarRenombrado(r) {
      const ref = await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const aceptado = ref.object.sha === r.commit ||
        (await pedir('GET', rutaRepo + '/compare/' + r.commit + '...' + ref.object.sha)).status !== 'diverged';
      if (!aceptado) return false;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + r.arbol + '?recursive=1');
      const mapa = new Map(arbol.tree.map(e => [e.path, e.sha]));
      if (mapa.get(archivoCatalogo) !== r.blob) return false;
      return !r.fotoMovida || (mapa.get(r.a) === r.shaFoto && !mapa.has(r.de));
    }

    async function renombrarReceta(datos) {
      const id = datos && datos.id;
      if (id == null || id === '') throw new ErrorGitHub('Falta el identificador de la receta.', 'sin-id');
      const nuevoId = datos.nuevoId == null || datos.nuevoId === '' ? null : String(datos.nuevoId);
      if (nuevoId && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(nuevoId)) throw new ErrorGitHub('El identificador nuevo solo puede tener letras minúsculas, números y guiones.', 'id');
      const de = datos.de ? rutaImagenRepositorio(datos.de) : null;
      let ultimo = null;
      for (let n = 1; n <= MAX_REINTENTOS; n++) {
        try {
          const r = await intentoRenombrar(String(id), nuevoId, de, datos.titulo);
          if (!r.renombrada) return r;
          let verificado = false;
          try { verificado = await verificarRenombrado(r); } catch (_) { verificado = null; }
          if (verificado === false) throw new ErrorGitHub('GitHub no confirma que el cambio esté en la rama. No se ha modificado nada en este dispositivo; vuelve a intentarlo.', 'sin-confirmar');
          const advertencias = r.advertencias.slice();
          if (verificado === null) advertencias.push('El commit fue aceptado, pero no se pudo releer para confirmarlo por una incidencia de red.');
          return { renombrada: true, id: r.id, idAnterior: r.idAnterior, de: r.de, a: r.a, fotoMovida: r.fotoMovida, motivoFoto: r.motivoFoto,
            texto: r.texto, commit: r.commit, verificado: verificado === true, advertencias };
        } catch (e) {
          ultimo = e;
          if (!(e instanceof ErrorGitHub) || e.codigo !== 'carrera') break;
        }
      }
      if (ultimo instanceof ErrorGitHub && ultimo.codigo === 'carrera') {
        throw new ErrorGitHub('La rama de GitHub sigue cambiando (' + MAX_REINTENTOS + ' intentos). No se ha renombrado nada; vuelve a intentarlo.', 'carrera');
      }
      if (ultimo instanceof ErrorGitHub) { ultimo.message = limpiar(ultimo.message); throw ultimo; }
      throw new ErrorGitHub('Error inesperado: ' + limpiar(ultimo && ultimo.message), 'inesperado');
    }

    return Object.freeze({ conectar, restaurar, verificar: comprobarConexion, desconectar, conectado, eliminarReceta, renombrarReceta, repositorio: owner + '/' + repo, rama });
  }

  const api = { crearCliente, ErrorGitHub, quitarRecetaDelTexto, modificarRecetaEnTexto, nuevoIdDesdeTitulo, rutaFotoParaId, slugTitulo, rutaImagenRepositorio, imagenesDeReceta, aBase64, deBase64 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.RecueilGitHub = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
