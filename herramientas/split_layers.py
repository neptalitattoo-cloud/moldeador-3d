# Separa una textura de referencia en: piel limpia (solo dentro de las islas UV + sangrado) y capa de tatuaje (tinta, transparente fuera)
import sys

sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parent / 'lib'))
import json
import os
from argparse import ArgumentParser

import fit_measures as fm
import numpy as np
import uvfix
from PIL import Image, ImageDraw
from scipy import ndimage as ndi

# Uso: python3 herramientas/split_layers.py [--lado izquierdo] textura_pintada.png carpeta_salida/
# (usa los UV de la malla base del repo)
parser = ArgumentParser(description='Separa la piel y la tinta de una textura pintada sobre el UV del brazo indicado.')
parser.add_argument('textura')
parser.add_argument('salida')
parser.add_argument('--lado', choices=fm.LADOS, default='derecho')
args = parser.parse_args()
SRC, OUT = args.textura, os.path.join(args.salida, '')
os.makedirs(OUT, exist_ok=True)
_, VT, _, FT, meta = fm.load_base(lado=args.lado)
im = np.asarray(Image.open(SRC).convert('RGB')).astype(np.float64)
H, W, _ = im.shape
# 1) máscara de islas UV con alfa suave en el contorno: triángulos dibujados a SS× y reducidos con media de caja
#    (cobertura de cada píxel), sin escalones de una máscara binaria
SS = 4 if W * H <= 2048 * 2048 else 2
m = Image.new('L', (W * SS, H * SS), 0)
d = ImageDraw.Draw(m)
for t in FT:
    d.polygon([(VT[i, 0] * W * SS, (1 - VT[i, 1]) * H * SS) for i in t], fill=255)
cov = np.asarray(m.resize((W, H), Image.Resampling.BOX)).astype(np.float64) / 255
del m, d
isl = cov >= 0.5
Image.fromarray(np.round(cov * 255).astype(np.uint8)).save(OUT + 'mascara_islas_uv.png')
# 2) color de piel = mediana en las manos (sin tinta)
hsv = np.asarray(Image.open(SRC).convert('RGB').convert('HSV')).astype(float)
# manos = islas «dorso» y «palma» del meta horneado (antes «u > 0,48», que sólo valía para el atlas anterior a v17)
_, lab = uvfix.islas(FT, len(VT))
meta_islas = meta.get('islas', [])
de_mano = {lab[x['cara']] for x in meta_islas if x['clave'] in ('dorso', 'palma')}
mm = Image.new('L', (W, H), 0)
dm = ImageDraw.Draw(mm)
for f in np.nonzero(np.isin(lab, list(de_mano)))[0]:
    dm.polygon([(VT[i, 0] * W, (1 - VT[i, 1]) * H) for i in FT[f]], fill=255)
hand = isl & (np.asarray(mm) > 0) if de_mano else isl.copy()
skin = np.median(im[hand], axis=0)
print('piel', skin)
# 3) marcas guía magenta/amarillo (saturadas y de tono distinto a la piel)
hue = hsv[..., 0] * 360 / 255
sat = hsv[..., 1] / 255
val = hsv[..., 2] / 255
skin_h = np.median(hue[hand])
dh = np.minimum(np.abs(hue - skin_h), 360 - np.abs(hue - skin_h))
guide = (sat > 0.35) & (val > 0.45) & (dh > 22)
guide = ndi.binary_dilation(guide, iterations=2)
print('pix guía', guide.sum())
# 4) alfa de tinta: proyección sobre la recta piel→negro; color de tinta por desmezcla
s = skin
a = 1 - (im @ s) / (s @ s)
a = np.clip(a, 0, 1)
a[a < 0.04] = 0
a[guide] = 0
inside = ndi.binary_dilation(isl, iterations=4)
a[~inside] = 0
ink = np.where(a[..., None] > 1e-3, (im - (1 - a[..., None]) * s) / np.maximum(a[..., None], 1e-3), 0)
ink = np.clip(ink, 0, 255)
tat = np.dstack([ink, a * 255]).round().astype(np.uint8)
tat[a == 0] = 0
Image.fromarray(tat, 'RGBA').save(OUT + 'tatuaje_capa.png', optimize=True)
# 5) piel limpia con sangrado de BLEED px, transparente fuera: alfa = cobertura dentro y, fuera, una rampa de 1 px a
#    BLEED px de la isla (distancia euclídea): borde suave en vez de la dilatación en escalera
BLEED = 8
dist = ndi.distance_transform_edt(~isl)
alpha = np.maximum(cov, np.clip(BLEED + 0.5 - dist, 0, 1))
sk = np.zeros((H, W, 4), np.uint8)
sk[..., :3] = np.round(s).astype(np.uint8)
sk[..., 3] = np.round(alpha * 255).astype(np.uint8)
sk[sk[..., 3] == 0] = 0
Image.fromarray(sk, 'RGBA').save(OUT + 'piel_base.png', optimize=True)
# 6) control: piel ⊕ tatuaje vs original (dentro de islas, sin guías)
comp = sk[..., :3] * (1 - a[..., None]) + ink * a[..., None]
err = np.abs(comp - im)[isl & ~guide]
print('error recomposición medio %.2f  p99 %.1f' % (err.mean(), np.percentile(err, 99)))
Image.fromarray(np.clip(comp, 0, 255).astype(np.uint8)).save(OUT + '_control_recompuesto.png')
json.dump(
    dict(skin=s.tolist(), guide_px=int(guide.sum()), err_mean=float(err.mean()), err_p99=float(np.percentile(err, 99))),
    open(OUT + '_split.json', 'w'),
)
