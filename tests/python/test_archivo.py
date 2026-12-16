import json, tempfile, unittest
from pathlib import Path
from util import mini_repo, make_image, recipe, run, SCRIPTS


class Archivador(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory(); self.t = Path(self.d.name)
        mini_repo(self.t, [recipe("a", "img/v/a.jpg")])
        for n in ("a", "huerfana", "otra"):
            make_image(self.t / f"img/v/{n}.jpg"); make_image(self.t / f"img/v/{n}.webp"); make_image(self.t / f"img/thumbs/v/{n}.webp")

    def tearDown(self): self.d.cleanup()

    def go(self, *args): return run(["python3", "scripts/archive_unreferenced_images.py", "--fecha", "2026-12-15", *args], self.t)

    def test_analisis_no_mueve_nada(self):
        r = self.go(); self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue((self.t / "img/v/huerfana.jpg").exists()); self.assertFalse((self.t / "img/_archivo_sin_referencia").exists())

    def test_apply_mueve_original_webp_y_miniatura_y_deja_las_activas(self):
        r = self.go("--apply"); self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        A = self.t / "img/_archivo_sin_referencia"
        for n in ("huerfana", "otra"):
            self.assertTrue((A / f"v/{n}.jpg").is_file() and (A / f"v/{n}.webp").is_file() and (A / f"thumbs/v/{n}.webp").is_file())
            self.assertFalse((self.t / f"img/v/{n}.jpg").exists() or (self.t / f"img/thumbs/v/{n}.webp").exists())
        self.assertTrue((self.t / "img/v/a.jpg").exists() and (self.t / "img/thumbs/v/a.webp").exists())
        m = json.loads((A / "manifest.json").read_text()); self.assertEqual((m["total_fotos"], m["total_archivos"]), (2, 6))
        self.assertTrue((A / "INFORME.md").exists())
        self.assertEqual(self.go("--apply").returncode, 0)  # idempotente

    def test_no_sobrescribe_si_el_destino_existe(self):
        make_image(self.t / "img/_archivo_sin_referencia/v/huerfana.jpg", color=(1, 2, 3))
        antes = (self.t / "img/_archivo_sin_referencia/v/huerfana.jpg").read_bytes()
        r = self.go("--apply"); self.assertNotEqual(r.returncode, 0)
        self.assertEqual((self.t / "img/_archivo_sin_referencia/v/huerfana.jpg").read_bytes(), antes)
        self.assertTrue((self.t / "img/v/huerfana.jpg").exists() and (self.t / "img/v/otra.jpg").exists())  # no movió nada

    def test_una_foto_mencionada_en_otro_archivo_bloquea_todo(self):
        (self.t / "index.html").write_text('<img src="img/v/otra.jpg">', encoding="utf-8")
        r = self.go("--apply"); self.assertNotEqual(r.returncode, 0)
        self.assertTrue((self.t / "img/v/huerfana.jpg").exists() and (self.t / "img/v/otra.jpg").exists())

    def test_foto_referenciada_con_otra_extension_no_es_huerfana(self):
        (self.t / "img/v/otra.png").write_bytes(b"x"); 
        rec = json.loads((self.t / "recipes.json").read_text()); rec.append(recipe("b", "img/v/otra.png"))
        (self.t / "recipes.json").write_text(json.dumps(rec)); self.go("--apply")
        self.assertTrue((self.t / "img/v/otra.jpg").exists() and (self.t / "img/v/otra.webp").exists())

    def test_restaurar_devuelve_todo_y_no_pisa(self):
        self.go("--apply")
        r = self.go("--restore", "img/v/huerfana.jpg"); self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue((self.t / "img/v/huerfana.jpg").exists() and (self.t / "img/thumbs/v/huerfana.webp").exists())
        self.assertFalse((self.t / "img/_archivo_sin_referencia/v/huerfana.jpg").exists())
        self.assertTrue((self.t / "img/_archivo_sin_referencia/v/otra.jpg").exists())


if __name__ == "__main__":
    unittest.main()
