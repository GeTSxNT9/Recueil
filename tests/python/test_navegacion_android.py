"""Botón Atrás de Android en un Chromium real (Playwright). Se omite si Playwright o Chromium no están instalados.

Para ejecutarlo en tu ordenador:  pip install playwright && playwright install chromium
"""
import http.server, socketserver, threading, unittest, functools
from util import ROOT

try:
    from playwright.sync_api import sync_playwright
    _pw = sync_playwright().start(); _pw.stop()
    HAY_PLAYWRIGHT = True
except Exception:  # noqa: BLE001
    HAY_PLAYWRIGHT = False

ESTADO = """() => ({ hash: location.hash, t: history.state && history.state.t, n: history.state && history.state.n,
  nav: (document.querySelector('#nav h2, #nav .nav-titulo, .cabecera-nivel h2') || {}).innerText || '',
  detalle: !document.querySelector('#detalle').hidden, q: document.querySelector('#buscar').value,
  capas: document.querySelectorAll('.compra-overlay,.ajustes-overlay,.datos-overlay,.editor-overlay,.github-overlay,.cocinar-overlay,#panel:not([hidden]),#menu-receta:not([hidden])').length })"""


@unittest.skipUnless(HAY_PLAYWRIGHT, "Playwright/Chromium no instalado")
class AtrasAndroid(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class Silencioso(http.server.SimpleHTTPRequestHandler):
            def log_message(self, *a, **k): pass
        handler = functools.partial(Silencioso, directory=str(ROOT))
        socketserver.TCPServer.allow_reuse_address = True
        cls.srv = socketserver.TCPServer(("127.0.0.1", 0), handler)
        cls.url = f"http://127.0.0.1:{cls.srv.server_address[1]}/index.html"
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.pw = sync_playwright().start(); cls.br = cls.pw.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        cls.br.close(); cls.pw.stop(); cls.srv.shutdown(); cls.srv.server_close()

    def pagina(self, hash_=""):
        ctx = self.br.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True,
                                  user_agent="Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36")
        self.addCleanup(ctx.close)
        pg = ctx.new_page(); self.errores = []; pg.on("pageerror", lambda e: self.errores.append(str(e)))
        pg.goto(self.url + hash_); pg.wait_for_timeout(2500); return pg

    def atras(self, pg): pg.go_back(); pg.wait_for_timeout(450); return pg.evaluate(ESTADO)

    def test_portada_volumen_categoria_receta_y_vuelta_paso_a_paso(self):
        pg = self.pagina()
        pg.get_by_text("Legumbres").first.click(); pg.wait_for_timeout(400)
        pg.get_by_text("Lentejas").first.click(); pg.wait_for_timeout(400)
        pg.get_by_text("Dhal").first.click(); pg.wait_for_timeout(700)
        e = pg.evaluate(ESTADO); self.assertTrue(e["detalle"]); self.assertEqual((e["t"], e["n"]), ("receta", 3))
        e = self.atras(pg); self.assertFalse(e["detalle"]); self.assertEqual(e["nav"], "Lentejas")      # cierra la ficha, la lista sigue
        e = self.atras(pg); self.assertEqual(e["nav"], "Legumbres")
        e = self.atras(pg); self.assertEqual((e["t"], e["n"], e["nav"]), ("inicio", 0, ""))
        pg.go_forward(); pg.wait_for_timeout(450); self.assertEqual(pg.evaluate(ESTADO)["nav"], "Legumbres")
        self.assertEqual(self.errores, [])

    def test_capas_se_cierran_con_atras_y_sin_dejar_entradas(self):
        pg = self.pagina()
        pg.get_by_text("Compra").first.click(); pg.wait_for_timeout(600)
        self.assertEqual(pg.evaluate(ESTADO)["capas"], 1)
        e = self.atras(pg); self.assertEqual((e["capas"], e["t"], e["n"]), (0, "inicio", 0))
        pg.get_by_text("Legumbres").first.click(); pg.wait_for_timeout(400)
        pg.get_by_text("Compra").first.click(); pg.wait_for_timeout(500)
        pg.get_by_role("button", name="Cerrar").first.click(); pg.wait_for_timeout(700)
        e = pg.evaluate(ESTADO); self.assertEqual((e["capas"], e["t"], e["n"]), (0, "nivel", 1))   # sin entrada sobrante
        e = self.atras(pg); self.assertEqual((e["t"], e["n"]), ("inicio", 0))
        self.assertEqual(self.errores, [])

    def test_busqueda_se_borra_con_atras_y_se_conserva_al_volver_de_una_receta(self):
        pg = self.pagina()
        pg.fill("#buscar", "lenteja"); pg.wait_for_timeout(500); pg.fill("#buscar", "lentejas c"); pg.wait_for_timeout(300)
        self.assertEqual(pg.evaluate(ESTADO)["n"], 1)                                                  # una sola entrada
        pg.locator("#rejilla .tarjeta").first.click(); pg.wait_for_timeout(700)
        e = self.atras(pg); self.assertEqual(e["q"], "lentejas c"); self.assertFalse(e["detalle"])
        e = self.atras(pg); self.assertEqual((e["q"], e["n"]), ("", 0))

    def test_enlace_directo_a_una_receta_no_saca_de_la_app(self):
        pg = self.pagina("#dhal-curri-de-lentejas-y-coco")
        pg.mouse.click(200, 400); pg.wait_for_timeout(500)
        e = self.atras(pg); self.assertEqual((e["hash"], e["t"], e["n"], e["detalle"]), ("", "inicio", 0, False))

    def test_logo_vuelve_a_la_portada_de_golpe(self):
        pg = self.pagina()
        pg.get_by_text("Legumbres").first.click(); pg.wait_for_timeout(400)
        pg.get_by_text("Lentejas").first.click(); pg.wait_for_timeout(500)
        pg.click("#marca"); pg.wait_for_timeout(900)
        e = pg.evaluate(ESTADO); self.assertEqual((e["t"], e["n"], e["nav"]), ("inicio", 0, ""))

    def test_recargar_conserva_la_posicion_y_atras_sigue_funcionando(self):
        pg = self.pagina()
        pg.get_by_text("Legumbres").first.click(); pg.wait_for_timeout(400)
        pg.get_by_text("Lentejas").first.click(); pg.wait_for_timeout(400)
        pg.reload(); pg.wait_for_timeout(2500)
        self.assertEqual(pg.evaluate(ESTADO)["nav"], "Lentejas")
        self.assertEqual(self.atras(pg)["nav"], "Legumbres")


if __name__ == "__main__":
    unittest.main()
