import re, unittest
from util import ROOT

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None


@unittest.skipIf(yaml is None, "PyYAML no instalado")
class Workflows(unittest.TestCase):
    def cargar(self, n): return yaml.safe_load((ROOT / ".github/workflows" / n).read_text(encoding="utf-8"))

    def test_yaml_validos(self):
        for n in ("image-optimization.yml", "tests.yml"):
            d = self.cargar(n); self.assertIn("jobs", d); self.assertTrue(d.get(True) or d.get("on"))  # «on» se lee como True en YAML 1.1

    def test_optimizacion_estructura_segura(self):
        t = (ROOT / ".github/workflows/image-optimization.yml").read_text(encoding="utf-8")
        d = self.cargar("image-optimization.yml"); pasos = d["jobs"]["optimizar"]["steps"]; ids = [p.get("id") for p in pasos]
        for i in ("validar", "convertir", "compartir", "comprobar"): self.assertIn(i, ids)
        self.assertIn("git add -A -- share", t); self.assertIn("build_share_pages.py", t)
        self.assertNotRegex(t, r"push[^\n]*(--force|-f\b)")           # nunca se fuerza el push
        self.assertIn("--prune-added-orphans", t); self.assertIn("git rebase --abort", t); self.assertIn("timeout-minutes", t)
        self.assertEqual(d["concurrency"]["cancel-in-progress"], False)
        self.assertIn("github.actor != 'github-actions[bot]'", d["jobs"]["optimizar"]["if"])

    def test_los_scripts_que_invoca_existen(self):
        for n in ("image-optimization.yml", "tests.yml"):
            for s in re.findall(r"scripts/[\w./-]+\.py", (ROOT / ".github/workflows" / n).read_text(encoding="utf-8")):
                self.assertTrue((ROOT / s).is_file(), s)


if __name__ == "__main__":
    unittest.main()
