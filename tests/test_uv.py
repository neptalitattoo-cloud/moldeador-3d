"""Pruebas de las UV v17 (islas, triángulos invertidos, contornos, márgenes) y de herramientas/lib/uvfix.py.

python3 -m unittest discover -s tests -p 'test_*.py'
"""

import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

RAIZ = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / 'herramientas' / 'lib'))
os.environ.pop('MOLDEADOR_SRC_OBJ', None)  # siempre la malla del repo
import fit_measures as fm  # noqa: E402
import numpy as np  # noqa: E402
import uvfix  # noqa: E402
from scipy.spatial import cKDTree  # noqa: E402

V, VT, F, FT, META = fm.load_base()
N_ISLAS, LAB = uvfix.islas(FT, len(VT))
PX = 2048  # tamaño de referencia de la textura


def densificar(P, paso=0.5 / PX):
    """Puntos cada `paso` a lo largo del polígono cerrado P (para medir distancias entre contornos)."""
    out = []
    for a, b in zip(P, np.roll(P, -1, 0), strict=True):
        k = max(1, int(np.ceil(np.linalg.norm(b - a) / paso)))
        out.append(a + (b - a) * np.arange(k)[:, None] / k)
    return np.vstack(out)


class UVNuevas(unittest.TestCase):
    def test_cuatro_islas_con_nombre(self):
        self.assertEqual(N_ISLAS, 4)
        islas = META['islas']
        self.assertEqual(
            [x['nombre'] for x in islas], ['Brazo', 'Tapa del hombro', 'Dorso de la mano', 'Palma']
        )  # orden de uvfix.islas (primera cara de cada isla)
        for k, x in enumerate(islas):
            self.assertEqual(LAB[x['cara']], k)
            self.assertEqual(int((LAB == k).sum()), x['caras'])

    def test_islas_por_geometria(self):
        # brazo = la más grande; tapa = la más alta; palma mira a +X (hacia el cuerpo) y el dorso a −X
        por = {x['clave']: k for k, x in enumerate(META['islas'])}
        self.assertEqual(int(np.bincount(LAB).argmax()), por['brazo'])
        y = {k: V[F[LAB == k]].mean((0, 1))[1] for k in range(4)}
        self.assertEqual(max((k for k in y if k != por['brazo']), key=y.get), por['tapa'])
        for clave, signo in (('palma', 1), ('dorso', -1)):
            P = V[F[LAB == por[clave]]]
            nx = np.cross(P[:, 1] - P[:, 0], P[:, 2] - P[:, 0]).sum(0)
            self.assertGreater(signo * nx[0] / np.linalg.norm(nx), 0.9, clave)

    def test_etiqueta_dentro_de_su_isla(self):
        for k, x in enumerate(META['islas']):
            p = np.array(x['etiqueta'])
            t = VT[FT[LAB == k]]
            a, b, c = t[:, 0], t[:, 1], t[:, 2]

            def lado(p0, p1, q):
                return (p1[:, 0] - p0[:, 0]) * (q[1] - p0[:, 1]) - (p1[:, 1] - p0[:, 1]) * (q[0] - p0[:, 0])

            dentro = (lado(a, b, p) >= 0) & (lado(b, c, p) >= 0) & (lado(c, a, p) >= 0)
            self.assertTrue(dentro.any(), x['nombre'])
            u0, v0, u1, v1 = x['caja']
            self.assertTrue(u0 <= p[0] <= u1 and v0 <= p[1] <= v1)
            self.assertGreater(x['radio'] * PX, 40, x['nombre'])  # hay sitio para el nombre

    def test_sin_triangulos_invertidos(self):
        # v16 tenía 1 (cara 20996); el OBJ v17 de Blender trae 187 + 6 de una astilla: el horneado los desenreda
        d = uvfix.det_uv(VT, FT)
        self.assertEqual(int((d <= 0).sum()), 0)
        self.assertEqual(META['uv_invertidos'], 0)

    def test_sin_invertidos_al_exportar(self):
        # OBJ y USDA escriben las UV con 6 decimales (con 4 quedaban 18 triángulos finos nulos o invertidos)
        self.assertEqual(int((uvfix.det_uv(np.round(VT, 6), FT) <= 0).sum()), 0)
        self.assertGreater(int((uvfix.det_uv(np.round(VT, 4), FT) <= 0).sum()), 0)  # por eso no bastan 4

    def test_contornos_cerrados_simples_y_antihorarios(self):
        lazos = uvfix.contornos(VT, FT, LAB)
        self.assertEqual(sorted(i for i, _ in lazos), [0, 1, 2, 3])  # un lazo por isla (todas son discos)
        for i, lz in lazos:
            P = VT[lz]
            self.assertEqual(uvfix.autointersecciones(P), 0, META['islas'][i]['nombre'])
            self.assertGreater(uvfix.area_poligono(P), 0)
            # el área encerrada por el lazo = la suma de las áreas de sus triángulos: sin solapes dentro de la isla
            area_tri = 0.5 * uvfix.det_uv(VT, FT[LAB == i]).sum()
            self.assertAlmostEqual(uvfix.area_poligono(P), area_tri, delta=1e-9)

    def test_margen_entre_islas_y_con_el_borde(self):
        # 6 px de sangrado por lado a 2048: entre islas hace falta mucho más que 12 px (aquí ≥ 50)
        lazos = {i: densificar(VT[lz]) for i, lz in uvfix.contornos(VT, FT, LAB)}
        peor = min(
            cKDTree(lazos[j]).query(lazos[i])[0].min() * PX for i in lazos for j in lazos if i < j
        )  # fmt: skip
        self.assertGreater(peor, 40, peor)
        self.assertGreater(min(VT.min(), 1 - VT.max()) * PX, 16)

    def test_rehornear_da_los_mismos_bytes(self):
        with tempfile.TemporaryDirectory() as td:
            env = {k: v for k, v in os.environ.items() if k != 'MOLDEADOR_SRC_OBJ'}
            r = subprocess.run(
                [sys.executable, '-B', str(RAIZ / 'herramientas' / 'web_bake.py'), '--out', td],
                capture_output=True,
                text=True,
                env=env,
            )
            self.assertEqual(r.returncode, 0, r.stderr)
            # mismos datos salvo el último bit de coma flotante (numpy/BLAS de otra máquina, p. ej. la CI, redondea distinto)
            nuevo = json.loads((pathlib.Path(td) / 'brazo_derecho.json').read_text())
            repo = json.loads((RAIZ / 'data' / 'brazo_derecho.json').read_text())
            casi_igual(self, nuevo, repo, 'json')
            bn = (pathlib.Path(td) / 'brazo_derecho.bin').read_bytes()
            br = (RAIZ / 'data' / 'brazo_derecho.bin').read_bytes()
            self.assertEqual(len(bn), len(br))
            for k, (off, n, dt) in repo['blobs'].items():
                a = np.frombuffer(bn, dtype=dt, count=n, offset=off)
                b = np.frombuffer(br, dtype=dt, count=n, offset=off)
                if a.dtype.kind == 'f':
                    np.testing.assert_allclose(a, b, rtol=1e-5, atol=1e-5, err_msg=k)
                else:
                    np.testing.assert_array_equal(a, b, err_msg=k)


def casi_igual(tc, a, b, ruta):
    if isinstance(a, dict):
        tc.assertEqual(sorted(a), sorted(b), ruta)
        for k in a:
            casi_igual(tc, a[k], b[k], f'{ruta}.{k}')
    elif isinstance(a, list):
        tc.assertEqual(len(a), len(b), ruta)
        for i, (x, y) in enumerate(zip(a, b, strict=True)):
            casi_igual(tc, x, y, f'{ruta}[{i}]')
    elif isinstance(a, float) or isinstance(b, float):
        tc.assertAlmostEqual(a, b, delta=1e-6 * max(1.0, abs(b)), msg=ruta)
    else:
        tc.assertEqual(a, b, ruta)


def rejilla(n=8):
    """Malla plana n×n (en 3D z = 0) con UV = (x, y)/n: un disco con todos los triángulos bien orientados."""
    xs, ys = np.meshgrid(np.arange(n + 1), np.arange(n + 1))
    V3 = np.c_[xs.ravel(), ys.ravel(), np.zeros(xs.size)].astype(float)
    F3 = []
    for y in range(n):
        for x in range(n):
            a = y * (n + 1) + x
            F3 += [[a, a + 1, a + n + 2], [a, a + n + 2, a + n + 1]]
    F3 = np.array(F3)
    return V3, F3, V3[:, :2] / n, F3.copy()


class UvFix(unittest.TestCase):
    def test_desenreda_un_pliegue_interior(self):
        V3, F3, T, FT3 = rejilla()
        T = T.copy()
        T[40] = T[40] + [0.3, 0.25]  # un vértice interior saltado: varios triángulos invertidos
        self.assertGreater(int((uvfix.det_uv(T, FT3) <= 0).sum()), 0)
        T2, inf = uvfix.desenredar(V3, F3, T, FT3)
        self.assertEqual(inf['final'], 0)
        self.assertTrue((uvfix.det_uv(T2, FT3) > 0).all())

    def test_desenreda_un_pliegue_en_el_borde(self):
        V3, F3, T, FT3 = rejilla()
        T = T.copy()
        T[4] = T[4] + [0, 0.3]  # vértice del borde de abajo metido hacia dentro: pliegue
        T2, inf = uvfix.desenredar(V3, F3, T, FT3)
        self.assertEqual(inf['final'], 0)
        self.assertEqual(uvfix.autointersecciones(T2[uvfix.contornos(T2, FT3)[0][1]]), 0)

    def test_fusiona_una_astilla(self):
        V3, F3, T, FT3 = rejilla()
        # la última cara con sus propias UV (isla suelta de 1 cara, lejos): se suelda a la rejilla
        T = np.vstack([T, [[5, 5], [5.1, 5], [5.1, 5.1]]])
        FT3 = FT3.copy()
        FT3[-1] = [len(T) - 3, len(T) - 2, len(T) - 1]
        self.assertEqual(uvfix.islas(FT3, len(T))[0], 2)
        T2, FT2, n = uvfix.fusionar_islas_pequenas(V3, F3, T, FT3, min_frac=0.01)
        self.assertEqual(n, 1)
        self.assertEqual(uvfix.islas(FT2, len(T2))[0], 1)
        self.assertTrue((uvfix.det_uv(T2, FT2) > 0).all())

    def test_alisado_quita_una_pua_y_no_toca_las_esquinas(self):
        V3, F3, T, FT3 = rejilla(16)
        T = T.copy()
        T[8] = T[8] + [0, -0.02]  # púa hacia fuera en el borde de abajo
        T2, desp = uvfix.alisar_bordes(V3, F3, T, FT3)
        self.assertLess(abs(T2[8, 1]), 0.012)  # la púa baja a menos de la mitad
        for esquina in (0, 16, 16 * 17, 17 * 17 - 1):
            self.assertLess(np.linalg.norm(T2[esquina] - T[esquina]), 1e-9)
        self.assertTrue((uvfix.det_uv(T2, FT3) > 0).all())

    def test_cruces_de_un_polígono(self):
        cuadrado = np.array([[0, 0], [1, 0], [1, 1], [0, 1]], float)
        lazo = np.array([[0, 0], [1, 1], [1, 0], [0, 1]], float)  # «pajarita»
        self.assertEqual(uvfix.autointersecciones(cuadrado), 0)
        self.assertEqual(uvfix.autointersecciones(lazo), 1)


class SplitLayers(unittest.TestCase):
    def test_mascara_y_piel_con_alfa_suave(self):
        from PIL import Image

        with tempfile.TemporaryDirectory() as td:
            src = pathlib.Path(td) / 'tex.png'
            im = np.zeros((512, 512, 3), np.uint8)
            im[:] = (200, 160, 130)
            im[100:200, 50:150] = (30, 30, 30)  # «tinta»
            Image.fromarray(im).save(src)
            r = subprocess.run(
                [sys.executable, '-B', str(RAIZ / 'herramientas' / 'split_layers.py'), str(src), td],
                capture_output=True,
                text=True,
            )
            self.assertEqual(r.returncode, 0, r.stderr)
            mask = np.asarray(Image.open(pathlib.Path(td) / 'mascara_islas_uv.png'))
            piel = np.asarray(Image.open(pathlib.Path(td) / 'piel_base.png'))[..., 3]
            for nombre, a in (('máscara', mask), ('piel', piel)):
                borde = int(((a > 0) & (a < 255)).sum())
                self.assertGreater(borde, 1000, nombre)  # alfa intermedio en el contorno (antes, sólo 0 y 255)
                self.assertGreater(
                    int((a == 255).sum()), 20 * borde, nombre
                )  # y sólo en el contorno (≈ 40 veces menos)
            self.assertTrue((piel >= mask).all())  # la piel cubre las islas y su sangrado
            info = json.loads((pathlib.Path(td) / '_split.json').read_text())
            self.assertLess(info['err_mean'], 2)


if __name__ == '__main__':
    unittest.main()
