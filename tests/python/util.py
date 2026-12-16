import json, shutil, subprocess, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "scripts"


def run(cmd, cwd, env=None, check=False):
    import os
    e = dict(os.environ); e.update(env or {})
    r = subprocess.run(cmd, cwd=cwd, env=e, text=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if check and r.returncode:
        raise AssertionError(f"{cmd} falló ({r.returncode}):\n{r.stdout}\n{r.stderr}")
    return r


def make_image(path: Path, color=(200, 80, 40), size=(900, 600), fmt=None):
    from PIL import Image
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", size, color).save(path, format=fmt)


def mini_repo(tmp: Path, recipes, volumes=None):
    """Repositorio mínimo con scripts reales y un catálogo válido."""
    (tmp / "scripts").mkdir(parents=True)
    for f in ("image_optimizer.py", "validate_catalog.py", "archive_unreferenced_images.py"):
        shutil.copy(SCRIPTS / f, tmp / "scripts" / f)
    (tmp / "volumes.json").write_text(json.dumps(volumes or [{"n": 1, "nombre": "Uno"}]), encoding="utf-8")
    (tmp / "recipes.json").write_text(json.dumps(recipes, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (tmp / "img").mkdir()
    return tmp


def recipe(id, imagen=None, **extra):
    r = {"id": id, "titulo": id, "categoria": "X", "volumen": 1, "descripcion": "d" * 95 + ".",
         "ingredientes": [{"nombre": "Sal"}], "pasos": ["Paso."], "raciones": 2}
    if imagen:
        r["imagen"] = imagen
    r.update(extra)
    return r
