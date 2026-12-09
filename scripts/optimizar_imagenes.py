#!/usr/bin/env python3
"""Genera WebP y limpia únicamente fotografías que han dejado de usarse en recetas."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path.cwd()
IMG = ROOT / "img"
CATALOG = ROOT / "recipes.json"
SUPPORTED = {".jpg", ".jpeg", ".png"}
TEXT_EXTENSIONS = {
    ".json", ".js", ".css", ".html", ".htm", ".md", ".yml", ".yaml",
    ".xml", ".txt", ".webmanifest", ".svg", ".py", ".toml", ".ini"
}
QUALITY = 82


def run_git(*args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["git", *args], cwd=ROOT, check=check, text=True,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE
    )
    return result.stdout


def git_changed_paths(before: str, after: str) -> list[str]:
    return [p for p in run_git("diff", "--no-renames", "--name-only", f"{before}..{after}").splitlines() if p]


def safe_img_path(raw: str) -> Path | None:
    path = Path(raw)
    if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != "img":
        return None
    return ROOT / path


def normalize_image_reference(value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    value = value.strip().split("#", 1)[0].split("?", 1)[0].removeprefix("./")
    path = Path(value)
    if path.is_absolute() or ".." in path.parts or "\\" in value:
        return None
    if not value.startswith("img/") or path.suffix.lower() not in SUPPORTED:
        return None
    return path.as_posix()


def catalog_references_from_data(data: object) -> set[str]:
    if not isinstance(data, list):
        raise RuntimeError("recipes.json no contiene una lista; se cancela la limpieza por seguridad.")
    refs: set[str] = set()
    for recipe in data:
        if not isinstance(recipe, dict):
            continue
        values = [recipe.get("imagen")]
        if isinstance(recipe.get("imagenes"), list):
            values.extend(recipe["imagenes"])
        for value in values:
            normalized = normalize_image_reference(value)
            if normalized:
                refs.add(normalized)
    return refs


def read_catalog_at_commit(commit: str) -> set[str]:
    import json
    raw = run_git("show", f"{commit}:recipes.json")
    return catalog_references_from_data(json.loads(raw))


def current_catalog_references() -> set[str]:
    import json
    if not CATALOG.exists():
        raise RuntimeError("No existe recipes.json; se cancela la limpieza por seguridad.")
    return catalog_references_from_data(json.loads(CATALOG.read_text(encoding="utf-8")))


def other_repository_references(paths: set[str]) -> set[str]:
    """Detecta menciones explícitas en otros archivos de texto antes de borrar imágenes."""
    found: set[str] = set()
    if not paths:
        return found
    tracked = run_git("ls-files", "-z").split("\0")
    for name in tracked:
        if not name or name == "recipes.json":
            continue
        file = ROOT / name
        if not file.is_file() or file.suffix.lower() not in TEXT_EXTENSIONS:
            continue
        try:
            if file.stat().st_size > 2 * 1024 * 1024:
                continue
            content = file.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for candidate in paths:
            if candidate in content or ("./" + candidate) in content:
                found.add(candidate)
    return found


def to_webp(source: Path, force: bool = False) -> bool:
    target = source.with_suffix(".webp")
    if not source.is_file():
        return False
    if target.exists() and not force and target.stat().st_mtime >= source.stat().st_mtime:
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as opened:
        image = ImageOps.exif_transpose(opened)
        image = image.convert("RGBA" if ("A" in image.getbands() or image.mode in ("P", "LA")) else "RGB")
        options = {"format": "WEBP", "quality": QUALITY, "method": 6}
        icc = opened.info.get("icc_profile")
        if icc:
            options["icc_profile"] = icc
        image.save(target, **options)
    print(f"WebP generado: {source.relative_to(ROOT)} -> {target.relative_to(ROOT)}")
    return True


def cleanup_removed_recipe_images(previous_refs: set[str], current_refs: set[str]) -> None:
    """Borra originales/WebP solo para rutas que una receta usaba y ya no usa ninguna."""
    removed_refs = previous_refs - current_refs
    if not removed_refs:
        print("No hay fotografías que hayan dejado de estar asociadas a recetas.")
        return

    candidates: set[str] = set()
    for old in removed_refs:
        candidates.add(old)
        candidates.add(Path(old).with_suffix(".webp").as_posix())

    referenced_elsewhere = other_repository_references(candidates)
    for old in sorted(removed_refs):
        old_path = Path(old)
        webp = old_path.with_suffix(".webp").as_posix()
        same_stem_refs = {
            ref for ref in current_refs
            if Path(ref).parent == old_path.parent and Path(ref).stem == old_path.stem
        }

        # Si otro archivo aún cita la ruta original, se conservan ambas variantes:
        # la aplicación podría transformar esa ruta JPG/PNG en su equivalente WebP.
        if old in referenced_elsewhere:
            print(f"Se conserva (referencia en otro archivo): {old} y su posible WebP")
            continue

        source = safe_img_path(old)
        if source and source.is_file():
            source.unlink()
            print(f"Fotografía sin uso eliminada: {old}")

        # No borrar el WebP si otra receta usa otra extensión con el mismo nombre base,
        # ni si algún archivo del repositorio lo referencia explícitamente.
        if same_stem_refs:
            continue
        if webp in referenced_elsewhere:
            print(f"Se conserva (referencia en otro archivo): {webp}")
            continue
        optimized = safe_img_path(webp)
        if optimized and optimized.is_file():
            optimized.unlink()
            print(f"Fotografía optimizada sin uso eliminada: {webp}")


def main() -> None:
    IMG.mkdir(exist_ok=True)
    before = os.environ.get("BEFORE_SHA", "")
    after = os.environ.get("AFTER_SHA", "")
    event = os.environ.get("EVENT_NAME", "push")

    changed_sources: set[Path] = set()
    if event == "workflow_dispatch" or not before or set(before) == {"0"}:
        # La ejecución manual inicial crea WebP, pero nunca borra archivos.
        changed_sources = {p for p in IMG.rglob("*") if p.is_file() and p.suffix.lower() in SUPPORTED}
    else:
        for name in git_changed_paths(before, after):
            source = safe_img_path(name)
            if source and source.suffix.lower() in SUPPORTED and source.is_file():
                changed_sources.add(source)

    for source in sorted(changed_sources):
        to_webp(source, force=True)

    # La limpieza solo se ejecuta cuando cambia el catálogo; subir una foto primero
    # y asociarla a una receta en otro commit no hará que se borre prematuramente.
    if event != "workflow_dispatch" and before and set(before) != {"0"}:
        changed = set(git_changed_paths(before, after))
        if "recipes.json" in changed:
            try:
                previous_refs = read_catalog_at_commit(before)
                current_refs = current_catalog_references()
            except Exception as exc:
                raise RuntimeError(f"No se puede verificar el catálogo anterior/actual; no se borra ninguna foto: {exc}")
            cleanup_removed_recipe_images(previous_refs, current_refs)


if __name__ == "__main__":
    main()
