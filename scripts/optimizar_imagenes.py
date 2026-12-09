#!/usr/bin/env python3
"""Genera variantes WebP sin borrar nunca fotografías originales ni derivados."""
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
    candidate = ROOT / path
    # No seguir enlaces simbólicos que puedan sacar el proceso fuera de img/.
    try:
        resolved = candidate.resolve(strict=False)
        image_root = IMG.resolve()
        if not resolved.is_relative_to(image_root):
            return None
    except (OSError, RuntimeError):
        return None
    return candidate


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
    for index, recipe in enumerate(data):
        if not isinstance(recipe, dict):
            raise RuntimeError(f"recipes.json[{index}] no es un objeto; se cancela la limpieza por seguridad.")
        values = [recipe.get("imagen")]
        if "imagenes" in recipe:
            if not isinstance(recipe["imagenes"], list):
                raise RuntimeError(f"recipes.json[{index}].imagenes no es una lista; se cancela la limpieza.")
            values.extend(recipe["imagenes"])
        for value in values:
            normalized = normalize_image_reference(value)
            if normalized:
                refs.add(normalized)
            elif isinstance(value, str) and value.strip().removeprefix("./").startswith("img/"):
                raise RuntimeError(f"Referencia local de imagen no segura en receta {recipe.get('id', index)}: {value!r}")
    return refs


def read_catalog_at_commit(commit: str) -> set[str]:
    import json
    raw = run_git("show", f"{commit}:recipes.json")
    return catalog_references_from_data(json.loads(raw))


def current_catalog_references() -> set[str]:
    import json
    if not CATALOG.exists():
        raise RuntimeError("No existe recipes.json; se cancela la limpieza por seguridad.")
    # La limpieza destructiva exige que catálogo y volúmenes superen la validación completa.
    import sys
    sys.path.insert(0, str(ROOT / "scripts"))
    from validar_catalogo import audit
    report = audit(ROOT)
    if report["errores"]:
        raise RuntimeError("El catálogo actual no supera la validación; no se borra ninguna foto: " + "; ".join(report["errores"][:5]))
    return catalog_references_from_data(json.loads(CATALOG.read_text(encoding="utf-8")))


def other_repository_references(paths: set[str]) -> set[str]:
    """Detecta menciones explícitas en otros archivos de texto antes de borrar imágenes."""
    found: set[str] = set()
    if not paths:
        return found
    # Se inspecciona todo el árbol (incluidos archivos no rastreados), no solo git ls-files.
    # Si hay una referencia desconocida o un archivo que no puede leerse, se conserva todo.
    for file in ROOT.rglob("*"):
        if not file.is_file() or ".git" in file.parts or file == CATALOG:
            continue
        if file.suffix.lower() not in TEXT_EXTENSIONS:
            continue
        try:
            if file.stat().st_size > 2 * 1024 * 1024:
                raise RuntimeError(f"Archivo textual demasiado grande para verificar referencias: {file.relative_to(ROOT)}")
            content = file.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as exc:
            # Un archivo textual ilegible impide demostrar que la imagen está huérfana.
            raise RuntimeError(f"No se puede comprobar {file.relative_to(ROOT)}; se cancela la limpieza: {exc}") from exc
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
    """Informa de rutas retiradas del catálogo, pero nunca borra archivos de imagen.

    Los originales son el archivo maestro de Recueil. Incluso cuando una receta deja
    de referenciarlos, pueden estar reservados para uso futuro o ser utilizados por
    recursos que no se pueden detectar de forma fiable. La limpieza física queda
    deliberadamente fuera de la automatización.
    """
    removed_refs = previous_refs - current_refs
    if not removed_refs:
        print("No hay fotografías que hayan dejado de estar asociadas a recetas.")
        return

    candidates: set[str] = set()
    for old in removed_refs:
        candidates.add(old)
        candidates.add(Path(old).with_suffix(".webp").as_posix())

    try:
        referenced_elsewhere = other_repository_references(candidates)
    except Exception as exc:
        # La imposibilidad de inspeccionar recursos nunca autoriza un borrado.
        print(f"AVISO: no se pudieron revisar todas las referencias adicionales: {exc}")
        referenced_elsewhere = set()

    for old in sorted(removed_refs):
        webp = Path(old).with_suffix(".webp").as_posix()
        found = [path for path in (old, webp) if path in referenced_elsewhere]
        if found:
            print(f"Se conservan original y WebP; hay referencias en otros recursos: {', '.join(found)}")
        else:
            print(f"Se conservan original y WebP: {old} (retirada del catálogo; revisión manual si procede).")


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
        # La ejecución manual crea solo variantes ausentes; los cambios de fuente
        # en un push fuerzan una conversión nueva aunque las fechas no sean fiables.
        to_webp(source, force=(event != "workflow_dispatch"))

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
