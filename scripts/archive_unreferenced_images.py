#!/usr/bin/env python3
"""Archiva (nunca borra) las fotografías originales que ninguna receta referencia.

Uso, desde la raíz del repositorio:
    python scripts/archive_unreferenced_images.py             # solo analiza; no mueve nada
    python scripts/archive_unreferenced_images.py --apply     # mueve las huérfanas al archivo y escribe informe + manifiesto
    python scripts/archive_unreferenced_images.py --restore   # devuelve TODAS las fotos archivadas a su ruta original
    python scripts/archive_unreferenced_images.py --restore img/camposanto/foto.jpg   # devuelve solo esa

Estructura del archivo (se conserva la estructura de img/):
    img/<carpeta>/<foto>.jpg|.png        ->  img/_archivo_sin_referencia/<carpeta>/<foto>.jpg|.png
    img/<carpeta>/<foto>.webp            ->  img/_archivo_sin_referencia/<carpeta>/<foto>.webp
    img/thumbs/<carpeta>/<foto>.webp     ->  img/_archivo_sin_referencia/thumbs/<carpeta>/<foto>.webp

Garantías:
  * Una foto solo se archiva si NO la cita ninguna receta (por ninguna extensión) y no aparece en otros archivos del proyecto.
  * Nunca se sobrescribe un archivo: si el destino existe, se cancela todo antes de mover nada.
  * Cada archivo movido se verifica con SHA-256 antes y después; el manifiesto permite comprobarlo en cualquier momento.
  * El optimizador y el validador ignoran la carpeta del archivo (no son fotografías activas).
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

ORIGINAL_EXTS = {".jpg", ".jpeg", ".png"}
ARCHIVE_NAME = "_archivo_sin_referencia"
TEXT_EXTENSIONS = {".json", ".js", ".css", ".html", ".htm", ".md", ".yml", ".yaml", ".xml", ".txt", ".webmanifest", ".svg", ".toml", ".ini"}
# Se buscan menciones en el código de la aplicación y sus datos; no en el propio informe, las pruebas ni los scripts.
SKIP_TOP = {".git", "tests", "scripts", ".github"}


class ArchiveError(RuntimeError):
    pass


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def root_key(rel: str) -> str:
    """'img/a/Foto.JPG' -> 'img/a/foto' (sin extensión y sin distinguir mayúsculas)."""
    return os.path.splitext(rel)[0].lower()


def normalize_ref(value: object) -> str | None:
    if not isinstance(value, str) or not value.strip():
        return None
    v = value.strip().split("#", 1)[0].split("?", 1)[0].removeprefix("./")
    if v.startswith("/") or "\\" in v or ".." in v.split("/") or not v.startswith("img/"):
        return None
    return v


def catalog_refs(root: Path) -> tuple[dict[str, list[str]], str]:
    text = (root / "recipes.json").read_text(encoding="utf-8")
    data = json.loads(text)
    if not isinstance(data, list):
        raise ArchiveError("recipes.json no contiene una lista de recetas.")
    refs: dict[str, list[str]] = defaultdict(list)   # raíz -> ids de las recetas que la usan
    for recipe in data:
        values = [recipe.get("imagen"), *(recipe.get("imagenes") or [])]
        for value in values:
            n = normalize_ref(value)
            if n:
                refs[root_key(n)].append(str(recipe.get("id")))
    return refs, text


def rel(root: Path, p: Path) -> str:
    return p.relative_to(root).as_posix()


def active_files(root: Path) -> list[Path]:
    img = root / "img"
    out = []
    for p in sorted(img.rglob("*")):
        if p.is_file() and p.relative_to(img).parts[0] != ARCHIVE_NAME:
            out.append(p)
    return out


def thumb_rel(photo_rel: str, ext: str = ".webp") -> str:
    return "img/thumbs/" + os.path.splitext(photo_rel)[0][len("img/"):] + ext


def archive_rel(src_rel: str) -> str:
    """Ruta de destino en el archivo para un archivo activo."""
    inner = src_rel[len("img/"):]
    return f"img/{ARCHIVE_NAME}/{inner}"


def text_mentions(root: Path, needles: set[str]) -> dict[str, list[str]]:
    """Menciones de rutas (o nombres de archivo) en archivos de texto del proyecto, salvo recipes.json, el archivo, pruebas y scripts."""
    found: dict[str, list[str]] = defaultdict(list)
    for f in root.rglob("*"):
        if not f.is_file() or f.suffix.lower() not in TEXT_EXTENSIONS:
            continue
        parts = f.relative_to(root).parts
        if parts[0] in SKIP_TOP or f.name == "recipes.json" or (parts[0] == "img"):
            continue
        try:
            content = f.read_text(encoding="utf-8")
        except (OSError, UnicodeError) as exc:
            raise ArchiveError(f"No se puede comprobar {rel(root, f)}: {exc}") from exc
        for n in needles:
            if n in content:
                found[n].append(rel(root, f))
    return found


def analyze(root: Path) -> dict:
    refs, catalog_text = catalog_refs(root)
    files = active_files(root)
    by_rel = {rel(root, p): p for p in files}
    img = root / "img"
    originals = [p for p in files if p.suffix.lower() in ORIGINAL_EXTS and p.relative_to(img).parts[0] != "thumbs"]
    unref = [p for p in originals if root_key(rel(root, p)) not in refs]

    # Hash de las fotos activas para detectar copias idénticas (informativo).
    active_hash: dict[str, list[str]] = defaultdict(list)
    unref_rels = {rel(root, p) for p in unref}
    for p in originals:
        r = rel(root, p)
        if r not in unref_rels and root_key(r) in refs:
            active_hash[sha256(p)].append(r)

    groups = []
    seen_roots: dict[str, str] = {}
    for p in unref:
        r = rel(root, p)
        k = root_key(r)
        if k in seen_roots:
            raise ArchiveError(f"Dos originales comparten raíz y WebP ({seen_roots[k]} y {r}); revísalo a mano antes de archivar.")
        seen_roots[k] = r
        members = []
        for cand_rel, cand in by_rel.items():
            if cand_rel.startswith("img/thumbs/"):
                if root_key(cand_rel) == "img/thumbs/" + k[len("img/"):]:
                    members.append((cand_rel, "miniatura"))
            elif root_key(cand_rel) == k:
                members.append((cand_rel, "original" if cand.suffix.lower() in ORIGINAL_EXTS else "webp"))
        members.sort(key=lambda m: (m[1] != "original", m[0]))
        entries = []
        for member_rel, kind in members:
            path = by_rel[member_rel]
            entries.append({"ruta_original": member_rel, "ruta_archivo": archive_rel(member_rel) if kind != "miniatura" else f"img/{ARCHIVE_NAME}/thumbs/" + member_rel[len("img/thumbs/"):],
                            "tipo": kind, "sha256": sha256(path), "bytes": path.stat().st_size})
        original_hash = next(e["sha256"] for e in entries if e["tipo"] == "original" and e["ruta_original"] == r)
        groups.append({
            "foto": r,
            "carpeta": r.split("/")[1],
            "archivos": entries,
            "copia_identica_de": sorted(active_hash.get(original_hash, [])),
            "tiene_webp": any(e["tipo"] == "webp" for e in entries),
            "tiene_miniatura": any(e["tipo"] == "miniatura" for e in entries),
        })

    # Comprobaciones de seguridad independientes de la definición de «huérfana».
    problems: list[str] = []
    moved = {e["ruta_original"] for g in groups for e in g["archivos"]}
    needles = set()
    for g in groups:
        for e in g["archivos"]:
            needles.add(e["ruta_original"])
    mentions = text_mentions(root, needles) if needles else {}
    for n, where in sorted(mentions.items()):
        problems.append(f"{n} aparece mencionada en: {', '.join(where)}")
    for n in sorted(needles):
        if n in catalog_text:
            problems.append(f"{n} aparece como texto en recipes.json")
    shared = {k: v for k, v in refs.items() if len(set(v)) > 1}
    for g in groups:
        k = root_key(g["foto"])
        if k in refs:
            problems.append(f"{g['foto']} está referenciada por {refs[k]}")
        if k in shared:
            problems.append(f"{g['foto']} es una foto compartida")
        if not g["tiene_webp"]:
            g.setdefault("avisos", []).append("sin WebP")
        if not g["tiene_miniatura"]:
            g.setdefault("avisos", []).append("sin miniatura")
        for e in g["archivos"]:
            if (root / e["ruta_archivo"]).exists():
                problems.append(f"el destino {e['ruta_archivo']} ya existe; no se sobrescribe")
    # Ninguna ruta de origen debe ser también destino de otra.
    dests = [e["ruta_archivo"] for g in groups for e in g["archivos"]]
    if len(set(d.lower() for d in dests)) != len(dests):
        problems.append("dos archivos tendrían el mismo destino en el archivo")
    return {"grupos": groups, "problemas": problems, "referencias_compartidas": {k: sorted(set(v)) for k, v in shared.items()},
            "total_archivos": len(moved)}


def write_report(root: Path, groups: list[dict], when: str, restored: list[str] | None = None) -> None:
    arch = root / "img" / ARCHIVE_NAME
    arch.mkdir(parents=True, exist_ok=True)
    manifest = {
        "version": 1,
        "descripcion": "Fotografías originales que ninguna receta del catálogo referenciaba. Se conservan con sus WebP y miniaturas; no se ha borrado nada.",
        "fecha": when,
        "total_fotos": len(groups),
        "total_archivos": sum(len(g["archivos"]) for g in groups),
        "fotos": groups,
        "restauradas": sorted(restored or []),
    }
    (arch / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = [
        "# Archivo de fotografías sin referencia", "",
        f"Fecha: {when}. Estas fotografías originales existían en `img/` pero ninguna receta de `recipes.json` las citaba. "
        "Se han **movido** (no copiado ni borrado) a esta carpeta junto con sus WebP y miniaturas. "
        "La aplicación, el optimizador y el validador las ignoran como fotografías activas.", "",
        f"- Fotografías originales archivadas: **{len(groups)}**",
        f"- Archivos movidos (originales + WebP + miniaturas): **{manifest['total_archivos']}**",
        f"- Idénticas byte a byte a una foto activa: **{sum(1 for g in groups if g['copia_identica_de'])}**",
        f"- Únicas (sin copia activa): **{sum(1 for g in groups if not g['copia_identica_de'])}**", "",
        "Para devolver una foto a su sitio: `python scripts/archive_unreferenced_images.py --restore img/carpeta/foto.jpg`.", "",
        "| # | Foto original (ruta antigua) | Nueva ubicación | WebP | Miniatura | Idéntica a la foto activa |", "|---|---|---|---|---|---|"]
    for i, g in enumerate(groups, 1):
        orig = next(e for e in g["archivos"] if e["tipo"] == "original")
        has = lambda t: "sí" if any(e["tipo"] == t for e in g["archivos"]) else "NO"
        dup = ", ".join(f"`{d}`" for d in g["copia_identica_de"]) or "— (única)"
        lines.append(f"| {i} | `{orig['ruta_original']}` | `{orig['ruta_archivo']}` | {has('webp')} | {has('miniatura')} | {dup} |")
    lines += ["", "## Detalle de cada archivo movido", "", "| Ruta antigua | Ruta nueva | Tipo | SHA-256 |", "|---|---|---|---|"]
    for g in groups:
        for e in g["archivos"]:
            lines.append(f"| `{e['ruta_original']}` | `{e['ruta_archivo']}` | {e['tipo']} | `{e['sha256'][:16]}…` |")
    (arch / "INFORME.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def apply(root: Path, when: str) -> dict:
    result = analyze(root)
    if result["problemas"]:
        raise ArchiveError("No se mueve nada porque hay problemas:\n  - " + "\n  - ".join(result["problemas"]))
    groups = result["grupos"]
    if not groups:
        return result
    arch = root / "img" / ARCHIVE_NAME
    previous = []
    if (arch / "manifest.json").exists():
        previous = json.loads((arch / "manifest.json").read_text(encoding="utf-8")).get("fotos", [])
    done = []
    try:
        for g in groups:
            for e in g["archivos"]:
                src, dst = root / e["ruta_original"], root / e["ruta_archivo"]
                if dst.exists():
                    raise ArchiveError(f"El destino {e['ruta_archivo']} ya existe; no se sobrescribe.")
                dst.parent.mkdir(parents=True, exist_ok=True)
                os.rename(src, dst)
                done.append((src, dst))
                if not dst.is_file() or src.exists() or sha256(dst) != e["sha256"]:
                    raise ArchiveError(f"La verificación de {e['ruta_original']} ha fallado.")
    except Exception:
        for src, dst in reversed(done):   # deshacer lo ya movido: nunca queda el archivo a medias
            if dst.exists() and not src.exists():
                os.rename(dst, src)
        raise
    write_report(root, previous + groups, when)
    return result


def restore(root: Path, wanted: list[str], when: str) -> list[str]:
    arch = root / "img" / ARCHIVE_NAME
    mpath = arch / "manifest.json"
    if not mpath.exists():
        raise ArchiveError("No existe el manifiesto del archivo.")
    manifest = json.loads(mpath.read_text(encoding="utf-8"))
    groups = manifest["fotos"]
    wanted_set = {w.removeprefix("./") for w in wanted}
    chosen = [g for g in groups if not wanted_set or g["foto"] in wanted_set]
    unknown = wanted_set - {g["foto"] for g in groups}
    if unknown:
        raise ArchiveError("No están en el archivo: " + ", ".join(sorted(unknown)))
    for g in chosen:   # comprobación previa de todo
        for e in g["archivos"]:
            if (root / e["ruta_original"]).exists():
                raise ArchiveError(f"{e['ruta_original']} ya existe; no se sobrescribe.")
            if not (root / e["ruta_archivo"]).is_file() or sha256(root / e["ruta_archivo"]) != e["sha256"]:
                raise ArchiveError(f"{e['ruta_archivo']} falta o ha cambiado respecto al manifiesto.")
    for g in chosen:
        for e in g["archivos"]:
            (root / e["ruta_original"]).parent.mkdir(parents=True, exist_ok=True)
            os.rename(root / e["ruta_archivo"], root / e["ruta_original"])
    remaining = [g for g in groups if g not in chosen]
    restored = manifest.get("restauradas", []) + [g["foto"] for g in chosen]
    write_report(root, remaining, when, restored)
    # Quita carpetas vacías del archivo.
    for d in sorted((p for p in arch.rglob("*") if p.is_dir()), key=lambda p: -len(p.parts)):
        if not any(d.iterdir()):
            d.rmdir()
    return [g["foto"] for g in chosen]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true", help="mueve las fotografías sin referencia al archivo")
    ap.add_argument("--restore", nargs="*", metavar="RUTA", help="devuelve fotos archivadas a su ruta original (todas si no se indica ninguna)")
    ap.add_argument("--root", default=".", help="raíz del repositorio (por defecto, la carpeta actual)")
    ap.add_argument("--fecha", default=dt.date.today().isoformat(), help="fecha que se escribe en el informe (AAAA-MM-DD)")
    args = ap.parse_args(argv)
    root = Path(args.root).resolve()
    try:
        if args.restore is not None:
            for foto in restore(root, args.restore, args.fecha):
                print(f"Restaurada: {foto}")
            return 0
        result = apply(root, args.fecha) if args.apply else analyze(root)
    except ArchiveError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    groups = result["grupos"]
    print(f"Fotografías originales sin referencia: {len(groups)} ({result['total_archivos']} archivos con WebP y miniaturas)")
    for g in groups:
        dup = f" (idéntica a {', '.join(g['copia_identica_de'])})" if g["copia_identica_de"] else " (única)"
        print(f"  {g['foto']}{dup}")
    if result["problemas"]:
        print("PROBLEMAS (no se mueve nada):")
        for p in result["problemas"]:
            print("  -", p)
        return 1
    print("Archivadas correctamente." if args.apply else "Análisis terminado: no se ha movido nada. Usa --apply para archivarlas.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
