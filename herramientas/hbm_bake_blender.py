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

bm = bmesh.new(); bm.from_mesh(me)
bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=Vector(A_), plane_no=Vector(n_), clear_inner=True)
bm.verts.ensure_lookup_table()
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
bm.normal_update()
# tapa del hombro: rellenar el agujero, dos anillos hacia dentro y abanico
bnd = [e for e in bm.edges if e.is_boundary]
res = bmesh.ops.holes_fill(bm, edges=bnd, sides=0)
cap = set(res['faces'])
for _ in range(2):
    r = bmesh.ops.inset_region(bm, faces=list(cap), thickness=0.006, depth=0.0, use_even_offset=True)
    cap |= set(r['faces'])
cap = {f for f in cap if f.is_valid}
r = bmesh.ops.poke(bm, faces=[f for f in cap if len(f.verts) > 4])
cap = {f for f in cap if f.is_valid} | set(r['faces'])
# suavizar los vértices interiores de la tapa
inner = {v for f in cap for v in f.verts if all(ff in cap for ff in v.link_faces)}
for _ in range(15):
    new = {v: sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges) for v in inner}
    for v, co in new.items(): v.co = v.co * 0.5 + co * 0.5
bmesh.ops.triangulate(bm, faces=bm.faces[:], quad_method='BEAUTY', ngon_method='BEAUTY')
cap_ids = set()
# reconocer la tapa tras triangular: caras cuyo centro está del lado de la tapa (cerca del plano)
bm.faces.ensure_lookup_table(); bm.verts.ensure_lookup_table()

# --- enderezar: girar alrededor del hombro para que hombro→muñeca quede vertical (-Z)
V = np.array([v.co[:] for v in bm.verts])
d0 = unit(muneca - hombro); tgt = np.array([0, 0, -1.0])
k = unit(np.cross(d0, tgt)); ang = math.acos(np.clip(d0 @ tgt, -1, 1))
def rot(Q):
    Qr = Q - hombro; cs, sn = math.cos(ang), math.sin(ang)
    return hombro + Qr * cs + np.cross(k, Qr) * sn + np.outer(Qr @ k, k) * (1 - cs)
V = rot(V); codo_r, muneca_r = rot(codo[None])[0], rot(muneca[None])[0]
for v, co in zip(bm.verts, V): v.co = Vector(co)
pl_co, pl_n = rot(A_[None])[0], unit(rot((A_ + n_)[None])[0] - rot(A_[None])[0])
bm.normal_update()
# caras de la tapa: todos sus vértices sobre el plano de corte (girado)
for f in bm.faces:
    if all(abs((np.array(v.co[:]) - pl_co) @ pl_n) < 0.0015 for v in f.verts): cap_ids.add(f.index)

# --- regiones para las costuras UV
axis_top = np.array(hombro); 
fc = np.array([f.calc_center_median()[:] for f in bm.faces])
wr_z = muneca_r[2]
hand = fc[:, 2] < wr_z - 0.005
# mano: dorso/palma con un plano por el centro de la mano (normal = dirección media de la palma)
H = fc[hand]; Hc = H.mean(0); X = H - Hc
w, U = np.linalg.eigh(X.T @ X); pn = U[:, 0]  # menor varianza = grosor de la mano
side_h = (fc - Hc) @ pn > 0
# brazo: costura por la cara interna (medial, +X), ángulo alrededor del eje vertical
cx = np.interp(fc[:, 2], [wr_z, codo_r[2], hombro[2]], [muneca_r[0], codo_r[0], hombro[0]])
cy = np.interp(fc[:, 2], [wr_z, codo_r[2], hombro[2]], [muneca_r[1], codo_r[1], hombro[1]])
theta = np.arctan2(-(fc[:, 1] - cy), -(fc[:, 0] - cx))  # 0 = lateral (-X), ±pi = medial (+X); y: frente = -Y
# mano: dorso/palma según la normal de cada cara frente a pn, suavizado por mayoría de vecinos
bm.faces.ensure_lookup_table()
nrm = np.array([f.normal[:] for f in bm.faces])
lab_h = (nrm @ pn > 0)
vec = [[g.index for e in f.edges for g in e.link_faces if g is not f] for f in bm.faces]
for _ in range(8):
    lab_h = np.array([ (lab_h[i] + sum(lab_h[j] for j in vec[i])) * 2 > (1 + len(vec[i])) for i in range(len(vec))])
label = np.where(hand, np.where(lab_h, 2, 3), 0)
for i in cap_ids: label[i] = 4
def componentes(mask):
    comp = -np.ones(len(label), int); n = 0
    for i in np.nonzero(mask)[0]:
        if comp[i] >= 0: continue
        st = [i]; comp[i] = n
        while st:
            x = st.pop()
            for j in vec[x]:
                if mask[j] and comp[j] < 0 and label[j] == label[x]: comp[j] = n; st.append(j)
        n += 1
    return comp, n
# fragmentos pequeños de mano -> a la etiqueta contraria
for _ in range(4):
    comp, n = componentes(hand)
    cambios = 0
    for c in range(n):
        m = comp == c
        if m.sum() < 0.04 * hand.sum():
            label[m] = 5 - label[m]; cambios += 1
    if not cambios: break
for e in bm.edges:
    lf = e.link_faces
    e.seam = len(lf) == 2 and label[lf[0].index] != label[lf[1].index]
# grafo de corte genérico: cada isla queda como un disco; las costuras sobrantes se van a
# las aristas de mayor peso (brazo: línea medial; mano: el canto entre dorso y palma)
def peso(e):
    m = (np.array(e.verts[0].co[:]) + np.array(e.verts[1].co[:])) / 2
    l = label[e.link_faces[0].index]
    if l in (2, 3):
        nn = np.array(e.link_faces[0].normal[:]) + np.array(e.link_faces[1].normal[:])
        return 1 - abs(unit(nn) @ pn)
    zc = np.clip(m[2], wr_z, hombro[2])
    cx = np.interp(zc, [wr_z, codo_r[2], hombro[2]], [muneca_r[0], codo_r[0], hombro[0]])
    cy = np.interp(zc, [wr_z, codo_r[2], hombro[2]], [muneca_r[1], codo_r[1], hombro[1]])
    th = math.atan2(-(m[1] - cy), -(m[0] - cx))
    return ((1 - math.cos(th)) / 2) ** 3
padre = list(range(len(bm.faces)))
def raiz(x):
    while padre[x] != x: padre[x] = padre[padre[x]]; x = padre[x]
    return x
inter = [e for e in bm.edges if len(e.link_faces) == 2 and not e.seam]
inter.sort(key=peso)
C = set()
for e in inter:
    a_, b_ = raiz(e.link_faces[0].index), raiz(e.link_faces[1].index)
    if a_ != b_: padre[a_] = b_
    else: C.add(e)
anclado = {v for e in bm.edges if e.seam or e.is_boundary for v in e.verts}
grado = {}
for e in C:
    for v in e.verts: grado[v] = grado.get(v, 0) + 1
cola = [v for v, g in grado.items() if g == 1 and v not in anclado]
while cola:
    v = cola.pop()
    if grado.get(v, 0) != 1: continue
    e = next(x for x in v.link_edges if x in C)
    C.discard(e)
    for w_ in e.verts:
        grado[w_] -= 1
        if grado[w_] == 1 and w_ not in anclado: cola.append(w_)
print('aristas de corte añadidas', len(C))
for e in C: e.seam = True
bm.faces.ensure_lookup_table()
isl = [-1] * len(bm.faces); ni = 0
for f0 in bm.faces:
    if isl[f0.index] >= 0: continue
    st = [f0]; isl[f0.index] = ni
    while st:
        f = st.pop()
        for e in f.edges:
            if e.seam: continue
            for g in e.link_faces:
                if isl[g.index] < 0: isl[g.index] = ni; st.append(g)
    ni += 1
isl = np.array(isl)
for i in range(ni):
    m = isl == i
    fs = [bm.faces[j] for j in np.nonzero(m)[0]]
    vs = {v for f in fs for v in f.verts}; es = {e for f in fs for e in f.edges}
    print('isla', i, 'euler', len(vs) - len(es) + len(fs), 'caras', m.sum(), 'labels', np.unique(label[m]), 'z', fc[m, 2].min().round(3), fc[m, 2].max().round(3))
print('no-manifold', sum(1 for e in bm.edges if len(e.link_faces) != 2), 'aristas>2', sum(1 for e in bm.edges if len(e.link_faces) > 2), 'verts sueltos', sum(1 for v in bm.verts if not v.link_faces), 'caras', len(bm.faces), 'verts', len(bm.verts))
import collections
dup = collections.Counter(tuple(round(c, 7) for c in v.co) for v in bm.verts); print('verts duplicados', sum(1 for k, n in dup.items() if n > 1))
me2 = bpy.data.meshes.new('brazo_hbm'); bm.to_mesh(me2); bm.free()
for f in me2.polygons: f.use_smooth = True
ob = bpy.data.objects.new('brazo_hbm', me2); bpy.context.scene.collection.objects.link(ob)
bpy.data.objects.remove(obj)
while len(me2.uv_layers): me2.uv_layers.remove(me2.uv_layers[0])
me2.uv_layers.new(name='UV_Moldeador')
bpy.context.view_layer.objects.active = ob; ob.select_set(True)
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_mode(type='FACE')
bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.unwrap(method='CONFORMAL', margin=0.004)
bpy.ops.object.mode_set(mode='OBJECT')
for i in range(ni):
    uv = me2.uv_layers['UV_Moldeador']
    uu = np.array([uv.data[li].uv[:] for p in me2.polygons if isl[p.index] == i for li in p.loop_indices])
    print('UV isla', i, np.nanmin(uu, 0).round(3), np.nanmax(uu, 0).round(3), 'nan', np.isnan(uu).any(1).sum(), 'big', (np.abs(uu) > 10).any(1).sum())
ar = np.array([p.area for p in me2.polygons]); print('caras area<1e-10', (ar < 1e-10).sum(), 'min', ar.min())
bpy.ops.object.mode_set(mode='EDIT')
bpy.ops.object.mode_set(mode='OBJECT')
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
print('OK', OUT, 'v', len(W), 'vt', len(VT), 'f', len(FF), 'bbox', W.min(0).round(2), W.max(0).round(2), 'cap faces', len(cap_ids))
