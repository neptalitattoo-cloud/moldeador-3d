#!/usr/bin/env python3
"""Valida uno o varios .usdz con el marco de validación de USD (usd-core ≥ 26.3; sustituye a usdchecker. Probado con 26.3 y 26.11: en 25.x el wheel de pip falla al cargar los validadores de Hydra).
python3 herramientas/validar_usdz.py [--lado izquierdo] brazo_cliente.usdz [...]"""

import sys
from argparse import ArgumentParser
from pathlib import Path

import numpy as np
from pxr import Usd, UsdGeom, UsdValidation


def errores_brazo(stage, base):
    """Con --lado comprueba también la topología y el atlas UV del brazo exportado."""
    mallas = [UsdGeom.Mesh(p) for p in stage.Traverse() if p.IsA(UsdGeom.Mesh)]
    if len(mallas) != 1:
        return ['Se esperaba una sola malla.']
    m = mallas[0]
    st = UsdGeom.PrimvarsAPI(m).GetPrimvar('st')
    V, VT, F, FT, _ = base
    errores = []
    if (
        len(m.GetPointsAttr().Get() or []) != len(V)
        or m.GetOrientationAttr().Get() != UsdGeom.Tokens.rightHanded
        or not np.array_equal(m.GetFaceVertexCountsAttr().Get(), np.full(len(F), 3))
        or not np.array_equal(m.GetFaceVertexIndicesAttr().Get(), F.ravel())
    ):
        errores.append('La topología o la orientación no coinciden con la base del lado indicado.')
    uv = np.asarray(st.Get()) if st else np.empty((0, 2))
    if (
        not st
        or st.GetInterpolation() != UsdGeom.Tokens.faceVarying
        or not np.array_equal(st.GetIndices(), FT.ravel())
        or uv.shape != VT.shape
        or not np.allclose(uv, VT, rtol=0, atol=1e-6)
    ):
        errores.append('Las UV no coinciden con la base del lado indicado.')
    return errores


parser = ArgumentParser(description='Valida archivos USDZ y, opcionalmente, las UV y caras de un lado del Moldeador.')
parser.add_argument('archivos', nargs='+')
parser.add_argument('--lado', choices=('derecho', 'izquierdo'))
args = parser.parse_args()
base = None
if args.lado:
    sys.path.insert(0, str(Path(__file__).resolve().parent / 'lib'))
    from fit_measures import load_base

    base = load_base(lado=args.lado)
reg = UsdValidation.ValidationRegistry()
ctx = UsdValidation.ValidationContext(reg.GetOrLoadValidatorsByName([m.name for m in reg.GetAllValidatorMetadata()]))
mal = 0
for f in args.archivos:
    stage = Usd.Stage.Open(f)
    errs = [e.GetMessage() for e in ctx.Validate(stage)]
    if base is not None:
        errs.extend(errores_brazo(stage, base))
    mal += len(errs)
    print(f, 'OK' if not errs else f'{len(errs)} problema(s)')
    for e in errs:
        print('  -', e)
sys.exit(1 if mal else 0)
