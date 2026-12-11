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
- `github-sync.js`: publicación de recetas (con renombrado de id y foto) y eliminación en GitHub.
- `recipes.json`: catálogo de recetas.
- `volumes.json`: catálogo de volúmenes.
- `sw.js` y `manifest.webmanifest`: funcionamiento PWA y cachés.
- `img/`: originales JPG/JPEG/PNG y variantes WebP.
- `scripts/`: validación y optimización de fotografías.
- `.github/workflows/`: automatización de imágenes.

## Añadir una receta

1. Edita `recipes.json` respetando el formato de los registros existentes.
2. Asigna un `id` único, en minúsculas, con números o guiones. Los IDs son referencias estables: no los cambies salvo que sea una operación intencionada de renombrado.
3. Usa un `volumen` cuyo número exista en `volumes.json`.
4. Conserva los objetos de ingrediente especiales que ya utiliza el catálogo: por ejemplo `gusto`, `nota`, `texto` y los separadores `{ "grupo": "..." }`. Los pasos también pueden contener separadores de grupo.
5. Conserva el formato de los registros existentes y revisa los cambios del JSON antes de subirlos.

No se debe eliminar ni normalizar información especial solo para satisfacer un validador. El validador debe adaptarse al formato real del catálogo.

## Fotografías y WebP

Guarda las fotografías originales en `img/`, preferiblemente dentro de la carpeta de su volumen o colección. La ruta relativa se registra en `imagen` (y, cuando proceda, en `imagenes`) de la receta. El nombre no tiene por qué coincidir siempre con el ID: la relación efectiva es la ruta almacenada en el JSON y la lógica de renombrado de la aplicación.

Al subir o modificar un JPG, JPEG o PNG en `img/`, el workflow `Optimizar fotografias` crea su variante `.webp`. El original se conserva. La conversión aplica orientación EXIF, mantiene transparencia cuando existe y conserva el perfil ICC si Pillow lo proporciona. La aplicación conserva su alternativa de formato original cuando WebP no está disponible.

Las 76 rutas de fotografía que actualmente no tienen archivo físico son referencias pendientes de fotografía, no errores de catálogo. No las elimines ni sustituyas automáticamente.

## Editar, renombrar o eliminar recetas

Con GitHub conectado, **cada edición se publica al guardar**: la aplicación sustituye esa receta en `recipes.json` con un único commit, sin descargar ni subir nada a mano. Si cambias el título, el mismo commit renombra también el identificador y la fotografía. Si no hay conexión o token, la edición se guarda en el dispositivo y se publica sola en cuanto sea posible (al abrir la aplicación, al volver la red o al conectar el token; también con «Publicar ahora» en Ajustes → Datos). Si la receta cambió en GitHub desde la versión que editaste, no se pisa: queda pendiente y se resuelve en Ajustes → Datos. Cuando GitHub Pages publica el catálogo, la edición local —ya idéntica— se retira sola. Usa siempre las operaciones de la propia aplicación; no renombres archivos manualmente sin revisar las referencias. Al renombrar, la aplicación mueve la fotografía solo cuando puede comprobar que no está compartida por otra receta. Al eliminar una receta, modifica únicamente `recipes.json`: conserva siempre todos los originales y WebP, incluso si ninguna otra receta los referencia. Los archivos pueden estar reservados para uso futuro o referenciados por recursos difíciles de detectar automáticamente; cualquier limpieza física debe revisarse manualmente.

## Sincronización con GitHub

La aplicación usa la API REST de GitHub para leer y modificar el repositorio configurado en `app.js`. La conexión requiere un Fine-grained Personal Access Token (PAT). El cliente de sincronización mantiene el token en memoria durante la sesión. La interfaz puede conservarlo cifrado con AES-GCM en una base IndexedDB separada; no se guarda en claro en `localStorage` ni forma parte de las copias de datos exportadas.

Cada operación (guardar una receta o eliminarla) se envía en un único commit sin forzar: si la rama cambió mientras tanto se reintenta con los datos nuevos, y si la conexión se pierde justo al enviarlo la aplicación comprueba en GitHub si el cambio llegó a aplicarse antes de darlo por fallido. Si no puede comprobarlo, no guarda nada en el dispositivo y te pide revisar el repositorio antes de repetir. Cada petición tiene un tiempo máximo de 30 s.

Una aplicación web estática no puede proteger completamente un token frente a JavaScript comprometido o extensiones maliciosas. Usa un token dedicado, con caducidad corta, revócalo cuando ya no lo necesites y desconecta el dispositivo si deja de estar bajo tu control.

### Permisos mínimos del Fine-grained PAT

- Resource owner: la cuenta propietaria del repositorio.
- Repository access: **Only select repositories**, seleccionando únicamente `Recueil`.
- Repository permissions: **Contents — Read and write**.
- Caducidad recomendada: corta (7–30 días). Cuando caduca o la revocas, GitHub responde 401 y la aplicación muestra «Token no válido»; el token guardado sigue ahí hasta que pulses «Desconectar» (si el navegador no puede borrarlo, te avisa: revócalo entonces en GitHub).
- No concedas permisos de administración, acciones, issues ni otros permisos si no los necesita la aplicación.

La rama configurada actualmente es `main`. Si el repositorio cambia de propietario, nombre o rama, revisa `GH_REPO` en `app.js` antes de usar la sincronización.

## PWA y actualización

Publica el repositorio mediante GitHub Pages u otro hosting estático con HTTPS. En un navegador compatible, usa la opción del navegador para instalar/añadir Recueil a la pantalla de inicio. «Guardar fotografías para uso sin conexión» (Ajustes → Datos) guarda las variantes WebP en la caché `recueil-offline-v1`, que `sw.js` lee y nunca recorta ni borra al actualizar. El service worker no sustituye JSON, scripts ni imágenes de la caché por una respuesta HTML (portales cautivos). Las actualizaciones del shell se controlan mediante `sw.js`; las cachés antiguas de Recueil se eliminan al activar la nueva versión. El service worker no borra `IndexedDB` ni `localStorage`, donde viven datos locales y preferencias.

Si una versión parece antigua, cierra y vuelve a abrir la aplicación o recarga la página tras recuperar conexión. No borres el almacenamiento del sitio como primer paso de diagnóstico: puede contener datos locales.

## Datos y copias de seguridad

- En GitHub viven los archivos versionados: catálogo, volúmenes, código, imágenes y configuración.
- En el navegador viven datos de uso local como estado de lista de compra, respaldos locales, referencias de sincronización y preferencias. La conexión GitHub cifrada se guarda en una IndexedDB separada.
- La aplicación no guarda versiones anteriores de las recetas (el historial se eliminó y, al arrancar, se borra lo que quedara).
- Las copias incluyen recetas, lista de la compra y las huellas de referencia del catálogo (campo opcional `referencias`, para detectar conflictos tras restaurar); el campo `historial` se conserva vacío por compatibilidad. Las preferencias de apariencia/vista no se incluyen.
- Si una receta se renombra desde otro dispositivo, su edición local con el identificador antiguo pasa sola a la receta nueva cuando la coincidencia es clara (mismo volumen y casi los mismos ingredientes; el título y la foto los manda el catálogo). Si hay duda o la receta se eliminó, la edición se conserva sin tocar y viaja en las copias, apartado `huerfanas`.
- Usa la función de exportación de Recueil desde Ajustes para descargar una copia y guarda el archivo fuera del dispositivo.
- Antes de importar/restaurar, comprueba que el archivo es el correcto. La aplicación valida el formato y la integridad cuando la copia incluye una huella SHA-256, y solicita confirmación antes de reemplazar datos.
- No compartas copias que contengan información personal que no quieras divulgar.

## Revisión de integridad del catálogo

El repositorio incluye `scripts/validar_catalogo.py`, una herramienta operativa de diagnóstico que el workflow de imágenes utiliza como barrera de seguridad antes de procesar cambios. Informa de fotografías pendientes, originales sin WebP, WebP sin original, imágenes existentes sin uso y referencias compartidas. Las fotografías pendientes no hacen fallar la validación normal.

No es necesario ejecutar herramientas de pruebas para utilizar la aplicación. La comprobación de la experiencia de usuario se realiza directamente en el navegador o en la PWA.

## Automatización de imágenes: diagnóstico

El workflow `Optimizar fotografias` se ejecuta en `main` al cambiar `img/**`, `recipes.json`, el optimizador o su propio workflow, y también admite ejecución manual desde **Actions → Optimizar fotografias → Run workflow**. El workflow necesita permiso de repositorio `contents: write` para guardar WebP; este permiso está declarado en el YAML y la opción **Settings → Actions → General → Workflow permissions** debe permitir que el workflow escriba en el repositorio.

Las ejecuciones no se bloquean entre sí: si la validación del catálogo o la conversión de una foto falla, las demás fotos se convierten igualmente, se guardan los WebP correctos y la ejecución termina en rojo para avisarte. Una ejecución manual solo crea los WebP que faltan (no compara fechas); para regenerar uno, vuelve a subir su original. Si un JPG usa un perfil de color CMYK o de grises, el WebP se crea sin perfil (se avisa en el registro).

Si falla:

1. Abre la ejecución fallida en la pestaña **Actions** y revisa el primer paso rojo.
2. Si falla checkout o push, revisa permisos `contents: write`, protección de rama y conflictos con cambios simultáneos.
3. Si falla la validación, corrige el JSON sin borrar datos y vuelve a revisar el catálogo.
4. Si falla Pillow, revisa la instalación de la versión fijada.
5. Si la limpieza se cancela por seguridad, conserva los archivos y revisa manualmente las referencias antes de decidir nada.

La ejecución manual genera las variantes WebP que falten. Cuando se modifica un JPG, JPEG o PNG en un push, se regenera su WebP. No se eliminan originales ni variantes WebP automáticamente.
