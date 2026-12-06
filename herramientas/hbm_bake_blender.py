# Hornea un brazo DERECHO limpio desde Human Base Meshes v1.4.1 (Blender Studio, CC0)
# Uso (Blender 4.2 LTS, sin interfaz, ~5 s):
#   HBM_BUNDLE=/ruta/human_base_meshes_bundle.blend \
#   blender -b --factory-startup --python herramientas/hbm_bake_blender.py -- /tmp/brazo_hbm.obj [NIVEL_MULTIRES=2]
# Fuente: https://download.blender.org/demo/asset-bundles/human-base-meshes/human-base-meshes-bundle-v1.4.1.zip
# (CC0 1.0, ver vendor/LICENSES.md). Escribe el OBJ (cm, Y arriba, lateral -X, frente +Z, UV nuevas) y, al lado,
# un JSON con las articulaciones (hombro, codo, muñeca, axila) que usa web_bake.py para las estaciones.
# Después: MOLDEADOR_SRC_OBJ=/tmp/brazo_hbm.obj python3 herramientas/web_bake.py
import bpy, bmesh, sys, math, os
import numpy as np
from mathutils import Vector
args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = args[0] if args else 'brazo_hbm.obj'
NIVEL = int(args[1]) if len(args) > 1 else 2
BUNDLE = os.environ.get('HBM_BUNDLE', 'human_base_meshes_bundle.blend')
def unit(v): return v / np.linalg.norm(v)

with bpy.data.libraries.load(BUNDLE) as (s, d): d.objects = ['GEO-body_male_realistic']
obj = d.objects[0]; bpy.context.scene.collection.objects.link(obj)
mr = obj.modifiers[0]; mr.levels = NIVEL; mr.render_levels = NIVEL
dg = bpy.context.evaluated_depsgraph_get()
me = bpy.data.meshes.new_from_object(obj.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
P = np.array([v.co[:] for v in me.vertices])
Pm = P * [-1, 1, 1]  # espejo: el brazo derecho (-X) se trata como el izquierdo del script de referencia

def corte(z, ancho=0.004):
    s = Pm[(np.abs(Pm[:, 2] - z) < ancho) & (Pm[:, 0] > 0.12)]
    xs = np.sort(s[:, 0]); g = np.nonzero(np.diff(xs) > 0.01)[0]
    x0 = xs[g[-1] + 1] if len(g) else xs[0]
    return s[s[:, 0] >= x0]
def recta(zs):
    C = np.array([corte(z).mean(0) for z in zs]); c = C.mean(0)
    dd = np.linalg.svd(C - c)[2][0]
    return c, dd if dd[2] < 0 else -dd
cu, du = recta(np.arange(1.08, 1.171, 0.01))
cf, df = recta(np.arange(0.92, 1.011, 0.01))
w0 = cu - cf; a, b, c_, d_, e = du @ du, du @ df, df @ df, du @ w0, df @ w0
s_ = (b * e - c_ * d_) / (a * c_ - b * b); t_ = (a * e - b * d_) / (a * c_ - b * b)
codo = 0.5 * ((cu + s_ * du) + (cf + t_ * df))
lat = Pm[(Pm[:, 0] > 0.19) & (Pm[:, 0] < 0.23) & (Pm[:, 2] > 1.25)]
acromion = lat[np.argmax(lat[:, 2])]
zh = acromion[2] - 0.045
sl = Pm[(np.abs(Pm[:, 2] - zh) < 0.004) & (Pm[:, 0] > 0.15)]
hombro = np.array([sl[:, 0].max() - 0.055, np.median(sl[:, 1]), zh])
def ancho_perp(p, eje, r=0.06):
    rel = Pm - p; h = rel @ eje
    m = (np.abs(h) < 0.003) & (np.linalg.norm(rel - np.outer(h, eje), axis=1) < r)
    q = rel[m] - np.outer(h[m], eje)
    if len(q) < 10: return 9
    return np.ptp(q @ unit(np.cross(eje, [0, 1.0, 0])))
dfe = unit(df)
lw = min((ancho_perp(codo + dfe * l, dfe), l) for l in np.arange(0.17, 0.27, 0.004))[1] + 0.008
muneca = codo + dfe * lw
# plano por la axila
ax = None
for z in np.arange(1.10, 1.30, 0.004):
    q = Pm[(np.abs(Pm[:, 2] - z) < 0.003) & (Pm[:, 0] > 0.12)]
    xs = np.sort(q[:, 0]); g = np.nonzero(np.diff(xs) > 0.008)[0]
    if len(g) == 0: break
    ax = np.array([0.5 * (xs[g[-1]] + xs[g[-1] + 1]), 0, z])
A_ = ax + np.array([0, 0, 0.004])
B_ = np.array([acromion[0] - 0.045, 0, acromion[2] + 0.03])
dd = unit(B_ - A_); n_ = unit(np.array([-dd[2], 0, dd[0]]))
if n_[0] < 0: n_ = -n_
M = np.array([-1, 1, 1])
hombro, codo, muneca, A_, n_ = hombro * M, codo * M, muneca * M, A_ * M, n_ * M
print('hombro', hombro.round(3), 'codo', codo.round(3), 'muneca', muneca.round(3))

TOP_CUT = float(os.environ.get('HBM_TOP_CUT', '0.05'))  # m sobre el centro del hombro: recorta la cúpula (trapecio)
bm = bmesh.new(); bm.from_mesh(me)
bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector(A_), plane_no=Vector(n_), clear_inner=True)
def quedarse_con_la_mayor(bm):
    seen = set(); comps = []
    for v in bm.verts:
        if v in seen: continue
        st = [v]; comp = []; seen.add(v)
        while st:
            x = st.pop(); comp.append(x)
            for ed in x.link_edges:
                y = ed.other_vert(x)
                if y not in seen: seen.add(y); st.append(y)
        comps.append(comp)
    comps.sort(key=len)
    for comp in comps[:-1]: bmesh.ops.delete(bm, geom=comp, context='VERTS')
quedarse_con_la_mayor(bm)
# --- enderezar: girar alrededor del hombro para que hombro→muñeca quede vertical (-Z)
d0 = unit(muneca - hombro); tgt = np.array([0, 0, -1.0])
k = unit(np.cross(d0, tgt)); ang = math.acos(np.clip(d0 @ tgt, -1, 1))
def rot(Q):
    Qr = Q - hombro; cs, sn = math.cos(ang), math.sin(ang)
    return hombro + Qr * cs + np.cross(k, Qr) * sn + np.outer(Qr @ k, k) * (1 - cs)
for v in bm.verts: v.co = Vector(rot(np.array(v.co[:])[None])[0])
codo_r, muneca_r = rot(codo[None])[0], rot(muneca[None])[0]
wr_z = muneca_r[2]
# recorte superior horizontal (quita la cúpula del trapecio; acerca la punta del hombro al acromion)
if TOP_CUT > 0:
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector(hombro + [0, 0, TOP_CUT]),
                           plane_no=Vector((0, 0, 1)), clear_outer=True)
    quedarse_con_la_mayor(bm)
# --- tapa del hombro: rellenar el agujero, dos anillos hacia dentro y abanico; capa 'tapa' para reconocerla
capa = bm.faces.layers.int.new('tapa')
bnd = [e for e in bm.edges if e.is_boundary]
res = bmesh.ops.holes_fill(bm, edges=bnd, sides=0)
cap = set(res['faces'])
for _ in range(2):
    r = bmesh.ops.inset_region(bm, faces=list(cap), thickness=0.006, depth=0.0, use_even_offset=True)
    cap |= set(r['faces'])
cap = {f for f in cap if f.is_valid}
r = bmesh.ops.poke(bm, faces=[f for f in cap if len(f.verts) > 4])
cap = {f for f in cap if f.is_valid} | set(r['faces'])
for f in cap: f[capa] = 1
inner = {v for f in cap for v in f.verts if all(ff in cap for ff in v.link_faces)}
for _ in range(15):
    new = {v: sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges) for v in inner}
    for v, co in new.items(): v.co = v.co * 0.5 + co * 0.5
# --- cortes limpios (aristas reales sobre planos) para las costuras: muñeca y línea medial
def cortar(co, no):
    r = bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector(co), plane_no=Vector(no))
    return {e for e in r['geom_cut'] if isinstance(e, bmesh.types.BMEdge)}
e_mun = cortar(muneca_r, (0, 0, 1))
e_med = cortar(hombro, (0, 1, 0))  # plano frente/espalda por el eje hombro–muñeca
bmesh.ops.dissolve_degenerate(bm, dist=2e-5, edges=bm.edges[:])  # astillas de los cortes
bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method='BEAUTY', ngon_method='BEAUTY')
bm.faces.ensure_lookup_table(); bm.normal_update()
me2 = bpy.data.meshes.new('brazo_hbm'); bm.to_mesh(me2)
nf = len(bm.faces)
fc = np.array([f.calc_center_median()[:] for f in bm.faces])
nrm = np.array([f.normal[:] for f in bm.faces])
es_tapa = np.array([f[capa] == 1 for f in bm.faces])
vec = [[g.index for e in f.edges for g in e.link_faces if g is not f] for f in bm.faces]
bm.free()
ob = bpy.data.objects.new('brazo_hbm', me2); bpy.context.scene.collection.objects.link(ob)
bpy.data.objects.remove(obj)
while len(me2.uv_layers): me2.uv_layers.remove(me2.uv_layers[0])
uv = me2.uv_layers.new(name='UV_Moldeador')
# --- UV explícitas (sin desplegado iterativo):
#   isla 0 brazo: «manga plana» cilíndrica. v = altura, u = ángulo alrededor del eje × perímetro de la rodaja,
#     con la costura en la línea medial (+X, el plano frente/espalda que ya es un corte real). Bordes rectos y limpios,
#     sin cizalla: los anillos son horizontales y el ancho de la tira es el contorno real a cada altura.
#   isla 1 tapa del hombro: proyección sobre su plano medio.
#   islas 2/3 mano: dorso y palma proyectados en ortogonal sobre el plano de la mano (silueta reconocible, dedos separados).
V3 = np.array([v.co[:] for v in me2.vertices])
tri = np.array([list(p.vertices) for p in me2.polygons])
mano = fc[:, 2] < wr_z
label = np.where(es_tapa, 1, np.where(mano, 2, 0))
Hm = V3[np.unique(tri[mano])]; Hc = Hm.mean(0)
w_, U_ = np.linalg.eigh((Hm - Hc).T @ (Hm - Hc)); pn = U_[:, 0]
if pn[0] < 0: pn = -pn  # +X = palma (hacia el cuerpo)
lab = nrm @ pn > 0
for _ in range(8):
    lab = np.array([(lab[i] + sum(lab[j] for j in vec[i])) * 2 > (1 + len(vec[i])) for i in range(nf)])
label[mano] = np.where(lab[mano], 3, 2)  # 3 = palma, 2 = dorso
# brazo: centro de cada rodaja (x del centroide; y fija en el plano de la costura) y perímetro suavizado
brazo_v = np.unique(tri[label == 0]); zb = V3[brazo_v, 2]
zs = np.arange(zb.min(), zb.max() + 1e-9, 0.005)
cxs, cys, per, ths = [], [], [], []
for z0 in zs:
    m = np.abs(zb - z0) < 0.004; P = V3[brazo_v[m]]
    cx, cy = P[:, 0].mean(), P[:, 1].mean(); d = P[:, :2] - [cx, cy]
    ps = P[(np.abs(P[:, 1] - hombro[1]) < 2e-5) & (P[:, 0] > cx)]
    xs = ps[:, 0].max() if len(ps) else cx + 0.04
    ths.append(math.atan2(-(hombro[1] - cy), -(xs - cx)))
    th = np.arctan2(-d[:, 1], -d[:, 0]); r = np.linalg.norm(d, axis=1)
    b_ = ((th + math.pi) / (2 * math.pi) * 72).astype(int) % 72
    rb = np.array([r[b_ == k].max() if (b_ == k).any() else np.nan for k in range(72)])
    ok = np.isfinite(rb); angs = (np.arange(72) + 0.5) / 72 * 2 * math.pi
    rb = np.interp(angs, angs[ok], rb[ok], period=2 * math.pi)  # perímetro del contorno exterior por sectores
    Q = np.c_[rb * np.cos(angs), rb * np.sin(angs)]
    cys.append(cy); cxs.append(cx); per.append(np.linalg.norm(np.diff(np.vstack([Q, Q[:1]]), axis=0), axis=1).sum())
def suave(a, n=7):
    a = np.asarray(a); k = np.ones(n) / n; return np.convolve(np.pad(a, n // 2, mode='edge'), k, mode='valid')
cxs, per, cys = suave(cxs), suave(per), suave(cys)
ths = np.unwrap(np.array(ths)); ths = suave(ths)
# eje curvo (centroides de las rodajas): v = longitud de arco hasta el punto más cercano del eje (sigue el codo flexionado)
EJE = np.c_[suave(suave(cxs, 15), 15), cys, zs]
arco = np.r_[0, np.cumsum(np.linalg.norm(np.diff(EJE, axis=0), axis=1))]
def v_eje(P):
    d = ((P[:, None, :] - EJE[None]) ** 2).sum(2); j = d.argmin(1)
    j0 = np.clip(j, 0, len(EJE) - 2); t_ = EJE[j0 + 1] - EJE[j0]
    f = np.clip(((P - EJE[j0]) * t_).sum(1) / (t_ * t_).sum(1), -1, 2)
    return arco[j0] + f * np.linalg.norm(t_, axis=1)
# v = distancia por la superficie desde la muñeca (Dijkstra por aristas): sigue el codo flexionado y el olécranon sin
# aplastar bandas (con v = altura, la parte de atrás del codo, casi horizontal, se comprimía en una franja)
import heapq
adj = {}
for t in tri[label == 0]:
    for a_, b_ in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
        d_ = float(np.linalg.norm(V3[a_] - V3[b_])); adj.setdefault(a_, {})[b_] = d_; adj.setdefault(b_, {})[a_] = d_
dist = {i: 0.0 for i in adj if abs(V3[i, 2] - wr_z) < 2e-5}
hq = [(0.0, i) for i in dist]; heapq.heapify(hq)
while hq:
    d_, i = heapq.heappop(hq)
    if d_ > dist.get(i, 1e9): continue
    for j, w in adj[i].items():
        nd = d_ + w
        if nd < dist.get(j, 1e9): dist[j] = nd; heapq.heappush(hq, (nd, j))
GEO = np.zeros(len(V3)); GEO[list(dist)] = list(dist.values())
LU = np.zeros((len(me2.loops), 2))
for fi, p in enumerate(me2.polygons):
    L = list(p.loop_indices); P = V3[tri[fi]]
    if label[fi] == 0:
        cx = np.interp(P[:, 2], zs, cxs); C = np.interp(P[:, 2], zs, per)
        # ángulo alrededor del centro real de la rodaja, girado para que la costura (plano medial) quede en ±π
        cy = np.interp(P[:, 2], zs, cys); ts = np.interp(P[:, 2], zs, ths)
        phi = (np.arctan2(-(P[:, 1] - cy), -(P[:, 0] - cx)) - ts) % (2 * math.pi)
        pc = P.mean(0); pcz = pc[2]
        phc = (math.atan2(-(pc[1] - np.interp(pcz, zs, cys)), -(pc[0] - np.interp(pcz, zs, cxs))) - np.interp(pcz, zs, ths)) % (2 * math.pi)
        phi = phc + (phi - phc + math.pi) % (2 * math.pi) - math.pi  # cada cara del lado de la costura que le toca
        th = phi - math.pi  # 0 = lado opuesto a la costura (lateral), ±π = costura medial
        LU[L] = np.c_[th / (2 * math.pi) * C, GEO[tri[fi]] * 0.94]  # 0,94: las aristas en zigzag alargan ~6 %
    else:
        LU[L] = 0  # se rellena por islas abajo
for lb in (1, 2, 3):
    fs = np.nonzero(label == lb)[0]
    if lb == 1:
        Pc = V3[np.unique(tri[fs])]; c0 = Pc.mean(0); _, Uc = np.linalg.eigh((Pc - c0).T @ (Pc - c0)); nn = Uc[:, 0]
    else:
        c0, nn = Hc, (pn if lb == 3 else -pn)
    e1 = unit(np.cross(nn, [0, 0, 1.0]) if abs(nn[2]) < 0.9 else np.cross(nn, [1.0, 0, 0])); e2 = np.cross(nn, e1)
    for fi in fs:
        L = list(me2.polygons[fi].loop_indices); P = V3[tri[fi]] - c0
        LU[L] = np.c_[P @ e1, P @ e2]
for d, x in zip(uv.data, LU): d.uv = x
isl, ni = label, 4
for i in range(ni): print('isla', i, 'caras', int((isl == i).sum()))
# --- escribir OBJ en el sistema de la web: Y arriba, cm, centrado en la caja
V = np.array([v.co[:] for v in me2.vertices])
W = np.c_[V[:, 0], V[:, 2], -V[:, 1]] * 100.0
cen = (W.min(0) + W.max(0)) / 2; W -= cen
def app(p): p = np.asarray(p, float); return (np.array([p[0], p[2], -p[1]]) * 100 - cen).round(3).tolist()
ax_r = rot((A_ * 1.0)[None])[0]
import json
json.dump(dict(fuente='Human Base Meshes v1.4.1 (Blender Studio), GEO-body_male_realistic, CC0 1.0', multires=NIVEL,
               hombro=app(hombro), codo=app(codo_r), muneca=app(muneca_r), axila=app(ax_r), lado='derecho',
               unidades='cm, Y arriba, lateral -X, frente +Z'), open(OUT[:-4] + '.json', 'w'), indent=1, ensure_ascii=False)
uv = me2.uv_layers['UV_Moldeador']
# empaquetado propio y determinista: densidad de texel uniforme, cada isla girada con su eje largo vertical,
# el brazo a la izquierda (hombro arriba) y tapa/dorso/palma apilados a la derecha
LU = np.array([d.uv[:] for d in uv.data]); LP = np.array([me2.vertices[l.vertex_index].co[:] for l in me2.loops])
pol_isl = np.array([isl[p.index] for p in me2.polygons]); loop_isl = np.zeros(len(LU), int)
for p in me2.polygons: loop_isl[list(p.loop_indices)] = isl[p.index]
def tri_area2(A):
    return np.cross(A[:, 1] - A[:, 0], A[:, 2] - A[:, 0])
tris = np.array([list(p.loop_indices) for p in me2.polygons])
cajas = {}
for i in range(ni):
    m = pol_isl == i; T3 = LP[tris[m]]; T2 = LU[tris[m]]
    a3 = np.linalg.norm(tri_area2(T3), axis=1).sum(); a2 = tri_area2(T2)
    if a2.sum() < 0: LU[loop_isl == i, 0] *= -1; T2 = LU[tris[m]]; a2 = -a2
    k = math.sqrt(a3 / np.abs(a2).sum()) * 100  # cm por unidad UV
    L = np.nonzero(loop_isl == i)[0]; Q = LU[L] * k; c = Q.mean(0); Q -= c
    w_, U_ = np.linalg.eigh(Q.T @ Q); ax_ = U_[:, 1]  # eje largo
    R = np.array([[ax_[1], -ax_[0]], [ax_[0], ax_[1]]])  # gira ax_ a (0,1)
    Q = Q @ R.T
    if np.corrcoef(Q[:, 1], LP[L, 2])[0, 1] < 0: Q = -Q  # hombro/dedos: z alta arriba
    Q -= Q.min(0); LU[L] = Q; cajas[i] = Q.max(0)
orden = sorted(range(ni), key=lambda i: -cajas[i][1] * cajas[i][0])
brazo = orden[0]; resto = orden[1:]
gap = 1.5
Wt = cajas[brazo][0] + gap + max(cajas[i][0] for i in resto)
Ht = max(cajas[brazo][1], sum(cajas[i][1] for i in resto) + gap * (len(resto) - 1))
esc = (1 - 2 * 0.01) / max(Wt, Ht)
off = {brazo: np.array([0, Ht - cajas[brazo][1]])}
y = Ht
for i in resto:
    y -= cajas[i][1]; off[i] = np.array([cajas[brazo][0] + gap, y]); y -= gap
for i in range(ni):
    L = loop_isl == i; LU[L] = 0.01 + (LU[L] + off[i]) * esc
print('UV px/cm a 2048:', round(2048 * esc, 2), 'ocupación u,v', round(Wt * esc, 3), round(Ht * esc, 3))
for d, x in zip(uv.data, LU): d.uv = x
uvl = uv.data; VT = []; FT = []; FF = []; key = {}
for p in me2.polygons:
    ft = []
    for li in p.loop_indices:
        u_ = tuple(round(x, 6) for x in uvl[li].uv)
        if u_ not in key: key[u_] = len(VT); VT.append(u_)
        ft.append(key[u_])
    FF.append(list(p.vertices)); FT.append(ft)
with open(OUT, 'w') as fo:
    fo.write('# Brazo derecho derivado de Human Base Meshes v1.4.1 (GEO-body_male_realistic, Dan Ulrich / Blender Studio), CC0 1.0\n')
    fo.write('# https://www.blender.org/download/demo-files/  Multires %d, cortado por la axila, girado a vertical, UV nuevas\n' % NIVEL)
    for x in W: fo.write('v %.5f %.5f %.5f\n' % tuple(x))
    for t in VT: fo.write('vt %.6f %.6f\n' % t)
    for f, t in zip(FF, FT): fo.write('f ' + ' '.join('%d/%d' % (a + 1, b + 1) for a, b in zip(f, t)) + '\n')
print('OK', OUT, 'v', len(W), 'vt', len(VT), 'f', len(FF), 'bbox', W.min(0).round(2), W.max(0).round(2))
