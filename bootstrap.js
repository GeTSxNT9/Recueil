// Recueil 2.0 · pantalla de entrada y registro PWA (el tema se fija antes en js/core/early-boot.js).
// La pantalla de entrada ya se ve desde el primer pintado (CSS); aquí solo se retira cuando acaba su animación.
try {
  addEventListener('DOMContentLoaded', () => {
    const splash = document.getElementById('splash');
    if (!splash) return;
    const quitar = () => splash.remove();
    splash.addEventListener('animationend', e => { if (e.target === splash) quitar(); });
    setTimeout(quitar, 2000);
  });
} catch (e) {}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
import './js/core/app-core.js';
