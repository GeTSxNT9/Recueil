#!/usr/bin/env python3
"""Genera variantes WebP y miniaturas sin borrar nunca fotografías originales.

Modos:
    python scripts/image_optimizer.py                       # genera lo que falta (y reconvierte lo que cambió en el push)
    python scripts/image_optimizer.py --check               # solo comprueba: no genera ni cambia nada
    python scripts/image_optimizer.py --prune-added-orphans origin/main
                                                            # tras un rebase, retira del commit del bot los WebP/miniaturas
                                                            # cuyo original ya no existe (p. ej. la receta se renombró o eliminó mientras corría el flujo)

Las fotografías de img/_archivo_sin_referencia/ y las miniaturas de img/thumbs/ no son fotografías activas: se ignoran.
"""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from PIL import Image, ImageOps

ROOT = Path.cwd()
IMG = ROOT / "img"
# Fotografías retiradas del catálogo (ver scripts/archive_unreferenced_images.py): se conservan tal cual, sin generar nada.
ARCHIVE_NAME = "_archivo_sin_referencia"
ARCHIVE = IMG / ARCHIVE_NAME
CATALOG = ROOT / "recipes.json"
SUPPORTED = {".jpg", ".jpeg", ".png"}
TEXT_EXTENSIONS = {
    ".json", ".js", ".css", ".html", ".htm", ".md", ".yml", ".yaml",
    ".xml", ".txt", ".webmanifest", ".svg", ".py", ".toml", ".ini"
}
QUALITY = 82
# Miniaturas para tarjetas y listas: img/thumbs/<misma ruta>.webp. Las fotos completas (hasta 1200 px) solo se cargan en la ficha.
THUMBS = IMG / "thumbs"
THUMB_WIDTH = 560
THUMB_QUALITY = 75
# Perfiles de color que se pueden incrustar tal cual en un WebP RGB. Un perfil CMYK o de grises sobre píxeles RGB falsearía los colores.
ICC_COMPATIBLE_MODES = {"RGB", "RGBA", "P", "PA"}


def run_git(*args: str, check: bool = True) -> str:
    result = subprocess.run(
        ["git", *args], cwd=ROOT, check=check, text=True,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE
    )
    return result.stdout


def git_changes(before: str, after: str) -> tuple[set[str], set[str]]:
    """Compara dos commits. Devuelve (rutas añadidas o modificadas, rutas que solo se han MOVIDO sin cambiar su contenido).

    Una foto trasladada por un renombrado (mismo contenido, otro nombre) ya trae consigo su WebP y su miniatura: no hay que reconvertirla.
    """
    raw = run_git("diff", "-M100%", "--name-status", "-z", f"{before}..{after}")
    tokens = [t for t in raw.split("\0")]
    changed: set[str] = set()
    moved: set[str] = set()
    i = 0
    while i < len(tokens) and tokens[i]:
        status = tokens[i]
        if status.startswith("R"):
            moved.add(tokens[i + 2])
            i += 3
        else:
            if status[0] in "AM":
                changed.add(tokens[i + 1])
            i += 2
    return changed, moved


def git_changed_paths(before: str, after: str) -> list[str]:
    changed, moved = git_changes(before, after)
    return sorted(changed | moved)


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
        if resolved.is_relative_to(ARCHIVE.resolve()):
            return None   # archivo de fotografías sin referencia: no son imágenes activas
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
    from validate_catalog import audit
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


def is_active_image_path(path: Path) -> bool:
    """True para fotografías activas: dentro de img/, pero ni en img/thumbs/ ni en el archivo sin referencia."""
    try:
        first = path.relative_to(IMG).parts[0]
    except (ValueError, IndexError):
        return False
    return first not in ("thumbs", ARCHIVE_NAME)


def active_originals() -> list[Path]:
    return sorted(p for p in IMG.rglob("*") if p.is_file() and p.suffix.lower() in SUPPORTED and is_active_image_path(p))


def original_exists_for_derivative(rel_path: str) -> bool:
    """¿Existe (con cualquier extensión y mayúsculas) el original del que sale este WebP o esta miniatura?"""
    p = Path(rel_path)
    parts = p.parts
    stem_path = Path(*parts[2:]) if parts[:2] == ("img", "thumbs") else Path(*parts[1:])
    folder = IMG / stem_path.parent
    if not folder.is_dir():
        return False
    stem = stem_path.stem.lower()
    return any(f.is_file() and f.stem.lower() == stem and f.suffix.lower() in SUPPORTED for f in folder.iterdir())


def check_active_images() -> dict[str, list[str]]:
    """Comprobación de coherencia, sin modificar nada."""
    report: dict[str, list[str]] = {"sin_webp": [], "sin_miniatura": [], "derivados_sin_original": [], "pendientes": [], "temporales": []}
    for source in active_originals():
        r = source.relative_to(ROOT).as_posix()
        if not source.with_suffix(".webp").is_file():
            report["sin_webp"].append(r)
        if not thumb_path(source).is_file():
            report["sin_miniatura"].append(r)
    for p in sorted(IMG.rglob("*.webp")):
        if not p.is_file() or p.relative_to(IMG).parts[0] == ARCHIVE_NAME:
            continue
        r = p.relative_to(ROOT).as_posix()
        if not original_exists_for_derivative(r):
            report["derivados_sin_original"].append(r)
    report["temporales"] = [p.relative_to(ROOT).as_posix() for p in IMG.rglob("*.tmp")]
    if CATALOG.exists():
        import json
        refs = catalog_references_from_data(json.loads(CATALOG.read_text(encoding="utf-8")))
        report["pendientes"] = sorted(r for r in refs if not (ROOT / r).is_file())
    return report


def prune_added_orphans(base_ref: str) -> list[str]:
    """Retira del commit actual los WebP/miniaturas AÑADIDOS respecto a base_ref cuyo original ya no existe.

    Solo toca derivados que este mismo commit acaba de añadir; nunca originales ni archivos anteriores.
    """
    added = [n for n in run_git("diff", "--name-only", "--diff-filter=A", "-z", f"{base_ref}..HEAD").split("\0") if n]
    removed = []
    for name in added:
        # Cuentan los WebP junto al original y las miniaturas de img/thumbs/; el archivo sin referencia queda fuera.
        if not name.startswith("img/") or not name.lower().endswith(".webp") or name.startswith(f"img/{ARCHIVE_NAME}/"):
            continue
        if not original_exists_for_derivative(name):
            run_git("rm", "-q", "--", name)
            removed.append(name)
            print(f"Se retira {name}: su original ya no existe (la receta se renombró o eliminó mientras se optimizaba).")
    if removed:
        if subprocess.run(["git", "diff", "--cached", "--quiet", base_ref], cwd=ROOT).returncode == 0:
            run_git("reset", "--hard", base_ref)   # el commit se quedó vacío: no hay nada que publicar
        else:
            run_git("commit", "--amend", "--no-edit")
    return removed


def to_webp(source: Path, force: bool = False) -> bool:
    target = source.with_suffix(".webp")
    if not source.is_file():
        return False
    # Sin «force» solo se crean las variantes que faltan. No se compara la fecha de los archivos:
    # tras un checkout de Git todos tienen una fecha parecida y la comparación daría conversiones innecesarias.
    if target.exists() and not force:
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as opened:
        image = ImageOps.exif_transpose(opened)
        image = image.convert("RGBA" if ("A" in image.getbands() or image.mode in ("P", "LA")) else "RGB")
        options = {"format": "WEBP", "quality": QUALITY, "method": 6}
        icc = opened.info.get("icc_profile")
        if icc and opened.mode in ICC_COMPATIBLE_MODES:
            options["icc_profile"] = icc
        elif icc:
            print(f"AVISO: {source.relative_to(ROOT)} usa un perfil de color ({opened.mode}) que no se puede conservar en WebP RGB; se omite el perfil.")
        # Se escribe a un archivo temporal y se renombra: una conversión interrumpida nunca deja un .webp a medias ni pisa uno bueno.
        temporal = target.with_name(target.name + ".tmp")
        try:
            image.save(temporal, **options)
            os.replace(temporal, target)
        finally:
            if temporal.exists():
                temporal.unlink()
    print(f"WebP generado: {source.relative_to(ROOT)} -> {target.relative_to(ROOT)}")
    return True


def thumb_path(source: Path) -> Path:
    return (THUMBS / source.relative_to(IMG)).with_suffix(".webp")


def to_thumb(source: Path, force: bool = False) -> bool:
    """Crea la miniatura WebP de una fotografía original. Sin «force» solo crea las que faltan."""
    target = thumb_path(source)
    if not source.is_file() or (target.exists() and not force):
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(source) as opened:
        image = ImageOps.exif_transpose(opened)
        image = image.convert("RGBA" if ("A" in image.getbands() or image.mode in ("P", "LA")) else "RGB")
        if image.width > THUMB_WIDTH:
            image = image.resize((THUMB_WIDTH, max(1, round(image.height * THUMB_WIDTH / image.width))), Image.LANCZOS)
        temporal = target.with_name(target.name + ".tmp")
        try:
            image.save(temporal, format="WEBP", quality=THUMB_QUALITY, method=6)
            os.replace(temporal, target)
        finally:
            if temporal.exists():
                temporal.unlink()
    print(f"Miniatura generada: {source.relative_to(ROOT)} -> {target.relative_to(ROOT)}")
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
        archived = ARCHIVE / old[len("img/"):]
        if archived.exists():
            print(f"La fotografía {old} ya no está en el catálogo y se conserva en el archivo sin referencia.")
        elif not (ROOT / old).exists() and not (ROOT / webp).exists():
            print(f"Fotografía ya eliminada junto con su receta (o trasladada por un renombrado): {old}")
        elif found:
            print(f"Se conservan original y WebP; hay referencias en otros recursos: {', '.join(found)}")
        else:
            print(f"Se conservan original y WebP: {old} (retirada del catálogo; revisión manual si procede).")


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    IMG.mkdir(exist_ok=True)
    if args[:1] == ["--prune-added-orphans"]:
        if len(args) != 2:
            print("Uso: image_optimizer.py --prune-added-orphans <referencia-base>")
            return 2
        prune_added_orphans(args[1])
        return 0
    check_only = args == ["--check"]
    if args and not check_only:
        print(f"Argumentos no reconocidos: {' '.join(args)}")
        return 2

    failures = 0
    if not check_only:
        before = os.environ.get("BEFORE_SHA", "")
        after = os.environ.get("AFTER_SHA", "")
        event = os.environ.get("EVENT_NAME", "push")

        # Se reconvierten solo las fotografías cuyo original cambió en este push (añadido o modificado). Las fotos simplemente trasladadas
        # por un renombrado (mismo contenido) ya llevan su WebP y su miniatura y no se tocan. En cualquier otro caso (ejecución manual,
        # primer push, historia no disponible) solo se crean las variantes que faltan.
        changed_paths: set[str] | None = None
        if event != "workflow_dispatch" and before and set(before) != {"0"}:
            try:
                changed_paths, _moved = git_changes(before, after)
            except subprocess.CalledProcessError as exc:
                print(f"AVISO: no se pudo comparar {before[:7]}..{after[:7]} ({exc.stderr.strip()[:200]}); se crearán solo las variantes que falten.")

        forced: set[Path] = set()
        if changed_paths is not None:
            for name in changed_paths:
                source = safe_img_path(name)
                if source and source.suffix.lower() in SUPPORTED and source.is_file():
                    forced.add(source)
        # En todas las ejecuciones se completan además las variantes que falten: así una ejecución anterior interrumpida se repara sola.
        incomplete = {p for p in active_originals() if not p.with_suffix(".webp").exists() or not thumb_path(p).exists()}

        for source in sorted(forced | incomplete):
            # Una fotografía dañada o demasiado grande no debe impedir que se conviertan las demás.
            try:
                to_webp(source, force=source in forced)
                to_thumb(source, force=source in forced)
            except Exception as exc:  # noqa: BLE001 - se informa y se continúa con el resto
                failures += 1
                print(f"::error file={source.relative_to(ROOT).as_posix()}::No se pudo convertir a WebP: {exc}")

        # El informe de fotografías retiradas solo se ejecuta cuando cambia el catálogo. Nunca borra archivos.
        if changed_paths is not None and "recipes.json" in changed_paths:
            try:
                previous_refs = read_catalog_at_commit(before)
                current_refs = current_catalog_references()
            except Exception as exc:  # noqa: BLE001
                failures += 1
                print(f"::error::No se pudo verificar el catálogo anterior/actual; no se informa de fotografías retiradas: {exc}")
            else:
                cleanup_removed_recipe_images(previous_refs, current_refs)

    # Comprobación final de coherencia (también en modo --check): nada de lo que debería existir puede faltar.
    try:
        report = check_active_images()
    except Exception as exc:  # noqa: BLE001
        print(f"::error::No se pudo comprobar la coherencia de las imágenes: {exc}")
        return 1
    for r in report["sin_webp"]:
        failures += 1
        print(f"::error file={r}::Falta el WebP de esta fotografía.")
    for r in report["sin_miniatura"]:
        failures += 1
        print(f"::error file={r}::Falta la miniatura de esta fotografía.")
    for r in report["temporales"]:
        failures += 1
        print(f"::error file={r}::Archivo temporal sin terminar.")
    for r in report["derivados_sin_original"]:
        print(f"::warning file={r}::WebP o miniatura sin fotografía original (derivado huérfano); revisa si la foto se borró a mano.")
    for r in report["pendientes"]:
        print(f"::warning::Fotografía pendiente de incorporar (la receta la cita pero el archivo no existe): {r}")
    if failures:
        print(f"Terminado con {failures} error(es). Las conversiones correctas se conservan.")
    else:
        print("Todas las fotografías activas tienen su WebP y su miniatura.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
