"""Pruebas de las herramientas Python: python3 -m unittest discover -s tests -p 'test_*.py'"""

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


class LoadBase(unittest.TestCase):
    def test_lee_el_bin_del_repo(self):
        V, VT, F, FT, meta = fm.load_base()
        disk = json.loads((RAIZ / 'data' / 'brazo_derecho.json').read_text())
        self.assertEqual(meta, disk)
        self.assertEqual(V.shape, (meta['nV'], 3))
        self.assertEqual(VT.shape, (meta['nVT'], 2))
        self.assertEqual(F.shape, (meta['nF'], 3))
        self.assertEqual(FT.shape, (meta['nF'], 3))
        self.assertTrue(np.isfinite(V).all() and np.isfinite(VT).all())
        self.assertTrue(0 <= F.min() and F.max() < len(V) and FT.max() < len(VT))

    def test_modulo_usa_la_base_del_repo(self):
        self.assertEqual(len(fm.V0), json.loads((RAIZ / 'data' / 'brazo_derecho.json').read_text())['nV'])

    def test_medidas_plausibles(self):
        # estaciones del meta (antes fijas: 25,5 / 49,5 / 64,93, que sólo valían para la malla anterior)
        meta = fm.load_base()[4]
        M = fm.measure(fm.V0)
        for k, lo, hi in [('S_WR', 12, 22), ('S_EL', 20, 32), ('S_AX', 24, 40)]:  # muñeca, codo, axila (cm)
            s = meta[k]
            self.assertTrue(lo < M['circ'](s) < hi, (k, s, M['circ'](s)))
        self.assertTrue(0 < M['tape'](meta['S_AX']) < M['tape'](meta['S_EL']) < M['tape'](meta['S_WR']))

    def test_direcciones_2d(self):
        meta = fm.load_base()[4]
        o, b = np.array(meta['dir_outer']), np.array(meta['dir_back'])
        self.assertAlmostEqual(np.linalg.norm(o), 1, places=4)
        self.assertAlmostEqual(abs(o @ b), 0, places=4)

    def test_base_izquierda_reflejada_y_medidas_independientes(self):
        md, d = fm.load_base_arrays()
        mi, i = fm.load_base_arrays(lado='izquierdo')
        self.assertEqual(mi['lado'], 'izquierdo')
        self.assertEqual(mi['part'], 'brazo_izquierdo')
        for k in ('V0', 'C', 'T', 'off'):
            np.testing.assert_array_equal(i[k], d[k] * [-1, 1, 1])
        for k in ('F', 'FT'):
            np.testing.assert_array_equal(i[k], d[k][:, [0, 2, 1]])
        np.testing.assert_array_equal(i['VT'][:, 0], 1 - d['VT'][:, 0].astype(np.float64))
        tri = i['VT'][i['FT']]
        u, v = tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0]
        self.assertTrue(np.all(u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0] > 0))
        islas = uvfix.nombrar_islas(i['V0'], i['F'], i['VT'], i['FT'], res=64, lado='izquierdo')
        self.assertEqual([(x['clave'], x['cara']) for x in islas], [(x['clave'], x['cara']) for x in mi['islas']])
        medidas = [fm.measure(b['V0'], caras=b['F'], lm=m['lm']) for m, b in ((md, d), (mi, i))]
        for k in ('S_AX', 'S_EL', 'S_WR'):
            self.assertEqual(md[k], mi[k])
            for f in ('circ', 'tape'):
                self.assertAlmostEqual(medidas[0][f](md[k]), medidas[1][f](mi[k]), delta=0.01)

    def test_usdz_izquierdo_se_valida_con_sus_uv_y_caras(self):
        from PIL import Image

        sys.path.insert(0, str(RAIZ / 'herramientas'))
        from usdz_writer import write_usdz

        V, VT, F, FT, _ = fm.load_base(lado='izquierdo')
        with tempfile.TemporaryDirectory() as tmp:
            png = pathlib.Path(tmp) / 'piel.png'
            usdz = pathlib.Path(tmp) / 'brazo_izquierdo.usdz'
            Image.new('RGB', (1, 1), (224, 172, 150)).save(png)
            self.assertTrue(write_usdz(V, VT, F, FT, png, usdz, 'brazo_izquierdo'))
            for lado, codigo in (('izquierdo', 0), ('derecho', 1)):
                proc = subprocess.run(
                    [sys.executable, str(RAIZ / 'herramientas' / 'validar_usdz.py'), '--lado', lado, str(usdz)],
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(proc.returncode, codigo, proc.stdout + proc.stderr)


class VersionSw(unittest.TestCase):
    """version_sw.py no deja reutilizar una versión si cambió algún archivo precacheado."""

    def setUp(self):
        import shutil
        import tempfile

        self.tmp = pathlib.Path(tempfile.mkdtemp())
        for f in [
            'index.html',
            'sw.js',
            'manifest.webmanifest',
            'css',
            'js',
            'data',
            'vendor',
            'icons',
            'herramientas',
        ]:
            src = RAIZ / f
            (shutil.copytree if src.is_dir() else shutil.copy)(src, self.tmp / f)
        self.addCleanup(shutil.rmtree, self.tmp)

    def vsw(self, *args):
        import subprocess

        return subprocess.run(
            [sys.executable, str(RAIZ / 'herramientas' / 'version_sw.py'), *args, '--root', str(self.tmp)],
            capture_output=True,
            text=True,
        )

    def test_reutilizar_version_tras_un_cambio(self):
        import re

        n = int(re.search(r'moldeador-v(\d+)', (self.tmp / 'sw.js').read_text()).group(1))
        self.assertEqual(self.vsw(str(n), '--force').returncode, 0)  # punto de partida limpio
        self.assertEqual(self.vsw('--check').returncode, 0)
        with open(self.tmp / 'css' / 'app.css', 'a') as fh:
            fh.write('/* cambio */\n')
        self.assertNotEqual(self.vsw('--check').returncode, 0)  # la CI lo detecta
        self.assertNotEqual(self.vsw(str(n)).returncode, 0)  # misma N: rechazada
        self.assertNotEqual(self.vsw(str(n - 1)).returncode, 0)  # menor: rechazada
        self.assertEqual(self.vsw(str(n + 1)).returncode, 0)  # N+1: bien
        self.assertEqual(self.vsw('--check').returncode, 0)
        html = (self.tmp / 'index.html').read_text()
        self.assertIn(f'three.module.min.js?v={n + 1}', html)  # vendor/ también versionado
        sys.path.insert(0, str(RAIZ / 'herramientas'))
        import version_sw

        self.assertIn(f"'sha256-{version_sw.hash_csp(html)}'", html)  # la CSP sigue autorizando el importmap


if __name__ == '__main__':
    unittest.main()
