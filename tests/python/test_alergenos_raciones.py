"""Reglas del catálogo: alérgenos en todas las recetas con vocabulario cerrado y raciones manejables."""
import json, unittest
from util import ROOT

ALERGENOS = {"Gluten", "Crustáceos", "Huevos", "Pescado", "Cacahuetes", "Soja", "Lácteos", "Frutos de cáscara",
             "Apio", "Mostaza", "Sésamo", "Sulfitos", "Altramuces", "Moluscos"}


class AlergenosYRaciones(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.recetas = json.loads((ROOT / "recipes.json").read_text(encoding="utf-8"))

    def test_todas_las_recetas_declaran_alergenos(self):
        self.assertEqual([r["id"] for r in self.recetas if not isinstance(r.get("alergenos"), list) or not r["alergenos"]], [])

    def test_vocabulario_cerrado_y_sin_avisos_de_verificacion(self):
        for r in self.recetas:
            al = r["alergenos"]
            if al == ["Ninguno"]:
                continue
            self.assertTrue(set(al) <= ALERGENOS, f"{r['id']}: {set(al) - ALERGENOS}")
            self.assertEqual(len(al), len(set(al)), r["id"])

    def test_ninguno_no_se_mezcla_con_alergenos(self):
        self.assertEqual([r["id"] for r in self.recetas if "Ninguno" in r["alergenos"] and len(r["alergenos"]) > 1], [])

    def test_alergenos_evidentes_por_ingredientes(self):
        comprobar = {"risotto": "Lácteos", "tortilla-espanola": "Huevos", "pasta-casera": "Gluten", "hummus": "Sésamo",
                     "bacalao-al-pil-pil": "Pescado", "gazpacho": "Sulfitos", "tres-delicias": "Crustáceos"}
        por_id = {r["id"]: r for r in self.recetas}
        for rid, al in comprobar.items():
            self.assertIn(al, por_id[rid]["alergenos"], rid)

    def test_raciones_manejables(self):
        self.assertEqual([(r["id"], r["raciones"]) for r in self.recetas if r["raciones"] > 24], [])
        self.assertEqual([r["id"] for r in self.recetas if not isinstance(r["raciones"], int) or r["raciones"] < 1], [])

    def test_bizcocho_del_monasterio_es_una_receta_domestica(self):
        r = next(x for x in self.recetas if x["id"] == "bizcocho")
        self.assertEqual(r["raciones"], 8)
        huevos = next(i for i in r["ingredientes"] if i["nombre"] == "Huevo")
        self.assertEqual(huevos["cantidad"], 4)


if __name__ == "__main__":
    unittest.main()


class RacionesCoherentes(unittest.TestCase):
    """Las raciones deben corresponder a lo que alcanzan las cantidades (no inflarse)."""
    @classmethod
    def setUpClass(cls):
        cls.por_id = {r["id"]: r for r in json.loads((ROOT / "recipes.json").read_text(encoding="utf-8"))}

    def test_guacamole_de_1_aguacate_es_para_2(self):
        r = self.por_id["guacamole"]
        aguacate = next(i for i in r["ingredientes"] if i["nombre"].lower().startswith("aguacate"))
        self.assertEqual(aguacate["cantidad"], 1)
        self.assertEqual(r["raciones"], 2)

    def test_casos_revisados(self):
        esperadas = {"pain-perdu": 4, "ensalada-nicoise": 4, "pigs-in-a-blanket": 5, "bandeja-paisa": 2, "salsa-arrabbiata": 4,
                     "lentejas-con-chorizo": 6, "brownie": 12, "tarta-san-marcos": 8, "pimientos-rellenos-de-tortilla-de-patata": 5}
        for rid, n in esperadas.items():
            self.assertEqual(self.por_id[rid]["raciones"], n, rid)

    def test_cantidad_de_arroz_por_racion_razonable(self):
        # Platos de arroz: entre 60 y 110 g de arroz crudo por ración.
        for rid, r in self.por_id.items():
            g = sum(i["cantidad"] for i in r["ingredientes"] if isinstance(i, dict) and i.get("unidad") == "g" and i.get("cantidad")
                    and i["nombre"].lower().startswith("arroz") and "leche" not in r["id"])
            if g and r.get("categoria") in ("Arroces melosos", "Paellas", "Risottos"):
                self.assertTrue(55 <= g / r["raciones"] <= 115, f"{rid}: {g / r['raciones']:.0f} g de arroz por ración")
