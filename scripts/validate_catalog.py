#!/usr/bin/env python3
"""Valida la integridad estructural del catálogo Recueil sin modificar datos."""
from __future__ import annotations
import argparse
import json
import re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
IMAGE_EXTS = {'.jpg', '.jpeg', '.png'}
ID_RE = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')


def load_json(path: Path):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception as exc:
        raise ValueError(f'{path.relative_to(ROOT)}: JSON inválido: {exc}') from exc


def normalized_image(value):
    if not isinstance(value, str) or not value.strip():
        return None
    value = value.strip().split('#', 1)[0].split('?', 1)[0].removeprefix('./')
    p = Path(value)
    if p.is_absolute() or '..' in p.parts or '\\' in value or not value.startswith('img/'):
        return None
    return p.as_posix()


def audit(root: Path = ROOT):
    errors, warnings = [], []
    recipes_path, volumes_path = root / 'recipes.json', root / 'volumes.json'
    recipes, volumes = load_json(recipes_path), load_json(volumes_path)
    if not isinstance(recipes, list): raise ValueError('recipes.json debe contener una lista')
    if not isinstance(volumes, list): raise ValueError('volumes.json debe contener una lista')

    volume_ids, volume_names = set(), set()
    for i, volume in enumerate(volumes):
        if not isinstance(volume, dict): errors.append(f'volumes.json[{i}] no es un objeto'); continue
        n, name = volume.get('n'), volume.get('nombre')
        if not isinstance(n, int) or isinstance(n, bool): errors.append(f'Volumen [{i}]: n debe ser entero')
        elif n in volume_ids: errors.append(f'ID de volumen duplicado: {n}')
        else: volume_ids.add(n)
        if not isinstance(name, str) or not name.strip(): errors.append(f'Volumen [{i}]: nombre vacío o inválido')
        if isinstance(name, str) and name in volume_names: errors.append(f'Nombre de volumen duplicado: {name}')
        if isinstance(name, str): volume_names.add(name)

    ids, refs_by_recipe, refs_count = set(), defaultdict(list), Counter()
    for i, recipe in enumerate(recipes):
        label = f'recipes.json[{i}]'
        if not isinstance(recipe, dict): errors.append(f'{label} no es un objeto'); continue
        rid = recipe.get('id')
        if not isinstance(rid, str) or not ID_RE.fullmatch(rid): errors.append(f'{label}: id ausente o formato inesperado: {rid!r}')
        elif rid in ids: errors.append(f'ID de receta duplicado: {rid}')
        else: ids.add(rid)
        if '_old' in recipe: errors.append(f'{label} ({rid}): campo heredado _old presente')
        for field in ('titulo', 'categoria'):
            if not isinstance(recipe.get(field), str) or not recipe[field].strip(): errors.append(f'{label} ({rid}): {field} debe ser texto no vacío')
        vol = recipe.get('volumen')
        if not isinstance(vol, int) or isinstance(vol, bool) or vol not in volume_ids: errors.append(f'{label} ({rid}): volumen inexistente o inválido: {vol!r}')
        ingredients = recipe.get('ingredientes')
        if not isinstance(ingredients, list): errors.append(f'{label} ({rid}): ingredientes debe ser una lista')
        else:
            for j, ingredient in enumerate(ingredients):
                if not isinstance(ingredient, dict): errors.append(f'{label} ({rid}): ingrediente {j} no es objeto'); continue
                if '_old' in ingredient: errors.append(f'{label} ({rid}): ingrediente {j} contiene _old')
                # Los separadores de grupo son objetos válidos con solo la propiedad grupo.
                is_group = isinstance(ingredient.get('grupo'), str) and bool(ingredient['grupo'].strip()) and not any(k in ingredient for k in ('nombre', 'texto', 'cantidad', 'unidad'))
                if not is_group and not any(isinstance(ingredient.get(k), str) and ingredient[k].strip() for k in ('nombre', 'texto')):
                    errors.append(f'{label} ({rid}): ingrediente {j} sin nombre/texto ni grupo')
                amount = ingredient.get('cantidad')
                if amount is not None and (isinstance(amount, bool) or not isinstance(amount, (int, float, str))):
                    errors.append(f'{label} ({rid}): cantidad inválida en ingrediente {j}')
        steps = recipe.get('pasos')
        if not isinstance(steps, list) or any(not (isinstance(s, str) or (isinstance(s, dict) and isinstance(s.get('grupo'), str) and s['grupo'].strip() and len(s) == 1)) for s in steps): errors.append(f'{label} ({rid}): pasos debe contener textos o separadores de grupo válidos')
        servings = recipe.get('raciones')
        if servings is not None and (not isinstance(servings, (int, float)) or isinstance(servings, bool)): errors.append(f'{label} ({rid}): raciones debe ser numérico')
        raw_images = [recipe.get('imagen')]
        if 'imagenes' in recipe:
            if not isinstance(recipe['imagenes'], list): errors.append(f'{label} ({rid}): imagenes debe ser lista')
            else: raw_images.extend(recipe['imagenes'])
        for raw in raw_images:
            if raw in (None, ''): continue
            normalized = normalized_image(raw)
            if not normalized:
                warnings.append(f'Referencia de imagen externa/no normalizable conservada ({rid}): {raw!r}')
                continue
            refs_by_recipe[normalized].append(rid)
            refs_count[normalized] += 1

    # Enlaces entre recetas: «enlace» debe apuntar a otra receta existente (o ser false); «alias» debe ser una lista de textos.
    for recipe in recipes:
        if not isinstance(recipe, dict): continue
        rid = recipe.get('id')
        for field in ('alias', 'aliasDulce', 'leyendas'):
            if field in recipe and not (isinstance(recipe[field], list) and all(isinstance(a, str) and a.strip() for a in recipe[field])):
                errors.append(f'{rid}: {field} debe ser una lista de textos no vacíos')
        if 'dulce' in recipe and not isinstance(recipe['dulce'], bool): errors.append(f'{rid}: dulce debe ser true o false')
        for j, ingredient in enumerate(recipe.get('ingredientes') or []):
            if isinstance(ingredient, dict) and 'esencial' in ingredient and not isinstance(ingredient['esencial'], bool):
                errors.append(f'{rid}: ingrediente {j}: esencial debe ser true o false')
            if not isinstance(ingredient, dict) or 'enlace' not in ingredient: continue
            target = ingredient['enlace']
            if target is False: continue
            if not isinstance(target, str) or target not in ids: errors.append(f'{rid}: ingrediente {j} enlaza con una receta que no existe: {target!r}')
            elif target == rid: errors.append(f'{rid}: ingrediente {j} enlaza con la propia receta')

    img = root / 'img'
    # img/thumbs contiene las miniaturas generadas (una por foto): no cuentan como originales ni como WebP sueltos.
    in_thumbs = lambda p: p.relative_to(img).parts[0] == 'thumbs'
    originals = {p.relative_to(root).as_posix() for p in img.rglob('*') if p.is_file() and p.suffix.lower() in IMAGE_EXTS and not in_thumbs(p)} if img.exists() else set()
    webps = {p.relative_to(root).as_posix() for p in img.rglob('*.webp') if p.is_file() and not in_thumbs(p)} if img.exists() else set()
    thumbs_missing = sorted(w for w in webps if not (root / 'img' / 'thumbs' / Path(w).relative_to('img')).is_file())
    referenced = set(refs_by_recipe)
    missing = sorted(ref for ref in referenced if not (root / ref).is_file())
    existing_unused = sorted(originals - referenced)
    originals_without_webp = sorted(p for p in originals if (root / Path(p).with_suffix('.webp')).exists() is False)
    # Se compara por nombre sin extensión y sin distinguir mayúsculas: «foto.JPG» sí es el original de «foto.webp».
    original_stems = {Path(p).with_suffix('').as_posix().lower() for p in originals}
    webp_without_original = sorted(p for p in webps if Path(p).with_suffix('').as_posix().lower() not in original_stems)
    # Dos originales con el mismo nombre y distinta extensión (foto.jpg y foto.png) generarían el mismo foto.webp y uno pisaría al otro.
    stem_groups = defaultdict(list)
    for p in originals: stem_groups[Path(p).with_suffix('').as_posix().lower()].append(p)
    for stem, group in sorted(stem_groups.items()):
        if len(group) > 1: warnings.append(f'Originales con el mismo nombre que compartirían WebP: {", ".join(sorted(group))}')
    shared = {p: sorted(rs) for p, rs in refs_by_recipe.items() if len(rs) > 1}
    pending = [p for p in missing if Path(p).suffix.lower() in IMAGE_EXTS]

    report = {
        'recetas': len(recipes), 'volumenes': len(volumes), 'ids_unicos': len(ids),
        'originales': len(originals), 'webp': len(webps), 'referencias_imagen': len(referenced),
        'pendientes_fotografia': pending, 'imagenes_existentes_sin_uso': existing_unused,
        'originales_sin_webp': originals_without_webp, 'miniaturas_faltantes': thumbs_missing, 'webp_sin_original': webp_without_original,
        'referencias_compartidas': shared, 'errores': errors, 'avisos': warnings,
    }
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--json', action='store_true', help='Imprime informe JSON')
    parser.add_argument('--strict-images', action='store_true', help='Falla si hay rutas de imagen pendientes (no usar para CI normal)')
    args = parser.parse_args()
    try: result = audit()
    except Exception as exc:
        print(f'ERROR: {exc}'); raise SystemExit(1)
    if args.json: print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(f"Recetas: {result['recetas']} | Volúmenes: {result['volumenes']} | IDs únicos: {result['ids_unicos']}")
        print(f"Originales: {result['originales']} | WebP: {result['webp']} | Fotografías pendientes: {len(result['pendientes_fotografia'])}")
        for key, title in [('imagenes_existentes_sin_uso','Imágenes existentes sin uso'),('originales_sin_webp','Originales sin WebP'),('miniaturas_faltantes','Fotos sin miniatura'),('webp_sin_original','WebP sin original'),('referencias_compartidas','Referencias compartidas')]:
            print(f'{title}: {len(result[key])}')
        for error in result['errores']: print('ERROR:', error)
        for warning in result['avisos']: print('AVISO:', warning)
    if result['errores'] or (args.strict_images and result['pendientes_fotografia']): raise SystemExit(1)

if __name__ == '__main__': main()
