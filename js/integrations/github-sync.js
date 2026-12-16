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

  /* ---------- Fotografías de una receta: original, WebP y miniatura ---------- */
  // Las fotos retiradas del catálogo se conservan en img/_archivo_sin_referencia/ (ver scripts/archive_unreferenced_images.py).
  const ARCHIVO_FOTOS = 'img/_archivo_sin_referencia/';
  const EXT_IMAGEN = /\.(?:jpe?g|png|webp)$/i;
  const extMin = k => { const m = /\.[A-Za-z0-9]+$/.exec(String(k)); return m ? m[0].toLowerCase() : ''; };
  const sinExtension = k => String(k).replace(/\.[A-Za-z0-9]+$/, '');
  // «img/a/foto» -> «img/thumbs/a/foto» (el optimizador guarda la miniatura de img/<ruta>.jpg en img/thumbs/<ruta>.webp)
  const raizMiniatura = raiz => 'img/thumbs/' + String(raiz).slice(4);
  const esMiniatura = k => String(k).startsWith('img/thumbs/');

  // Todos los archivos del repositorio que pertenecen a la misma fotografía (misma raíz, cualquier extensión de imagen):
  // originales (.jpg/.jpeg/.png), su .webp y la miniatura de img/thumbs/.
  function miembrosDeFoto(claves, raiz) {
    const r = String(raiz).toLowerCase(), rMin = raizMiniatura(r);
    const originales = [], miniaturas = [];
    for (const k of claves) {
      if (!EXT_IMAGEN.test(k)) continue;
      const rk = raizImagen(k);
      if (esMiniatura(k)) { if (rk === rMin) miniaturas.push(k); }
      else if (rk === r) originales.push(k);
    }
    originales.sort(); miniaturas.sort();
    return { originales, miniaturas, todos: [...originales, ...miniaturas] };
  }

  // Decide, SIN tocar nada, qué archivos de foto hay que trasladar cuando la receta pasa a tener el id «idFinal».
  //  · Solo se traslada la foto si es de esta receta (no compartida) y existe en GitHub; el original, su WebP y su miniatura se mueven juntos.
  //  · Si hay una segunda foto «<nombre>-2.jpg» en la misma receta (carrusel), sigue a la principal.
  //  · Nunca se pisa un archivo: si el nombre está ocupado (por cualquier foto, WebP, miniatura o ruta de otra receta) se usa -2, -3…
  //  · Si la foto aún no está subida, solo cambia su ruta y se devuelve en «pendientes».
  function planificarFotos(entradas, lista, idx, idFinal, rutaDe) {
    const plan = { motivo: null, movimientos: [], rutas: new Map(), pendientes: [], avisos: [], archivosPrincipal: 0 };
    if (!rutaDe) return plan;
    const receta = lista[idx];
    const dirDe = rutaDe.slice(0, rutaDe.lastIndexOf('/') + 1);
    const raizPrincipal = raizImagen(rutaDe);
    const baseNueva = dirDe + idFinal;
    if (raizImagen(baseNueva) === raizPrincipal) return plan;   // ya tiene el nombre del id (solo cambiaría la mayúscula de la extensión)
    if (rutaDe.startsWith(ARCHIVO_FOTOS)) { plan.motivo = 'archivada'; return plan; }

    // Raíces de foto usadas por otras recetas, existan o no todavía en el repositorio (una foto pendiente de otra receta también cuenta).
    const refsOtras = new Set();
    lista.forEach((r, i) => { if (i !== idx) imagenesDeReceta(r).forEach(x => { const p = rutaImagenRepositorio(x); if (p) refsOtras.add(raizImagen(p)); }); });
    if (refsOtras.has(raizPrincipal)) { plan.motivo = 'compartida'; return plan; }

    const propias = imagenesDeReceta(receta).map(rutaImagenRepositorio).filter(Boolean);
    const grupo = new Map([[raizPrincipal, '']]);   // raíz antigua -> sufijo que conserva («» la principal, «-2» la segunda…)
    const largoRaiz = sinExtension(rutaDe).length;
    for (const p of propias) {
      const r = raizImagen(p);
      if (r === raizPrincipal || grupo.has(r)) continue;
      if (p.startsWith(dirDe) && r.startsWith(raizPrincipal + '-')) {
        if (refsOtras.has(r)) plan.avisos.push('La foto ' + p + ' la usa otra receta y no se ha renombrado.');
        else grupo.set(r, sinExtension(p).slice(largoRaiz));
      }
    }
    const ocupadas = raicesOcupadas(entradas);
    for (const p of propias) { const r = raizImagen(p); if (!grupo.has(r)) ocupadas.add(r); }
    const libre = raiz => { const r = raizImagen(raiz); return !ocupadas.has(r) && !ocupadas.has(raizMiniatura(r)) && !refsOtras.has(r); };
    const nuevaRaiz = (sufijo, n) => baseNueva + (n > 1 ? '-' + n : '') + sufijo;
    let n = 1;
    while (![...grupo.values()].every(suf => libre(nuevaRaiz(suf, n)))) {
      if (++n > 99) throw new ErrorGitHub('Ya existen demasiados archivos con ese nombre en el repositorio.', 'rechazada');
    }
    const destinos = new Set();
    for (const [raizVieja, sufijo] of grupo) {
      const nueva = nuevaRaiz(sufijo, n);
      const miembros = miembrosDeFoto(entradas.keys(), raizVieja);
      for (const k of miembros.todos) {
        const a = esMiniatura(k) ? raizMiniatura(nueva) + extMin(k) : nueva + extMin(k);
        if (destinos.has(a.toLowerCase()) || entradas.has(a)) throw new ErrorGitHub('El nombre de destino ' + a + ' ya existe; no se ha cambiado nada.', 'rechazada');
        destinos.add(a.toLowerCase());
        const e = entradas.get(k);
        plan.movimientos.push({ de: k, a, sha: e.sha, mode: e.mode || '100644' });
        if (raizVieja === raizPrincipal) plan.archivosPrincipal++;
      }
      for (const p of propias) {
        if (raizImagen(p) !== raizVieja) continue;
        const nuevaRuta = nueva + extMin(p);
        plan.rutas.set(p, nuevaRuta);
        if (!miembros.todos.length) plan.pendientes.push(nuevaRuta);
        else if (!entradas.has(p)) plan.avisos.push('El original ' + p + ' no estaba en GitHub (solo sus derivados): se han trasladado y falta subir el original como ' + nuevaRuta + '.');
      }
    }
    if (!plan.archivosPrincipal) plan.motivo = 'ausente';   // la foto principal todavía no está subida: solo cambia su ruta
    return plan;
  }

  // Comprobación previa al envío: el catálogo resultante solo difiere del actual en lo previsto.
  function comprobarCatalogoResultante(antes, despues, esperado) {
    const falla = m => { throw new ErrorGitHub(m + ' No se ha enviado nada.', 'verificacion'); };
    if (!Array.isArray(despues) || despues.length !== antes.length) falla('El catálogo resultante tiene un número distinto de recetas.');
    const idsDespues = despues.map(r => String(r && r.id));
    if (new Set(idsDespues).size !== idsDespues.length) falla('El catálogo resultante tendría identificadores duplicados.');
    const tocadas = new Set([esperado.idx, ...(esperado.indicesEnlaces || [])]);
    antes.forEach((r, i) => {
      if (tocadas.has(i)) return;
      if (canonico(r) !== canonico(despues[i])) falla('La receta «' + (r && r.id) + '» habría cambiado sin que se pidiera.');
    });
    if (String(despues[esperado.idx].id) !== String(esperado.idFinal)) falla('La receta editada no tiene el identificador esperado.');
    const idsAntes = new Set(antes.map(r => String(r && r.id))), idsNuevos = new Set(idsDespues);
    const colgantes = lst => { const s = new Set(); lst.forEach(r => (Array.isArray(r && r.ingredientes) ? r.ingredientes : []).forEach(i => { if (i && typeof i === 'object' && typeof i.enlace === 'string' && !(lst === despues ? idsNuevos : idsAntes).has(i.enlace)) s.add(i.enlace); })); return s; };
    const antesCol = colgantes(antes);
    for (const c of colgantes(despues)) if (!antesCol.has(c)) falla('El cambio dejaría un enlace interno roto hacia «' + c + '».');
    if (String(esperado.idFinal) !== String(esperado.id)) {
      for (const r of despues) for (const i of (Array.isArray(r && r.ingredientes) ? r.ingredientes : [])) {
        if (i && typeof i === 'object' && i.enlace === String(esperado.id)) falla('Quedaría un enlace interno con el identificador anterior en «' + r.id + '».');
      }
    }
  }

  // Huella de una receta sin los campos que cambian al renombrar (id y fotos): sirve para reconocer un cambio ya aplicado.
  function huellaSinIdNiFotos(r) {
    const c = JSON.parse(JSON.stringify(r)); delete c.id; delete c.imagen; delete c.imagenes;
    return canonico(c);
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

  // Cuando cambia el identificador de una receta, actualiza en el mismo catálogo
  // todos los ingredientes que la enlazan. Así no quedan referencias huérfanas
  // ni falla después la validación del catálogo en GitHub Actions.
  function actualizarEnlacesReceta(texto, restantes, idAnterior, idNuevo) {
    if (String(idAnterior) === String(idNuevo)) return { texto, actualizados: [] };
    let textoFinal = texto;
    const actualizados = [];
    for (const otra of restantes || []) {
      if (!Array.isArray(otra.ingredientes) ||
          !otra.ingredientes.some(i => i && typeof i === 'object' && i.enlace === String(idAnterior))) continue;
      const copia = JSON.parse(JSON.stringify(otra));
      copia.ingredientes.forEach(i => {
        if (i && typeof i === 'object' && i.enlace === String(idAnterior)) i.enlace = String(idNuevo);
      });
      const reemplazo = reemplazarRecetaEnTexto(textoFinal, otra.id, copia);
      if (!reemplazo.encontrada) {
        throw new ErrorGitHub('No se pudo actualizar un enlace interno al renombrar la receta; no se ha enviado nada.', 'verificacion');
      }
      textoFinal = reemplazo.texto;
      actualizados.push(String(otra.id));
    }
    return { texto: textoFinal, actualizados };
  }

  /* ---------- Cliente ---------- */
  function crearCliente(opciones) {
    const owner = opciones.owner, repo = opciones.repo, rama = opciones.rama || 'main';
    const fetchImpl = opciones.fetch || ((...a) => global.fetch(...a));
    const archivoCatalogo = opciones.archivoCatalogo || 'recipes.json';
    const dormir = opciones.esperar || esperar;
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

    // Lecturas y creación de objetos Git (blobs, árboles, commits) son idempotentes: ante un fallo de red o un 5xx se repiten.
    // La única operación que cambia el repositorio (mover la rama) NO pasa por aquí: tiene su propia comprobación en moverRama().
    const transitorio = e => e instanceof ErrorGitHub && (e.codigo === 'red' || (e.codigo === 'http' && e.estado >= 500));
    async function pedirSeguro(metodo, ruta, cuerpo) {
      let ultimo = null;
      for (let n = 1; n <= MAX_REINTENTOS; n++) {
        try { return await pedir(metodo, ruta, cuerpo); }
        catch (e) { ultimo = e; if (!transitorio(e) || n === MAX_REINTENTOS) throw e; await dormir(500 * n); }
      }
      throw ultimo;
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
        if (!transitorio(e)) throw e;   // red cortada o 5xx: la respuesta se perdió, pero GitHub pudo aplicar el cambio
        let aplicado = null;
        for (let n = 1; n <= 3 && aplicado === null; n++) {
          try { aplicado = await ramaContiene(commitSha); }
          catch (_) { if (n < 3) await dormir(1000 * n); }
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
      const b = await pedirSeguro('GET', rutaRepo + '/git/blobs/' + sha);
      if (!b || b.encoding !== 'base64') throw new ErrorGitHub('Formato de archivo inesperado en GitHub.', 'formato');
      return deBase64(b.content);
    }

    async function intento(id) {
      // 1. Estado actual de la rama y de su árbol.
      const ref = await pedirSeguro('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const cabeza = ref.object.sha;
      const commit = await pedirSeguro('GET', rutaRepo + '/git/commits/' + cabeza);
      const arbolBase = commit.tree.sha;
      const arbol = await pedirSeguro('GET', rutaRepo + '/git/trees/' + arbolBase + '?recursive=1');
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
      const blob = await pedirSeguro('POST', rutaRepo + '/git/blobs', { content: aBase64(textoFinal), encoding: 'base64' });
      const elementos = [{ path: archivoCatalogo, mode: cat.mode || '100644', type: 'blob', sha: blob.sha },
        ...informe.eliminadas.map(path => ({ path, mode: '100644', type: 'blob', sha: null }))];
      const nuevoArbol = await pedirSeguro('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const titulo = cambio.receta.titulo ? String(cambio.receta.titulo) : String(id);
      const nuevoCommit = await pedirSeguro('POST', rutaRepo + '/git/commits', {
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
      const arbol = await pedirSeguro('GET', rutaRepo + '/git/trees/' + r.arbol + '?recursive=1');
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
          const verificado = await verificarConReintentos(verificar, r);
          if (verificado === null) throw new ErrorGitHub(mensajeIncierto, 'incierto');
          if (verificado === false) throw new ErrorGitHub('GitHub no confirma que el cambio esté en la rama. No se ha modificado nada en este dispositivo; vuelve a intentarlo.', 'sin-confirmar');
          return { yaEliminada: false, verificado: true, commit: r.commit, informe: r.informe, advertencias: r.advertencias.slice(), texto: r.texto, titulo: r.titulo };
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

    /* ----- Guardar una receta: contenido completo y, si cambia el título, nuevo id + fotos con el nombre del id + enlaces; todo en un único commit ----- */
    async function intentoGuardar(datos, id, nuevoIdDeseado, de) {
      // 1. Estado actual de la rama y árbol completo.
      const ref = await pedirSeguro('GET', rutaRepo + '/git/ref/heads/' + encodeURIComponent(rama));
      const cabeza = ref.object.sha;
      const commit = await pedirSeguro('GET', rutaRepo + '/git/commits/' + cabeza);
      const arbolBase = commit.tree.sha;
      const arbol = await pedirSeguro('GET', rutaRepo + '/git/trees/' + arbolBase + '?recursive=1');
      if (arbol.truncated) throw new ErrorGitHub('El repositorio es demasiado grande para listarlo de una vez; no se ha cambiado nada.', 'formato');
      const entradas = new Map(arbol.tree.filter(e => e.type === 'blob').map(e => [e.path, e]));
      const cat = entradas.get(archivoCatalogo);
      if (!cat) throw new ErrorGitHub('No existe ' + archivoCatalogo + ' en la rama ' + rama + '.', 'no-encontrado');
      const texto = await leerBlobTexto(cat.sha);
      const lista = JSON.parse(texto);
      if (!Array.isArray(lista)) throw new ErrorGitHub('recipes.json no contiene una lista de recetas.', 'formato');
      const idx = lista.findIndex(r => r && String(r.id) === id);
      if (idx < 0) {
        // ¿Se aplicó ya este mismo cambio (p. ej. el commit se aceptó pero la respuesta se perdió y se reintenta)? Entonces no se repite.
        const previo = nuevoIdDeseado ? lista.find(r => r && (String(r.id) === nuevoIdDeseado || new RegExp('^' + nuevoIdDeseado.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-\\d+$').test(String(r.id))) &&
          huellaSinIdNiFotos(r) === huellaSinIdNiFotos(datos.receta)) : null;
        if (!previo) return { guardada: false, motivo: 'receta-ausente' };
        const rutas = {};
        const propias = imagenesDeReceta(datos.receta), remotas = imagenesDeReceta(previo);
        propias.forEach((x, i) => { const a = rutaImagenRepositorio(x), b = rutaImagenRepositorio(remotas[i]); if (a && b && a !== b) rutas[a] = b; });
        const principalAntes = rutaImagenRepositorio(datos.receta.imagen), principalAhora = rutaImagenRepositorio(previo.imagen);
        return { guardada: true, sinCambios: true, yaAplicado: true, id: String(previo.id), idAnterior: id, de: principalAntes && principalAhora && principalAntes !== principalAhora ? principalAntes : null,
          a: principalAntes && principalAhora && principalAntes !== principalAhora ? principalAhora : null, rutas, fotoMovida: false, motivoFoto: null, trasladados: [], receta: previo, advertencias: [] };
      }
      const remota = lista[idx];

      // 2. Identificador final (nunca se reutiliza el de otra receta: se añade -2, -3…).
      let idFinal = id;
      if (nuevoIdDeseado && nuevoIdDeseado !== id) {
        const usados = new Set(lista.map(r => String(r && r.id)));
        idFinal = nuevoIdDeseado;
        for (let n = 2; usados.has(idFinal); n++) {
          if (n > 99) throw new ErrorGitHub('Ya existen demasiadas recetas con un identificador parecido.', 'rechazada');
          idFinal = nuevoIdDeseado + '-' + n;
        }
      }
      // 3. Fotografías: el original, su WebP y su miniatura se trasladan juntos al nombre del id.
      let plan = { motivo: null, movimientos: [], rutas: new Map(), pendientes: [], avisos: [], archivosPrincipal: 0 };
      let motivoFoto = null;
      const rutaDe = rutaImagenRepositorio(de);
      if (rutaDe) {
        const raizDe = raizImagen(rutaDe);
        if (!imagenesDeReceta(remota).some(x => { const p = rutaImagenRepositorio(x); return p && raizImagen(p) === raizDe; })) motivoFoto = 'distinta';
        else { plan = planificarFotos(entradas, lista, idx, idFinal, rutaDe); motivoFoto = plan.motivo; }
      }
      // 4. Receta final: el contenido editado con el id y las rutas de foto definitivos.
      const final = JSON.parse(JSON.stringify(datos.receta));
      final.id = idFinal;
      const cambiarRuta = x => { const p = typeof x === 'string' ? rutaImagenRepositorio(x) : null; return p && plan.rutas.has(p) ? plan.rutas.get(p) : x; };
      if (typeof final.imagen === 'string') final.imagen = cambiarRuta(final.imagen);
      if (Array.isArray(final.imagenes)) final.imagenes = final.imagenes.map(cambiarRuta);
      const fotoA = rutaDe && plan.rutas.has(rutaDe) ? plan.rutas.get(rutaDe) : null;
      const rutas = Object.fromEntries(plan.rutas);
      const resultadoBase = { id: idFinal, idAnterior: id, de: fotoA ? rutaDe : null, a: fotoA, rutas, fotoMovida: plan.archivosPrincipal > 0, motivoFoto,
        trasladados: plan.movimientos.map(m => ({ de: m.de, a: m.a })), pendientesSubir: plan.pendientes.slice() };
      // 5. ¿Ya está publicada tal cual? (p. ej. se reintenta una edición ya publicada)
      if (canonico(remota) === canonico(final) && idFinal === id && !plan.movimientos.length) return { guardada: true, sinCambios: true, ...resultadoBase, receta: final, advertencias: [] };
      // 6. ¿Cambió la receta en GitHub desde la versión sobre la que se editó? Entonces no se pisa.
      const bases = (Array.isArray(datos.bases) ? datos.bases : []).filter(b => b && typeof b === 'object');
      if (bases.length && !bases.some(b => canonico(b) === canonico(remota))) return { guardada: false, motivo: 'conflicto' };

      // 7. Catálogo nuevo: la receta editada y los enlaces internos que apuntaban al id anterior.
      const cambio = reemplazarRecetaEnTexto(texto, id, final);
      if (!cambio.encontrada) return { guardada: false, motivo: 'receta-ausente' };
      const enlaces = actualizarEnlacesReceta(cambio.texto, cambio.restantes || lista.filter((_, i) => i !== idx), id, idFinal);
      const textoFinal = enlaces.texto;
      const listaFinal = JSON.parse(textoFinal);
      comprobarCatalogoResultante(lista, listaFinal, { idx, id, idFinal, indicesEnlaces: enlaces.actualizados.map(x => lista.findIndex(r => r && String(r.id) === x)) });

      const advertencias = plan.avisos.slice();
      const rutasViejas = [...plan.rutas.keys()];
      if (rutasViejas.length) {
        const otros = [...entradas.values()].filter(e => /^[^/]+\.json$/.test(e.path) && e.path !== archivoCatalogo &&
          e.path !== 'manifest.webmanifest' && (e.size == null || e.size < 1024 * 1024));
        for (const e of otros) {
          try { const t = await leerBlobTexto(e.sha); const cita = rutasViejas.find(p => t.includes(p)); if (cita) advertencias.push('El archivo ' + e.path + ' todavía menciona ' + cita + '; revísalo a mano.'); }
          catch (_) { advertencias.push('No se pudo revisar ' + e.path + ' en busca de referencias.'); }
        }
      }
      // 8. Un único commit: recipes.json nuevo + archivos de foto en su ruta nueva + rutas antiguas eliminadas (sha null).
      const blob = await pedirSeguro('POST', rutaRepo + '/git/blobs', { content: aBase64(textoFinal), encoding: 'base64' });
      const elementos = [{ path: archivoCatalogo, mode: cat.mode || '100644', type: 'blob', sha: blob.sha }];
      for (const m of plan.movimientos) {
        elementos.push({ path: m.a, mode: m.mode, type: 'blob', sha: m.sha });
        elementos.push({ path: m.de, mode: m.mode, type: 'blob', sha: null });
      }
      const nuevoArbol = await pedirSeguro('POST', rutaRepo + '/git/trees', { base_tree: arbolBase, tree: elementos });
      const extra = (idFinal !== id ? '; id ' + id + ' -> ' + idFinal : '') + (enlaces.actualizados.length ? '; enlaces actualizados: ' + enlaces.actualizados.length : '') +
        plan.movimientos.filter(m => !esMiniatura(m.de)).map(m => '; foto ' + m.de + ' -> ' + m.a).join('') + (plan.movimientos.some(m => esMiniatura(m.de)) ? '; miniaturas trasladadas' : '') +
        (plan.pendientes.length && !plan.movimientos.length ? '; ruta de foto -> ' + plan.pendientes[0] : '');
      const nuevoCommit = await pedirSeguro('POST', rutaRepo + '/git/commits', {
        message: 'Editar receta: ' + (final.titulo || id) + '\n\nId: ' + id + extra.replace(/^; /, '\n').replace(/; /g, '\n'),
        tree: nuevoArbol.sha,
        parents: [cabeza]
      });
      // force:false → si la rama avanzó mientras tanto, GitHub lo rechaza y se vuelve a empezar con los datos nuevos.
      await moverRama(nuevoCommit.sha);
      return { guardada: true, sinCambios: false, ...resultadoBase, receta: final, commit: nuevoCommit.sha, cabeza, arbol: nuevoArbol.sha, blob: blob.sha,
        movimientos: plan.movimientos, entradasBase: new Map([...entradas].map(([k, v]) => [k, v.sha])), enlacesActualizados: enlaces.actualizados, advertencias };
    }

    // Comprueba en GitHub que el commit está en la rama y que su árbol es exactamente el esperado:
    // recipes.json nuevo, cada archivo trasladado en su ruta nueva con el MISMO contenido, las rutas antiguas AUSENTES, y nada más ha cambiado.
    // Devuelve true (verificado) o false (GitHub no lo confirma); si no se puede consultar GitHub lanza el error de red.
    async function verificarGuardado(r) {
      if (!(await ramaContiene(r.commit))) return false;
      const c = await pedirSeguro('GET', rutaRepo + '/git/commits/' + r.commit);
      if (!c || !c.tree || c.tree.sha !== r.arbol || !Array.isArray(c.parents) || c.parents.length !== 1 || c.parents[0].sha !== r.cabeza) return false;
      const arbol = await pedirSeguro('GET', rutaRepo + '/git/trees/' + r.arbol + '?recursive=1');
      if (arbol.truncated) return false;
      const mapa = new Map(arbol.tree.filter(e => e.type === 'blob').map(e => [e.path, e.sha]));
      if (mapa.get(archivoCatalogo) !== r.blob) return false;
      const nuevas = new Map(r.movimientos.map(m => [m.a, m.sha])), viejas = new Set(r.movimientos.map(m => m.de));
      for (const [ruta, sha] of nuevas) if (mapa.get(ruta) !== sha) return false;          // el archivo nuevo existe y es el mismo contenido
      for (const ruta of viejas) if (mapa.has(ruta)) return false;                        // el archivo antiguo ha desaparecido
      for (const [ruta, sha] of r.entradasBase) {                                         // nada más ha cambiado ni se ha perdido
        if (ruta === archivoCatalogo || viejas.has(ruta)) continue;
        if (mapa.get(ruta) !== sha) return false;
      }
      for (const ruta of mapa.keys()) if (!r.entradasBase.has(ruta) && !nuevas.has(ruta)) return false;
      // El catálogo tal como quedó en GitHub.
      const lista = JSON.parse(await leerBlobTexto(r.blob));
      const quedada = lista.find(x => x && String(x.id) === String(r.id));
      if (!quedada || canonico(quedada) !== canonico(r.receta)) return false;
      if (String(r.id) !== String(r.idAnterior)) {
        if (lista.some(x => x && String(x.id) === String(r.idAnterior))) return false;
        for (const x of lista) for (const i of (Array.isArray(x && x.ingredientes) ? x.ingredientes : [])) if (i && typeof i === 'object' && i.enlace === String(r.idAnterior)) return false;
      }
      return true;
    }

    // Verifica con reintentos. Devuelve true/false, o null si no se pudo consultar GitHub (resultado desconocido).
    async function verificarConReintentos(fn, r) {
      for (let n = 1; n <= 3; n++) {
        try { return await fn(r); }
        catch (e) { if (!transitorio(e) || n === 3) return null; await dormir(1000 * n); }
      }
      return null;
    }
    const mensajeIncierto = 'El cambio se envió a GitHub pero no se ha podido comprobar que se aplicara (se perdió la conexión). No se da por guardado: no repitas la operación todavía, recarga la aplicación cuando haya conexión y revisa el repositorio.';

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
          const verificado = await verificarConReintentos(verificarGuardado, r);
          if (verificado === null) throw new ErrorGitHub(mensajeIncierto, 'incierto');
          if (verificado === false) throw new ErrorGitHub('GitHub no confirma que el cambio esté en la rama. No se ha modificado nada en este dispositivo; vuelve a intentarlo.', 'sin-confirmar');
          return { guardada: true, sinCambios: false, id: r.id, idAnterior: r.idAnterior, de: r.de, a: r.a, rutas: r.rutas, fotoMovida: r.fotoMovida, motivoFoto: r.motivoFoto,
            trasladados: r.trasladados, pendientesSubir: r.pendientesSubir, receta: r.receta, commit: r.commit, verificado: true, advertencias: r.advertencias.slice() };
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

  const api = { crearCliente, ErrorGitHub, quitarRecetaDelTexto, reemplazarRecetaEnTexto, actualizarEnlacesReceta, canonico, nuevoIdDesdeTitulo, rutaFotoParaId, slugTitulo, rutaImagenRepositorio, imagenesDeReceta, aBase64, deBase64,
    miembrosDeFoto, planificarFotos, comprobarCatalogoResultante, raizImagen, raicesOcupadas };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.RecueilGitHub = Object.freeze(api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
