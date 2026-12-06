"""Pruebas de la malla base horneada (data/brazo_derecho.*), derivada de Human Base Meshes (CC0).

python3 -m unittest discover -s tests -p 'test_*.py'
"""

import os
import pathlib
import sys
import unittest

RAIZ = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ / 'herramientas' / 'lib'))
os.environ.pop('MOLDEADOR_SRC_OBJ', None)  # siempre la malla del repo
import fit_measures as fm  # noqa: E402
import numpy as np  # noqa: E402
from objio import uv_components  # noqa: E402

V, VT, F, FT, META = fm.load_base()
UV_RES = 1024  # px: rasterizado para comprobar solapes entre islas UV


def aristas(F):
    E = np.sort(np.r_[F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]], axis=1)
    _, n = np.unique(E, axis=0, return_counts=True)
    return n


class Topologia(unittest.TestCase):
    def test_cerrada_y_variedad(self):
        n = aristas(F)
        self.assertEqual(int((n == 1).sum()), 0, 'aristas de borde')
        self.assertEqual(int((n > 2).sum()), 0, 'aristas con más de dos caras')

    def test_sin_caras_degeneradas(self):
        self.assertTrue((F[:, 0] != F[:, 1]).all() and (F[:, 1] != F[:, 2]).all() and (F[:, 0] != F[:, 2]).all())
        area = 0.5 * np.linalg.norm(np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]]), axis=1)
        self.assertGreater(area.min(), 1e-6)
        t = VT[FT]
        a_uv = 0.5 * np.abs(
            (t[:, 1, 0] - t[:, 0, 0]) * (t[:, 2, 1] - t[:, 0, 1])
            - (t[:, 2, 0] - t[:, 0, 0]) * (t[:, 1, 1] - t[:, 0, 1])
        )
        self.assertGreater(a_uv.min(), 0, 'triángulos UV de área nula')

    def test_orientacion_hacia_fuera(self):
        # volumen con signo positivo: las normales miran hacia fuera (la vista 3D y el USDZ usan una sola cara)
        a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
        self.assertGreater((a * np.cross(b, c)).sum() / 6, 0)

    def test_uv_dentro_y_4_islas(self):
        self.assertTrue((VT >= 0).all() and (VT <= 1).all())
        n, lab = uv_components(FT, len(VT))
        self.assertEqual(n, 4)  # brazo, tapa del hombro, dorso y palma de la mano
        cuenta = np.bincount(lab)
        self.assertGreater(cuenta.max(), 0.4 * len(F))  # la isla del brazo es la grande

    def test_islas_sin_solapes(self):
        n, lab = uv_components(FT, len(VT))
        dueno = np.full((UV_RES, UV_RES), -1, np.int32)
        choques = 0
        for f in range(len(FT)):
            p = VT[FT[f]] * UV_RES - 0.5  # centros de píxel
            x0, y0 = np.floor(p.min(0)).astype(int) + 1
            x1, y1 = np.floor(p.max(0)).astype(int)
            if x1 < x0 or y1 < y0:
                continue
            xs, ys = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1))
            q = np.c_[xs.ravel(), ys.ravel()].astype(float)
            a, b, c = p
            d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
            w1 = ((q[:, 0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (q[:, 1] - a[1])) / d
            w2 = ((b[0] - a[0]) * (q[:, 1] - a[1]) - (q[:, 0] - a[0]) * (b[1] - a[1])) / d
            dentro = (w1 > 1e-6) & (w2 > 1e-6) & (w1 + w2 < 1 - 1e-6)
            q = q[dentro].astype(int)
            if not len(q):
                continue
            prev = dueno[q[:, 1], q[:, 0]]
            choques += int(((prev >= 0) & (prev != lab[f])).sum())
            dueno[q[:, 1], q[:, 0]] = lab[f]
        self.assertEqual(choques, 0, 'píxeles UV compartidos por dos islas')


class Meta(unittest.TestCase):
    def test_estaciones_ordenadas(self):
        self.assertTrue(0 < META['S_WR'] < META['S_EL'] < META['S_AX'] < META['s_tip'], META)

    def test_lm_centre_y_fuente_lado(self):
        self.assertIn('ref_lateral', META['lm'])
        cara, *w = META['lm']['ref_lateral']
        self.assertTrue(0 <= cara < META['nF'])
        self.assertAlmostEqual(sum(w), 1, places=6)
        y0, y1 = META['centre_y']
        self.assertTrue(V[:, 1].min() < y0 < y1 < V[:, 1].max())
        self.assertIn('CC0', META['fuente'])
        self.assertIn('Human Base Meshes', META['fuente'])
        self.assertEqual(META['lado'], 'derecho')
        self.assertEqual(META['nV'], len(V))

    def test_fit_measures_usa_el_meta(self):
        # sin píxel UV fijo: el punto lateral y el tramo de la línea central salen del meta horneado
        self.assertEqual(fm.LM, META['lm'])
        self.assertEqual(fm.CENTRE_Y, META['centre_y'])
        self.assertFalse(hasattr(fm, 'LM_PX'))

    def test_punto_lateral_es_lateral(self):
        # brazo derecho: lateral = -X; el punto de referencia está en el lado de x mínima a su altura
        p = fm.lm_pos(V, 'ref_lateral')
        franja = V[np.abs(V[:, 1] - p[1]) < 1]
        self.assertLess(p[0], franja[:, 0].min() + 0.5)
        o = np.array(META['dir_outer'])
        self.assertLess(o[0], -0.9)  # la vista 2D «exterior» mira hacia -X
        self.assertLess(META['dir_back'][2], -0.9)  # y «detrás» hacia -Z (el frente es +Z)

    def test_rango_por_defecto(self):
        # el rango por defecto (25 % / 6,3 % del alto) es el que reproduce el -17..30 de la malla anterior
        y0, y1 = fm.default_centre_y(np.array([[0, -34.163, 0], [0, 34.488, 0]]))
        self.assertAlmostEqual(y0, -17.0, delta=0.01)
        self.assertAlmostEqual(y1, 30.163, delta=0.01)

    def test_punto_lateral_del_brazo_izquierdo(self):
        # el mismo cálculo en espejo (lado izquierdo: x máxima) da la misma cara: listo para hornear brazo_izquierdo
        joints = {'codo': [0, 1.1, 0], 'hombro': [0, 30.1, 0]}
        Vm = V * [-1, 1, 1]
        self.assertEqual(fm.lateral_ref(Vm, F, joints, 'izquierdo')[0], fm.lateral_ref(V, F, joints, 'derecho')[0])

    def test_tramo_central_proporcional(self):
        # en la base, el del meta; en una malla moldeada más corta, el mismo tramo relativo
        self.assertEqual(fm.centre_y_for(V), META['centre_y'])
        Vc = V * [1, 0.8, 1] + [0, (V[:, 1].max() * 0.2), 0]  # misma punta de hombro, 20 % más corta
        y0, y1 = fm.centre_y_for(Vc)
        self.assertAlmostEqual(y1, META['centre_y'][1] * 0.8 + V[:, 1].max() * 0.2, places=4)
        self.assertAlmostEqual(y1 - y0, 0.8 * (META['centre_y'][1] - META['centre_y'][0]), places=4)

    def test_marco_de_la_mano(self):
        a = np.array(META['hand_a'])
        self.assertAlmostEqual(np.linalg.norm(a), 1, places=4)
        self.assertLess(a[1], -0.95)  # la mano cuelga (Y abajo)
        self.assertTrue(14 < META['HL0'] < 22, META['HL0'])
        self.assertTrue(0.35 < META['mcp_frac'] < 0.6)


class Medidas(unittest.TestCase):
    """Contornos y cintas de la malla base en rangos anatómicos de un adulto (cm)."""

    @classmethod
    def setUpClass(cls):
        cls.M = fm.measure(V)

    def test_contornos(self):
        m, c = META, self.M['circ']
        mb, ma = (m['S_AX'] + m['S_EL']) / 2, (m['S_EL'] + m['S_WR']) / 2
        for nombre, s, lo, hi in [
            ('axila', m['S_AX'], 26, 45),
            ('mitad bíceps', mb, 24, 42),
            ('codo', m['S_EL'], 22, 36),
            ('mitad antebrazo', ma, 20, 34),
            ('muñeca', m['S_WR'], 14, 22),
        ]:
            self.assertTrue(lo < c(s) < hi, (nombre, c(s)))
        self.assertLess(c(m['S_WR']), c(ma))  # la muñeca es lo más estrecho
        self.assertLess(c(m['S_EL']), c(m['S_AX']))

    def test_cintas(self):
        m, t = META, self.M['tape']
        ax, el, wr = t(m['S_AX']), t(m['S_EL']), t(m['S_WR'])
        self.assertTrue(12 < ax < 30, ax)
        self.assertTrue(26 < el < 46, el)
        self.assertTrue(18 < wr - el < 32, wr - el)
        self.assertTrue(48 < wr < 75, wr)

    def test_bin_coincide_con_la_medida_python(self):
        # sv/off/C/T horneados = los que calcula fit_measures con el meta (la web y Python miden igual)
        raw = (RAIZ / 'data' / 'brazo_derecho.bin').read_bytes()

        def blob(k):
            o, n, dt = META['blobs'][k]
            return np.frombuffer(raw, dtype=dt, count=n, offset=o).astype(np.float64)

        self.assertLess(np.abs(blob('sv') - self.M['s_v']).max(), 1e-3)
        self.assertLess(np.abs(blob('C').reshape(-1, 3) - self.M['C']).max(), 1e-3)


class SinMallaAnterior(unittest.TestCase):
    def test_ningun_archivo_menciona_la_malla_anterior(self):
        # textos de la malla anterior, partidos para que este archivo no se encuentre a sí mismo
        prohibidos = [('115' + '35').encode(), ('free' + '3d').encode(), ('arm_' + 'v3').encode()]
        saltar = {'.git', 'node_modules', 'test-results', 'playwright-report', 'usdz-prueba', '__pycache__', '.venv'}
        malos = []
        for raiz, dirs, archivos in os.walk(RAIZ):
            dirs[:] = [d for d in dirs if d not in saltar]
            for a in archivos:
                p = pathlib.Path(raiz) / a
                datos = p.read_bytes().lower()
                malos += [f'{p.relative_to(RAIZ)}: {x.decode()}' for x in prohibidos if x in datos]
        self.assertEqual(malos, [])


if __name__ == '__main__':
    unittest.main()
