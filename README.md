# Recueil 2.0

Recueil es una biblioteca gastronómica personal distribuida como sitio estático y PWA. El catálogo compartido vive en JSON y fotografías del repositorio; las preferencias, la lista de compra, las ediciones pendientes y las notas personales se mantienen en el dispositivo. No requiere framework, bundler ni servidor de aplicaciones.

## Funcionalidades

- Catálogo de recetas organizado por volúmenes, categorías y etiquetas; vistas de cuadrícula y lista.
- Ficha con imágenes, descripción, ingredientes agrupados, elaboración, notas editoriales y raciones.
- Búsqueda por título, sin distinguir mayúsculas ni acentos; la búsqueda por ingredientes está en «¿Qué puedo cocinar?».
- Filtros de volumen, categoría y etiquetas.
- Notas personales privadas por receta: crear, editar y eliminar.
- Escalado de cantidades por raciones, sin escribir las cantidades calculadas en el catálogo.
- «¿Qué puedo cocinar?»: comparación local de los ingredientes elegidos con los ingredientes estructurados de las recetas.
- Lista de compra persistente, con productos manuales, cantidades, unidades, marcado de compra, orden, eliminación y agrupación por origen.
- Edición, renombrado y eliminación de recetas, con sincronización GitHub cuando está configurada.
- Copias de seguridad JSON con integridad SHA-256 cuando el navegador la soporta.
- Fotografías originales y variantes WebP; almacenamiento opcional para consulta sin conexión.
- PWA, instalación y funcionamiento offline con Service Worker.

## Instalación y ejecución

Requisitos: navegador moderno con JavaScript ES modules, IndexedDB y Service Worker. Para editar/publicar en GitHub se necesita conexión de red y un Fine-grained Personal Access Token con permisos limitados al repositorio.

No abrir mediante `file://`. Desde la raíz:

```bash
python -m http.server 8000
```

Abrir `http://localhost:8000`. `localhost` y HTTPS permiten instalar la PWA y registrar el Service Worker. No hay dependencias npm ni compilación. El proyecto tampoco requiere dependencias Python para ejecutar la aplicación; `scripts/image_optimizer.py` puede necesitar Pillow para la automatización de fotografías.

## Arquitectura

```text
Recueil/
├── .github/workflows/image-optimization.yml
├── css/
│   ├── 01-base.css
│   ├── 02-layout.css
│   ├── 03-components.css
│   ├── 04-recipes.css
│   └── 05-responsive.css
├── js/
│   ├── core/
│   │   ├── app-core.js
│   │   ├── app-utils.js
│   │   └── early-boot.js
│   ├── data/
│   │   └── database.js
│   ├── recipes/
│   │   ├── ingredient-families.js
│   │   ├── ingredient-search.js
│   │   ├── quantities.js
│   │   └── recipe-links.js
│   ├── shopping/
│   │   └── shopping-engine.js
│   └── integrations/
│       └── github-sync.js
├── schemas/
│   ├── recipe.schema.json
│   ├── volume.schema.json
│   └── backup.schema.json
├── icons/
├── img/
├── scripts/
├── index.html
├── bootstrap.js
├── recipes.json
├── volumes.json
├── manifest.webmanifest
├── sw.js
├── favicon.svg
├── README.md
├── CHANGELOG.md
└── LICENSE
```

### Capas y responsabilidades actuales

- `index.html`: estructura semántica y puntos de montaje de la interfaz; carga hojas CSS, integración GitHub y entrada modular.
- `bootstrap.js`: entrada ES module que carga `js/core/app-core.js`.
- `js/data/database.js`: apertura, migración aditiva y transacciones IndexedDB; expone operaciones genéricas para las tiendas locales.
- `js/recipes/ingredient-search.js`: normalización, extracción de requisitos y puntuación determinista de disponibilidad.
- `js/recipes/ingredient-families.js`: familias de ingredientes de «¿Qué puedo cocinar?» (cebolla picada = cebolla; tomate frito ≠ tomate triturado; pechuga ≠ alitas ≠ pollo) y separación de líneas que son listas («Tomate, cebolla y ajo»).
- `js/recipes/quantities.js`: escalado por raciones y formato de cantidades (redondeo por tramos: 130 g en vez de 130,9 g).
- `js/recipes/recipe-links.js`: ingredientes que son recetas de la colección (enlace y cantidades para obtener justo lo que se pide).
- `js/shopping/shopping-engine.js`: claves equivalentes y procedencia de ingredientes de compra; solo unifica unidades equivalentes ya conocidas.
- `js/core/early-boot.js`: script síncrono de `<head>` que fija el tema antes del primer pintado (evita parpadeos al abrir); la pantalla de entrada se muestra por CSS desde el primer pintado.
- `js/core/app-utils.js`: funciones compartidas de selección DOM, escape HTML, normalización, formato, almacenamiento de preferencias y rutas WebP.
- `js/core/app-core.js`: coordinador de la interfaz y lógica de catálogo, detalle, edición, persistencia de negocio y coordinación de compra. Conserva la lógica preexistente para reducir el riesgo de regresiones; es todavía el módulo de mayor tamaño.
- `js/integrations/github-sync.js`: cliente aislado de la API REST de GitHub. No contiene interfaz ni accede a las notas personales.
- `css/`: hojas consecutivas extraídas del CSS original; se cargan en orden numérico para preservar la cascada y la identidad visual.
- `recipes.json`, `volumes.json`: datos fuente del catálogo.
- `schemas/`: contratos JSON Schema documentados a partir de las estructuras existentes.
- `sw.js`: precaché del shell, estrategia de red con respaldo y cachés de imágenes.
- `scripts/validate_catalog.py`: validación estática del catálogo.
- `scripts/image_optimizer.py`: generación de WebP sin borrar originales.
- `.github/workflows/image-optimization.yml`: automatización de la optimización de fotografías.

Dependencias principales:

```mermaid
flowchart TD
  HTML[index.html] --> BOOT[bootstrap.js]
  HTML --> GH[js/integrations/github-sync.js]
  BOOT --> CORE[js/core/app-core.js]
  CORE --> UTIL[js/core/app-utils.js]
  CORE --> DB[(IndexedDB)]
  CORE --> CAT[recipes.json + volumes.json]
  CORE --> GH
  SW[sw.js] --> HTML
  SW --> BOOT
  SW --> CORE
  SW --> CSS[css/*.css]
  SW --> CAT
```

Orden de inicialización: el HTML carga `bootstrap.js` como módulo diferido y la integración GitHub como script clásico; al terminar el parseo, el módulo de entrada importa el núcleo. El núcleo carga el catálogo, abre IndexedDB y restaura el estado local. La base `recueil-local` se migra de forma aditiva.

## Modelo de datos

### Catálogo

`recipes.json` es un array de recetas. Los registros actuales utilizan, entre otros, `id`, `titulo`, `volumen`, `categoria`, `tipo`, `etiquetas`, `alergenos`, `descripcion`, `fecha`, `raciones`, `racionesEstimadas`, `racionesCalculadas`, `ingredientes`, `pasos`, `notas`, `imagen` e `imagenes`. Se admiten campos adicionales: no deben eliminarse al editar o validar.

Los ingredientes son objetos con campos como `cantidad`, `unidad`, `nombre`, `texto`, `grupo`, `nota`, `gusto` y `estimada`. Los marcadores de grupo pueden ser objetos sin nombre/cantidad que contienen `grupo`. Los pasos son cadenas o marcadores de grupo. No se deben aplanar estos formatos. `notas` en el catálogo son notas editoriales de la receta, no las notas privadas añadidas en Recueil 2.0.

`volumes.json` es un array de objetos `{ "n": número, "nombre": texto }`. La receta referencia el volumen mediante el número o su representación visible en ediciones locales.

Los identificadores son referencias estables. No renombrarlos manualmente: el flujo de renombrado de la aplicación actualiza las referencias relacionadas.

### IndexedDB y almacenamiento local

Base `recueil-local`, versión 3. Las tiendas existentes `recetas`, `historial`, `compra`, `meta` y `respaldos` se conservan; `notasPersonales` se añade mediante migración aditiva. Las preferencias de presentación y algunas marcas de interfaz se guardan en localStorage.

- `recetas`: modificaciones locales pendientes o restauradas, vinculadas a IDs oficiales.
- `compra`: lista de la compra y sus orígenes.
- `meta`: huellas del catálogo y metadatos de sincronización.
- `notasPersonales`: `{ id, texto, actualizado }`, con `id` igual al ID estable de receta. Es información exclusivamente local.
- `historial` y `respaldos`: tiendas preexistentes que no se eliminan durante la migración.

### Copias de seguridad

La exportación contiene `schemaVersion`, `exportedAt`, `catalogoCount`, `recetas`, `historial`, `compra`, `referencias` opcionales, `huerfanas` opcionales, `notasPersonales` e `integrity`. El campo de notas puede faltar en copias anteriores; al importarlas no se borran las notas locales existentes. Los IDs ajenos al catálogo no se convierten en nuevas recetas. La importación crea antes un respaldo automático.

La copia incluye notas privadas porque es un archivo elegido por la persona y puede contener información personal. Debe guardarse en un lugar privado.

## Persistencia, privacidad y sincronización

| Información | Local | Copia de seguridad | GitHub |
|---|---:|---:|---:|
| Catálogo y fotografías | caché/JSON | recetas y referencias | Sí |
| Ediciones locales de recetas | IndexedDB | Sí | Se publican al conectar y resolver conflictos |
| Lista de compra | IndexedDB | Sí | No |
| Notas personales por receta | IndexedDB | **Sí** | **Nunca** |
| Preferencias y marcas locales | localStorage | No todas | No |
| Token GitHub | memoria durante uso; puede guardarse cifrado en DB separada | No | Nunca se incluye en commits |

Las notas personales se leen y escriben únicamente en `notasPersonales`; no se añaden a los objetos de receta, `recipes.json`, la serialización de publicación ni las operaciones de GitHub. La sincronización existente publica recetas del catálogo, nunca la tienda `notasPersonales`. La exportación de una copia sí las incluye y la importación las restaura por ID.

## GitHub

La integración utiliza la API REST y un repositorio/rama configurados en el código de la aplicación. La persona proporciona un Fine-grained PAT con acceso mínimo al contenido del repositorio. El cliente mantiene el token en memoria durante la sesión; la interfaz existente permite conservar una credencial cifrada con AES-GCM en una base IndexedDB separada. Un token accesible a JavaScript en una aplicación estática no equivale a un secreto protegido por servidor: limita permisos y caducidad y revócalo al terminar.

Las ediciones pueden quedar locales cuando no hay conexión o credencial. La aplicación intenta publicarlas al recuperar conectividad o mediante la acción de publicación manual. Se comprueba la rama y se evitan sobrescrituras cuando se detectan conflictos. El renombrado de título puede actualizar el ID y mover una fotografía solo si se verifica que no está compartida. La eliminación de receta modifica el catálogo; las imágenes se conservan por seguridad cuando no puede demostrarse que sean eliminables. Los cambios se envían en commits atómicos y se verifican cuando es posible.

**Eliminar una receta** se hace en un único commit: quita su bloque de `recipes.json` y borra del repositorio su fotografía (el original, su WebP y su miniatura de `img/thumbs/`), salvo que otra receta utilice esa misma foto. Si otras recetas la citaban como ingrediente con `enlace`, ese campo se quita para que no quede apuntando a una receta inexistente. Tras el commit se comprueba en GitHub que los archivos ya no están, y en este dispositivo se limpian los datos locales y las copias de la caché sin conexión.

Las notas personales, lista de compra y contenido de copias de seguridad no forman parte del commit del catálogo. No sincronices ni publiques un archivo de backup si contiene información privada.

## Fotografías

Las rutas son relativas al proyecto y se registran en `imagen` o `imagenes`. El nombre del archivo no tiene por qué coincidir con el ID. Los nombres de fotografías y carpetas de volúmenes conservan sus slugs descriptivos en español porque forman parte de las rutas de datos ya publicadas; no son nombres de módulos o herramientas y traducirlos rompería referencias del catálogo. Se conservan originales JPG/JPEG/PNG y variantes WebP. La interfaz intenta servir WebP y mantiene la ruta original como alternativa. El workflow `image-optimization.yml` ejecuta `scripts/image_optimizer.py` al cambiar imágenes; el original no se elimina. El catálogo actual contiene referencias a fotografías que todavía no tienen archivo físico: son referencias pendientes, no se deben borrar automáticamente.

## Gestión de recetas

Añade recetas respetando la estructura real de los registros y usando un ID único y estable. Usa un volumen existente. Conserva marcadores `grupo`, ingredientes con `texto`, `nota`, `gusto` y `estimada`, y pasos agrupados. Edita, renombra y elimina desde la aplicación para mantener referencias, publicación y fotografía coherentes. No edites directamente los archivos de imagen ni renombres recursos sin actualizar las referencias.

## Búsqueda y escalado

La búsqueda del buscador principal mira solo el título: sin distinguir mayúsculas ni acentos, y cada palabra escrita debe ser el comienzo de alguna palabra del título (también acepta el plural: «croquetas» encuentra «Croqueta»). No tolera erratas ni mira ingredientes. No mantiene historial.

El buscador «¿Qué puedo cocinar?» usa una selección temporal en memoria. Compara nombres de ingredientes reales, normaliza acentos/espacios y un pequeño conjunto de sinónimos directos. Omite marcadores de grupo y elementos «al gusto». Los ingredientes explícitamente marcados como opcionales pesan menos en el porcentaje; los demás se consideran obligatorios. El porcentaje es la suma de pesos coincidentes dividida por el peso total de requisitos interpretables. No evalúa cantidades, densidades, sustituciones culinarias ni disponibilidad real de despensa. Las recetas sin requisitos interpretables no se consideran prueba de que se puedan cocinar.

El escalado se calcula en la vista a partir de las raciones originales. No modifica ni persiste cantidades en el catálogo. Las cantidades no numéricas y las marcadas «al gusto» no se escalan; los tiempos tampoco. Las conversiones g→kg y ml→l se aplican solo a esas unidades de masa/volumen.

### Ingredientes que son recetas (masa quebrada, guacamole, kimchi…)
Si un ingrediente es otra receta de la colección, su nombre es un enlace y, cuando la receta pide la preparación en peso o volumen (g, kg, ml, l, dl), se muestran debajo las cantidades para obtener justo esa cantidad. El enlace se resuelve así, sin tocar los datos de las recetas nuevas:

1. `enlace: "id-de-la-receta"` en el ingrediente fija el destino; `enlace: false` lo desactiva.
2. Si no hay `enlace`, el nombre del ingrediente se compara con el título (sin tildes, plurales ni paréntesis) de las recetas de los volúmenes de preparaciones base (13, 14, 16 y 17), y con los `alias` de cualquier receta. Si hay más de una coincidencia, no se enlaza.
3. `alias` en una receta (por ejemplo `["Masa quebrada"]` en la Sablée) la hace enlazable con otros nombres.
4. `aliasDulce` funciona igual, pero solo cuando la receta que cita el ingrediente es un postre (volumen 14 o categoría de postres/dulces/repostería/pastelería). Así «Masa quebrada» enlaza con la Sucrée desde una tarta dulce y con la Sablée desde una quiche. En la receta que cita, `dulce: true` o `dulce: false` fuerza el contexto.

El rendimiento de la receta enlazada es la suma de sus ingredientes (el mililitro cuenta como gramo; huevo 55 g, yema 18 g, clara 33 g; cucharadas por volumen). Si algún ingrediente con cantidad no se puede pesar (por ejemplo «1 cebolla»), no se muestra el desglose, solo el enlace. Es una aproximación: no descuenta lo que se evapora o se pierde al cocinar o freír.


## Lista de la compra

La lista existente se mantiene en IndexedDB. Añadir una receta usa las raciones elegidas en su ficha. Se agrupan únicamente coincidencias con nombre y unidad idénticos; no se convierten unidades incompatibles ni se deducen densidades. Los productos manuales se mantienen diferenciados. La lista admite marcar comprado, editar, ordenar, borrar elementos y vaciarla.

## PWA y modo offline

`manifest.webmanifest` describe la instalación. `sw.js` precarga los archivos críticos de Recueil 2.0, utiliza red primero con caché como respaldo y mantiene cachés de imágenes separadas. La caché de shell se versiona para renovar los recursos; la activación no elimina IndexedDB, localStorage ni la caché de fotografías guardadas expresamente. La primera visita offline requiere que la aplicación se haya cargado antes con conexión.

## Automatizaciones y validación del catálogo

- `scripts/validate_catalog.py`: validación estática del catálogo.
- `scripts/image_optimizer.py`: generación de WebP preservando originales.
- `.github/workflows/image-optimization.yml`: automatización de la optimización.

No se requieren pruebas automatizadas ni infraestructura de testing para ejecutar el proyecto.

## Limitaciones conocidas

- El núcleo `app-core.js` mantiene parte importante de la lógica histórica agrupada; se ha separado la entrada, utilidades y la integración externa, pero la interfaz y los flujos de edición/sincronización siguen coordinados desde el núcleo; una extracción adicional por dominios requiere una refactorización incremental cuidadosa.
- La comparación de ingredientes es nominal, no semántica: no calcula cantidades, no valida sustituciones ni interpreta todos los ingredientes compuestos.
- El porcentaje solo puede ponderar como opcional aquello que el catálogo marque explícitamente como «opcional».
- No existe servidor intermediario para proteger un PAT de una aplicación estática.
- La disponibilidad offline de fotografías depende de haberlas visitado o guardado previamente.


## Miniaturas de fotografías
Las tarjetas y listas cargan `img/thumbs/<misma ruta>.webp` (560 px de ancho, unos 26 KB) y solo la ficha abre la foto completa. Si una miniatura no existe, se usa el WebP y, en último caso, el original. `scripts/image_optimizer.py` crea la miniatura al subir una foto nueva (y las que falten al ejecutarlo a mano desde Actions); el validador ignora `img/thumbs` al contar originales y avisa de fotos sin miniatura. El service worker sirve las fotos guardadas al instante y solo las vuelve a pedir si su copia tiene más de un día.

## Familias de ingredientes («¿Qué puedo cocinar?»)
Al elegir un ingrediente se compara con la **familia** de cada ingrediente de las recetas, no con su texto exacto: «Cebolla» cubre cebolla picada, en juliana, blanca o de Fuentes, pero «Cebolla morada» y «Cebolla en polvo» son aparte. Lo mismo con tomate (natural, frito, triturado, concentrado, cherry), pollo (pollo, pechuga, muslo, contramuslo, alitas, entero, caldo), ajo, patata, huevo, harina, nata, aceite, legumbres, hierbas, etc. Las reglas están en `REGLAS` de `ingredient-families.js`: `[expresión, clave, etiqueta]`, la primera que encaja gana, y un nombre que no encaja en ninguna se deja tal cual (nunca se funde por suposición). Para añadir una familia basta con una línea nueva. Las líneas que son listas («Tomate, cebolla y ajo») se reparten en sus ingredientes. Las que dan alternativas («Tomate triturado o tomate frito», «Queso oaxaca o mozzarella») son un solo requisito que se cumple con tener cualquiera de las opciones; si una opción es sal, pimienta o agua, la línea no exige nada. No se parten las líneas que mezclan «y» con «o» ni las que tienen opciones de más de cuatro palabras.

### Qué cuenta como requisito en «¿Qué puedo cocinar?»
- Se dan por hechos **sal, pimienta y agua** (también el aceite cuando va «al gusto»): no hay que marcarlos y no aparecen como sugerencias.
- Lo marcado **«al gusto»** habla de la cantidad, no de si hace falta. Si es esencial (guindilla en la arrabbiata, mostaza, pan rallado o huevo para rebozar…) cuenta como requisito; si es un condimento o guarnición (perejil, tomillo, comino, canela, vainilla, ralladura, azúcar glas…) no bloquea. En una receta que solo lleva ingredientes «al gusto» (empanado, enharinado) todos cuentan.
- Para forzarlo en una receta concreta: `"esencial": true` o `"esencial": false` en ese ingrediente. La lista de condimentos está en `CONDIMENTO` de `ingredient-families.js`.
- Si un ingrediente es otra receta de la colección (masa quebrada), también cuenta como disponible cuando se tienen los ingredientes de esa receta.

## Recetas con varias fotografías
Si una receta tiene `imagen` e `imagenes`, la ficha las muestra como un carrusel en el sitio de la foto principal: se desliza con el dedo, tiene contador, puntos y, con ratón, flechas. `leyendas` (opcional, una por foto en el mismo orden: primero `imagen`, luego `imagenes`) rotula cada punto, por ejemplo `["Trufa", "Azafrán"]`.


## Renombrado de recetas y fotografías (transaccional)

Al editar el título de una receta, la aplicación calcula el nuevo identificador (conservando prefijos como `camposanto-`) y publica **un único commit** con:
`recipes.json` actualizado (id, rutas de foto y enlaces internos de otras recetas) y el traslado de la foto original (`.jpg/.jpeg/.png`), su `.webp` y su miniatura de `img/thumbs/`.
Nunca sobrescribe archivos (si el nombre está ocupado usa `-2`, `-3`…), no mueve fotos compartidas por varias recetas y, si la foto aún no está subida, solo cambia la ruta prevista y avisa.
Tras el commit se vuelve a leer GitHub y se comprueba que las rutas antiguas han desaparecido y las nuevas existen; si no se puede comprobar, no se da por guardado.

Las fotos que ninguna receta usa se conservan en `img/_archivo_sin_referencia/` (ver `INFORME.md` y `manifest.json` de esa carpeta); `scripts/archive_unreferenced_images.py` las analiza/archiva/restaura sin borrar nada.

Pruebas: `node --test "tests/js/*.test.js"` y `python -m unittest discover -s tests/python`.

## Compartir una receta con su foto

El botón «Compartir» de una receta usa el enlace `share/<id>.html`. Esa página lleva las etiquetas de vista previa (título, descripción y la foto de la receta) que leen WhatsApp, Telegram o iMessage, y redirige enseguida a la receta dentro de la app. Las páginas y sus imágenes de vista previa (`share/`) las genera solas el flujo «Optimizar fotografias» con `scripts/build_share_pages.py` cada vez que cambian las recetas o las fotos; no hay que tocarlas a mano. Si una receta no tiene foto, la vista previa usa el logo.

En la ficha de cada receta todas las fotos se muestran en un marco cuadrado del mismo tamaño, recortando por el centro o por el enfoque que tenga la receta (campo `imagenPosicion` de `recipes.json`, por ejemplo `"center 68%"`).

## Botón Atrás de Android y navegación

La aplicación usa el historial del navegador (`js/core/navigation-history.js`), así que el botón o gesto «Atrás» del móvil recorre la app paso a paso en lugar de sacarte de ella: receta → lista → categoría → volumen → portada. También cierra, antes que nada, lo que esté abierto encima (compra, ajustes, filtros, menú de la receta). Solo en la portada «Atrás» sale de la app, como en cualquier aplicación de Android.

- Un enlace compartido que se abre directamente en una receta crea la portada por debajo al primer toque, para que «Atrás» lleve a la lista.
- Al recargar se recupera la posición dentro de la lista.
- Pruebas: `node --test "tests/js/*.test.js"` (simulación del historial) y `python -m unittest discover -s tests/python` (incluye pruebas en un Chromium real con Playwright si está instalado: `pip install playwright && playwright install chromium`).
