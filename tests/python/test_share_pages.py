"""Páginas para compartir con vista previa (share/): contenido, imágenes, idempotencia y limpieza."""
import json, os, re, tempfile, unittest
from pathlib import Path
from util import mini_repo, make_image, recipe, run

BASE = "https://usuario.github.io/Recueil/"


class PaginasParaCompartir(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory(); self.t = Path(self.d.name)
        recetas = [recipe("a", "img/v/a.jpg", titulo='Tarta "de" queso & nata <3', descripcion="Descripción de prueba con acentos y comillas \"dobles\"."),
                   recipe("b", "img/v/b.jpg", titulo="Vertical"), recipe("c", "img/v/no-existe.jpg", titulo="Sin foto"),
                   recipe("d", titulo="Sin campo imagen")]
        mini_repo(self.t, recetas)
        shutil_icons = self.t / "icons"; shutil_icons.mkdir(); (shutil_icons / "icon-512.png").write_bytes(b"x")
        make_image(self.t / "img/v/a.jpg", size=(1800, 1200)); make_image(self.t / "img/v/b.jpg", color=(20, 90, 160), size=(600, 1000))
        shutil_script = Path(__file__).resolve().parents[2] / "scripts" / "build_share_pages.py"
        (self.t / "scripts" / "build_share_pages.py").write_text(shutil_script.read_text(encoding="utf-8"), encoding="utf-8")

    def tearDown(self): self.d.cleanup()

    def go(self, *args, env=None): return run(["python3", "scripts/build_share_pages.py", *args], self.t, env=env)

    def test_genera_pagina_e_imagen_por_receta(self):
        r = self.go("--base-url", BASE); self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        for rid in "abcd": self.assertTrue((self.t / f"share/{rid}.html").is_file(), rid)
        from PIL import Image
        for rid in "ab":
            p = self.t / f"share/img/{rid}.jpg"; self.assertTrue(p.is_file())
            with Image.open(p) as im: self.assertEqual(im.size, (900, 472)); self.assertEqual(im.format, "JPEG")
            self.assertLess(p.stat().st_size, 300 * 1024, "WhatsApp ignora imágenes de más de ~300 KB")
        self.assertFalse((self.t / "share/img/c.jpg").exists()); self.assertFalse((self.t / "share/img/d.jpg").exists())

    def test_etiquetas_open_graph_con_urls_absolutas(self):
        self.go("--base-url", BASE)
        h = (self.t / "share/a.html").read_text(encoding="utf-8")
        self.assertIn(f'<meta property="og:image" content="{BASE}share/img/a.jpg">', h)
        self.assertIn(f'<meta property="og:url" content="{BASE}share/a.html">', h)
        self.assertIn('content="0;url=../#a"', h)                      # redirige a la receta
        self.assertIn('<meta property="og:image:width" content="900">', h)
        self.assertIn("Descripción de prueba", h)
        # los caracteres especiales del título no rompen el HTML
        self.assertIn("Tarta &quot;de&quot; queso &amp; nata &lt;3", h); self.assertNotIn('"de"', h.split("<body>")[0].replace("&quot;", ""))

    def test_sin_foto_usa_el_logo(self):
        self.go("--base-url", BASE)
        for rid in "cd":
            h = (self.t / f"share/{rid}.html").read_text(encoding="utf-8")
            self.assertIn(f'content="{BASE}icons/icon-512.png"', h); self.assertIn('og:image:width" content="512"', h)

    def test_segunda_ejecucion_no_cambia_nada_y_check_pasa(self):
        self.go("--base-url", BASE)
        antes = {p.relative_to(self.t).as_posix(): (p.stat().st_mtime_ns, p.read_bytes()) for p in (self.t / "share").rglob("*") if p.is_file()}
        r = self.go("--base-url", BASE); self.assertEqual(r.returncode, 0)
        despues = {p.relative_to(self.t).as_posix(): (p.stat().st_mtime_ns, p.read_bytes()) for p in (self.t / "share").rglob("*") if p.is_file()}
        self.assertEqual(antes, despues, "se reescribió algo que no había cambiado")
        self.assertEqual(self.go("--base-url", BASE, "--check").returncode, 0)

    def test_check_detecta_que_falta_algo_y_no_escribe(self):
        r = self.go("--base-url", BASE, "--check"); self.assertEqual(r.returncode, 1)
        self.assertFalse((self.t / "share").exists())

    def test_regenera_si_cambia_la_foto_o_el_titulo(self):
        self.go("--base-url", BASE); viejo = (self.t / "share/img/a.jpg").read_bytes()
        make_image(self.t / "img/v/a.jpg", color=(5, 200, 5), size=(1800, 1200))
        rec = json.loads((self.t / "recipes.json").read_text(encoding="utf-8")); rec[0]["titulo"] = "Título nuevo"
        (self.t / "recipes.json").write_text(json.dumps(rec, ensure_ascii=False), encoding="utf-8")
        self.go("--base-url", BASE)
        self.assertNotEqual((self.t / "share/img/a.jpg").read_bytes(), viejo); self.assertIn("Título nuevo", (self.t / "share/a.html").read_text(encoding="utf-8"))

    def test_retira_paginas_de_recetas_que_ya_no_existen_o_renombradas(self):
        self.go("--base-url", BASE)
        rec = json.loads((self.t / "recipes.json").read_text(encoding="utf-8")); rec[1]["id"] = "b-renombrada"; rec[1]["imagen"] = "img/v/b.jpg"
        (self.t / "recipes.json").write_text(json.dumps(rec), encoding="utf-8")
        self.go("--base-url", BASE)
        self.assertFalse((self.t / "share/b.html").exists() or (self.t / "share/img/b.jpg").exists())
        self.assertTrue((self.t / "share/b-renombrada.html").exists() and (self.t / "share/img/b-renombrada.jpg").exists())

    def test_no_toca_nada_fuera_de_share(self):
        antes = {p.relative_to(self.t).as_posix(): p.read_bytes() for p in self.t.rglob("*") if p.is_file() and not p.relative_to(self.t).as_posix().startswith("share/")}
        self.go("--base-url", BASE)
        despues = {p.relative_to(self.t).as_posix(): p.read_bytes() for p in self.t.rglob("*") if p.is_file() and not p.relative_to(self.t).as_posix().startswith("share/")}
        self.assertEqual(antes, despues)

    def test_direccion_base_desde_github_repository_y_cname(self):
        r = self.go(env={"GITHUB_REPOSITORY": "MiUsuario/Recueil"}); self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("https://miusuario.github.io/Recueil/share/a.html", (self.t / "share/a.html").read_text(encoding="utf-8"))
        (self.t / "CNAME").write_text("recetas.ejemplo.org\n", encoding="utf-8"); self.go()
        self.assertIn("https://recetas.ejemplo.org/share/a.html", (self.t / "share/a.html").read_text(encoding="utf-8"))

    def test_sin_direccion_base_da_error_claro(self):
        env = {k: "" for k in ("GITHUB_REPOSITORY",)}
        r = self.go(env=env); self.assertEqual(r.returncode, 1); self.assertIn("--base-url", r.stderr)


if __name__ == "__main__":
    unittest.main()


class FlujoConGit(unittest.TestCase):
    """Simula el paso del flujo: generar páginas, añadir img y share al commit, y limpiar tras un renombrado."""
    def git(self, *a, cwd=None): return run(["git", *a], cwd or self.w, check=True).stdout

    def test_commit_de_share_y_limpieza_tras_renombrar(self):
        with tempfile.TemporaryDirectory() as b:
            self.w = Path(b) / "w"; self.w.mkdir()
            mini_repo(self.w, [recipe("viejo", "img/v/viejo.jpg", titulo="Viejo"), recipe("otra", "img/v/otra.jpg")])
            make_image(self.w / "img/v/viejo.jpg", size=(1200, 800)); make_image(self.w / "img/v/otra.jpg", size=(800, 1200))
            shutil_script = Path(__file__).resolve().parents[2] / "scripts" / "build_share_pages.py"
            (self.w / "scripts" / "build_share_pages.py").write_text(shutil_script.read_text(encoding="utf-8"), encoding="utf-8")
            self.git("init", "-q", "-b", "main"); self.git("config", "user.email", "a@a"); self.git("config", "user.name", "u")
            self.git("add", "-A"); self.git("commit", "-qm", "inicio")
            self.assertEqual(run(["python3", "scripts/build_share_pages.py", "--base-url", BASE], self.w).returncode, 0)
            self.git("add", "-A", "--", "img"); self.git("add", "-A", "--", "share"); self.git("commit", "-qm", "Optimizar fotografias nuevas")
            tracked = set(self.git("ls-files", "share").split())
            self.assertEqual(tracked, {"share/viejo.html", "share/otra.html", "share/img/viejo.jpg", "share/img/otra.jpg", "share/manifest.json"})
            # la app renombra la receta (mueve la foto y cambia el id) y vuelve a correr el flujo
            self.git("mv", "img/v/viejo.jpg", "img/v/nuevo.jpg")
            rec = json.loads((self.w / "recipes.json").read_text(encoding="utf-8")); rec[0].update(id="nuevo", imagen="img/v/nuevo.jpg")
            (self.w / "recipes.json").write_text(json.dumps(rec), encoding="utf-8"); self.git("add", "-A"); self.git("commit", "-qm", "Editar receta")
            self.assertEqual(run(["python3", "scripts/build_share_pages.py", "--base-url", BASE], self.w).returncode, 0)
            self.git("add", "-A", "--", "img"); self.git("add", "-A", "--", "share"); self.git("commit", "-qm", "Optimizar fotografias nuevas")
            tracked = set(self.git("ls-files", "share").split())
            self.assertEqual(tracked, {"share/nuevo.html", "share/otra.html", "share/img/nuevo.jpg", "share/img/otra.jpg", "share/manifest.json"})
