// Recueil 2.0 · preferencias de tema, pantalla de entrada y registro PWA.
try {
  const raiz = document.documentElement;
  const tema = localStorage.getItem('tema') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro');
  raiz.dataset.tema = tema;
  const reduccion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduccion) {
    raiz.classList.add('intro-anim');
    addEventListener('DOMContentLoaded', () => {
      const splash = document.getElementById('splash');
      if (!splash) return;
      const quitar = () => splash.remove();
      splash.addEventListener('animationend', e => { if (e.target === splash) quitar(); });
      setTimeout(quitar, 2000);
    });
  }
} catch (e) {}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
import './js/core/app-core.js';
