# Hornea una malla base (por defecto el brazo derecho) para la web: geometría limpia, UV, línea central, línea externa,
# estaciones anatómicas y marco de la mano, en data/<parte>.json/.bin.
# Uso: MOLDEADOR_SRC_OBJ=/ruta/brazo_hbm.obj python3 herramientas/web_bake.py [--out DIR] [--parte brazo_derecho]
# El OBJ fuente (y su JSON de articulaciones <obj sin .obj>.json) lo genera herramientas/hbm_bake_blender.py desde
# Human Base Meshes (CC0); no está en el repo, el resultado sí. Sin MOLDEADOR_SRC_OBJ se rehornea la malla del repo
# con las estaciones de su meta.
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent / 'lib'))
import fit_measures as fm  # noqa: E402
import hand_measure as hm  # noqa: E402
import numpy as np  # noqa: E402
import uvfix  # noqa: E402

PARTE = sys.argv[sys.argv.index('--parte') + 1] if '--parte' in sys.argv else 'brazo_derecho'
CENTRE_STEP = fm.STEP  # cm: paso de la línea central (C, T)
MER_STEP = 0.5  # cm: paso de los conjuntos de la línea externa
MER_WINDOW = 0.3  # cm: media ventana de cada conjunto
MER_CONE_DEG = 12  # grados: apertura alrededor de la dirección externa
TIP_CLEAR = 0.05  # cm: se descartan conjuntos a esta altura de la punta del hombro
MCP_FRAC = 0.46  # fracción del largo de la mano donde están los nudillos
FUENTE = 'Human Base Meshes v1.4.1 (Blender Studio), GEO-body_male_realistic, CC0 1.0'
ESTACIONES = {'S_WR': 'muneca', 'S_EL': 'codo', 'S_AX': 'axila'}  # estación → articulación del JSON

out = pathlib.Path(sys.argv[sys.argv.index('--out') + 1]) if '--out' in sys.argv else fm.REPO / 'data'
previo = fm.REPO / 'data' / f'{PARTE}.json'
meta_previo = json.loads(previo.read_text()) if previo.exists() else {}
lado = (fm.JOINTS or {}).get('lado') or meta_previo.get('lado') or fm.LADO

V0, VT, F, FT = fm.V0, fm.VT, fm.F, fm.FT
# UV desde el OBJ fuente: astillas soldadas a su isla, borde del brazo alisado y triángulos invertidos desenredados (las
# proyecciones planas de Blender pliegan los cantos de los dedos, el borde de la tapa y la axila). La malla del repo ya
# está reparada: se rehornea tal cual (mismos bytes) y sólo se comprueba.
if fm.SRC:
    VT, FT, uv_inf = uvfix.reparar(V0, F, VT, FT)
else:
    uv_inf = dict(inicial=0, fusionadas=0, alisado_px=0, invertidos=int((uvfix.det_uv(VT, FT) <= 0).sum()))
    uv_inf['final'] = uv_inf['invertidos']
if uv_inf['final']:
    sys.exit(f'UV sin reparar: {uv_inf}')
ISLAS = uvfix.nombrar_islas(V0, F, VT, FT, lado=lado)
M = fm.measure(V0)
C, T, ss = M['C'], M['T'], M['ss']
s_v, off = M['s_v'], M['off']
tip = int(np.argmax(V0[:, 1]))
s_tip = float(s_v[tip])

# Estaciones anatómicas (s en cm desde el extremo de la mano, por la línea central): con el OBJ fuente, proyectando
# las articulaciones de su JSON; si no, las del meta ya horneado.
if fm.JOINTS:
    est = {k: round(float(fm.project(np.array([fm.JOINTS[j]]), C, T)[0][0]), 2) for k, j in ESTACIONES.items()}
else:
    est = {k: meta_previo[k] for k in ESTACIONES}
S_AX, S_EL, S_WR = est['S_AX'], est['S_EL'], est['S_WR']
assert S_WR < S_EL < S_AX < s_tip, (est, s_tip)
fuente = (fm.JOINTS or {}).get('fuente') or meta_previo.get('fuente') or FUENTE

# Conjuntos de la línea externa (misma regla que fit_measures.measure)
kp = fm.lm_pos(V0, 'ref_lateral')
_, ok_, _ = fm.project(kp[None], C, T)
od0 = ok_[0] / np.linalg.norm(ok_[0])
mer = []
for s0 in np.arange(ss[0], ss[-1] + 2, MER_STEP):
    m = np.abs(s_v - s0) < MER_WINDOW
    if m.sum() < 3:
        continue
    j = int(np.clip(round(s0 / CENTRE_STEP), 0, len(C) - 1))
    od = od0 - (od0 @ T[j]) * T[j]
    od /= np.linalg.norm(od)
    cand = np.where(m)[0]
    sc = (off[cand] @ od) / (np.linalg.norm(off[cand], axis=1) + 1e-9)
    good = cand[sc > np.cos(np.radians(MER_CONE_DEG))]
    if len(good) == 0 or V0[good].mean(0)[1] >= V0[tip, 1] - TIP_CLEAR:
        continue
    mer.append((float(s0), good.tolist()))
mer.sort(key=lambda x: -x[0])

# Marco de la mano en la muñeca
jw = int(round(S_WR / CENTRE_STEP))
wc, t = C[jw], -T[jw]
a = hm.frame(V0, wc, t)
HL0 = float(((V0 - wc) @ a).max())

# Direcciones horizontales de la vista 2D: al cruzar con Y, el signo depende del lado.
d_out = np.array([od0[0], 0.0, od0[2]])
d_out /= np.linalg.norm(d_out)
d_back = np.cross(d_out, [0.0, -1.0 if lado == 'izquierdo' else 1.0, 0.0])

meta = dict(
    part=PARTE,
    lado=lado,
    fuente=fuente,
    nV=len(V0),
    nVT=len(VT),
    nF=len(F),
    step=CENTRE_STEP,
    nC=len(C),
    s_tip=s_tip,
    tip=tip,
    S_AX=S_AX,
    S_EL=S_EL,
    S_WR=S_WR,
    hand_a=a.tolist(),
    HL0=HL0,
    mcp_frac=MCP_FRAC,
    mer_s=[m[0] for m in mer],
    mer_n=[len(m[1]) for m in mer],
    dir_outer=d_out.round(6).tolist(),
    dir_back=d_back.round(6).tolist(),
    lm={k: [int(v[0]), *[float(w) for w in v[1:4]]] for k, v in fm.LM.items()},
    centre_y=[float(y) for y in fm.CENTRE_Y],
    islas=ISLAS,
    uv_invertidos=uv_inf['invertidos'],
)
blobs = [
    ('V0', V0.astype('<f4')),
    ('VT', VT.astype('<f4')),
    ('F', F.astype('<u4')),
    ('FT', FT.astype('<u4')),
    ('sv', s_v.astype('<f4')),
    ('off', off.astype('<f4')),
    ('C', C.astype('<f4')),
    ('T', T.astype('<f4')),
    ('mer', np.concatenate([m[1] for m in mer]).astype('<u4')),
]
off_b, buf, meta['blobs'] = 0, b'', {}
for k, arr in blobs:
    b = arr.tobytes()
    meta['blobs'][k] = [off_b, arr.size, arr.dtype.str]
    buf += b
    off_b += len(b)
out.mkdir(parents=True, exist_ok=True)
(out / f'{PARTE}.bin').write_bytes(buf)
(out / f'{PARTE}.json').write_text(json.dumps(meta))
print('UV:', {k: v for k, v in uv_inf.items() if k != 'pasos'}, [(x['nombre'], x['caras']) for x in ISLAS])
print(
    f'{len(buf) / 1e6:.2f} MB  HL0 {HL0:.3f}  mer {len(mer)}  cintas base codo/muñeca/axila',
    M['tape'](S_EL),
    M['tape'](S_WR),
    M['tape'](S_AX),
)
