#!/usr/bin/env python3
"""Genera las páginas para compartir cada receta con su foto en la vista previa (WhatsApp, Telegram, iMessage…).

Las aplicaciones de mensajería no ejecutan JavaScript: solo leen las etiquetas Open Graph del HTML que hay en el enlace.
Como Recueil es una sola página (los enlaces antiguos eran «…/#id-de-la-receta» y el «#» no llega al servidor), la vista previa
mostraba siempre el logo. Este script crea, para cada receta:

    share/<id>.html     página con las etiquetas de vista previa (título, descripción y foto) que redirige a la receta
    share/img/<id>.jpg  imagen de vista previa ligera (900×472, unos 50 KB) a partir de la foto original

y guarda share/manifest.json para no regenerar lo que no ha cambiado. El flujo «Optimizar fotografias» lo ejecuta solo; a mano:

    python scripts/build_share_pages.py --base-url https://usuario.github.io/Recueil/
    python scripts/build_share_pages.py --check        # solo comprueba que todo está al día

Nunca toca nada fuera de la carpeta share/. Si una receta no tiene foto, su vista previa usa el logo de la app.
"""
from __future__ import annotations

import argparse
import hashlib
import html
import json
import os
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
SHARE = "share"
OG_W, OG_H = 900, 472          # relación ≈ 1,91:1, la que usan las vistas previas grandes
OG_QUALITY = 80
OG_VERSION = "1"               # súbelo si cambias cómo se genera la imagen: fuerza a regenerarlas todas
LOGO = "icons/icon-512.png"
LOGO_SIZE = 512


class ShareError(RuntimeError):
    pass


def detect_base_url(root: Path, explicit: str | None) -> str:
    """URL pública de la web, acabada en «/»: argumento, dominio propio (CNAME) o github.io del repositorio."""
    if explicit:
        base = explicit
    elif (root / "CNAME").is_file() and (root / "CNAME").read_text(encoding="utf-8").strip():
        base = "https://" + (root / "CNAME").read_text(encoding="utf-8").strip().splitlines()[0].strip() + "/"
    elif os.environ.get("GITHUB_REPOSITORY") and "/" in os.environ["GITHUB_REPOSITORY"]:
        owner, repo = os.environ["GITHUB_REPOSITORY"].split("/", 1)
        base = f"https://{owner.lower()}.github.io/" + ("" if repo.lower() == f"{owner.lower()}.github.io" else repo + "/")
    else:
        raise ShareError("No sé cuál es la dirección pública de la web. Indícala con --base-url https://usuario.github.io/Recueil/")
    if not base.startswith(("http://", "https://")):
        raise ShareError(f"La dirección base debe empezar por https:// (recibido: {base})")
    return base if base.endswith("/") else base + "/"


def normalize_ref(value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    v = value.strip().split("#", 1)[0].split("?", 1)[0].removeprefix("./")
    if v.startswith("/") or "\\" in v or ".." in v.split("/") or not v.startswith("img/"):
        return None
    return v


def local_photo(root: Path, recipe: dict) -> Path | None:
    for value in [recipe.get("imagen"), *(recipe.get("imagenes") or [])]:
        ref = normalize_ref(value)
        if ref and ref.split("/")[1] != "_archivo_sin_referencia" and (root / ref).is_file():
            return root / ref
    return None


def sha1_file(path: Path) -> str:
    h = hashlib.sha1()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def make_og_image(src: Path, dst: Path) -> int:
    """Imagen de vista previa: la foto entera sobre un fondo desenfocado de sí misma (nunca se recorta el plato)."""
    from PIL import Image, ImageFilter, ImageOps

    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        ratio = im.width / im.height
        if abs(ratio / (OG_W / OG_H) - 1) < 0.08:
            canvas = ImageOps.fit(im, (OG_W, OG_H), Image.LANCZOS)
        else:
            small = ImageOps.fit(im, (OG_W // 4, OG_H // 4), Image.LANCZOS)
            back = small.filter(ImageFilter.GaussianBlur(9)).resize((OG_W, OG_H), Image.BILINEAR)
            back = Image.blend(back, Image.new("RGB", (OG_W, OG_H), (0, 0, 0)), 0.28)
            front = ImageOps.contain(im, (OG_W, OG_H), Image.LANCZOS)
            canvas = back
            canvas.paste(front, ((OG_W - front.width) // 2, (OG_H - front.height) // 2))
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_suffix(".tmp")
    canvas.save(tmp, "JPEG", quality=OG_QUALITY, optimize=True, subsampling=2)
    os.replace(tmp, dst)
    return dst.stat().st_size


PAGE = """<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} · Recueil</title>
<meta name="description" content="{desc}">
<meta name="robots" content="noindex">
<link rel="canonical" href="{page_url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="Recueil">
<meta property="og:locale" content="es_ES">
<meta property="og:title" content="{title}">
<meta property="og:description" content="{desc}">
<meta property="og:url" content="{page_url}">
<meta property="og:image" content="{image_url}">
<meta property="og:image:width" content="{iw}">
<meta property="og:image:height" content="{ih}">
<meta property="og:image:alt" content="{title}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{title}">
<meta name="twitter:description" content="{desc}">
<meta name="twitter:image" content="{image_url}">
<meta http-equiv="refresh" content="0;url={target}">
<style>body{{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f5f9;color:#1d1d1f;text-align:center;padding:1.5rem}}a{{color:#0071e3;font-weight:600}}</style>
</head>
<body>
<main>
<h1>{title}</h1>
<p>Abriendo la receta…</p>
<p><a href="{target}">Abrir la receta en Recueil</a></p>
</main>
</body>
</html>
"""


def render_page(base: str, recipe: dict, has_photo: bool) -> str:
    rid = str(recipe["id"])
    title = html.escape(str(recipe.get("titulo") or rid), quote=True)
    desc = html.escape(str(recipe.get("descripcion") or "Receta de Recueil."), quote=True)
    page_url = f"{base}{SHARE}/{quote(rid, safe='')}.html"
    image_url = f"{base}{SHARE}/img/{quote(rid, safe='')}.jpg" if has_photo else f"{base}{LOGO}"
    iw, ih = (OG_W, OG_H) if has_photo else (LOGO_SIZE, LOGO_SIZE)
    return PAGE.format(title=title, desc=desc, page_url=page_url, image_url=image_url, iw=iw, ih=ih,
                       target=f"../#{quote(rid, safe='')}")


def build(root: Path, base: str, check: bool = False) -> dict:
    recipes = json.loads((root / "recipes.json").read_text(encoding="utf-8"))
    if not isinstance(recipes, list):
        raise ShareError("recipes.json no contiene una lista de recetas.")
    share = root / SHARE
    manifest_path = share / "manifest.json"
    old = {}
    if manifest_path.is_file():
        try:
            old = json.loads(manifest_path.read_text(encoding="utf-8"))
        except ValueError:
            old = {}
    old_pages = old.get("paginas", {}) if old.get("version") == 1 and old.get("og") == OG_VERSION else {}
    pages: dict[str, dict] = {}
    todo = {"paginas_nuevas": 0, "paginas_actualizadas": 0, "imagenes_generadas": 0, "retiradas": 0, "sin_foto": 0, "pendientes": []}
    ids = set()
    for recipe in recipes:
        rid = str(recipe.get("id") or "")
        if not rid or rid in ids:
            raise ShareError(f"Identificador vacío o repetido: {rid!r}")
        ids.add(rid)
        photo = local_photo(root, recipe)
        og_path = share / "img" / f"{rid}.jpg"
        entry = {"foto": photo.relative_to(root).as_posix() if photo else None, "sha1": sha1_file(photo) if photo else None}
        pages[rid] = entry
        if photo is None:
            todo["sin_foto"] += 1
        needs_img = photo is not None and (not og_path.is_file() or old_pages.get(rid) != entry)
        if needs_img:
            todo["imagenes_generadas"] += 1
            todo["pendientes"].append(f"img/{rid}.jpg")
            if not check:
                make_og_image(photo, og_path)
        page_path = share / f"{rid}.html"
        content = render_page(base, recipe, photo is not None)
        current = page_path.read_text(encoding="utf-8") if page_path.is_file() else None
        if current != content:
            todo["paginas_nuevas" if current is None else "paginas_actualizadas"] += 1
            todo["pendientes"].append(f"{rid}.html")
            if not check:
                share.mkdir(parents=True, exist_ok=True)
                page_path.write_text(content, encoding="utf-8")
        if photo is None and og_path.is_file():   # ya no tiene foto: la imagen de vista previa sobra
            todo["retiradas"] += 1
            todo["pendientes"].append(f"retirar img/{rid}.jpg")
            if not check:
                og_path.unlink()
    # Páginas e imágenes de recetas que ya no existen (renombradas o eliminadas): se retiran.
    if share.is_dir():
        for f in sorted(share.glob("*.html")):
            if f.stem not in ids:
                todo["retiradas"] += 1; todo["pendientes"].append(f"retirar {f.name}")
                if not check: f.unlink()
        for f in sorted((share / "img").glob("*.jpg")) if (share / "img").is_dir() else []:
            if f.stem not in ids:
                todo["retiradas"] += 1; todo["pendientes"].append(f"retirar img/{f.name}")
                if not check: f.unlink()
    manifest = {"version": 1, "og": OG_VERSION, "base": base, "paginas": pages}
    new_text = json.dumps(manifest, ensure_ascii=False, indent=1, sort_keys=True) + "\n"
    if (manifest_path.read_text(encoding="utf-8") if manifest_path.is_file() else None) != new_text:
        todo["pendientes"].append("manifest.json")
        if not check:
            share.mkdir(parents=True, exist_ok=True)
            manifest_path.write_text(new_text, encoding="utf-8")
    todo["recetas"] = len(recipes)
    return todo


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--base-url", help="dirección pública de la web, p. ej. https://usuario.github.io/Recueil/")
    ap.add_argument("--root", default=str(ROOT), help="raíz del repositorio")
    ap.add_argument("--check", action="store_true", help="no escribe nada: sale con error si algo no está al día")
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    try:
        base = detect_base_url(root, args.base_url)
        res = build(root, base, check=args.check)
    except ShareError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    verbo = "Pendiente" if args.check else "Hecho"
    print(f"{verbo}: {res['recetas']} recetas | páginas nuevas {res['paginas_nuevas']}, actualizadas {res['paginas_actualizadas']} | "
          f"imágenes {res['imagenes_generadas']} | retiradas {res['retiradas']} | sin foto (usan el logo) {res['sin_foto']}")
    if args.check and res["pendientes"]:
        print("Hay que regenerar las páginas para compartir:", ", ".join(res["pendientes"][:5]) + (" …" if len(res["pendientes"]) > 5 else ""))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
