# Recueil

Recueil es un recetario personal que funciona como sitio estático y aplicación web progresiva (PWA). No necesita servidor de aplicaciones, framework, bundler ni proceso de compilación: la interfaz se sirve directamente desde los archivos del repositorio.

## Ejecutar en local

No abras `index.html` directamente como `file://`: el navegador puede bloquear la carga de JSON, módulos de almacenamiento o el service worker. Desde la raíz del proyecto puedes iniciar un servidor estático:

```bash
python -m http.server 8000
```

Abre `http://localhost:8000`. Para probar la instalación PWA y el service worker utiliza HTTPS o `localhost`.

## Estructura

- `index.html`: estructura de la interfaz.
- `styles.css`: estilos. No se requiere compilación.
- `app.js`: interfaz, recetas, ingredientes, lista de compra, persistencia y respaldos.
- `bootstrap.js`: arranque de la aplicación.
- `github-sync.js`: operaciones de sincronización, renombrado y eliminación en GitHub.
- `recipes.json`: catálogo de recetas.
- `volumes.json`: catálogo de volúmenes.
- `sw.js` y `manifest.webmanifest`: funcionamiento PWA y cachés.
- `img/`: originales JPG/JPEG/PNG y variantes WebP.
- `scripts/`: validación y optimización de fotografías.
- `tests/`: pruebas automáticas.
- `.github/workflows/`: automatización de imágenes y CI.

## Añadir una receta

1. Edita `recipes.json` respetando el formato de los registros existentes.
2. Asigna un `id` único, en minúsculas, con números o guiones. Los IDs son referencias estables: no los cambies salvo que sea una operación intencionada de renombrado.
3. Usa un `volumen` cuyo número exista en `volumes.json`.
4. Conserva los objetos de ingrediente especiales que ya utiliza el catálogo: por ejemplo `gusto`, `nota`, `texto` y los separadores `{ "grupo": "..." }`. Los pasos también pueden contener separadores de grupo.
5. Ejecuta `python scripts/validar_catalogo.py` y las pruebas antes de subir los cambios.

No se debe eliminar ni normalizar información especial solo para satisfacer un validador. El validador debe adaptarse al formato real del catálogo.

## Fotografías y WebP

Guarda las fotografías originales en `img/`, preferiblemente dentro de la carpeta de su volumen o colección. La ruta relativa se registra en `imagen` (y, cuando proceda, en `imagenes`) de la receta. El nombre no tiene por qué coincidir siempre con el ID: la relación efectiva es la ruta almacenada en el JSON y la lógica de renombrado de la aplicación.

Al subir o modificar un JPG, JPEG o PNG en `img/`, el workflow `Optimizar fotografias` crea su variante `.webp`. El original se conserva. La conversión aplica orientación EXIF, mantiene transparencia cuando existe y conserva el perfil ICC si Pillow lo proporciona. La aplicación conserva su alternativa de formato original cuando WebP no está disponible.

Las 76 rutas de fotografía que actualmente no tienen archivo físico son referencias pendientes de fotografía, no errores de catálogo. No las elimines ni sustituyas automáticamente.

## Renombrar o eliminar recetas

Usa las operaciones de la propia aplicación y la sincronización con GitHub, no renombres archivos manualmente sin revisar las referencias. Antes de mover una fotografía hay que comprobar si otras recetas o recursos la comparten. La herramienta de optimización solo contempla limpieza de fotografías asociadas anteriormente a recetas y que ya no aparecen en el catálogo actual; si el catálogo no valida, hay rutas ambiguas o no puede inspeccionarse un archivo textual, aborta la limpieza. Las imágenes no asociadas a recetas no se consideran huérfanas automáticamente.

## Sincronización con GitHub

La aplicación usa la API REST de GitHub para leer y modificar el repositorio configurado en `app.js`. La conexión requiere un Fine-grained Personal Access Token (PAT). El cliente de sincronización mantiene el token en memoria durante la sesión. La interfaz puede conservarlo cifrado con AES-GCM en una base IndexedDB separada; no se guarda en claro en `localStorage` ni forma parte de las copias de datos exportadas.

Una aplicación web estática no puede proteger completamente un token frente a JavaScript comprometido o extensiones maliciosas. Usa un token dedicado, con caducidad corta, revócalo cuando ya no lo necesites y desconecta el dispositivo si deja de estar bajo tu control.

### Permisos mínimos del Fine-grained PAT

- Resource owner: la cuenta propietaria del repositorio.
- Repository access: **Only select repositories**, seleccionando únicamente `Recueil`.
- Repository permissions: **Contents — Read and write**.
- No concedas permisos de administración, acciones, issues ni otros permisos si no los necesita la aplicación.

La rama configurada actualmente es `main`. Si el repositorio cambia de propietario, nombre o rama, revisa `GH_REPO` en `app.js` antes de usar la sincronización.

## PWA y actualización

Publica el repositorio mediante GitHub Pages u otro hosting estático con HTTPS. En un navegador compatible, usa la opción del navegador para instalar/añadir Recueil a la pantalla de inicio. Las actualizaciones del shell se controlan mediante `sw.js`; las cachés antiguas de Recueil se eliminan al activar la nueva versión. El service worker no borra `IndexedDB` ni `localStorage`, donde viven datos locales y preferencias.

Si una versión parece antigua, cierra y vuelve a abrir la aplicación o recarga la página tras recuperar conexión. No borres el almacenamiento del sitio como primer paso de diagnóstico: puede contener datos locales.

## Datos y copias de seguridad

- En GitHub viven los archivos versionados: catálogo, volúmenes, código, imágenes y configuración.
- En el navegador viven datos de uso local como estado de lista de compra, historial, respaldos locales, referencias de sincronización y preferencias. La conexión GitHub cifrada se guarda en una IndexedDB separada.
- Usa la función de exportación de Recueil desde Ajustes para descargar una copia y guarda el archivo fuera del dispositivo.
- Antes de importar/restaurar, comprueba que el archivo es el correcto. La aplicación valida el formato y la integridad cuando la copia incluye una huella SHA-256, y solicita confirmación antes de reemplazar datos.
- No compartas copias que contengan información personal que no quieras divulgar.

## Pruebas y validación

Requisitos locales: Python 3.12 o posterior, Node.js 22 y Pillow 12.3.0 para las pruebas de conversión.

```bash
python -m pip install Pillow==12.3.0
python scripts/validar_catalogo.py
python -m unittest discover -s tests -p 'test_*.py' -v
node --test tests/*.test.cjs
```

El validador informa fotografías pendientes, originales sin WebP, WebP sin original, imágenes existentes sin uso y referencias compartidas. Las fotografías pendientes no hacen fallar la validación normal. No uses `--strict-images` como comprobación rutinaria: ese modo falla deliberadamente cuando falta una fotografía física.

GitHub Actions ejecuta estas comprobaciones en cada push a `main` y en cada pull request dirigido a `main`.

## Automatización de imágenes: diagnóstico

El workflow `Optimizar fotografias` se ejecuta en `main` al cambiar `img/**`, `recipes.json`, el optimizador o su propio workflow, y también admite ejecución manual desde **Actions → Optimizar fotografias → Run workflow**. El workflow necesita permiso de repositorio `contents: write` para guardar WebP; este permiso está declarado en el YAML y la opción **Settings → Actions → General → Workflow permissions** debe permitir que el workflow escriba en el repositorio.

Si falla:

1. Abre la ejecución fallida en la pestaña **Actions** y revisa el primer paso rojo.
2. Si falla checkout o push, revisa permisos `contents: write`, protección de rama y conflictos con cambios simultáneos.
3. Si falla la validación, corrige el JSON sin borrar datos y vuelve a ejecutar las pruebas localmente.
4. Si falla Pillow, revisa la instalación de la versión fijada.
5. Si la limpieza se cancela por seguridad, conserva los archivos y revisa manualmente las referencias antes de decidir nada.

La ejecución manual genera variantes WebP de las imágenes disponibles, pero no realiza limpieza destructiva.
