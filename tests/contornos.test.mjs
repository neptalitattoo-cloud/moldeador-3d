// Se ejecuta con `npm test` (lo importa tests/fit.test.mjs) o sola: node --test tests/contornos.test.mjs
// Contornos de las islas UV v17 para la vista 2D «Textura plana», su PNG y la piel base.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as K from '../js/core.js';

const r = p => new URL('../' + p, import.meta.url);
const meta = JSON.parse(fs.readFileSync(r('data/brazo_derecho.json')));
const bin = fs.readFileSync(r('data/brazo_derecho.bin'));
const base = K.loadBase(meta, bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
const PX = 2048;
const area = P => {
  let a = 0;
  for (let i = 0, n = P.length / 2; i < n; i++) {
    const j = (i + 1) % n;
    a += P[2 * i] * P[2 * j + 1] - P[2 * j] * P[2 * i + 1];
  }
  return a / 2;
};

test('islas UV: 4, con nombre, y la isla de cada cara coincide con el meta', () => {
  const { face, n, info } = K.uvIslands(base);
  assert.equal(n, 4);
  assert.deepEqual(
    info.map(x => x.nombre),
    ['Brazo', 'Tapa del hombro', 'Dorso de la mano', 'Palma'],
  );
  const cuenta = [0, 0, 0, 0];
  for (const k of face) cuenta[k]++;
  assert.deepEqual(
    cuenta,
    info.map(x => x.caras),
  );
  // etiquetas presentes (punto y radio libre) para los nombres de la vista 2D
  for (const x of info) {
    assert.equal(x.etiqueta.length, 2);
    assert.ok(x.radio * PX > 40, x.nombre);
  }
});

test('contornos: un lazo cerrado por isla, antihorario y sin autointersecciones', () => {
  const L = K.uvLoops(base);
  assert.equal(L.length, 4);
  assert.deepEqual(L.map(l => l.isla).sort(), [0, 1, 2, 3]);
  for (const l of L) {
    assert.ok(l.idx.length > 100);
    assert.ok(area(l.pts) > 0, 'orientado como sus caras');
    assert.equal(K.loopCrossings(l.pts), 0, meta.islas[l.isla].nombre);
  }
});

test('contorno suavizado: a ≤ 1 px (a 2048) de la frontera real, sin cruces, más puntos', () => {
  const L = K.uvLoops(base),
    S = K.smoothUVLoops(base);
  for (let i = 0; i < L.length; i++) {
    const nombre = meta.islas[L[i].isla].nombre,
      ida = K.maxDistToLoop(S[i].pts, L[i].pts) * PX,
      vuelta = K.maxDistToLoop(L[i].pts, S[i].pts) * PX;
    assert.ok(ida <= 1 && vuelta <= 1, `${nombre}: ${ida.toFixed(2)} / ${vuelta.toFixed(2)} px`);
    assert.equal(K.loopCrossings(S[i].pts), 0, nombre);
    assert.equal(S[i].pts.length, 4 * L[i].pts.length); // dos pasadas de Chaikin
  }
});

test('Chaikin acotado: una esquina de 90° se redondea como mucho el corte pedido', () => {
  const sq = Float64Array.from([0, 0, 100, 0, 100, 100, 0, 100]),
    s = K.smoothLoop(sq, [0.55, 0.35]);
  assert.ok(K.maxDistToLoop(sq, s) <= 0.9 + 1e-9);
  assert.ok(K.maxDistToLoop(sq, s) > 0.3); // y algo se redondea
  // en un polígono de tramos cortos (2 px), el corte es 1/4 del tramo
  const c = [];
  for (let k = 0; k < 64; k++) c.push(50 + 20 * Math.cos((k * Math.PI) / 32), 50 + 20 * Math.sin((k * Math.PI) / 32));
  const cs = K.smoothLoop(Float64Array.from(c), [0.55, 0.35]);
  assert.ok(K.maxDistToLoop(cs, Float64Array.from(c)) < 0.05);
});

test('tapa del hombro: sus vértices interiores no son del brazo (la carta de los recortes no los usa)', () => {
  const t = K.verticesOnlyIn(base, 'tapa'),
    { face, info } = K.uvIslands(base),
    kt = info.findIndex(x => x.clave === 'tapa');
  let n = 0;
  for (const x of t) n += x;
  assert.ok(n > 50 && n < 1000, `${n}`);
  for (let f = 0; f < face.length; f++)
    if (face[f] !== kt) for (let q = 0; q < 3; q++) assert.equal(t[base.F[3 * f + q]], 0);
});
