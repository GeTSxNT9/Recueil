# Archivo de fotografías sin referencia

Fecha: 2026-12-15. Estas fotografías originales existían en `img/` pero ninguna receta de `recipes.json` las citaba. Se han **movido** (no copiado ni borrado) a esta carpeta junto con sus WebP y miniaturas. La aplicación, el optimizador y el validador las ignoran como fotografías activas.

- Fotografías originales archivadas: **34**
- Archivos movidos (originales + WebP + miniaturas): **102**
- Idénticas byte a byte a una foto activa: **32**
- Únicas (sin copia activa): **2**

Para devolver una foto a su sitio: `python scripts/archive_unreferenced_images.py --restore img/carpeta/foto.jpg`.

| # | Foto original (ruta antigua) | Nueva ubicación | WebP | Miniatura | Idéntica a la foto activa |
|---|---|---|---|---|---|
| 1 | `img/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.jpg` | sí | sí | `img/camposanto/cazuela-de-arroz-meloso-de-pulpo.jpg` |
| 2 | `img/camposanto/camposanto-bistec-chipotle.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-bistec-chipotle.jpg` | sí | sí | `img/camposanto/quesabirrias-de-bistec-al-chipotle.jpg` |
| 3 | `img/camposanto/camposanto-carrillera-enmolada.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-carrillera-enmolada.jpg` | sí | sí | `img/camposanto/tacos-de-carrillera.jpg`, `img/camposanto/tacos-de-rabo-de-toro.jpg` |
| 4 | `img/camposanto/camposanto-chicharron-soriano.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-chicharron-soriano.jpg` | sí | sí | `img/camposanto/camposanto-guacamole-chicharron-soriano.jpg` |
| 5 | `img/camposanto/camposanto-churrasco-res-gallega.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-churrasco-res-gallega.jpg` | sí | sí | `img/camposanto/quesabirrias-de-churrasco-de-res-gallega.jpg` |
| 6 | `img/camposanto/camposanto-cochinita-pibil.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-cochinita-pibil.jpg` | sí | sí | `img/camposanto/camposanto-tacos-de-cochinita-pibil.jpg` |
| 7 | `img/camposanto/camposanto-enchiladas-rojas-suiza.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-enchiladas-rojas-suiza.jpg` | sí | sí | `img/camposanto/enchiladas-rojas.jpg` |
| 8 | `img/camposanto/camposanto-enmoladas.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-enmoladas.jpg` | sí | sí | `img/camposanto/camposanto-enchiladas-enmoladas.jpg` |
| 9 | `img/camposanto/camposanto-lomo-vaca-manzana-foie.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-lomo-vaca-manzana-foie.jpg` | sí | sí | `img/camposanto/tacos-de-lomo-de-vaca-rustido.jpg` |
| 10 | `img/camposanto/camposanto-longaniza-portobello-pera.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-longaniza-portobello-pera.jpg` | sí | sí | `img/camposanto/tacos-de-longaniza-fresca.jpg` |
| 11 | `img/camposanto/camposanto-multiquesos-polen-abejas.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-multiquesos-polen-abejas.jpg` | sí | sí | `img/camposanto/nachos-multiquesos-y-polen-de-abejas.jpg` |
| 12 | `img/camposanto/camposanto-nostalgia-quebradora.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-nostalgia-quebradora.jpg` | sí | sí | `img/camposanto/camposanto-nachos-nostalgia-quebradora.jpg` |
| 13 | `img/camposanto/camposanto-pastor-lemon-garden-chili.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-pastor-lemon-garden-chili.jpg` | sí | sí | `img/camposanto/tacos-al-pastor.jpg` |
| 14 | `img/camposanto/camposanto-pollo-tikka-masala.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-pollo-tikka-masala.jpg` | sí | sí | `img/camposanto/camposanto-quesabirrias-de-pollo-tikka-masala.jpg` |
| 15 | `img/camposanto/camposanto-quesabirrias-pollo-tikka-masala.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-quesabirrias-pollo-tikka-masala.jpg` | sí | sí | `img/camposanto/camposanto-quesabirrias-de-pollo-tikka-masala.jpg` |
| 16 | `img/camposanto/camposanto-rabo-toro-shiitake-teriyaki.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-rabo-toro-shiitake-teriyaki.jpg` | sí | sí | `img/camposanto/tacos-de-carrillera.jpg`, `img/camposanto/tacos-de-rabo-de-toro.jpg` |
| 17 | `img/camposanto/camposanto-secreto-teruel-mango-menta.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-secreto-teruel-mango-menta.jpg` | sí | sí | `img/camposanto/tacos-de-secreto.jpg` |
| 18 | `img/camposanto/camposanto-somos-bien-tradicionales.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-somos-bien-tradicionales.jpg` | sí | sí | `img/camposanto/camposanto-guacamole-somos-bien-tradicionales.jpg` |
| 19 | `img/camposanto/camposanto-sonora-pulled-pork.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-sonora-pulled-pork.jpg` | sí | sí | `img/camposanto/camposanto-nachos-sonora-pulled-pork.jpg` |
| 20 | `img/camposanto/camposanto-taco-atun-acevichado-wakame.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-taco-atun-acevichado-wakame.jpg` | sí | sí | `img/camposanto/tacos-crujientes-de-atun.jpg` |
| 21 | `img/camposanto/camposanto-taco-gobernador.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-taco-gobernador.jpg` | sí | sí | `img/camposanto/camposanto-tacos-gobernador.jpg` |
| 22 | `img/camposanto/camposanto-tacos-cochinita-pibil.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-tacos-cochinita-pibil.jpg` | sí | sí | `img/camposanto/camposanto-tacos-de-cochinita-pibil.jpg` |
| 23 | `img/camposanto/camposanto-tarta-queso-tamarindo.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-tarta-queso-tamarindo.jpg` | sí | sí | `img/camposanto/tarta-de-queso.jpg` |
| 24 | `img/camposanto/camposanto-torrija-croissant-caramelo-salado.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-torrija-croissant-caramelo-salado.jpg` | sí | sí | `img/camposanto/torrija-de-croissant.jpg` |
| 25 | `img/camposanto/quesabirria-churrasco-de-res-gallega.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirria-churrasco-de-res-gallega.jpg` | sí | sí | `img/camposanto/quesabirrias-de-churrasco-de-res-gallega.jpg` |
| 26 | `img/camposanto/quesabirrias-bistec-al-chipotle.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirrias-bistec-al-chipotle.jpg` | sí | sí | `img/camposanto/quesabirrias-de-bistec-al-chipotle.jpg` |
| 27 | `img/camposanto/quesabirrias-churrasco-de-res-gallega.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirrias-churrasco-de-res-gallega.jpg` | sí | sí | `img/camposanto/tacos-de-lomo-de-vaca-rustido.jpg` |
| 28 | `img/camposanto/quesabirrias-de-churrasco-de-res.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirrias-de-churrasco-de-res.jpg` | sí | sí | `img/camposanto/tacos-de-lomo-de-vaca-rustido.jpg` |
| 29 | `img/camposanto/taco-de-carrillera.jpg` | `img/_archivo_sin_referencia/camposanto/taco-de-carrillera.jpg` | sí | sí | `img/camposanto/tacos-de-carrillera.jpg`, `img/camposanto/tacos-de-rabo-de-toro.jpg` |
| 30 | `img/camposanto/tacos-de-bistec-al-chipotle.jpg` | `img/_archivo_sin_referencia/camposanto/tacos-de-bistec-al-chipotle.jpg` | sí | sí | `img/camposanto/quesabirrias-de-bistec-al-chipotle.jpg` |
| 31 | `img/volumen-12-empanadas-y-elaboraciones-saladas/empanada.jpg` | `img/_archivo_sin_referencia/volumen-12-empanadas-y-elaboraciones-saladas/empanada.jpg` | sí | sí | — (única) |
| 32 | `img/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.jpg` | `img/_archivo_sin_referencia/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.jpg` | sí | sí | `img/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas-de-atun.jpg` |
| 33 | `img/volumen-14-postres-y-reposteria/bizcocho-de-sifon.jpg` | `img/_archivo_sin_referencia/volumen-14-postres-y-reposteria/bizcocho-de-sifon.jpg` | sí | sí | — (única) |
| 34 | `img/volumen-14-postres-y-reposteria/pancakes-con-sifon.jpg` | `img/_archivo_sin_referencia/volumen-14-postres-y-reposteria/pancakes-con-sifon.jpg` | sí | sí | `img/volumen-17-tecnicas-decoraciones-y-preparaciones-auxiliares/pancakes-con-sifon.jpg` |

## Detalle de cada archivo movido

| Ruta antigua | Ruta nueva | Tipo | SHA-256 |
|---|---|---|---|
| `img/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.jpg` | original | `2bd8299f5615689d…` |
| `img/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.webp` | webp | `f651a4ea0d1217dd…` |
| `img/thumbs/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-arroz-pulpo-achiote-rejos-burrata.webp` | miniatura | `edf80d094e5707d2…` |
| `img/camposanto/camposanto-bistec-chipotle.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-bistec-chipotle.jpg` | original | `af8f00015ad13adf…` |
| `img/camposanto/camposanto-bistec-chipotle.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-bistec-chipotle.webp` | webp | `83e90a1447990d46…` |
| `img/thumbs/camposanto/camposanto-bistec-chipotle.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-bistec-chipotle.webp` | miniatura | `0413f0fd79686fa6…` |
| `img/camposanto/camposanto-carrillera-enmolada.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-carrillera-enmolada.jpg` | original | `b3a2a65637a5be92…` |
| `img/camposanto/camposanto-carrillera-enmolada.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-carrillera-enmolada.webp` | webp | `d00f1f594c46019e…` |
| `img/thumbs/camposanto/camposanto-carrillera-enmolada.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-carrillera-enmolada.webp` | miniatura | `56aee1e9628114a9…` |
| `img/camposanto/camposanto-chicharron-soriano.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-chicharron-soriano.jpg` | original | `f162dbfe7a077a5e…` |
| `img/camposanto/camposanto-chicharron-soriano.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-chicharron-soriano.webp` | webp | `05e94797c4e192da…` |
| `img/thumbs/camposanto/camposanto-chicharron-soriano.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-chicharron-soriano.webp` | miniatura | `a3a5a33f3c0e635d…` |
| `img/camposanto/camposanto-churrasco-res-gallega.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-churrasco-res-gallega.jpg` | original | `8e96075aa662d46d…` |
| `img/camposanto/camposanto-churrasco-res-gallega.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-churrasco-res-gallega.webp` | webp | `0abe091d4fcd969a…` |
| `img/thumbs/camposanto/camposanto-churrasco-res-gallega.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-churrasco-res-gallega.webp` | miniatura | `b27dcbdfd07abe9a…` |
| `img/camposanto/camposanto-cochinita-pibil.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-cochinita-pibil.jpg` | original | `84be77fca3f16ba2…` |
| `img/camposanto/camposanto-cochinita-pibil.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-cochinita-pibil.webp` | webp | `6deb97b1772c8b82…` |
| `img/thumbs/camposanto/camposanto-cochinita-pibil.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-cochinita-pibil.webp` | miniatura | `f5e719a5d315c257…` |
| `img/camposanto/camposanto-enchiladas-rojas-suiza.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-enchiladas-rojas-suiza.jpg` | original | `faf0e076bc418e79…` |
| `img/camposanto/camposanto-enchiladas-rojas-suiza.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-enchiladas-rojas-suiza.webp` | webp | `cffa3d32cdb8cfe3…` |
| `img/thumbs/camposanto/camposanto-enchiladas-rojas-suiza.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-enchiladas-rojas-suiza.webp` | miniatura | `13df3746b6a20c27…` |
| `img/camposanto/camposanto-enmoladas.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-enmoladas.jpg` | original | `1c3e5f38ac6142f2…` |
| `img/camposanto/camposanto-enmoladas.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-enmoladas.webp` | webp | `46c842a24db42983…` |
| `img/thumbs/camposanto/camposanto-enmoladas.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-enmoladas.webp` | miniatura | `99379efdd00677a5…` |
| `img/camposanto/camposanto-lomo-vaca-manzana-foie.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-lomo-vaca-manzana-foie.jpg` | original | `fd1e9009d4eefa94…` |
| `img/camposanto/camposanto-lomo-vaca-manzana-foie.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-lomo-vaca-manzana-foie.webp` | webp | `781653fed0b6c276…` |
| `img/thumbs/camposanto/camposanto-lomo-vaca-manzana-foie.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-lomo-vaca-manzana-foie.webp` | miniatura | `11531ab52dc0962c…` |
| `img/camposanto/camposanto-longaniza-portobello-pera.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-longaniza-portobello-pera.jpg` | original | `964c7a02d6c6b6eb…` |
| `img/camposanto/camposanto-longaniza-portobello-pera.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-longaniza-portobello-pera.webp` | webp | `7c695143137cf916…` |
| `img/thumbs/camposanto/camposanto-longaniza-portobello-pera.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-longaniza-portobello-pera.webp` | miniatura | `faff90681dc9c9ac…` |
| `img/camposanto/camposanto-multiquesos-polen-abejas.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-multiquesos-polen-abejas.jpg` | original | `50cc13fa0cb7fe2a…` |
| `img/camposanto/camposanto-multiquesos-polen-abejas.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-multiquesos-polen-abejas.webp` | webp | `b848298a2c439364…` |
| `img/thumbs/camposanto/camposanto-multiquesos-polen-abejas.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-multiquesos-polen-abejas.webp` | miniatura | `4707fbea899250a2…` |
| `img/camposanto/camposanto-nostalgia-quebradora.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-nostalgia-quebradora.jpg` | original | `e36144a3e27f3799…` |
| `img/camposanto/camposanto-nostalgia-quebradora.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-nostalgia-quebradora.webp` | webp | `aeb57148c251492d…` |
| `img/thumbs/camposanto/camposanto-nostalgia-quebradora.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-nostalgia-quebradora.webp` | miniatura | `12aa5c5015ca7d88…` |
| `img/camposanto/camposanto-pastor-lemon-garden-chili.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-pastor-lemon-garden-chili.jpg` | original | `15445d488f9ceacd…` |
| `img/camposanto/camposanto-pastor-lemon-garden-chili.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-pastor-lemon-garden-chili.webp` | webp | `8830776bfb920e6a…` |
| `img/thumbs/camposanto/camposanto-pastor-lemon-garden-chili.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-pastor-lemon-garden-chili.webp` | miniatura | `72f05d48a1bfd34c…` |
| `img/camposanto/camposanto-pollo-tikka-masala.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-pollo-tikka-masala.jpg` | original | `a540af05b4b9daab…` |
| `img/camposanto/camposanto-pollo-tikka-masala.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-pollo-tikka-masala.webp` | webp | `ede65354453f09c7…` |
| `img/thumbs/camposanto/camposanto-pollo-tikka-masala.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-pollo-tikka-masala.webp` | miniatura | `32a0e2abd1635e12…` |
| `img/camposanto/camposanto-quesabirrias-pollo-tikka-masala.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-quesabirrias-pollo-tikka-masala.jpg` | original | `a540af05b4b9daab…` |
| `img/camposanto/camposanto-quesabirrias-pollo-tikka-masala.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-quesabirrias-pollo-tikka-masala.webp` | webp | `ede65354453f09c7…` |
| `img/thumbs/camposanto/camposanto-quesabirrias-pollo-tikka-masala.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-quesabirrias-pollo-tikka-masala.webp` | miniatura | `32a0e2abd1635e12…` |
| `img/camposanto/camposanto-rabo-toro-shiitake-teriyaki.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-rabo-toro-shiitake-teriyaki.jpg` | original | `b3a2a65637a5be92…` |
| `img/camposanto/camposanto-rabo-toro-shiitake-teriyaki.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-rabo-toro-shiitake-teriyaki.webp` | webp | `d00f1f594c46019e…` |
| `img/thumbs/camposanto/camposanto-rabo-toro-shiitake-teriyaki.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-rabo-toro-shiitake-teriyaki.webp` | miniatura | `56aee1e9628114a9…` |
| `img/camposanto/camposanto-secreto-teruel-mango-menta.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-secreto-teruel-mango-menta.jpg` | original | `685f545292476191…` |
| `img/camposanto/camposanto-secreto-teruel-mango-menta.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-secreto-teruel-mango-menta.webp` | webp | `b7fab7c494f5db89…` |
| `img/thumbs/camposanto/camposanto-secreto-teruel-mango-menta.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-secreto-teruel-mango-menta.webp` | miniatura | `ba069c50296cbe0b…` |
| `img/camposanto/camposanto-somos-bien-tradicionales.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-somos-bien-tradicionales.jpg` | original | `16da746d6fd99615…` |
| `img/camposanto/camposanto-somos-bien-tradicionales.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-somos-bien-tradicionales.webp` | webp | `b8195b48869653de…` |
| `img/thumbs/camposanto/camposanto-somos-bien-tradicionales.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-somos-bien-tradicionales.webp` | miniatura | `16f4d851e67c6765…` |
| `img/camposanto/camposanto-sonora-pulled-pork.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-sonora-pulled-pork.jpg` | original | `0ae2794af2a1437d…` |
| `img/camposanto/camposanto-sonora-pulled-pork.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-sonora-pulled-pork.webp` | webp | `42e978c12691fa23…` |
| `img/thumbs/camposanto/camposanto-sonora-pulled-pork.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-sonora-pulled-pork.webp` | miniatura | `c6eeb8a2dd297dab…` |
| `img/camposanto/camposanto-taco-atun-acevichado-wakame.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-taco-atun-acevichado-wakame.jpg` | original | `26d1208cd4e0a7f9…` |
| `img/camposanto/camposanto-taco-atun-acevichado-wakame.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-taco-atun-acevichado-wakame.webp` | webp | `a55813eea74648d8…` |
| `img/thumbs/camposanto/camposanto-taco-atun-acevichado-wakame.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-taco-atun-acevichado-wakame.webp` | miniatura | `d4ebac4ae81d1cc5…` |
| `img/camposanto/camposanto-taco-gobernador.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-taco-gobernador.jpg` | original | `1239440388cfabb7…` |
| `img/camposanto/camposanto-taco-gobernador.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-taco-gobernador.webp` | webp | `eb434094fd6d6aaf…` |
| `img/thumbs/camposanto/camposanto-taco-gobernador.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-taco-gobernador.webp` | miniatura | `08e5819ff6e1ab1a…` |
| `img/camposanto/camposanto-tacos-cochinita-pibil.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-tacos-cochinita-pibil.jpg` | original | `84be77fca3f16ba2…` |
| `img/camposanto/camposanto-tacos-cochinita-pibil.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-tacos-cochinita-pibil.webp` | webp | `6deb97b1772c8b82…` |
| `img/thumbs/camposanto/camposanto-tacos-cochinita-pibil.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-tacos-cochinita-pibil.webp` | miniatura | `f5e719a5d315c257…` |
| `img/camposanto/camposanto-tarta-queso-tamarindo.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-tarta-queso-tamarindo.jpg` | original | `1ad233b372075483…` |
| `img/camposanto/camposanto-tarta-queso-tamarindo.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-tarta-queso-tamarindo.webp` | webp | `c7befa82d08202cf…` |
| `img/thumbs/camposanto/camposanto-tarta-queso-tamarindo.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-tarta-queso-tamarindo.webp` | miniatura | `0d5d8c44d3a8a9b2…` |
| `img/camposanto/camposanto-torrija-croissant-caramelo-salado.jpg` | `img/_archivo_sin_referencia/camposanto/camposanto-torrija-croissant-caramelo-salado.jpg` | original | `da5b6c3031311b61…` |
| `img/camposanto/camposanto-torrija-croissant-caramelo-salado.webp` | `img/_archivo_sin_referencia/camposanto/camposanto-torrija-croissant-caramelo-salado.webp` | webp | `b292f352c27f885a…` |
| `img/thumbs/camposanto/camposanto-torrija-croissant-caramelo-salado.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/camposanto-torrija-croissant-caramelo-salado.webp` | miniatura | `a442805c0990a085…` |
| `img/camposanto/quesabirria-churrasco-de-res-gallega.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirria-churrasco-de-res-gallega.jpg` | original | `8e96075aa662d46d…` |
| `img/camposanto/quesabirria-churrasco-de-res-gallega.webp` | `img/_archivo_sin_referencia/camposanto/quesabirria-churrasco-de-res-gallega.webp` | webp | `0abe091d4fcd969a…` |
| `img/thumbs/camposanto/quesabirria-churrasco-de-res-gallega.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/quesabirria-churrasco-de-res-gallega.webp` | miniatura | `b27dcbdfd07abe9a…` |
| `img/camposanto/quesabirrias-bistec-al-chipotle.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirrias-bistec-al-chipotle.jpg` | original | `af8f00015ad13adf…` |
| `img/camposanto/quesabirrias-bistec-al-chipotle.webp` | `img/_archivo_sin_referencia/camposanto/quesabirrias-bistec-al-chipotle.webp` | webp | `83e90a1447990d46…` |
| `img/thumbs/camposanto/quesabirrias-bistec-al-chipotle.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/quesabirrias-bistec-al-chipotle.webp` | miniatura | `0413f0fd79686fa6…` |
| `img/camposanto/quesabirrias-churrasco-de-res-gallega.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirrias-churrasco-de-res-gallega.jpg` | original | `fd1e9009d4eefa94…` |
| `img/camposanto/quesabirrias-churrasco-de-res-gallega.webp` | `img/_archivo_sin_referencia/camposanto/quesabirrias-churrasco-de-res-gallega.webp` | webp | `781653fed0b6c276…` |
| `img/thumbs/camposanto/quesabirrias-churrasco-de-res-gallega.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/quesabirrias-churrasco-de-res-gallega.webp` | miniatura | `11531ab52dc0962c…` |
| `img/camposanto/quesabirrias-de-churrasco-de-res.jpg` | `img/_archivo_sin_referencia/camposanto/quesabirrias-de-churrasco-de-res.jpg` | original | `fd1e9009d4eefa94…` |
| `img/camposanto/quesabirrias-de-churrasco-de-res.webp` | `img/_archivo_sin_referencia/camposanto/quesabirrias-de-churrasco-de-res.webp` | webp | `781653fed0b6c276…` |
| `img/thumbs/camposanto/quesabirrias-de-churrasco-de-res.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/quesabirrias-de-churrasco-de-res.webp` | miniatura | `11531ab52dc0962c…` |
| `img/camposanto/taco-de-carrillera.jpg` | `img/_archivo_sin_referencia/camposanto/taco-de-carrillera.jpg` | original | `b3a2a65637a5be92…` |
| `img/camposanto/taco-de-carrillera.webp` | `img/_archivo_sin_referencia/camposanto/taco-de-carrillera.webp` | webp | `71086fa89f01cdbc…` |
| `img/thumbs/camposanto/taco-de-carrillera.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/taco-de-carrillera.webp` | miniatura | `56aee1e9628114a9…` |
| `img/camposanto/tacos-de-bistec-al-chipotle.jpg` | `img/_archivo_sin_referencia/camposanto/tacos-de-bistec-al-chipotle.jpg` | original | `af8f00015ad13adf…` |
| `img/camposanto/tacos-de-bistec-al-chipotle.webp` | `img/_archivo_sin_referencia/camposanto/tacos-de-bistec-al-chipotle.webp` | webp | `83e90a1447990d46…` |
| `img/thumbs/camposanto/tacos-de-bistec-al-chipotle.webp` | `img/_archivo_sin_referencia/thumbs/camposanto/tacos-de-bistec-al-chipotle.webp` | miniatura | `0413f0fd79686fa6…` |
| `img/volumen-12-empanadas-y-elaboraciones-saladas/empanada.jpg` | `img/_archivo_sin_referencia/volumen-12-empanadas-y-elaboraciones-saladas/empanada.jpg` | original | `e877d414e12557f2…` |
| `img/thumbs/volumen-12-empanadas-y-elaboraciones-saladas/empanada.webp` | `img/_archivo_sin_referencia/thumbs/volumen-12-empanadas-y-elaboraciones-saladas/empanada.webp` | miniatura | `75fcabcbc35524f7…` |
| `img/volumen-12-empanadas-y-elaboraciones-saladas/empanada.webp` | `img/_archivo_sin_referencia/volumen-12-empanadas-y-elaboraciones-saladas/empanada.webp` | webp | `c2a4d6c5e660decf…` |
| `img/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.jpg` | `img/_archivo_sin_referencia/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.jpg` | original | `9e4f6a01b1d9ed99…` |
| `img/thumbs/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.webp` | `img/_archivo_sin_referencia/thumbs/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.webp` | miniatura | `3aabd7be9750ba32…` |
| `img/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.webp` | `img/_archivo_sin_referencia/volumen-12-empanadas-y-elaboraciones-saladas/empanadillas.webp` | webp | `8ba393c1062a26a7…` |
| `img/volumen-14-postres-y-reposteria/bizcocho-de-sifon.jpg` | `img/_archivo_sin_referencia/volumen-14-postres-y-reposteria/bizcocho-de-sifon.jpg` | original | `603ae545a55608b5…` |
| `img/thumbs/volumen-14-postres-y-reposteria/bizcocho-de-sifon.webp` | `img/_archivo_sin_referencia/thumbs/volumen-14-postres-y-reposteria/bizcocho-de-sifon.webp` | miniatura | `f61bf1f0ccbf78ea…` |
| `img/volumen-14-postres-y-reposteria/bizcocho-de-sifon.webp` | `img/_archivo_sin_referencia/volumen-14-postres-y-reposteria/bizcocho-de-sifon.webp` | webp | `103a1085b0d5fa45…` |
| `img/volumen-14-postres-y-reposteria/pancakes-con-sifon.jpg` | `img/_archivo_sin_referencia/volumen-14-postres-y-reposteria/pancakes-con-sifon.jpg` | original | `746c4416395e28f7…` |
| `img/thumbs/volumen-14-postres-y-reposteria/pancakes-con-sifon.webp` | `img/_archivo_sin_referencia/thumbs/volumen-14-postres-y-reposteria/pancakes-con-sifon.webp` | miniatura | `6b61a67429294962…` |
| `img/volumen-14-postres-y-reposteria/pancakes-con-sifon.webp` | `img/_archivo_sin_referencia/volumen-14-postres-y-reposteria/pancakes-con-sifon.webp` | webp | `3afdc5d9d05406f8…` |
