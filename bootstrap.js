// Preferencia de tema y pantalla de entrada breve en cada apertura.
try {
  const raiz = document.documentElement;
  const tema = localStorage.getItem('tema') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro');
  raiz.dataset.tema = tema;
  const reduccion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduccion) {
    raiz.classList.add('intro-anim');
    // La pantalla de entrada se retira sola al terminar su animación (y, por si acaso, a los 2 s).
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
