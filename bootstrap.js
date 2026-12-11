// Preferencia de tema y animación de bienvenida ligera en cada apertura.
try {
  const raiz = document.documentElement;
  const tema = localStorage.getItem('tema') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro');
  raiz.dataset.tema = tema;
  const reduccion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  // La animación es breve y discreta; respeta la preferencia de movimiento reducido.
  if (!reduccion) raiz.classList.add('intro-anim');
} catch (e) {}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
