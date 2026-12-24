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


class ConsejosNoRepitenPasos(unittest.TestCase):
    """Un consejo debe aportar algo que no esté ya dicho en los pasos de la receta."""
    STOP = set("de la el los las un una unos unas y o u en con sin por para que se su sus al del lo le les es son ser esta este esto como mas menos muy ya no si a e".split())

    @staticmethod
    def _n(s):
        import unicodedata
        return "".join(c for c in unicodedata.normalize("NFD", str(s).lower()) if unicodedata.category(c) != "Mn")

    def _stems(self, t):
        return {w[:5] for w in re.findall(r"[a-z0-9]+", self._n(t)) if w not in self.STOP and len(w) > 2}

    def test_ninguna_frase_del_consejo_copia_un_paso(self):
        recetas = json.loads((ROOT / "recipes.json").read_text(encoding="utf-8"))
        copias = []
        for r in recetas:
            pasos = [p if isinstance(p, str) else " ".join(str(v) for v in p.values()) for p in r["pasos"]]
            pst = [self._stems(p) for p in pasos]
            for frase in re.split(r"(?<=[.;:])\s+(?=[A-ZÁÉÍÓÚ¿¡«])", r["notas"]):
                s = self._stems(frase)
                if len(s) >= 4 and max((len(s & p) / len(s) for p in pst), default=0) > 0.8:
                    copias.append((r["id"], frase[:80]))
        self.assertEqual(copias, [])
