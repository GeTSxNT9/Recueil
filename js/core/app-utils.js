export const $ = s => document.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const rutaWebP = ruta => typeof ruta === 'string' && /^(?:\.\/)?img\/.*\.(?:jpe?g|png)(?:[?#].*)?$/i.test(ruta) ? ruta.replace(/\.(?:jpe?g|png)(?=([?#]|$))/i, '.webp') : '';
// Miniatura de tarjetas y listas: img/<ruta>.jpg → img/thumbs/<ruta>.webp (ver scripts/image_optimizer.py). Cadena de respaldo: miniatura → WebP → original.
export const rutaMiniatura = ruta => { const w = rutaWebP(ruta); return w ? w.replace(/^(?:\.\/)?img\//, 'img/thumbs/') : ''; };
/** Atributos src y data-fallback (lista separada por «|») de una foto. `miniatura` usa la versión pequeña para tarjetas y listas. */
export function fuentesFoto(ruta, miniatura = false) {
  const webp = rutaWebP(ruta), mini = miniatura ? rutaMiniatura(ruta) : '';
  const cadena = [mini, webp, ruta].filter((u, i, a) => u && a.indexOf(u) === i);
  return { src: cadena[0] || ruta, fallback: cadena.slice(1).join('|'), cadena };
}
export const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const cap = s => { s = String(s ?? ''); return s.charAt(0).toUpperCase() + s.slice(1); };
export const es = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { numeric: true });
export const leer = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
export const guardar = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
