# Medición de la malla base (Python, independiente de la web). Sin rutas absolutas:
# por defecto lee la malla base horneada del repo (data/brazo_derecho.json/.bin) y toma de su meta el punto de
# referencia lateral (lm) y el tramo de la línea central (centre_y); para hornear desde un OBJ fuente, define
# MOLDEADOR_SRC_OBJ=/ruta/al/brazo.obj antes de importar (si a su lado hay <brazo>.json con las articulaciones,
# el punto lateral sale de ellas).
import json
import os
import pathlib

import numpy as np
from objio import load_obj
from scipy.spatial import ConvexHull, cKDTree

REPO = pathlib.Path(__file__).resolve().parents[2]
LADOS = ('derecho', 'izquierdo')


def mirror_base(meta, arrays):
    """Espejo sagital de la base, con orientación de caras y UV equivalente a la web."""
    lado = 'derecho' if meta['lado'] == 'izquierdo' else 'izquierdo'
    ref = [-1, 1, 1]
    out = dict(meta, lado=lado, part=f'brazo_{lado}')
    for k in ('hand_a', 'dir_outer', 'dir_back'):
        # La espalda conserva su sentido anatómico al reflejar la base.
        out[k] = (np.array(meta[k]) * ref).tolist()
    if 'lm' in meta:
        out['lm'] = {k: [f, a, c, b] for k, (f, a, b, c) in meta['lm'].items()}
    if 'islas' in meta:
        out['islas'] = []
        for isla in meta['islas']:
            u0, v0, u1, v1 = isla['caja']
            u, v = isla['etiqueta']
            out['islas'].append(dict(isla, caja=[1 - u1, v0, 1 - u0, v1], etiqueta=[1 - u, v]))
    B = dict(arrays)
    for k in ('V0', 'off', 'C', 'T'):
        B[k] = B[k].copy()
        B[k][:, 0] *= -1
    for k in ('F', 'FT'):
        B[k] = B[k][:, [0, 2, 1]]
    B['VT'] = B['VT'].astype(np.float64)
    B['VT'][:, 0] = 1 - B['VT'][:, 0]
    return out, B


def load_base_arrays(data=REPO / 'data' / 'brazo_derecho', *, lado=None):
    meta = json.loads(pathlib.Path(f'{data}.json').read_text())
    raw = pathlib.Path(f'{data}.bin').read_bytes()
    arrays = {k: np.frombuffer(raw, dtype=dt, count=n, offset=off) for k, (off, n, dt) in meta['blobs'].items()}
    for k in ('V0', 'off', 'C', 'T', 'F', 'FT'):
        arrays[k] = arrays[k].reshape(-1, 3)
    arrays['VT'] = arrays['VT'].reshape(-1, 2)
    if lado is not None and lado not in LADOS:
        raise ValueError(f'Lado desconocido: {lado}')
    return mirror_base(meta, arrays) if lado and lado != meta['lado'] else (meta, arrays)


def load_base(data=REPO / 'data' / 'brazo_derecho', *, lado=None):
    meta, arrays = load_base_arrays(data, lado=lado)

    return (
        arrays['V0'].astype(np.float64),
        arrays['VT'].astype(np.float64),
        arrays['F'].astype(np.int64),
        arrays['FT'].astype(np.int64),
        meta,
    )


SRC = os.environ.get('MOLDEADOR_SRC_OBJ')
STEP = 0.25  # cm: paso de la línea central
# Rango por defecto de la línea central (fracciones del alto de la malla): reproduce el -17..30 de la malla anterior.
CENTRE_FRAC = (0.25, 0.063)


def joints_path(src):
    """JSON de articulaciones junto al OBJ fuente: <obj sin .obj>.json (hombro, codo, muñeca, axila, lado)."""
    p = pathlib.Path(src)
    return p.with_suffix('.json') if p.suffix.lower() == '.obj' else pathlib.Path(f'{p}.json')


def load_joints(src):
    p = joints_path(src)
    return json.loads(p.read_text()) if p.exists() else None


def default_centre_y(V):
    y0, y1 = float(V[:, 1].min()), float(V[:, 1].max())
    h = y1 - y0
    return [round(y0 + CENTRE_FRAC[0] * h, 3), round(y1 - CENTRE_FRAC[1] * h, 3)]


def lateral_ref(V, F, joints=None, lado='derecho'):
    """Punto de referencia lateral [cara, w0, w1, w2]: la cara más lateral (x mínima en el brazo derecho, máxima en el
    izquierdo) a media altura del brazo (entre codo y hombro; sin articulaciones, al 75 % del alto)."""
    if joints:
        y_mid = (joints['codo'][1] + joints['hombro'][1]) / 2
    else:
        y_mid = V[:, 1].min() + 0.75 * np.ptp(V[:, 1])
    cen = V[F].mean(1)
    band = np.abs(cen[:, 1] - y_mid) < 0.5
    sign = 1 if lado == 'derecho' else -1
    cand = np.where(band)[0]
    i = int(cand[np.argmin(sign * cen[cand, 0])])
    return [i, 1 / 3, 1 / 3, 1 / 3]


if SRC:
    V0, VT, F, FT = load_obj(SRC)
    # con la precisión del .bin (float32): hornear desde el OBJ y medir la malla del repo dan lo mismo (con cortes por
    # planos hay anillos de vértices a la misma altura y un redondeo distinto los pasaría de una rodaja a otra)
    V0, VT = V0.astype(np.float32).astype(np.float64), VT.astype(np.float32).astype(np.float64)
    JOINTS = load_joints(SRC)
    _META = None
else:
    V0, VT, F, FT, _META = load_base()
    JOINTS = None
LADO = (_META or {}).get('lado') or (JOINTS or {}).get('lado') or 'derecho'
# Puntos de referencia como [cara, w0, w1, w2] (baricéntricas): del meta horneado o, desde el OBJ fuente, por geometría.
LM = (_META or {}).get('lm') or {'ref_lateral': lateral_ref(V0, F, JOINTS, LADO)}
# Tramo en y (cm) donde se ajusta la línea central; fuera de él se extrapola en línea recta.
CENTRE_Y = list((_META or {}).get('centre_y') or default_centre_y(V0))


def lm_pos(V, k, *, caras=F, lm=LM):
    i, *w = lm[k]
    return (V[caras[int(i)]] * np.array(w)[:, None]).sum(0)


def centre_y_for(V):
    """Tramo de la línea central para la malla V: el del meta, llevado proporcionalmente al alto de V (en la malla
    base es el mismo; en una malla moldeada más corta o más larga sigue cayendo entre la muñeca y el hombro)."""
    y0, y1 = float(V0[:, 1].min()), float(V0[:, 1].max())
    v0, v1 = float(V[:, 1].min()), float(V[:, 1].max())
    if abs(v0 - y0) < 1e-6 and abs(v1 - y1) < 1e-6:
        return list(CENTRE_Y)
    k = (v1 - v0) / (y1 - y0)
    return [v1 - (y1 - c) * k for c in CENTRE_Y]


def centreline(V, centre_y=None):
    y = V[:, 1]
    ya, yb = centre_y or centre_y_for(V)
    ys = np.arange(ya, yb + 0.01, 1.0)
    Cs = np.array([V[np.abs(y - y0) < 0.3].mean(0) for y0 in ys])
    px = np.polyfit(ys, Cs[:, 0], 3)
    pz = np.polyfit(ys, Cs[:, 2], 3)

    def cxz(yy):
        yc = np.clip(yy, ya, yb)
        ex = yy - yc
        dx = np.polyval(np.polyder(px), yc)
        dz = np.polyval(np.polyder(pz), yc)
        return np.polyval(px, yc) + dx * ex, np.polyval(pz, yc) + dz * ex

    yy = np.arange(y.min() - 3, y.max() + 3, 0.05)
    x, z = cxz(yy)
    C = np.c_[x, yy, z]
    seg = np.linalg.norm(np.diff(C, axis=0), axis=1)
    s = np.r_[0, np.cumsum(seg)]
    ss = np.arange(0, s[-1], STEP)
    C = np.c_[[np.interp(ss, s, C[:, k]) for k in range(3)]].T
    T = np.gradient(C, axis=0)
    T /= np.linalg.norm(T, axis=1)[:, None]
    return C, T, ss


def project(V, C, T):
    ss = np.arange(len(C)) * STEP
    idx = cKDTree(C).query(V)[1]
    d = V - C[idx]
    t = (d * T[idx]).sum(1)
    s_v = ss[idx] + t
    off = d - t[:, None] * T[idx]
    return s_v, off, idx


def measure(V, label='', *, caras=F, lm=LM):
    C, T, ss = centreline(V)  # s=0 at hand end (min y)
    s_v, off, idx = project(V, C, T)
    # s measured from top
    top = ss[-1]
    # outer direction: from centreline towards the lateral reference point
    kp = lm_pos(V, 'ref_lateral', caras=caras, lm=lm)
    sk, ok_, ik = project(kp[None], C, T)
    outer_dir = ok_[0] / np.linalg.norm(ok_[0])

    # circumference at s: perpendicular slice convex hull perimeter
    def circ(s0):
        m = np.abs(s_v - s0) < 0.25
        if m.sum() < 10:
            return np.nan
        j = int(np.clip(round(s0 / STEP), 0, len(C) - 1))
        t = T[j]
        e1 = np.cross(t, [0, 0, 1.0])
        if np.linalg.norm(e1) < 1e-3:
            e1 = np.cross(t, [1.0, 0, 0])
        e1 /= np.linalg.norm(e1)
        e2 = np.cross(t, e1)
        P = np.c_[(off[m] * e1).sum(1), (off[m] * e2).sum(1)]
        return ConvexHull(P).area

    # outer meridian tape: for each s bin, the vertex most along outer_dir (transported: project outer_dir onto plane)
    sb = np.arange(ss[0], ss[-1] + 2, 0.5)
    pts = []
    for s0 in sb:
        m = np.abs(s_v - s0) < 0.3
        if m.sum() < 3:
            continue
        j = int(np.clip(round(s0 / STEP), 0, len(C) - 1))
        od = outer_dir - (outer_dir @ T[j]) * T[j]
        od /= np.linalg.norm(od)
        cand = np.where(m)[0]
        sc = (off[cand] @ od) / (np.linalg.norm(off[cand], axis=1) + 1e-9)
        good = cand[sc > np.cos(np.radians(12))]
        if len(good) == 0:
            continue
        pts.append((s0, V[good].mean(0)))
    sp = np.array([p[0] for p in pts])
    P = np.array([p[1] for p in pts])
    o = np.argsort(-sp)
    sp = sp[o]
    P = P[o]
    # start at shoulder tip = top-most vertex
    tip = V[np.argmax(V[:, 1])]
    P = np.vstack([tip, P[P[:, 1] < tip[1] - 0.05]])
    sp = np.r_[
        s_v[np.argmax(V[:, 1])],
        sp[o.argsort()][:0] if False else sp[(np.array([p[1] for p in pts])[o][:, 1] < tip[1] - 0.05)],
    ]
    D = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    tapeD = lambda s0: float(np.interp(-s0, -sp, D))
    return dict(C=C, T=T, ss=ss, s_v=s_v, off=off, circ=circ, tape=tapeD, top=top)


def landmarks(V, M, *, caras=F, lm=LM):
    C, T = M['C'], M['T']
    out = {}
    for k in lm:
        p = lm_pos(V, k, caras=caras, lm=lm)
        out[k] = float(project(p[None], C, T)[0][0])
    return out
