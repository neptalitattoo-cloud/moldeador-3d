# Avisos de terceros / Third-party notices

Los archivos de `vendor/` son copias sin modificar de bibliotecas de terceros, distribuidas bajo la licencia MIT.

| Archivo | Proyecto | Versión | Licencia | Copyright |
|---|---|---|---|---|
| `three.module.min.js` | [three.js](https://github.com/mrdoob/three.js) | r170 | MIT | Copyright © 2010-2024 three.js authors |
| `OrbitControls.js` | [three.js](https://github.com/mrdoob/three.js) (`examples/jsm/controls`) | r170 | MIT | Copyright © 2010-2024 three.js authors |
| `fflate.js` | [fflate](https://github.com/101arrowz/fflate) | — | MIT | Copyright (c) 2026 Arjun Barrett |

## Malla base: `data/brazo_derecho.json` y `data/brazo_derecho.bin`

- **Origen**: «Human Base Meshes» v1.4.1, de Blender Studio y colaboradores; malla «Body Male - Realistic»
  (objeto `GEO-body_male_realistic`), autor Dan Ulrich.
- **Licencia**: **CC0 1.0 Universal** (dominio público), https://creativecommons.org/publicdomain/zero/1.0/.
  La página https://www.blender.org/download/demo-files/ lo indica como «CC0» (actualizada el 20 de enero de 2025) y la
  metadata del asset dentro del `.blend` dice `CC0`.
- **Descarga**: https://download.blender.org/demo/asset-bundles/human-base-meshes/human-base-meshes-bundle-v1.4.1.zip
  (sha256 `811f43accbb31a88266d932f8f5563b2d13586fca0ba2693aad1f5fe582b3515`).
- **Obra derivada**: `data/brazo_derecho.*` es el brazo derecho de esa malla, cortado por la axila, girado a vertical,
  con una tapa en el hombro y UV nuevas, horneado con `herramientas/hbm_bake_blender.py` y `herramientas/web_bake.py`.
  El bundle original no se redistribuye en este repositorio.

CC0 no obliga a citar la fuente; se indica por transparencia.

## The MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
