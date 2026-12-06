"""Reparación y análisis de las UV de la malla base (sin Blender): islas, triángulos invertidos y contornos.

El horneado de Blender (hbm_bake_blender.py) da UV explícitas (manga cilíndrica, tapa y mano proyectadas en un plano).
Las proyecciones planas pliegan algún triángulo donde la superficie se da la vuelta (cantos de los dedos, borde de la
tapa, pliegue de la axila) y los cortes por planos pueden dejar astillas como islas sueltas. Aquí:

- `fusionar_islas_pequenas`: una isla con muy pocas caras se suelda a la isla vecina que comparte sus vértices 3D;
- `desenredar`: los triángulos UV invertidos se arreglan relajando sólo su vecindad (anillos crecientes) con pesos de
  valor medio calculados en 3D (siempre positivos: un mapa de Tutte local), primero con el borde de la isla fijo y,
  si hace falta, dejando deslizar el borde a lo largo de sí mismo;
- `contornos`: lazos cerrados del borde de cada isla (orientados) para la vista 2D y las pruebas.
"""

import numpy as np
import scipy.sparse as sp
import scipy.sparse.csgraph as cg
from scipy.sparse.linalg import spsolve


def det_uv(VT, FT):
    """Doble del área UV con signo de cada triángulo (positivo = orientación correcta)."""
    t = VT[FT]
    return (t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1]) - (t[:, 2, 0] - t[:, 0, 0]) * (t[:, 1, 1] - t[:, 0, 1])


def islas(FT, nvt):
    """(n, isla de cada cara) por componentes conexos de FT."""
    r = np.r_[FT[:, 0], FT[:, 1], FT[:, 2]]
    c = np.r_[FT[:, 1], FT[:, 2], FT[:, 0]]
    A = sp.coo_matrix((np.ones(len(r)), (r, c)), shape=(nvt, nvt))
    n, lab = cg.connected_components(A, directed=False)
    # numeradas por la primera cara en que aparecen: estable
    lab_f = lab[FT[:, 0]]
    orden = {}
    for x in lab_f:
        if x not in orden:
            orden[x] = len(orden)
    return n, np.array([orden[x] for x in lab_f], dtype=np.int64)


def compactar(VT, FT):
    """Quita las UV que no usa ninguna cara (renumera FT manteniendo el orden)."""
    usados = np.unique(FT)
    nuevo = -np.ones(len(VT), np.int64)
    nuevo[usados] = np.arange(len(usados))
    return VT[usados], nuevo[FT]


def fusionar_islas_pequenas(V, F, VT, FT, min_frac=0.002):
    """Suelda cada isla con menos de min_frac de las caras a la isla vecina con la que comparte más vértices 3D.

    Cada esquina toma la UV que ese vértice 3D tiene en la isla vecina; si allí no aparece, la media de las UV de sus
    vecinos 3D en esa isla. Devuelve (VT, FT, n_fusionadas)."""
    VT, FT = VT.copy(), FT.copy()
    fusionadas = 0
    while True:
        n, lab = islas(FT, len(VT))
        cuenta = np.bincount(lab, minlength=n)
        pequenas = [i for i in np.argsort(cuenta) if cuenta[i] < min_frac * len(F)]
        if not pequenas:
            break
        i = int(pequenas[0])
        caras = np.nonzero(lab == i)[0]
        vs = np.unique(F[caras])
        toca = np.isin(F, vs).any(1) & (lab != i)
        if not toca.any():
            raise ValueError(f'isla {i} sin vecinas: no se puede fusionar')
        j = int(np.bincount(lab[toca]).argmax())
        uv_de = {}
        for f in np.nonzero(lab == j)[0]:
            for v, t in zip(F[f], FT[f], strict=True):
                uv_de.setdefault(int(v), int(t))
        nuevos = []
        vecinos = {}
        for a, b in np.r_[F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]:
            vecinos.setdefault(int(a), set()).add(int(b))
            vecinos.setdefault(int(b), set()).add(int(a))
        for f in caras:
            for k in range(3):
                v = int(F[f, k])
                if v not in uv_de:
                    w = [uv_de[x] for x in vecinos[v] if x in uv_de]
                    if not w:
                        raise ValueError(f'vértice {v} de la isla {i} lejos de la isla {j}')
                    nuevos.append(VT[w].mean(0))
                    uv_de[v] = len(VT) + len(nuevos) - 1
                FT[f, k] = uv_de[v]
        if nuevos:
            VT = np.vstack([VT, nuevos])
        VT, FT = compactar(VT, FT)
        fusionadas += 1
    return VT, FT, fusionadas


def _pesos_valor_medio(V, F, FT, nvt):
    """Matriz dispersa W[i, j] de pesos de valor medio (Floater) de la vértice UV i hacia j, con ángulos de la malla 3D."""
    filas, cols, vals = [], [], []
    P = V[F]
    for k in range(3):
        a, b, c = k, (k + 1) % 3, (k + 2) % 3
        eb, ec = P[:, b] - P[:, a], P[:, c] - P[:, a]
        lb, lc = np.linalg.norm(eb, axis=1), np.linalg.norm(ec, axis=1)
        cosang = np.clip((eb * ec).sum(1) / (lb * lc + 1e-30), -1, 1)
        t = np.tan(np.arccos(cosang) / 2)
        # en el vértice a, el ángulo del triángulo entra en los pesos de las aristas a-b y a-c
        filas += [FT[:, a], FT[:, a]]
        cols += [FT[:, b], FT[:, c]]
        vals += [t / (lb + 1e-30), t / (lc + 1e-30)]
    return sp.coo_matrix(
        (np.concatenate(vals), (np.concatenate(filas), np.concatenate(cols))), shape=(nvt, nvt)
    ).tocsr()


def aristas_de_borde(FT):
    """Aristas (a, b) del borde UV, orientadas como en su cara (la isla queda a la izquierda)."""
    E = np.r_[FT[:, [0, 1]], FT[:, [1, 2]], FT[:, [2, 0]]]
    clave = np.sort(E, axis=1)
    _, inv, n = np.unique(clave, axis=0, return_inverse=True, return_counts=True)
    return E[n[inv.ravel()] == 1]


def desenredar(V, F, VT, FT, anillos=(1, 2, 3, 4, 6, 8, 12, 16), eps=1e-12):
    """Arregla los triángulos UV invertidos o nulos relajando su vecindad. Devuelve (VT, informe)."""
    VT = VT.copy()
    nvt = len(VT)
    W = _pesos_valor_medio(V, F, FT, nvt)
    A = (W + W.T).tocsr()
    A.data[:] = 1  # vecindad UV
    borde = aristas_de_borde(FT)
    en_borde = np.zeros(nvt, bool)
    en_borde[borde.ravel()] = True
    sig = -np.ones(nvt, np.int64)
    ant = -np.ones(nvt, np.int64)
    sig[borde[:, 0]] = borde[:, 1]
    ant[borde[:, 1]] = borde[:, 0]
    # longitud 3D de cada arista de borde (para deslizar el borde conservando la longitud de arco)
    v_de = np.zeros(nvt, np.int64)
    v_de[FT.ravel()] = F.ravel()
    lon = {}
    for a, b in borde:
        lon[(a, b)] = lon[(b, a)] = float(np.linalg.norm(V[v_de[a]] - V[v_de[b]])) + 1e-9
    lazos = [lz for _, lz in contornos(VT, FT)]
    # «orejas»: vértices UV que sólo están en una cara; con la regla de la cuerda su triángulo quedaría plano
    oreja = {}
    usos = np.bincount(FT.ravel(), minlength=nvt)
    for f, t in enumerate(FT):
        for k in range(3):
            i = int(t[k])
            if usos[i] == 1:
                n_, p_ = int(t[(k + 1) % 3]), int(t[(k + 2) % 3])
                Pi, Pn, Pp = V[F[f, k]], V[F[f, (k + 1) % 3]], V[F[f, (k + 2) % 3]]
                e = Pp - Pn
                x = float((Pi - Pn) @ e / (e @ e))
                h = float(np.linalg.norm(Pi - Pn - x * e) / np.sqrt(e @ e))
                oreja[i] = (n_, p_, x, h)
    cara_de = [[] for _ in range(nvt)]
    for f, t in enumerate(FT):
        for x in t:
            cara_de[x].append(f)

    def malos_de(X):
        """Caras invertidas o nulas y caras que tocan un tramo del borde que se cruza con otro del mismo lazo."""
        m = set(np.nonzero(det_uv(X, FT) <= eps)[0].tolist())
        for lz in lazos:
            for i, j in cruces(X[lz]):
                for s in (i, i + 1, j, j + 1):
                    m.update(cara_de[lz[s % len(lz)]])
        return np.array(sorted(m), np.int64)

    inicial = len(malos_de(VT))
    pasos = []
    for mover_borde in (False, True, False, True):
        for k in anillos if not mover_borde else anillos[:5]:
            malos = malos_de(VT)
            if not len(malos):
                break
            libre = np.zeros(nvt, bool)
            libre[FT[malos].ravel()] = True
            for _ in range(k):
                libre |= (A @ libre.astype(np.float64)) > 0
            if not mover_borde:
                libre &= ~en_borde
            idx = np.nonzero(libre)[0]
            if not len(idx):
                continue
            pos = -np.ones(nvt, np.int64)
            pos[idx] = np.arange(len(idx))
            # sistema 2n (u y v juntas): fila 2r+c = coordenada c del vértice libre idx[r]
            filas, cols, vals = [], [], []
            rhs = np.zeros(2 * len(idx))

            def termino(r, c, j, cj, w, libre=libre, pos=pos, filas=filas, cols=cols, vals=vals, rhs=rhs, VT=VT):
                """Añade -w · X[j, cj] a la ecuación (r, c)."""
                if libre[j]:
                    filas.append(2 * r + c)
                    cols.append(2 * pos[j] + cj)
                    vals.append(-w)
                else:
                    rhs[2 * r + c] += w * VT[j, cj]

            for r, i in enumerate(idx):
                for c in (0, 1):
                    filas.append(2 * r + c)
                    cols.append(2 * r + c)
                    vals.append(1.0)
                if i in oreja:
                    # vértice de borde en una sola cara (n, p, i): conserva la forma 3D del triángulo sobre la cuerda n→p
                    n_, p_, x, h = oreja[i]
                    for c in (0, 1):
                        termino(r, c, n_, c, 1 - x)
                        termino(r, c, p_, c, x)
                    # h · J(p − n), J = giro de +90°: (−dy, dx)
                    termino(r, 0, p_, 1, -h)
                    termino(r, 0, n_, 1, h)
                    termino(r, 1, p_, 0, h)
                    termino(r, 1, n_, 0, -h)
                    continue
                if en_borde[i]:
                    # el borde se queda en el borde: punto de la cuerda entre sus dos vecinos de borde, a su longitud de arco
                    p, q = ant[i], sig[i]
                    lp, lq = lon[(p, i)], lon[(i, q)]
                    nb = [(p, lq / (lp + lq)), (q, lp / (lp + lq))]
                else:
                    fila = W.getrow(i)
                    nb = list(zip(fila.indices, fila.data / fila.data.sum(), strict=True))
                for j, w in nb:
                    for c in (0, 1):
                        termino(r, c, j, c, w)
            M = sp.csc_matrix((vals, (filas, cols)), shape=(2 * len(idx), 2 * len(idx)))
            sol = spsolve(M, rhs).reshape(-1, 2)
            prueba = VT.copy()
            prueba[idx] = sol
            antes, despues = len(malos), len(malos_de(prueba))
            if np.isfinite(sol).all() and despues < antes:
                VT = prueba
                pasos.append((mover_borde, k, antes, despues))
    final = len(malos_de(VT))
    return VT, dict(inicial=inicial, final=final, invertidos=int((det_uv(VT, FT) <= eps).sum()), pasos=pasos)


def contornos(VT, FT, lab=None):
    """Lazos cerrados del borde UV: lista de (isla, índices UV en orden). Cada lazo se recorre con la isla a la
    izquierda (sentido antihorario en u, v). Falla si un vértice tiene más de una arista de borde saliente."""
    borde = aristas_de_borde(FT)
    sig = {}
    for a, b in borde:
        if int(a) in sig:
            raise ValueError(f'vértice UV {a} con dos aristas de borde salientes (borde no simple)')
        sig[int(a)] = int(b)
    isla_de = {}
    if lab is not None:
        for f, t in enumerate(FT):
            for x in t:
                isla_de[int(x)] = int(lab[f])
    lazos, visto = [], set()
    for a0 in sig:
        if a0 in visto:
            continue
        lazo, a = [], a0
        while a not in visto:
            visto.add(a)
            lazo.append(a)
            a = sig[a]
        if a != a0:
            raise ValueError('borde UV abierto')
        lazos.append((isla_de.get(a0, -1), lazo))
    return lazos


def area_poligono(P):
    x, y = P[:, 0], P[:, 1]
    return 0.5 * float((x * np.roll(y, -1) - np.roll(x, -1) * y).sum())


def autointersecciones(P):
    """Número de pares de segmentos no contiguos que se cruzan en el polígono cerrado P (n × 2)."""
    return len(cruces(P))


def cruces(P):
    """Pares (i, j) de segmentos no contiguos que se cruzan en el polígono cerrado P (segmento i = P[i] → P[i+1])."""
    A, B = P, np.roll(P, -1, axis=0)
    n = len(P)
    lo, hi = np.minimum(A, B), np.maximum(A, B)
    orden = np.argsort(lo[:, 0])
    pares = []

    def lado(p, q, r):
        return (q[..., 0] - p[..., 0]) * (r[..., 1] - p[..., 1]) - (q[..., 1] - p[..., 1]) * (r[..., 0] - p[..., 0])

    lo_s = lo[orden, 0]
    for ii, i in enumerate(orden):
        # candidatos que empiezan antes de que termine el segmento i (barrido en x)
        jj = np.arange(ii + 1, np.searchsorted(lo_s, hi[i, 0], side='right'))
        if not len(jj):
            continue
        j = orden[jj]
        j = j[(np.abs(j - i) != 1) & (np.abs(j - i) != n - 1)]
        j = j[(lo[j, 1] <= hi[i, 1]) & (hi[j, 1] >= lo[i, 1])]
        if not len(j):
            continue
        d1 = lado(A[i], B[i], A[j])
        d2 = lado(A[i], B[i], B[j])
        d3 = lado(A[j], B[j], A[i][None])
        d4 = lado(A[j], B[j], B[i][None])
        pares += [(int(i), int(x)) for x in j[(d1 * d2 < 0) & (d3 * d4 < 0)]]
    return pares


NOMBRES = {'brazo': 'Brazo', 'tapa': 'Tapa del hombro', 'dorso': 'Dorso de la mano', 'palma': 'Palma'}


def nombrar_islas(V, F, VT, FT, res=512, *, lado='derecho'):
    """Nombre, caja y punto de etiqueta de cada isla, en el orden de `islas()` (por geometría, no por posición en
    el atlas): la más grande = brazo; de las demás, la de y media más alta = tapa del hombro; las dos de la mano por
    el lado de su normal media (+X = palma, hacia el cuerpo, en el brazo derecho; −X en un izquierdo).

    La etiqueta es el punto más alejado del borde dentro de la isla (rasterizada a res px), con ese radio libre."""
    from scipy.ndimage import distance_transform_edt

    n, lab = islas(FT, len(VT))
    if n != 4:
        raise ValueError(f'se esperaban 4 islas UV (brazo, tapa, dorso, palma) y hay {n}')
    caras = np.bincount(lab, minlength=n)
    brazo = int(caras.argmax())
    resto = [i for i in range(n) if i != brazo]
    y_media = {i: V[F[lab == i]].mean((0, 1))[1] for i in resto}
    tapa = max(resto, key=lambda i: y_media[i])
    mano = [i for i in resto if i != tapa]
    nx = {}
    for i in mano:
        P = V[F[lab == i]]
        nx[i] = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]).sum(0)[0]
    hacia_el_cuerpo = -1 if lado == 'izquierdo' else 1
    palma = max(mano, key=lambda i: hacia_el_cuerpo * nx[i])
    clave = {brazo: 'brazo', tapa: 'tapa', palma: 'palma'}
    clave.update({i: 'dorso' for i in mano if i != palma})
    out = []
    for i in range(n):
        m = lab == i
        t = VT[FT[m]].reshape(-1, 2)
        u0, v0 = t.min(0)
        u1, v1 = t.max(0)
        # máscara de la isla a res px (centros de píxel dentro de algún triángulo)
        mask = np.zeros((res, res), bool)
        for tri in VT[FT[m]] * res - 0.5:
            x0, y0 = np.floor(tri.min(0)).astype(int) + 1
            x1, y1 = np.floor(tri.max(0)).astype(int)
            if x1 < x0 or y1 < y0:
                continue
            xs, ys = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
            q = np.c_[xs.ravel(), ys.ravel()].astype(float)
            a, b, c = tri
            d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
            w1 = ((q[:, 0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (q[:, 1] - a[1])) / d
            w2 = ((b[0] - a[0]) * (q[:, 1] - a[1]) - (q[:, 0] - a[0]) * (b[1] - a[1])) / d
            ok = (w1 >= 0) & (w2 >= 0) & (w1 + w2 <= 1)
            q = q[ok].astype(int)
            q = q[(q >= 0).all(1) & (q < res).all(1)]
            mask[q[:, 1], q[:, 0]] = True
        dist = distance_transform_edt(mask)
        y, x = np.unravel_index(int(dist.argmax()), dist.shape)
        out.append(
            dict(
                clave=clave[i],
                nombre=NOMBRES[clave[i]],
                cara=int(np.nonzero(m)[0][0]),
                caras=int(m.sum()),
                caja=[round(float(u0), 5), round(float(v0), 5), round(float(u1), 5), round(float(v1), 5)],
                etiqueta=[round((x + 0.5) / res, 5), round((y + 0.5) / res, 5)],
                radio=round(float(dist.max()) / res, 5),
            )
        )
    return out


def alisar_bordes(V, F, VT, FT, pasadas=30, esquina_deg=40, vecino=4, anillos=3, solo=None, eps=1e-12):
    """Quita púas y dientes del borde de las islas (astillas de los cortes por planos) sin mover sus esquinas:
    suavizado de Taubin (λ = 0,5, μ = −0,53: no encoge) sobre el lazo, con fijas las esquinas de verdad (giro de más de
    esquina_deg grados medido a ±vecino puntos: una púa de uno o dos puntos no cuenta). Después se relaja una franja
    de `anillos` anillos hacia dentro con pesos de valor medio (mapa de Tutte local) para que los triángulos sigan al
    borde nuevo. Seguro: donde saldría un triángulo invertido o un cruce del borde, el desplazamiento de ese tramo se
    reduce a la mitad y se repite (con desplazamiento 0 son las UV de partida, que ya eran válidas).
    `solo`: islas a alisar (por defecto todas). Devuelve (VT, desplazamiento máximo del borde en unidades UV)."""
    VT0 = VT.copy()
    nvt = len(VT)
    n, lab = islas(FT, nvt)
    objetivo = VT0.copy()
    movido = np.zeros(nvt, bool)
    lazos = []
    for isla, lz in contornos(VT0, FT, lab):
        if solo is not None and isla not in solo:
            continue
        lz = np.array(lz)
        P = VT0[lz].copy()
        m = len(P)
        a = P - np.roll(P, vecino, 0)
        b = np.roll(P, -vecino, 0) - P
        cos = (a * b).sum(1) / (np.linalg.norm(a, axis=1) * np.linalg.norm(b, axis=1) + 1e-30)
        fija = cos < np.cos(np.radians(esquina_deg))
        # una esquina de verdad son varios puntos seguidos con giro grande: se fija el de giro máximo de cada tramo
        esquinas = np.zeros(m, bool)
        i = 0
        while i < m:
            if fija[i]:
                j = i
                while j + 1 < m and fija[j + 1]:
                    j += 1
                esquinas[i + int(np.argmin(cos[i : j + 1]))] = True
                i = j + 1
            else:
                i += 1
        Q = P.copy()
        for _ in range(pasadas):
            for f in (0.5, -0.53):
                L = (np.roll(Q, 1, 0) + np.roll(Q, -1, 0)) / 2 - Q
                L[esquinas] = 0
                Q = Q + f * L
        objetivo[lz] = Q
        movido[lz] = True
        lazos.append(lz)
    # franja interior que se relaja con el borde nuevo fijo (sólo junto al borde que se mueve: con t = 0 en un tramo,
    # sus triángulos vuelven exactamente a las UV de partida)
    W = _pesos_valor_medio(V, F, FT, nvt)
    A = (W + W.T).tocsr()
    A.data[:] = 1
    t = movido.astype(np.float64)  # fracción del desplazamiento que se aplica a cada vértice del borde
    X = VT0.copy()
    for _ in range(40):
        X = VT0.copy()
        X[movido] = VT0[movido] + t[movido, None] * (objetivo[movido] - VT0[movido])
        banda = movido & (t > 0)
        for _ in range(anillos):
            banda |= (A @ banda.astype(np.float64)) > 0
        libre = banda & ~movido
        idx = np.nonzero(libre)[0]
        if len(idx):
            pos = -np.ones(nvt, np.int64)
            pos[idx] = np.arange(len(idx))
            Wl = W[idx]
            Wl = (sp.diags(1 / np.asarray(Wl.sum(1)).ravel()) @ Wl).tocoo()
            dentro = libre[Wl.col]
            M = sp.eye(len(idx), format='csc') - sp.csc_matrix(
                (Wl.data[dentro], (Wl.row[dentro], pos[Wl.col[dentro]])), shape=(len(idx), len(idx))
            )
            fuera = ~dentro
            rhs = np.zeros((len(idx), 2))
            np.add.at(rhs, Wl.row[fuera], Wl.data[fuera, None] * X[Wl.col[fuera]])
            X[idx] = np.c_[spsolve(M, rhs[:, 0]), spsolve(M, rhs[:, 1])]
        malos = np.nonzero(det_uv(X, FT) <= eps)[0]
        culpables = np.zeros(nvt, bool)
        culpables[FT[malos].ravel()] = True
        for lz in lazos:
            for i, j in cruces(X[lz]):
                culpables[lz[[i, (i + 1) % len(lz), j, (j + 1) % len(lz)]]] = True
        if not culpables.any():
            break
        # el borde cercano (anillos + 2) a los culpables cede la mitad
        zona = culpables.copy()
        for _ in range(anillos + 2):
            zona |= (A @ zona.astype(np.float64)) > 0
        t[zona & movido] *= 0.5
        t[t < 0.02] = 0
    else:
        X = VT0.copy()
    desp = float(np.linalg.norm(X[movido] - VT0[movido], axis=1).max()) if movido.any() else 0.0
    return X, desp


def reparar(V, F, VT, FT):
    """Fusiona astillas, alisa el borde de las islas y desenreda los triángulos invertidos. Devuelve (VT, FT, informe).
    Sólo para el OBJ fuente: la malla del repo ya viene reparada y se rehornea tal cual."""
    VT, FT, fusionadas = fusionar_islas_pequenas(V, F, VT, FT)
    VT, inf0 = desenredar(V, F, VT, FT)
    # el alisado es seguro (cede donde juntaría los dos lados de un dedo o invertiría un triángulo)
    VT, desp = alisar_bordes(V, F, VT, FT)
    VT, inf = desenredar(V, F, VT, FT)
    inf['inicial'] = inf0['inicial']
    inf['fusionadas'] = fusionadas
    inf['alisado_px'] = round(desp * 2048, 2)
    return VT, FT, inf
