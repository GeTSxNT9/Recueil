export const $ = s => document.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const rutaWebP = ruta => typeof ruta === 'string' && /^(?:\.\/)?img\/.*\.(?:jpe?g|png)(?:[?#].*)?$/i.test(ruta) ? ruta.replace(/\.(?:jpe?g|png)(?=([?#]|$))/i, '.webp') : '';
export const norm = s => String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export const cap = s => { s = String(s ?? ''); return s.charAt(0).toUpperCase() + s.slice(1); };
export const es = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'es', { numeric: true });
export const leer = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
export const guardar = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
