# Herramientas (Python)

No hacen falta para usar la web; sirven para regenerar la malla base y comprobar las exportaciones.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -r herramientas/requirements.txt
```

| Script | Qué hace |
|---|---|
| `hbm_bake_blender.py` | Se ejecuta en Blender 4.2 LTS: corta el brazo derecho de Human Base Meshes v1.4.1 (CC0) por la axila, lo pone vertical, cierra el hombro, hace UV nuevas y escribe `brazo_hbm.obj` y, al lado, `brazo_hbm.json` (articulaciones). No está en la CI ni lo revisa ruff. |
| `web_bake.py` | Hornea `data/brazo_derecho.json/.bin` desde un OBJ fuente (`MOLDEADOR_SRC_OBJ=/ruta/al.obj`). Con el JSON de articulaciones al lado calcula las estaciones (muñeca, codo, axila), el punto lateral `lm` y el tramo `centre_y`; sin él, los toma del meta ya horneado. `--parte` para otras partes, `--out DIR` para otra carpeta. El OBJ fuente no se publica. |
| `web_check.py OBJ.zip modelo.usdz` | Comprobación independiente de un OBJ/USDZ exportado por la web (medidas, topología, alineación del ZIP). Usa la malla base del repo. |
| `split_layers.py textura.png salida/` | Separa una textura pintada en piel (solo islas UV) y capa de tatuaje. |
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

`lib/` contiene los módulos compartidos (`fit_measures`, `hand_measure`, `objio`). `fit_measures` toma del meta horneado
el punto de referencia lateral (`lm: {"ref_lateral": [cara, w0, w1, w2]}`) y el tramo de la línea central
(`centre_y: [y0, y1]`; por defecto `ymin + 0,25·alto … ymax − 0,063·alto`).
