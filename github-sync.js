/* Recueil · Sincronización con GitHub (eliminar recetas y renombrar la foto de una receta).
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

  // Nombre de archivo de una foto a partir del título de la receta, en la misma carpeta y con la misma extensión:
  // ('img/volumen-02-legumbres/fritada.jpg', 'Fritada aragonesa') -> 'img/volumen-02-legumbres/fritada-aragonesa.jpg'
  function nombreFotoDesdeTitulo(ruta, titulo) {
    const p = rutaImagenRepositorio(ruta);
    if (!p) return null;
    const i = p.lastIndexOf('/'), carpeta = p.slice(0, i + 1), archivo = p.slice(i + 1);
    const m = /\.[A-Za-z0-9]+$/.exec(archivo), ext = m ? m[0].toLowerCase() : '.jpg';
    const base = String(titulo == null ? '' : titulo).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
    return base ? carpeta + base + ext : null;
  }
  function conSufijo(ruta, n) {
    const m = /(\.[A-Za-z0-9]+)$/.exec(ruta);
    return m ? ruta.slice(0, -m[1].length) + '-' + n + m[1] : ruta + '-' + n;
  }

  // Cambia la ruta de una fotografía en recipes.json tocando solo el bloque de esa receta (Git solo verá esa línea).
  // Devuelve { encontrada, modificada, compartida, receta, texto }.
  function cambiarImagenEnTexto(texto, id, de, a) {
    const lista = JSON.parse(texto);
    if (!Array.isArray(lista)) throw new ErrorGitHub('recipes.json no contiene una lista de recetas.', 'formato');
    const idx = lista.findIndex(r => r && String(r.id) === String(id));
    if (idx < 0) return { encontrada: false, modificada: false, compartida: false, receta: null, texto };
    const receta = lista[idx];
    const usa = r => imagenesDeReceta(r).some(x => rutaImagenRepositorio(x) === de);
    const compartida = lista.some((r, i) => i !== idx && usa(r));
    if (!usa(receta)) return { encontrada: true, modificada: false, compartida, receta, texto };
    const nuevaReceta = JSON.parse(JSON.stringify(receta));
    if (typeof nuevaReceta.imagen === 'string' && rutaImagenRepositorio(nuevaReceta.imagen) === de) nuevaReceta.imagen = a;
    if (Array.isArray(nuevaReceta.imagenes)) nuevaReceta.imagenes = nuevaReceta.imagenes.map(x => (typeof x === 'string' && rutaImagenRepositorio(x) === de ? a : x));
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
          const viejo = JSON.stringify(de), nuevoTxt = JSON.stringify(a);
          if (bloques[idx].includes(viejo)) {
            const copia = bloques.slice();
            copia[idx] = bloques[idx].split(viejo).join(nuevoTxt);
            nuevo = '[\n' + copia.join(',\n') + '\n]' + (texto.endsWith('\n') ? '\n' : '');
          }
        }
      } catch (_) { nuevo = null; }
    }
    const coincide = t => { try { return JSON.stringify(JSON.parse(t)) === JSON.stringify(esperado); } catch (_) { return false; } };
    if (nuevo === null || !coincide(nuevo)) nuevo = JSON.stringify(esperado, null, 2) + (texto.endsWith('\n') ? '\n' : '');
    if (!coincide(nuevo)) throw new ErrorGitHub('La verificación del nuevo recipes.json ha fallado; no se ha enviado nada.', 'verificacion');
    return { encontrada: true, modificada: true, compartida, receta, texto: nuevo };
  }

  /* ---------- Cliente ---------- */
  function crearCliente(opciones) {
    const owner = opciones.owner, repo = opciones.repo, rama = opciones.rama || 'main';
    const fetchImpl = opciones.fetch || ((...a) => global.fetch(...a));
    const archivoCatalogo = opciones.archivoCatalogo || 'recipes.json';
    let token = null;   // única copia del token: memoria de esta sesión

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
      if (estado === 401) throw new ErrorGitHub('GitHub ha rechazado el token (no es válido o ha caducado). Desconecta e introduce uno nuevo.', 'token', { estado });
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

    async function conectar(nuevo) {
      const t = String(nuevo || '').trim();
      if (!t) throw new ErrorGitHub('Introduce un token.', 'sin-token');
      const anterior = token;
      token = t;
      try {
        const info = await pedir('GET', rutaRepo);
        if (info && info.permissions && info.permissions.push === false) {
          throw new ErrorGitHub('El token puede ver el repositorio pero no escribir en él. Necesita «Contents: Read and write».', 'permisos');
        }
        await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
        return { repositorio: owner + '/' + repo, rama };
      } catch (e) {
        token = anterior;
        throw e;
      }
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

    /* ----- Renombrar la fotografía de una receta (un único commit: mover el archivo + actualizar su ruta en recipes.json) ----- */
    async function intentoRenombrar(id, de, aDeseada, tituloReceta) {
      const ref = await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const cabeza = ref.object.sha;
      const commit = await pedir('GET', rutaRepo + '/git/commits/' + cabeza);
      const arbolBase = commit.tree.sha;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + arbolBase + '?recursive=1');
      if (arbol.truncated) throw new ErrorGitHub('El repositorio es demasiado grande para listarlo de una vez; no se ha cambiado nada.', 'formato');
      const entradas = new Map(arbol.tree.filter(e => e.type === 'blob').map(e => [e.path, e]));
      const origen = entradas.get(de);
      if (!origen) return { renombrada: false, motivo: 'ausente' };
      if (aDeseada === de) return { renombrada: false, motivo: 'sin-cambios' };
      let destino = aDeseada, n = 1;
      while (entradas.has(destino)) {   // nunca se pisa otro archivo: se añade -2, -3…
        n++;
        if (n > 99) throw new ErrorGitHub('Ya existen demasiados archivos con ese nombre en el repositorio.', 'rechazada');
        destino = conSufijo(aDeseada, n);
      }
      const cat = entradas.get(archivoCatalogo);
      if (!cat) throw new ErrorGitHub('No existe ' + archivoCatalogo + ' en la rama ' + rama + '.', 'no-encontrado');
      const cambio = cambiarImagenEnTexto(await leerBlobTexto(cat.sha), id, de, destino);
      if (!cambio.encontrada) return { renombrada: false, motivo: 'receta-ausente' };
      if (!cambio.modificada) return { renombrada: false, motivo: 'distinta' };
      if (cambio.compartida) return { renombrada: false, motivo: 'compartida' };

      const advertencias = [];
      const otros = [...entradas.values()].filter(e => /^[^/]+\.json$/.test(e.path) && e.path !== archivoCatalogo &&
        e.path !== 'manifest.webmanifest' && (e.size == null || e.size < 1024 * 1024));
      for (const e of otros) {
        try { if ((await leerBlobTexto(e.sha)).includes(de)) advertencias.push('El archivo ' + e.path + ' todavía menciona ' + de + '; revísalo a mano.'); }
        catch (_) { advertencias.push('No se pudo revisar ' + e.path + ' en busca de referencias.'); }
      }

      const blob = await pedir('POST', rutaRepo + '/git/blobs', { content: aBase64(cambio.texto), encoding: 'base64' });
      const elementos = [
        { path: archivoCatalogo, mode: cat.mode || '100644', type: 'blob', sha: blob.sha },
        { path: destino, mode: origen.mode || '100644', type: 'blob', sha: origen.sha },
        { path: de, mode: origen.mode || '100644', type: 'blob', sha: null }];
      const nuevoArbol = await pedir('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const nuevoCommit = await pedir('POST', rutaRepo + '/git/commits', {
        message: 'Renombrar foto: ' + de + ' -> ' + destino + '\n\nReceta: ' + (tituloReceta || id) + ' (' + id + ')',
        tree: nuevoArbol.sha,
        parents: [cabeza]
      });
      try {
        await pedir('PATCH', rutaRepo + '/git/refs/heads/' + encodeURIComponent(rama), { sha: nuevoCommit.sha, force: false });
      } catch (e) {
        if (e.codigo === 'rechazada' || e.codigo === 'conflicto') throw new ErrorGitHub('La rama cambió mientras se preparaba el commit.', 'carrera');
        throw e;
      }
      return { renombrada: true, de, a: destino, commit: nuevoCommit.sha, arbol: nuevoArbol.sha, blob: blob.sha, shaFoto: origen.sha, advertencias };
    }

    async function verificarRenombrado(r) {
      const ref = await pedir('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const aceptado = ref.object.sha === r.commit ||
        (await pedir('GET', rutaRepo + '/compare/' + r.commit + '...' + ref.object.sha)).status !== 'diverged';
      if (!aceptado) return false;
      const arbol = await pedir('GET', rutaRepo + '/git/trees/' + r.arbol + '?recursive=1');
      const mapa = new Map(arbol.tree.map(e => [e.path, e.sha]));
      return mapa.get(archivoCatalogo) === r.blob && mapa.get(r.a) === r.shaFoto && !mapa.has(r.de);
    }

    async function renombrarFoto(datos) {
      const id = datos && datos.id, de = rutaImagenRepositorio(datos && datos.de), a = rutaImagenRepositorio(datos && datos.a);
      if (!id) throw new ErrorGitHub('Falta el identificador de la receta.', 'sin-id');
      if (!de || !a) throw new ErrorGitHub('La foto debe ser un archivo de la carpeta img/ del repositorio.', 'ruta');
      let ultimo = null;
      for (let n = 1; n <= MAX_REINTENTOS; n++) {
        try {
          const r = await intentoRenombrar(String(id), de, a, datos.titulo);
          if (!r.renombrada) return r;
          let verificado = false;
          try { verificado = await verificarRenombrado(r); } catch (_) { verificado = null; }
          if (verificado === false) throw new ErrorGitHub('GitHub no confirma que el cambio esté en la rama. No se ha modificado nada en este dispositivo; vuelve a intentarlo.', 'sin-confirmar');
          const advertencias = r.advertencias.slice();
          if (verificado === null) advertencias.push('El commit fue aceptado, pero no se pudo releer para confirmarlo por una incidencia de red.');
          return { renombrada: true, de: r.de, a: r.a, commit: r.commit, verificado: verificado === true, advertencias };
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

    return Object.freeze({ conectar, desconectar, conectado, eliminarReceta, renombrarFoto, repositorio: owner + '/' + repo, rama });
  }

  const api = { crearCliente, ErrorGitHub, quitarRecetaDelTexto, cambiarImagenEnTexto, nombreFotoDesdeTitulo, rutaImagenRepositorio, imagenesDeReceta, aBase64, deBase64 };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.RecueilGitHub = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
