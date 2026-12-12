// Se ejecuta de forma síncrona en <head>, antes del primer pintado: fija el tema para que ni el fondo ni la pantalla de entrada
// aparezcan un instante con los colores del otro tema. La pantalla de entrada ya viene visible por CSS (ver css/05-responsive.css).
try {
  const saved = localStorage.getItem('tema');
  document.documentElement.dataset.tema = saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'oscuro' : 'claro');
} catch (_) {}
