# Herramientas (Python)

No hacen falta para usar la web; sirven para regenerar la malla base y comprobar las exportaciones.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r herramientas/requirements.txt
```

| Script | Qué hace |
|---|---|
| `hbm_bake_blender.py` | Se ejecuta en Blender 4.2 LTS: corta el brazo derecho de Human Base Meshes v1.4.1 (CC0) por la axila, lo pone vertical, cierra el hombro, hace UV nuevas y escribe `brazo_hbm.obj` y, al lado, `brazo_hbm.json` (articulaciones). No está en la CI ni lo revisa ruff. |
| `web_bake.py` | Hornea `data/brazo_derecho.json/.bin` desde un OBJ fuente (`MOLDEADOR_SRC_OBJ=/ruta/al.obj`). Con el JSON de articulaciones al lado calcula las estaciones (muñeca, codo, axila), el punto lateral `lm` y el tramo `centre_y`; sin él, los toma del meta ya horneado. Desde el OBJ repara las UV con `lib/uvfix.py` (astillas, borde, triángulos invertidos; para si queda alguno) y nombra las islas (`islas` en el meta: Brazo, Tapa del hombro, Dorso de la mano, Palma, con caja y punto de etiqueta). Sin `MOLDEADOR_SRC_OBJ` rehornea la malla del repo tal cual (mismos bytes). `--parte` para otras partes, `--out DIR` para otra carpeta. El OBJ fuente no se publica. |
| `web_check.py OBJ.zip modelo.usdz` | Comprobación independiente de un OBJ/USDZ exportado por la web (medidas, topología, alineación del ZIP). Usa la malla base del repo. |
| `split_layers.py textura.png salida/` | Separa una textura pintada en piel (solo islas UV, sangrado de 8 px con borde suave) y capa de tatuaje; la máscara de islas lleva alfa suave en el contorno. |
| `usdz_writer.py` | Escritor USDZ con `pxr` (referencia). |
| `version_sw.py` | Sube la versión de caché (`?v=N` y `moldeador-vN`) en todos los archivos a la vez y guarda el hash en `.version_hash`; `--check` falla si cambió algo sin subir la versión. |
| `check_csp.py` | Comprueba que el sha256 de la CSP coincide con el importmap de `index.html`. |

## Regenerar la malla base

```bash
# 1. Blender (el bundle se descarga de blender.org; no se redistribuye):
#    https://download.blender.org/demo/asset-bundles/human-base-meshes/human-base-meshes-bundle-v1.4.1.zip
HBM_BUNDLE=/ruta/human_base_meshes_bundle.blend \
  blender -b --factory-startup --python herramientas/hbm_bake_blender.py -- /tmp/brazo_hbm.obj
# 2. Horneado para la web (lee /tmp/brazo_hbm.json para las estaciones):
MOLDEADOR_SRC_OBJ=/tmp/brazo_hbm.obj python3 herramientas/web_bake.py
```

`lib/` contiene los módulos compartidos (`fit_measures`, `hand_measure`, `objio`, `uvfix`). `uvfix` (v17): islas UV por
componentes conexos de FT, fusión de islas sueltas, alisado seguro del borde (Taubin con las esquinas fijas; cede donde
invertiría un triángulo o juntaría dos dedos), desenredado de triángulos invertidos (Tutte local con pesos de valor medio en
anillos crecientes; el borde puede deslizar) y lazos de contorno. Con el OBJ de Blender v17: 193 triángulos invertidos o
nulos y 1 astilla → 0. `fit_measures` redondea el OBJ fuente a float32, como el `.bin`, para que hornear desde el OBJ y
medir la malla del repo den lo mismo.

`hbm_bake_blender.py` (v17) hace UV explícitas: manga cilíndrica del brazo cortada por la línea medial, muñeca por un corte
real, tapa en su plano y dorso/palma proyectados sobre el plano de la mano; `HBM_TOP_CUT` (m sobre el centro del hombro,
0,05 por defecto) recorta la cúpula: con 5 cm el deltoides útil para un 8 × 10 empieza ≈ 1 cm más abajo que en v16
(conviene probar un valor mayor). `fit_measures` toma del meta horneado
el punto de referencia lateral (`lm: {"ref_lateral": [cara, w0, w1, w2]}`) y el tramo de la línea central
(`centre_y: [y0, y1]`; por defecto `ymin + 0,25·alto … ymax − 0,063·alto`).
