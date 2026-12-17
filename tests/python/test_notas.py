"""Reglas editoriales del catálogo: pies de foto de 90-105 caracteres y consejos con un tono uniforme."""
import json, re, unittest
from util import ROOT


class NotasYPies(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recetas = json.loads((ROOT / "recipes.json").read_text(encoding="utf-8"))

    def test_pie_de_foto_entre_90_y_105_caracteres(self):
        fuera = [(r["id"], len(r["descripcion"])) for r in self.recetas if not 90 <= len(r["descripcion"]) <= 105]
        self.assertEqual(fuera, [])

    def test_pie_de_foto_termina_en_punto(self):
        self.assertEqual([r["id"] for r in self.recetas if not r["descripcion"].rstrip().endswith(".")], [])

    def test_todas_las_recetas_tienen_consejo(self):
        self.assertEqual([r["id"] for r in self.recetas if not isinstance(r.get("notas"), str) or not r["notas"].strip()], [])

    def test_consejos_con_tono_uniforme(self):
        for r in self.recetas:
            n = r["notas"]
            self.assertTrue(n.endswith("."), f"{r['id']}: no termina en punto")
            self.assertLessEqual(len(n), 300, f"{r['id']}: demasiado largo")
            self.assertNotIn("  ", n, r["id"])
            self.assertNotRegex(n, r"\b(pase|comensales?|clientes?)\b", r["id"] + ": jerga de sala")
            self.assertFalse(re.match(r"^[A-ZÁÉÍÓÚ][a-záéíóúñ]+(ar|er|ir)\b", n), f"{r['id']}: empieza en infinitivo, usa el imperativo (tú)")

    def test_ningun_consejo_repetido(self):
        textos = [r["notas"] for r in self.recetas]
        self.assertEqual(len(set(textos)), len(textos))

    def test_risotto_menciona_el_queso(self):
        r = next(x for x in self.recetas if x["id"] == "risotto")
        self.assertIn("parmesano", r["descripcion"])


if __name__ == "__main__":
    unittest.main()
