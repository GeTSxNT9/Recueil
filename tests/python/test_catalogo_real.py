"""Comprobaciones sobre el repositorio real: catálogo, fotografías pendientes y archivo sin referencia."""
import hashlib, json, sys, unittest
from pathlib import Path
from util import ROOT

sys.path.insert(0, str(ROOT / "scripts"))
import validate_catalog as vc  # noqa: E402

PENDIENTES = {"img/camposanto/cazuela-de-arroz-meloso-de-pato.jpg",
              "img/camposanto/guacamole-el-aguacate-la-piparra-y-el-mejillon-escabechado.jpg"}


class CatalogoReal(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = vc.audit(ROOT)
        cls.recetas = json.loads((ROOT / "recipes.json").read_text(encoding="utf-8"))

    def test_339_recetas_ids_unicos(self):
        self.assertEqual(len(self.recetas), 339)
        self.assertEqual(len({r["id"] for r in self.recetas}), 339)
        self.assertEqual(self.report["ids_unicos"], 339)

    def test_sin_errores_de_validacion(self):
        self.assertEqual(self.report["errores"], [])

    def test_ningun_enlace_interno_roto(self):
        ids = {r["id"] for r in self.recetas}
        for r in self.recetas:
            for i in r["ingredientes"]:
                if isinstance(i, dict) and isinstance(i.get("enlace"), str):
                    self.assertIn(i["enlace"], ids, f"{r['id']} -> {i['enlace']}")

    def test_dos_fotos_pendientes_siguen_pendientes(self):
        self.assertEqual(set(self.report["pendientes_fotografia"]), PENDIENTES)
        for p in PENDIENTES:
            self.assertFalse((ROOT / p).exists(), "no se debe inventar la foto pendiente")

    def test_todas_las_demas_fotos_existen_con_webp_y_miniatura(self):
        for r in self.recetas:
            for v in [r.get("imagen"), *r.get("imagenes", [])]:
                if v and v not in PENDIENTES:
                    p = ROOT / v
                    self.assertTrue(p.is_file(), v)
                    self.assertTrue(p.with_suffix(".webp").is_file(), "WebP " + v)
                    self.assertTrue((ROOT / "img/thumbs" / Path(v).relative_to("img")).with_suffix(".webp").is_file(), "miniatura " + v)

    def test_sin_fotos_activas_huerfanas_ni_derivados_huerfanos(self):
        for k in ("imagenes_existentes_sin_uso", "webp_sin_original", "miniaturas_sin_original", "originales_sin_webp", "miniaturas_faltantes"):
            self.assertEqual(self.report[k], [], k)
        self.assertEqual(self.report["referencias_compartidas"], {})

    def test_ninguna_receta_apunta_al_archivo(self):
        for r in self.recetas:
            for v in [r.get("imagen"), *r.get("imagenes", [])]:
                self.assertFalse(v and "_archivo_sin_referencia" in v)


@unittest.skipUnless((ROOT / "img/_archivo_sin_referencia/manifest.json").exists(), "el archivo de fotos sin referencia no está en este repositorio (opcional)")
class ArchivoSinReferencia(unittest.TestCase):
    ARCH = ROOT / "img/_archivo_sin_referencia"

    @classmethod
    def setUpClass(cls):
        cls.m = json.loads((cls.ARCH / "manifest.json").read_text(encoding="utf-8"))

    def test_34_fotos_30_camposanto_y_4_de_otros_volumenes(self):
        self.assertEqual(self.m["total_fotos"], 34)
        carpetas = [g["carpeta"] for g in self.m["fotos"]]
        self.assertEqual(carpetas.count("camposanto"), 30)
        self.assertEqual(len(carpetas) - carpetas.count("camposanto"), 4)

    def test_102_archivos_conservados_con_el_mismo_contenido(self):
        n = 0
        for g in self.m["fotos"]:
            tipos = {e["tipo"] for e in g["archivos"]}
            self.assertEqual(tipos, {"original", "webp", "miniatura"}, g["foto"])
            for e in g["archivos"]:
                p = ROOT / e["ruta_archivo"]
                self.assertTrue(p.is_file(), e["ruta_archivo"])
                self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(), e["sha256"])
                self.assertFalse((ROOT / e["ruta_original"]).exists(), "sigue en la ruta antigua: " + e["ruta_original"])
                n += 1
        self.assertEqual(n, 102)

    def test_las_dos_fotos_unicas_estan_conservadas(self):
        unicas = [g["foto"] for g in self.m["fotos"] if not g["copia_identica_de"]]
        self.assertEqual(sorted(unicas), ["img/volumen-12-empanadas-y-elaboraciones-saladas/empanada.jpg", "img/volumen-14-postres-y-reposteria/bizcocho-de-sifon.jpg"])

    def test_informe_existe_y_no_hay_archivos_fuera_del_manifiesto(self):
        self.assertTrue((self.ARCH / "INFORME.md").is_file())
        listados = {e["ruta_archivo"] for g in self.m["fotos"] for e in g["archivos"]}
        reales = {p.relative_to(ROOT).as_posix() for p in self.ARCH.rglob("*") if p.is_file()} - {"img/_archivo_sin_referencia/manifest.json", "img/_archivo_sin_referencia/INFORME.md"}
        self.assertEqual(reales, listados)


if __name__ == "__main__":
    unittest.main()
