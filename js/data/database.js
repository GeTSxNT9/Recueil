// Persistencia IndexedDB de Recueil. Las migraciones son exclusivamente aditivas.
const DB_NAME = 'recueil-local', DB_VERSION = 3;
let alCambiarCompra = () => {};
export const configurarAlCambiarCompra = callback => { alCambiarCompra = typeof callback === 'function' ? callback : () => {}; };
export function abrirDB() {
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
      // Migraciones aditivas: nunca se eliminan datos locales.
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('respaldos')) db.createObjectStore('respaldos', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('notasPersonales')) db.createObjectStore('notasPersonales', { keyPath: 'id' });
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
export function ejecutarTransaccion(storeNames, mode, configurar) {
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
      if (mode === 'readwrite' && [].concat(storeNames).includes('compra')) alCambiarCompra();
      resolve(resultado);
    };
    tx.onerror = () => fallar(tx.error);
    tx.onabort = () => fallar(tx.error || new Error('La operación local se ha cancelado.'));
  }));
}
export async function dbAll(store) {
  return ejecutarTransaccion(store, 'readonly', (tx, setResult) => {
    const req = tx.objectStore(store).getAll();
    req.onsuccess = () => setResult(req.result || []);
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
  });
}
export async function dbPut(store, value) {
  return ejecutarTransaccion(store, 'readwrite', tx => {
    const req = tx.objectStore(store).put(value);
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
  });
}
export async function dbDelete(store, key) {
  return ejecutarTransaccion(store, 'readwrite', tx => {
    const req = tx.objectStore(store).delete(key);
    req.onerror = () => { try { tx.abort(); } catch (_) {} };
  });
}
