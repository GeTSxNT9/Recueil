"""El zoom con dos dedos está bloqueado a propósito (decisión del propietario de la app): que nadie lo reactive sin querer."""
import re, unittest
from util import ROOT


class ZoomBloqueado(unittest.TestCase):
    def test_viewport_sin_zoom_y_con_teclado_de_android(self):
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        contenido = re.search(r'<meta name="viewport" content="([^"]+)"', html).group(1)
        for parte in ("width=device-width", "initial-scale=1", "maximum-scale=1", "user-scalable=no", "viewport-fit=cover", "interactive-widget=resizes-content"):
            self.assertIn(parte, contenido)


if __name__ == "__main__":
    unittest.main()
