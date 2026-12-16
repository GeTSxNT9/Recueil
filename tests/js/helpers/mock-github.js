'use strict';
/* Simulación en memoria de la API Git Database de GitHub (blobs, árboles, commits, ramas, comparación).
 * Sirve para probar js/integrations/github-sync.js sin credenciales reales y para inyectar fallos de red,
 * respuestas perdidas, carreras entre commits y servidores que mienten. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const sha1 = b => crypto.createHash('sha1').update(b).digest('hex');
const sha = (tipo, contenido) => { const b = Buffer.isBuffer(contenido) ? contenido : Buffer.from(String(contenido), 'utf8'); return sha1(Buffer.concat([Buffer.from(tipo + ' ' + b.length + '\0'), b])); };

class MockGitHub {
  constructor({ owner = 'dueno', repo = 'Recueil', rama = 'main', archivos = {} } = {}) {
    this.owner = owner; this.repo = repo; this.rama = rama;
    this.blobs = new Map();      // sha -> Buffer
    this.arboles = new Map();    // sha -> Map(path -> {path, mode, type, sha})
    this.commits = new Map();    // sha -> { sha, tree, parents, message }
    this.refs = new Map();       // rama -> sha
    this.reglas = [];            // inyección de fallos
    this.peticiones = [];        // registro de todo lo que llega
    this.ganchos = [];           // funciones que se ejecutan antes de atender una petición
    this.fetch = this.fetch.bind(this);
    const mapa = new Map();
    for (const [ruta, contenido] of Object.entries(archivos)) {
      const b = Buffer.isBuffer(contenido) ? contenido : Buffer.from(String(contenido), 'utf8');
      const s = sha('blob', b); this.blobs.set(s, b);
      mapa.set(ruta, { path: ruta, mode: '100644', type: 'blob', sha: s });
    }
    const t = this._guardarArbol(mapa);
    const c = this._crearCommit(t, [], 'Estado inicial');
    this.refs.set(rama, c);
    this.inicial = c;
  }

  /* ---------- almacenamiento ---------- */
  _guardarArbol(mapa) {
    const orden = [...mapa.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
    const s = sha1(JSON.stringify(orden.map(e => [e.path, e.mode, e.sha])));
    this.arboles.set(s, new Map(orden.map(e => [e.path, { ...e }])));
    return s;
  }
  _crearCommit(tree, parents, message) {
    const s = sha1(JSON.stringify([tree, parents, message, this.commits.size, Math.random()]));
    this.commits.set(s, { sha: s, tree, parents, message });
    return s;
  }
  _esAntecesor(candidato, desde) {   // ¿es `candidato` igual o antecesor de `desde`?
    const visto = new Set(), pila = [desde];
    while (pila.length) {
      const c = pila.pop();
      if (c === candidato) return true;
      if (visto.has(c)) continue; visto.add(c);
      for (const p of this.commits.get(c).parents) pila.push(p);
    }
    return false;
  }

  /* ---------- consultas para las pruebas ---------- */
  get cabeza() { return this.refs.get(this.rama); }
  arbol(commit = this.cabeza) { return new Map([...this.arboles.get(this.commits.get(commit).tree)].map(([k, v]) => [k, v.sha])); }
  existe(ruta, commit) { return this.arbol(commit).has(ruta); }
  contenido(ruta, commit) { const s = this.arbol(commit).get(ruta); return s ? this.blobs.get(s) : null; }
  texto(ruta, commit) { const b = this.contenido(ruta, commit); return b ? b.toString('utf8') : null; }
  catalogo(commit) { return JSON.parse(this.texto('recipes.json', commit)); }
  rutas(commit) { return [...this.arbol(commit).keys()]; }
  /** Commits creados desde `desde` hasta la cabeza actual (siguiendo el primer padre). */
  commitsDesde(desde) {
    const lista = []; let c = this.cabeza;
    while (c && c !== desde) { lista.push(c); const p = this.commits.get(c).parents; c = p[0]; }
    return lista.reverse();
  }
  /** Otro cliente hace un commit directo en la rama (cambios: {ruta: contenido|null}). */
  commitExterno(cambios, mensaje = 'Cambio externo') {
    const base = new Map(this.arboles.get(this.commits.get(this.cabeza).tree));
    for (const [ruta, contenido] of Object.entries(cambios)) {
      if (contenido === null) { base.delete(ruta); continue; }
      const b = Buffer.isBuffer(contenido) ? contenido : Buffer.from(String(contenido), 'utf8'); const s = sha('blob', b);
      this.blobs.set(s, b); base.set(ruta, { path: ruta, mode: '100644', type: 'blob', sha: s });
    }
    const t = this._guardarArbol(base);
    const c = this._crearCommit(t, [this.cabeza], mensaje);
    this.refs.set(this.rama, c); return c;
  }

  /* ---------- inyección de fallos ---------- */
  /** regla = { cuando: ({metodo, ruta, cuerpo}) => bool, accion, veces }
   *  acciones: 'red' (la petición no llega), 'red-despues' (se APLICA pero la respuesta se pierde), '500' (error del servidor sin aplicar),
   *            '500-despues' (se aplica y devuelve 502), 'mentir' (responde 200 sin aplicar), 'cortar-json' (200 con cuerpo ilegible) */
  fallar(cuando, accion, veces = 1) { const r = { cuando, accion, veces, usos: 0 }; this.reglas.push(r); return r; }
  limpiarFallos() { this.reglas = []; }
  antes(fn) { this.ganchos.push(fn); }

  /* ---------- fetch simulado ---------- */
  async fetch(url, opciones = {}) {
    const u = new URL(url);
    const metodo = (opciones.method || 'GET').toUpperCase();
    const ruta = decodeURIComponent(u.pathname) + u.search;
    const cuerpo = opciones.body ? JSON.parse(opciones.body) : null;
    const req = { metodo, ruta, cuerpo };
    this.peticiones.push(req);
    for (const g of this.ganchos) await g(req, this);
    const regla = this.reglas.find(r => r.usos < r.veces && r.cuando(req));
    if (regla) regla.usos++;
    const accion = regla && regla.accion;
    if (accion === 'red') throw new TypeError('fetch failed');
    if (accion === '500') return this._resp(500, { message: 'Server Error' });
    let resp;
    try { resp = this._atender(metodo, u.pathname, u.search, cuerpo, accion); }
    catch (e) { if (e && e.http) return this._resp(e.http, { message: e.message }); throw e; }
    if (accion === 'red-despues') throw new TypeError('fetch failed');
    if (accion === '500-despues') return this._resp(502, { message: 'Bad Gateway' });
    if (accion === 'cortar-json') return { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError('Unexpected end of JSON'); } };
    return this._resp(resp.status, resp.datos);
  }
  _resp(status, datos) { return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, json: async () => JSON.parse(JSON.stringify(datos)) }; }
  _err(http, message) { const e = new Error(message); e.http = http; return e; }

  _atender(metodo, p, busqueda, cuerpo, accion) {
    const base = `/repos/${this.owner}/${this.repo}`;
    if (!p.startsWith(base)) throw this._err(404, 'Not Found');
    const r = p.slice(base.length);
    let m;
    if (metodo === 'GET' && r === '') return { status: 200, datos: { full_name: this.owner + '/' + this.repo, permissions: { push: true, pull: true } } };
    if (metodo === 'GET' && (m = /^\/git\/ref\/heads\/(.+)$/.exec(r))) {
      const s = this.refs.get(m[1]); if (!s) throw this._err(404, 'Not Found');
      return { status: 200, datos: { ref: 'refs/heads/' + m[1], object: { type: 'commit', sha: s } } };
    }
    if (metodo === 'GET' && (m = /^\/git\/commits\/([0-9a-f]+)$/.exec(r))) {
      const c = this.commits.get(m[1]); if (!c) throw this._err(404, 'Not Found');
      return { status: 200, datos: { sha: c.sha, tree: { sha: c.tree }, parents: c.parents.map(sha => ({ sha })), message: c.message } };
    }
    if (metodo === 'GET' && (m = /^\/git\/trees\/([0-9a-f]+)$/.exec(r))) {
      const t = this.arboles.get(m[1]); if (!t) throw this._err(404, 'Not Found');
      return { status: 200, datos: { sha: m[1], truncated: false, tree: [...t.values()].map(e => ({ ...e, size: (this.blobs.get(e.sha) || Buffer.alloc(0)).length })) } };
    }
    if (metodo === 'GET' && (m = /^\/git\/blobs\/([0-9a-f]+)$/.exec(r))) {
      const b = this.blobs.get(m[1]); if (!b) throw this._err(404, 'Not Found');
      return { status: 200, datos: { sha: m[1], encoding: 'base64', content: b.toString('base64').replace(/(.{60})/g, '$1\n'), size: b.length } };
    }
    if (metodo === 'GET' && (m = /^\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(r))) {
      const [, a, b] = m;
      if (!this.commits.has(a) || !this.commits.has(b)) throw this._err(404, 'Not Found');
      const estado = a === b ? 'identical' : this._esAntecesor(a, b) ? 'ahead' : this._esAntecesor(b, a) ? 'behind' : 'diverged';
      return { status: 200, datos: { status: estado } };
    }
    if (metodo === 'POST' && r === '/git/blobs') {
      const b = Buffer.from(cuerpo.content, cuerpo.encoding === 'base64' ? 'base64' : 'utf8');
      const s = sha('blob', b); this.blobs.set(s, b);
      return { status: 201, datos: { sha: s } };
    }
    if (metodo === 'POST' && r === '/git/trees') {
      const base = cuerpo.base_tree ? new Map(this.arboles.get(cuerpo.base_tree) || (() => { throw this._err(422, 'base_tree inexistente'); })()) : new Map();
      for (const e of cuerpo.tree) {
        if (e.sha === null) { if (!base.has(e.path)) throw this._err(422, 'No se puede borrar una ruta inexistente: ' + e.path); base.delete(e.path); continue; }
        if (!this.blobs.has(e.sha)) throw this._err(422, 'GitRPC::BadObjectState: blob inexistente para ' + e.path);
        base.set(e.path, { path: e.path, mode: e.mode || '100644', type: e.type || 'blob', sha: e.sha });
      }
      if (accion === 'ignorar-borrados') { /* servidor defectuoso: simula que los borrados no se aplican */ }
      return { status: 201, datos: { sha: this._guardarArbol(this._sinBorrados(base, cuerpo, accion)) } };
    }
    if (metodo === 'POST' && r === '/git/commits') {
      if (!this.arboles.has(cuerpo.tree)) throw this._err(422, 'Tree inexistente');
      for (const p2 of cuerpo.parents) if (!this.commits.has(p2)) throw this._err(422, 'Parent inexistente');
      return { status: 201, datos: { sha: this._crearCommit(cuerpo.tree, cuerpo.parents, cuerpo.message) } };
    }
    if (metodo === 'PATCH' && (m = /^\/git\/refs\/heads\/(.+)$/.exec(r))) {
      if (!this.refs.has(m[1])) throw this._err(404, 'Not Found');
      if (!this.commits.has(cuerpo.sha)) throw this._err(422, 'Object does not exist');
      if (!cuerpo.force && !this._esAntecesor(this.refs.get(m[1]), cuerpo.sha)) throw this._err(422, 'Update is not a fast forward');
      if (accion !== 'mentir') this.refs.set(m[1], cuerpo.sha);
      return { status: 200, datos: { ref: 'refs/heads/' + m[1], object: { sha: cuerpo.sha } } };
    }
    throw this._err(404, 'Not Found: ' + metodo + ' ' + r);
  }
  _sinBorrados(mapa, cuerpo, accion) {
    if (accion !== 'ignorar-borrados') return mapa;
    // Un servidor defectuoso que conserva las rutas que se pidió borrar (sha null).
    const copia = new Map(mapa);
    const base = this.arboles.get(cuerpo.base_tree);
    for (const e of cuerpo.tree) if (e.sha === null && base.has(e.path)) copia.set(e.path, base.get(e.path));
    return copia;
  }
}

/** Construye el repositorio simulado a partir de la carpeta real del proyecto (catálogo real y lista real de archivos de img/). */
const cacheReal = new Map();
function repositorioReal(raiz, { conArchivo = true } = {}) {
  const clave = raiz + '|' + conArchivo;
  if (cacheReal.has(clave)) return new MockGitHub({ archivos: cacheReal.get(clave) });
  const archivos = {};
  archivos['recipes.json'] = fs.readFileSync(path.join(raiz, 'recipes.json'));
  archivos['volumes.json'] = fs.readFileSync(path.join(raiz, 'volumes.json'));
  archivos['manifest.webmanifest'] = fs.readFileSync(path.join(raiz, 'manifest.webmanifest'));
  const recorrer = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) recorrer(p);
    else {
      const rel = path.relative(raiz, p).split(path.sep).join('/');
      if (!conArchivo && rel.startsWith('img/_archivo_sin_referencia/')) continue;
      // Contenido pequeño y distinto por archivo (no hace falta el JPEG real para probar rutas y SHA).
      archivos[rel] = Buffer.from('FOTO:' + rel + ':' + fs.statSync(p).size);
    }
  } };
  recorrer(path.join(raiz, 'img'));
  cacheReal.set(clave, archivos);
  return new MockGitHub({ archivos });
}

module.exports = { MockGitHub, repositorioReal, sha };
