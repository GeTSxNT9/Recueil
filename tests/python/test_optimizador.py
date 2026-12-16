import os, subprocess, tempfile, time, unittest
from pathlib import Path
from util import mini_repo, make_image, recipe, run


def git(t, *a, check=True): return run(["git", *a], t, check=check)


class Optimizador(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory(); self.t = Path(self.d.name)

    def tearDown(self): self.d.cleanup()

    def opt(self, *args, env=None): return run(["python3", "scripts/image_optimizer.py", *args], self.t, env=env)

    def test_genera_webp_y_miniatura_sin_tocar_el_original(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg")]); make_image(self.t / "img/v/a.jpg", size=(1200, 800))
        antes = (self.t / "img/v/a.jpg").read_bytes()
        r = self.opt(env={"EVENT_NAME": "workflow_dispatch"}); self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertTrue((self.t / "img/v/a.webp").is_file()); th = self.t / "img/thumbs/v/a.webp"; self.assertTrue(th.is_file())
        from PIL import Image
        with Image.open(th) as i1, Image.open(self.t / "img/v/a.webp") as i2: self.assertEqual((i1.width, i2.format), (560, "WEBP"))
        self.assertEqual((self.t / "img/v/a.jpg").read_bytes(), antes)

    def test_no_regenera_lo_ya_optimizado(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg")]); make_image(self.t / "img/v/a.jpg")
        self.opt(env={"EVENT_NAME": "workflow_dispatch"})
        w, th = self.t / "img/v/a.webp", self.t / "img/thumbs/v/a.webp"
        os.utime(w, (1, 1)); os.utime(th, (1, 1))
        r = self.opt(env={"EVENT_NAME": "workflow_dispatch"}); self.assertEqual(r.returncode, 0)
        self.assertEqual((int(w.stat().st_mtime), int(th.stat().st_mtime)), (1, 1)); self.assertNotIn("generado", r.stdout)

    def test_ignora_el_archivo_sin_referencia(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg")]); make_image(self.t / "img/v/a.jpg")
        make_image(self.t / "img/_archivo_sin_referencia/v/x.jpg")
        r = self.opt(env={"EVENT_NAME": "workflow_dispatch"}); self.assertEqual(r.returncode, 0, r.stdout)
        self.assertFalse((self.t / "img/_archivo_sin_referencia/v/x.webp").exists()); self.assertFalse((self.t / "img/thumbs/_archivo_sin_referencia").exists())
        self.assertFalse((self.t / "img/thumbs/v/x.webp").exists())

    def test_check_detecta_faltantes_y_no_modifica(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg"), recipe("b", "img/v/b.jpg")]); make_image(self.t / "img/v/a.jpg")
        r = self.opt("--check"); self.assertEqual(r.returncode, 1); self.assertIn("Falta el WebP", r.stdout); self.assertIn("Falta la miniatura", r.stdout)
        self.assertIn("pendiente", r.stdout); self.assertFalse((self.t / "img/v/a.webp").exists())  # --check no genera
        self.assertIn("img/v/b.jpg", r.stdout)  # foto pendiente avisada, pero sin error por ella

    def test_repara_miniatura_perdida_en_una_ejecucion_normal_de_push(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg")]); make_image(self.t / "img/v/a.jpg")
        self.opt(env={"EVENT_NAME": "workflow_dispatch"}); (self.t / "img/thumbs/v/a.webp").unlink()
        r = self.opt(env={"EVENT_NAME": "push", "BEFORE_SHA": "0" * 40, "AFTER_SHA": "x"})
        self.assertEqual(r.returncode, 0); self.assertTrue((self.t / "img/thumbs/v/a.webp").is_file())

    def test_foto_danada_no_impide_convertir_las_demas_y_se_informa(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg"), recipe("b", "img/v/b.jpg")]); make_image(self.t / "img/v/a.jpg")
        (self.t / "img/v/b.jpg").write_bytes(b"no es una imagen")
        r = self.opt(env={"EVENT_NAME": "workflow_dispatch"}); self.assertEqual(r.returncode, 1)
        self.assertTrue((self.t / "img/v/a.webp").is_file()); self.assertIn("::error file=img/v/b.jpg", r.stdout)
        self.assertTrue((self.t / "img/v/b.jpg").exists()); self.assertEqual(list((self.t / "img").rglob("*.tmp")), [])

    def test_validador_con_archivo_y_estado_correcto(self):
        mini_repo(self.t, [recipe("a", "img/v/a.jpg")]); make_image(self.t / "img/v/a.jpg"); self.opt(env={"EVENT_NAME": "workflow_dispatch"})
        r = run(["python3", "scripts/validate_catalog.py"], self.t); self.assertEqual(r.returncode, 0, r.stdout)


class FlujoConGit(unittest.TestCase):
    """Simula GitHub (repositorio remoto real) para el caso de renombrado de la app mientras corre el flujo."""
    def setUp(self):
        self.d = tempfile.TemporaryDirectory(); b = Path(self.d.name)
        self.remote, self.w, self.bot = b / "remote.git", b / "w", b / "bot"
        git(b, "init", "-q", "--bare", "-b", "main", str(self.remote))
        git(b, "clone", "-q", str(self.remote), str(self.w))
        for c in (self.w,): git(c, "config", "user.email", "a@a"); git(c, "config", "user.name", "u")
        mini_repo(self.w, [recipe("viejo", "img/v/viejo.jpg")]); make_image(self.w / "img/v/viejo.jpg", color=(9, 9, 9))
        git(self.w, "add", "-A"); git(self.w, "commit", "-qm", "inicio"); git(self.w, "push", "-q", "origin", "HEAD:main")
        self.t = self.w

    def tearDown(self): self.d.cleanup()

    def test_foto_trasladada_por_renombrado_no_se_reconvierte(self):
        self.t = self.w
        run(["python3", "scripts/image_optimizer.py"], self.w, env={"EVENT_NAME": "workflow_dispatch"}, check=True)
        git(self.w, "add", "-A"); git(self.w, "commit", "-qm", "webp"); antes = git(self.w, "rev-parse", "HEAD").stdout.strip()
        for ext, d in (("jpg", "img/v"), ("webp", "img/v"), ("webp", "img/thumbs/v")):
            git(self.w, "mv", f"{d}/viejo.{ext}", f"{d}/nuevo.{ext}")
        git(self.w, "commit", "-qam", "renombrado"); despues = git(self.w, "rev-parse", "HEAD").stdout.strip()
        os.utime(self.w / "img/v/nuevo.webp", (1, 1))
        r = run(["python3", "scripts/image_optimizer.py"], self.w, env={"EVENT_NAME": "push", "BEFORE_SHA": antes, "AFTER_SHA": despues}); self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(int((self.w / "img/v/nuevo.webp").stat().st_mtime), 1, "se reconvirtió una foto solo trasladada")

    def test_carrera_el_bot_genera_derivados_y_la_app_renombra_antes_del_push(self):
        # 1) la foto nueva se sube; el flujo (bot) la convierte en su propia copia de trabajo
        git(self.w, "clone", "-q", str(self.remote), str(self.bot)) if False else subprocess.run(["git", "clone", "-q", str(self.remote), str(self.bot)], check=True)
        for c in (self.bot,): git(c, "config", "user.email", "b@b"); git(c, "config", "user.name", "bot")
        mini = self.bot; mini_repo_scripts = ["image_optimizer.py", "validate_catalog.py"]
        run(["python3", "scripts/image_optimizer.py"], self.bot, env={"EVENT_NAME": "workflow_dispatch"}, check=True)
        git(self.bot, "add", "-A", "--", "img"); git(self.bot, "commit", "-qm", "Optimizar fotografias nuevas")
        # 2) mientras tanto la app renombra la receta (movió el original; aún no había WebP)
        git(self.w, "mv", "img/v/viejo.jpg", "img/v/nuevo.jpg")
        rec = (self.w / "recipes.json").read_text().replace("img/v/viejo.jpg", "img/v/nuevo.jpg").replace('"id": "viejo"', '"id": "nuevo"')
        (self.w / "recipes.json").write_text(rec); git(self.w, "commit", "-qam", "Editar receta"); git(self.w, "push", "-q", "origin", "HEAD:main")
        # 3) el push del bot se rechaza → rebase + poda (justo lo que hace el flujo)
        self.assertNotEqual(git(self.bot, "push", "origin", "HEAD:main", check=False).returncode, 0)
        git(self.bot, "fetch", "-q", "origin", "main"); git(self.bot, "rebase", "-q", "origin/main")
        r = run(["python3", "scripts/image_optimizer.py", "--prune-added-orphans", "origin/main"], self.bot); self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("img/v/viejo.webp", r.stdout)
        self.assertFalse((self.bot / "img/v/viejo.webp").exists()); self.assertFalse((self.bot / "img/thumbs/v/viejo.webp").exists())
        self.assertTrue((self.bot / "img/v/nuevo.jpg").exists(), "no debe tocar originales")
        # el commit del bot se quedó vacío: nada que publicar
        self.assertEqual(git(self.bot, "rev-parse", "HEAD").stdout, git(self.bot, "rev-parse", "origin/main").stdout)

    def test_poda_conserva_derivados_cuyo_original_existe(self):
        subprocess.run(["git", "clone", "-q", str(self.remote), str(self.bot)], check=True)
        for k, v in (("user.email", "b@b"), ("user.name", "bot")): git(self.bot, "config", k, v)
        run(["python3", "scripts/image_optimizer.py"], self.bot, env={"EVENT_NAME": "workflow_dispatch"}, check=True)
        git(self.bot, "add", "-A", "--", "img"); git(self.bot, "commit", "-qm", "bot")
        run(["python3", "scripts/image_optimizer.py", "--prune-added-orphans", "origin/main"], self.bot, check=True)
        self.assertTrue((self.bot / "img/v/viejo.webp").exists() and (self.bot / "img/thumbs/v/viejo.webp").exists())


if __name__ == "__main__":
    unittest.main()
