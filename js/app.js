import * as THREE from 'three';
import { OrbitControls } from 'three/addons/OrbitControls.js';
import { zipSync } from '../vendor/fflate.js?v=18';
import * as K from './core.js?v=18';
import { PARTS, partFromQuery } from './parts.js?v=18';
import { View2D } from './view2d.js?v=18';
import { FotoEditor } from './editor.js?v=18';
import * as FO from './foto.js?v=18';
import { DecalGL } from './decalgl.js?v=18';

// ---------- entorno y utilidades ----------
const $ = id => document.getElementById(id);
const status = t => {
  $('status').textContent = t;
};
const IS_IOS =
  /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
// iPhone también con «Solicitar sitio web de escritorio» (se presenta como Mac): se detecta por el tamaño de pantalla
const IS_IPHONE = /iPhone|iPod/.test(navigator.userAgent) || (IS_IOS && Math.min(screen.width, screen.height) < 500);
const NARROW = matchMedia('(max-width: 820px)');
const MAX_TEX = IS_IPHONE ? 2048 : 4096; // PNG que va al USDZ/OBJ/capas
const MAX_PREVIEW = IS_IOS ? 2048 : 4096; // visor 3D y vista 2D
const MAX_UPLOAD_PX = 8192,
  MAX_UPLOAD_MB = 50;
const DEBUG = new URLSearchParams(location.search).has('debug');
const NOGL = new URLSearchParams(location.search).has('nogl'); // fuerza el pintado 2D de respaldo (pruebas)
const dbg = (k, v) => {
  if (DEBUG) window[k] = v;
}; // variables de depuración sólo con ?debug
const release = (...cs) => {
  for (const c of cs) if (c && c.width) c.width = c.height = 0;
};
const fitSize = (w, h, max) => {
  const k = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
};
const tick = () => new Promise(r => setTimeout(r, 30));
const BLEED = 6; // px de sangrado alrededor de las islas UV (a 2048 px)
let bleedPx = BLEED; // (sólo las pruebas lo cambian, con ?debug)
const SKIN_NEUTRAL = '#e3c2aa';
const SKIN_KEY = 'moldeador.tono';
let skinColor = SKIN_NEUTRAL; // tono de piel: neutro, del cuentagotas o del selector de color
const PREVIEW_BG = '#b9a99c';
const TATTOO_BLUE = '#1e7fd8',
  GUIDE_PINK = '#ff3d9a';

const PART_ID = partFromQuery(location.search),
  part = PARTS[PART_ID];
let fichaEditada = false,
  cambiandoBrazo = false;
let base = null,
  result = null,
  resultKey = null;
let userImg = null,
  tatImg = null,
  geo = null,
  mesh = null,
  texCanvas = null,
  texture = null,
  idxMap = null;

// ---------- formulario ----------
const MEDIDA_IDS = () => [...part.largos, ...part.contornos].map(([id]) => id).concat('largo_mano', 'c_nudillos');
function num(id) {
  const s = String($(id).value).trim().replace(',', '.');
  if (!s) return null;
  const v = Number(s);
  return Number.isFinite(v) ? v : NaN;
}
function buildForm() {
  for (const [id, p] of Object.entries(PARTS)) {
    if (!p.activo) continue;
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: p.nombre });
    b.setAttribute('aria-pressed', id === PART_ID);
    b.onclick = () => {
      if (id === PART_ID) return;
      if (
        fichaEditada &&
        !confirm(
          `Al cambiar a «${p.nombre}» se perderá la ficha abierta, incluida la foto y los recortes. ¿Cambiar de brazo?`,
        )
      )
        return;
      const u = new URL(location.href);
      u.searchParams.set('parte', id);
      cambiandoBrazo = true;
      location.assign(u.href);
    };
    $('parte').append(b);
  }
  addEventListener('pageshow', () => {
    cambiandoBrazo = false;
  });
  const mk = (box, list) =>
    list.forEach(([id, lab, ej]) => {
      const [lo, hi] = K.RANGOS[id] || [1, 200];
      const l = document.createElement('label');
      l.append(lab);
      const i = Object.assign(document.createElement('input'), {
        type: 'text', // con type=number Safari en iOS vacía «32,5» con teclado español
        id,
        placeholder: `ej. ${ej}`,
        autocomplete: 'off',
        title: `Entre ${lo} y ${hi} cm`,
      });
      i.dataset.min = lo;
      i.dataset.max = hi;
      i.inputMode = 'decimal';
      const h = Object.assign(document.createElement('small'), { className: 'help' });
      h.dataset.for = id;
      l.append(i, h);
      box.append(l);
    });
  mk($('largos'), part.largos);
  mk($('contornos'), part.contornos);
  for (const id of ['largo_mano', 'c_nudillos']) {
    const [lo, hi] = K.RANGOS[id];
    $(id).title = `Entre ${lo} y ${hi} cm (opcional)`;
  }
  document.querySelectorAll('.help').forEach(el => {
    el.textContent = (part.ayuda || {})[el.dataset.for] || '';
  });
  for (const id of Object.keys(GUIDE_NUM)) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener('focus', () => {
      focusId = id;
      refreshGuides();
    });
    el.addEventListener('blur', () => {
      setTimeout(() => {
        if (focusId === id) {
          focusId = null;
          refreshGuides();
        }
      }, 150);
    });
  }
  $('addTat').onclick = () => addTat('', '', '');
  $('ejemplo').onclick = loadExample;
}
function loadExample() {
  fichaEditada = true;
  const ej = part.ejemplo || {};
  for (const [id, , v] of [...part.largos, ...part.contornos]) $(id).value = v;
  $('largo_mano').value = ej.largo_mano ?? '';
  $('c_nudillos').value = ej.c_nudillos ?? '';
  $('cliente').value = ej.cliente || 'Ejemplo';
  $('tatuajes').replaceChildren();
  (ej.tatuajes || []).forEach(t => addTat(...t));
  paintTexture();
  refreshExportable();
  refreshSummary();
  status('Ejemplo cargado. Pulsa «Moldear».');
}
// H34: un solo criterio visible: cada tatuaje (existente o recorte) dice dónde quedan su borde de arriba y el de abajo
const fmtCm = v => v.toFixed(1).replace('.', ',');
const bordesTxt = (arriba, abajo) =>
  abajo == null ? `arriba ${fmtCm(arriba)} cm` : `arriba ${fmtCm(arriba)} · abajo ${fmtCm(abajo)} cm`;
const numCampo = el => parseFloat(el.value.replace(',', '.'));
function addTat(n, d, w) {
  fichaEditada = true;
  const div = document.createElement('div');
  div.className = 'tat';
  const rango = Object.assign(document.createElement('small'), { className: 'hint t-rango' });
  const upd = () => {
    const dd = numCampo(div.querySelector('.td')),
      ww = numCampo(div.querySelector('.tw'));
    rango.textContent = Number.isFinite(dd) ? bordesTxt(dd, Number.isFinite(ww) && ww > 0 ? dd + ww : null) : '';
  };
  const field = (lab, cls, val, numeric, sub) => {
    const l = document.createElement('label');
    l.append(lab);
    if (sub) l.append(Object.assign(document.createElement('small'), { className: 'sub', textContent: sub }));
    const i = document.createElement('input');
    i.className = cls;
    i.value = val;
    if (numeric) {
      i.type = 'text';
      i.inputMode = 'decimal';
      i.autocomplete = 'off';
    }
    i.addEventListener('input', () => {
      upd();
      refreshSummary();
    });
    i.addEventListener('change', () => paintTexture());
    l.append(i);
    return l;
  };
  const x = Object.assign(document.createElement('button'), {
    type: 'button',
    className: 'ghost quitar',
    textContent: '✕',
    title: 'Quitar tatuaje',
  });
  x.setAttribute('aria-label', 'Quitar tatuaje');
  x.onclick = () => {
    div.remove();
    paintTexture();
    refreshSummary();
  };
  div.append(
    field('Nombre', 'tn', n, false),
    field('Borde de arriba', 'td', d, true, 'cm desde el hombro'),
    field('Largo (opc.)', 'tw', w, true, 'hacia la muñeca, cm'),
    x,
    rango,
  );
  $('tatuajes').appendChild(div);
  upd();
}
function tattoos() {
  return [...document.querySelectorAll('.tat')]
    .map(d => ({
      n: d.querySelector('.tn').value.trim(),
      d: parseFloat(d.querySelector('.td').value.replace(',', '.')),
      w: parseFloat(d.querySelector('.tw').value.replace(',', '.')),
    }))
    .filter(t => Number.isFinite(t.d) && t.d > 0 && t.d < 120)
    .concat(decals.map(dc => ({ n: dc.name, d: Math.max(0.1, dc.d - dc.alto / 2), w: dc.alto, foto: true })));
  // (en «Tatuajes existentes» d es el borde de arriba y w el largo hacia la muñeca; para los
  // recortes se pasa igual: borde de arriba = centro − alto/2 y w = alto)
}
// resumen bajo la tabla: los mismos números y nombres que en cada fila (H34); se rehace al cambiar tatuajes o recortes
function guiasResumen() {
  const out = [];
  for (const t of tattoos()) {
    if (t.foto) continue;
    const largo = Number.isFinite(t.w) && t.w > 0;
    out.push(`${t.n || 'tatuaje'}: ${bordesTxt(t.d, largo ? t.d + t.w : null)}${largo ? ` (largo ${fmt1(t.w)})` : ''}`);
  }
  for (const dc of decals) out.push(`${dc.name}: ${decalBordes(dc)} (alto ${fmt1(dc.alto)})`);
  return out.join('; ');
}
function refreshSummary() {
  const el = $('resumenGuias');
  if (el) el.textContent = guiasResumen() || 'ninguna';
}
function readInputs() {
  const raw = {},
    labels = { largo_mano: '9. Largo mano', c_nudillos: '10. Contorno nudillos' };
  for (const [id, lab] of [...part.largos, ...part.contornos]) {
    raw[id] = num(id);
    labels[id] = lab;
  }
  raw.largo_mano = num('largo_mano');
  raw.c_nudillos = num('c_nudillos');
  return K.validateInputs(raw, labels);
}
const inputsKey = () =>
  MEDIDA_IDS()
    .map(id => $(id).value.trim().replace(',', '.'))
    .join('|');
const fresh = () => !!result && resultKey === inputsKey();

// ---------- capas: base (piel en la silueta UV), guías (PNG aparte), tatuaje (PNG aparte) ----------
const mkCanvas = (W, H) => {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  return c;
};
function texSize() {
  return userImg ? fitSize(userImg.naturalWidth, userImg.naturalHeight, MAX_TEX) : [2048, 2048];
} // mantiene la proporción
function previewSize() {
  const [W, H] = texSize();
  return fitSize(W, H, MAX_PREVIEW);
}
function baseLayer([W, H] = texSize()) {
  // piel neutra solo dentro de las islas UV (+ sangrado) y transparente fuera; o la capa base del usuario
  const c = mkCanvas(W, H),
    g = c.getContext('2d');
  if (userImg) {
    g.drawImage(userImg, 0, 0, W, H);
    return c;
  }
  // v17: relleno por los contornos exactos de las islas (unión de sus triángulos) y sangrado = el mismo contorno trazado
  // con 2 × BLEED px y uniones redondas: borde suave y antialiasado, sin los dientes del trazo de 12 px por triángulo
  g.beginPath();
  for (const l of K.uvLoops(base)) {
    const P = l.pts;
    for (let i = 0; i < P.length; i += 2) g[i ? 'lineTo' : 'moveTo'](P[i] * W, (1 - P[i + 1]) * H);
    g.closePath();
  }
  g.fillStyle = g.strokeStyle = skinColor;
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.lineWidth = (2 * BLEED * W) / 2048;
  g.fill();
  g.stroke();
  return c;
}
let baseCache = null,
  tatCache = null;
function getBaseLayer() {
  const [W, H] = texSize();
  if (
    !baseCache ||
    baseCache.width !== W ||
    baseCache.height !== H ||
    baseCache.src !== userImg ||
    baseCache.skin !== skinColor
  ) {
    release(baseCache);
    baseCache = baseLayer();
    baseCache.src = userImg;
    baseCache.skin = skinColor;
  }
  return baseCache;
}
// capa de tatuaje = PNG subido (si hay) + recortes de la foto colocados sobre el brazo
function getTattooLayer() {
  if (!tatImg && !decals.length) {
    release(tatCache);
    tatCache = null;
    return null;
  }
  const [W, H] = texSize(),
    P = result ? result.P : base.V0;
  if (
    !tatCache ||
    tatCache.width !== W ||
    tatCache.height !== H ||
    tatCache.src !== tatImg ||
    tatCache.ver !== decalVer ||
    tatCache.P !== P
  ) {
    if (!tatCache || tatCache.width !== W || tatCache.height !== H) {
      release(tatCache);
      tatCache = mkCanvas(W, H);
    }
    const g = tatCache.getContext('2d');
    g.clearRect(0, 0, W, H);
    if (tatImg) g.drawImage(tatImg, 0, 0, W, H);
    drawDecals(g, W, H);
    Object.assign(tatCache, { src: tatImg, ver: decalVer, P });
  }
  return tatCache;
}

// ---------- recortes de la foto colocados sobre el brazo ----------
let decals = [],
  decalVer = 0,
  decalSeq = 0,
  chartCache = null,
  moving = null, // recorte que se está moviendo en la vista 2D
  dragging = false, // durante el arrastre no se recalculan las guías (fluidez)
  decalGL, // undefined = sin probar, null = sin WebGL2 (dibujo 2D de respaldo)
  glFails = 0, // fallos seguidos del pintado WebGL (contexto perdido, búfer reducido…)
  glWarned = false,
  sinPlantilla = false; // sólo las pruebas (H37): sangrado sin la plantilla de las islas
const CHART_ERR = '⚠ No se pudo medir la superficie de este brazo: los recortes de la foto no se pueden colocar.';
// carta de la superficie del brazo; null si falla (no rompe el moldeado ni deja las descargas desactivadas)
function chart() {
  const P = result ? result.P : base.V0;
  if (!chartCache || chartCache.P !== P) {
    chartCache = { P, c: null, loc: null, err: null };
    try {
      const tape = result ? result.report.tape : K.tapeFn(base, base.V0);
      chartCache.c = FO.surfaceChart(base, P, tape);
    } catch (e) {
      console.warn(e);
      chartCache.err = e;
      status(CHART_ERR);
    }
  }
  return chartCache.c;
}
function locator() {
  if (!chart()) return () => null;
  if (!chartCache.loc) chartCache.loc = FO.uvLocator(base, chartCache.c);
  return chartCache.loc;
}
// el alto (cm) es el de la tinta (o el marcado); el lienzo del recorte lleva además el hueco del lazo y el borde suave
const decalScale = dc => FO.cutScale(dc.traceH, dc.alto); // cm por px del lienzo
const decalSize = dc => {
  const k = decalScale(dc);
  return [dc.canvas.width * k, dc.canvas.height * k];
};
// caja de la tinta (o de lo marcado) en cm del marco del recorte, origen en su centro (H31); sin ella, todo el lienzo
const decalInk = dc => {
  const [Wc, Hc] = decalSize(dc),
    b = dc.inkBox,
    cw = dc.canvas.width,
    ch = dc.canvas.height;
  if (!b) return { x0: -Wc / 2, y0: -Hc / 2, x1: Wc / 2, y1: Hc / 2 };
  return {
    x0: (b.x0 / cw - 0.5) * Wc,
    y0: (b.y0 / ch - 0.5) * Hc,
    x1: (b.x1 / cw - 0.5) * Wc,
    y1: (b.y1 / ch - 0.5) * Hc,
  };
};
// «arriba X · abajo Y cm» de un recorte: la tinta va centrada en «Centro», así que es centro ∓ alto/2 (H34)
const decalBordes = dc => bordesTxt(dc.d - dc.alto / 2, dc.d + dc.alto / 2);
const clampD = d => {
  const c = chart();
  if (!c) return Math.min(119, Math.max(0.5, d));
  return Math.min(c.dMax - 0.3, Math.max(Math.max(0.5, c.dMin + 0.3), d));
};
function decalTris(dc) {
  const P = result ? result.P : base.V0,
    [Wc, Hc] = decalSize(dc),
    key = [dc.d, dc.ang, dc.rot, Wc, Hc].join('|');
  if (dc._tris && dc._tris.P === P && dc._tris.key === key) return dc._tris.t;
  // con el alto, decalCoords sólo recorre las rodajas que el recorte puede tocar (H40)
  const c = chart(),
    t = c ? FO.decalTriangles(base, FO.decalCoords(c, dc, Wc, Hc), Wc, Hc) : [];
  dc._tris = { P, key, t, outline: null, stretch: null };
  return t;
}
// WebGL2 para pintar los recortes. Si el contexto se pierde (iOS al volver de otra app) se crea uno nuevo en el
// siguiente pintado; tras 3 fallos seguidos se queda en el dibujo 2D. Se avisa una vez al pasar al 2D.
function getDecalGL() {
  if (NOGL) return null;
  if (decalGL && decalGL.lost) dropDecalGL();
  if (decalGL === undefined)
    try {
      decalGL = new DecalGL(base);
      decalGL.onrestored = () => {
        decalVer++; // el contexto vuelve: se repinta con una instancia nueva
        paintTexture();
      };
    } catch {
      decalGL = null;
    }
  return decalGL;
}
function dropDecalGL() {
  if (decalGL) decalGL.dispose();
  decalGL = undefined;
}
function glFailed(err) {
  console.warn('WebGL de recortes no disponible; se usa el dibujo 2D.', err);
  glFails++;
  dropDecalGL();
  if (glFails >= 3) decalGL = null;
  if (!glWarned) {
    glWarned = true;
    status('⚠ El pintado rápido (WebGL) falló: los recortes se dibujan en 2D (pueden verse líneas en las costuras).');
  }
}
// respaldo sin WebGL2: cada triángulo con su transformación en un canvas 2D
function drawDecal2D(g, W, H, dc) {
  const [Wc, Hc] = decalSize(dc),
    img = dc.canvas,
    iw = img.width,
    ih = img.height,
    e = 0.8; // px: se agranda cada triángulo para que no queden rendijas
  g.save();
  for (const t of decalTris(dc)) {
    const p = t.p.map(([x, y]) => [(x / Wc + 0.5) * iw, (y / Hc + 0.5) * ih]);
    const xs = p.map(q => q[0]),
      ys = p.map(q => q[1]);
    const sx = Math.max(0, Math.floor(Math.min(...xs)) - 2),
      sy = Math.max(0, Math.floor(Math.min(...ys)) - 2),
      ex = Math.min(iw, Math.ceil(Math.max(...xs)) + 2),
      ey = Math.min(ih, Math.ceil(Math.max(...ys)) + 2);
    if (ex <= sx || ey <= sy) continue;
    const q = t.q.map(([u, v]) => [u * W, (1 - v) * H]);
    const A = FO.affine3(p, q);
    if (!A) continue;
    const cx = (q[0][0] + q[1][0] + q[2][0]) / 3,
      cy = (q[0][1] + q[1][1] + q[2][1]) / 3;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.beginPath();
    q.forEach(([x, y], k) => {
      const l = Math.hypot(x - cx, y - cy) || 1;
      g[k ? 'lineTo' : 'moveTo'](x + ((x - cx) / l) * e, y + ((y - cy) / l) * e);
    });
    g.closePath();
    g.save();
    g.clip();
    g.setTransform(...A);
    g.drawImage(img, sx, sy, ex - sx, ey - sy, sx, sy, ex - sx, ey - sy);
    g.restore();
  }
  g.restore();
}
const decalItems = () =>
  decals.map(dc => {
    const [Wc, Hc] = decalSize(dc);
    return { tris: decalTris(dc), img: dc.canvas, W: Wc, H: Hc };
  });
function drawDecals(g, W, H) {
  if (!decals.length) return;
  const gl = getDecalGL();
  if (gl)
    try {
      gl.noStencil = sinPlantilla;
      g.drawImage(gl.render(W, H, decalItems(), (bleedPx * W) / 2048), 0, 0);
      glFails = 0;
      return;
    } catch (err) {
      glFailed(err);
    }
  for (const dc of decals) drawDecal2D(g, W, H, dc);
}
// contorno de cada recorte (guía azul de tatuaje existente, en vez de anillos): rodea la TINTA, no el lienzo con el
// hueco del lazo y el borde suave (H31); se guarda con sus triángulos (H26)
function decalOutline(dc) {
  const tris = decalTris(dc);
  if (dc._tris.outline) return dc._tris.outline;
  const b = decalInk(dc),
    segs = [],
    N = 80;
  const corners = [
    [b.x0, b.y0],
    [b.x1, b.y0],
    [b.x1, b.y1],
    [b.x0, b.y1],
  ];
  for (let c = 0; c < 4; c++) {
    const [x0, y0] = corners[c],
      [x1, y1] = corners[(c + 1) % 4];
    let prev = null;
    for (let k = 0; k <= N; k++) {
      const h = FO.decalPointUV(tris, x0 + ((x1 - x0) * k) / N, y0 + ((y1 - y0) * k) / N);
      const cur = h ? h.uv : null;
      // un salto grande en UV es una costura: ahí se corta la línea
      if (cur && prev && Math.hypot(cur[0] - prev[0], cur[1] - prev[1]) < 0.02) segs.push([...prev, ...cur]);
      prev = cur;
    }
  }
  dc._tris.outline = segs;
  return segs;
}
let decalRaf = 0;
const fpsT = []; // instantes de los últimos pintados de recortes (__fps, H40)
function decalsChanged() {
  decalVer++;
  refreshSummary();
  if (decalRaf) return;
  decalRaf = requestAnimationFrame(t => {
    decalRaf = 0;
    paintTexture();
    if (mode2d && v2d) v2d.flush(); // la vista 2D en este mismo fotograma, no en el siguiente (H40)
    fpsT.push(t);
    if (fpsT.length > 120) fpsT.shift();
  });
}
const STRETCH_MAX = 0.05; // deformación a partir de la que se avisa (H32)
// deformación del dibujo de un recorte (se guarda con sus triángulos; no se calcula durante el arrastre)
function decalStretch(dc) {
  const tris = decalTris(dc);
  if (dc._tris.stretch == null) {
    const b = decalInk(dc);
    dc._tris.stretch = FO.decalStretch(tris, result ? result.P : base.V0, b.x1 - b.x0, b.y1 - b.y0);
  }
  return dc._tris.stretch;
}
function decalNote(dc) {
  if (!dc.noteEl) return;
  const c = chart();
  let txt = '';
  if (!c) txt = 'No se puede colocar en este modelo (no se pudo medir la superficie del brazo).';
  else {
    if (dc.d + decalInk(dc).y1 > c.dMax + 0.2)
      txt = `Llega a la mano: se corta a ${fmt1(c.dMax)} cm del hombro (dedos y palma aún no admiten recortes).`;
    // al soltar, no en cada fotograma del arrastre; mientras, se queda el aviso que había
    if (dragging) {
      const prev = dc.noteEl.textContent.indexOf('⚠ Aquí');
      if (prev >= 0) txt += (txt ? ' ' : '') + dc.noteEl.textContent.slice(prev);
    } else {
      const s = decalStretch(dc),
        aviso = `⚠ Aquí la piel se curva en dos direcciones: el dibujo se deforma ≈ ${Math.round(100 * s)} %.`;
      if (s > STRETCH_MAX) txt = txt ? `${txt} ${aviso}` : aviso;
    }
  }
  if (dc.noteEl.textContent !== txt) dc.noteEl.textContent = txt; // aria-live: sólo si cambia
}
const fmt1 = v => (Math.round(v * 10) / 10).toString().replace('.', ',');
const LADO_TXT = { exterior: 'Exterior', delante: 'Delante', interior: 'Interior', detras: 'Detrás' };
function addDecal({ canvas, name, alto, traceH, inkBox }) {
  const dc = {
    id: ++decalSeq,
    name: name || `tatuaje ${decalSeq}`,
    canvas,
    traceH,
    inkBox, // caja de la tinta en px del lienzo (H31): la guía azul la rodea
    alto: Math.round(alto * 100) / 100, // sin perder decimales (H35)
    d: 0,
    ang: 0,
    rot: 0,
  };
  dc.d = Math.round(clampD(Math.max(alto / 2 + 4, 18)));
  decals.push(dc);
  renderDecalRow(dc);
  decalsCount();
  decalsChanged();
  status(`Recorte «${dc.name}» añadido en el exterior del brazo: colócalo en «Foto del brazo».`);
  return dc;
}
function removeDecal(dc) {
  if (moving === dc) setMoving(null);
  decals = decals.filter(o => o !== dc);
  if (decalGL) decalGL.forget(dc.canvas);
  if (!decals.length && decalGL) dropDecalGL(); // sin recortes se suelta el contexto WebGL (32–128 MB) (H27)
  release(dc.canvas, dc.thumb);
  dc.row.remove();
  decalsCount();
  decalsChanged();
}
// recortes sí/no: aviso del banner de versión nueva y, en iOS (donde beforeunload no avisa), aviso fijo
function decalsCount() {
  $('updWarn').hidden = !decals.length;
  $('avisoRecortes').hidden = !(IS_IOS && decals.length);
}
function renderDecalRow(dc) {
  const row = document.createElement('div');
  row.className = 'decal';
  row.dataset.id = dc.id;
  const th = (dc.thumb = mkCanvas(112, 112));
  dc.row = row;
  th.setAttribute('role', 'img');
  th.setAttribute('aria-label', `Recorte ${dc.name}`);
  const k = Math.min(112 / dc.canvas.width, 112 / dc.canvas.height);
  th.getContext('2d').drawImage(
    dc.canvas,
    (112 - dc.canvas.width * k) / 2,
    (112 - dc.canvas.height * k) / 2,
    dc.canvas.width * k,
    dc.canvas.height * k,
  );
  const lab = (txt, el, cls, sub) => {
    const l = document.createElement('label');
    if (cls) l.className = cls;
    l.append(txt);
    if (sub) l.append(Object.assign(document.createElement('small'), { className: 'sub', textContent: sub }));
    l.append(el);
    return l;
  };
  const numIn = (val, cls, onv) => {
    const i = Object.assign(document.createElement('input'), {
      type: 'text',
      inputMode: 'decimal',
      autocomplete: 'off',
      className: cls,
      value: String(val).replace('.', ','),
    });
    i.addEventListener('input', () => {
      const v = Number(i.value.trim().replace(',', '.'));
      if (Number.isFinite(v)) onv(v);
    });
    return i;
  };
  const nameIn = Object.assign(document.createElement('input'), { type: 'text', value: dc.name, className: 'dn' });
  nameIn.addEventListener('input', () => {
    dc.name = nameIn.value.trim() || 'tatuaje';
    x.setAttribute('aria-label', `Quitar ${dc.name}`);
    th.setAttribute('aria-label', `Recorte ${dc.name}`);
    mover.setAttribute('aria-label', `Mover ${dc.name} en la vista 2D`);
    refreshSummary();
    paintTexture();
  });
  // bordes de arriba y de abajo de la tinta (H34): se rehacen solos al teclear, arrastrar o pellizcar
  const rango = Object.assign(document.createElement('small'), { className: 'hint g-rango' });
  const updRango = () => {
    const t = decalBordes(dc);
    if (rango.textContent !== t) rango.textContent = t;
  };
  const dIn = numIn(dc.d, 'dd', v => {
    if (v > 0 && v < 120) {
      dc.d = clampD(v);
      updRango();
      decalNote(dc);
      decalsChanged();
    }
  });
  dIn.addEventListener('change', () => dc.sync()); // al salir del campo se ve el valor ajustado al brazo
  const aIn = numIn(dc.alto, 'da', v => {
    if (v > 0.5 && v < 80) {
      dc.alto = v;
      updRango();
      decalNote(dc);
      decalsChanged();
    }
  });
  const lado = document.createElement('select');
  lado.className = 'dl';
  for (const [k2, t] of Object.entries(LADO_TXT)) lado.add(new Option(t, k2));
  lado.add(new Option('Otro ángulo', 'otro'));
  const ang = Object.assign(document.createElement('input'), { type: 'range', min: -180, max: 180, step: 5 });
  ang.className = 'dang';
  const rot = Object.assign(document.createElement('input'), { type: 'range', min: -180, max: 180, step: 5 });
  rot.className = 'drot';
  const grados = v => `${String(Math.round(v * 10) / 10).replace('.', ',')} grados`; // VoiceOver dice la unidad (H41)
  const sync = () => {
    ang.value = dc.ang;
    rot.value = dc.rot;
    ang.setAttribute('aria-valuetext', grados(dc.ang));
    rot.setAttribute('aria-valuetext', grados(dc.rot));
    const hit = Object.entries(FO.LADOS).find(([, a]) => Math.abs(((dc.ang - a + 540) % 360) - 180) < 1);
    lado.value = hit ? hit[0] : 'otro';
    dIn.value = String(+dc.d.toFixed(1)).replace('.', ',');
    aIn.value = String(+dc.alto.toFixed(2)).replace('.', ',');
    updRango();
  };
  dc.sync = sync;
  lado.onchange = () => {
    if (lado.value in FO.LADOS) dc.ang = FO.LADOS[lado.value];
    sync();
    decalNote(dc);
    decalsChanged();
  };
  ang.oninput = () => {
    dc.ang = +ang.value;
    sync();
    decalNote(dc);
    decalsChanged();
  };
  rot.oninput = () => {
    dc.rot = +rot.value;
    rot.setAttribute('aria-valuetext', grados(dc.rot));
    decalNote(dc);
    decalsChanged();
  };
  const mover = Object.assign(document.createElement('button'), {
    type: 'button',
    className: 'ghost mover',
    textContent: '✋ Mover en 2D',
  });
  mover.setAttribute('aria-pressed', 'false');
  mover.setAttribute('aria-label', `Mover ${dc.name} en la vista 2D`);
  mover.onclick = () => setMoving(moving === dc ? null : dc);
  const x = Object.assign(document.createElement('button'), {
    type: 'button',
    className: 'ghost quitar',
    textContent: '✕',
    title: 'Quitar recorte',
  });
  x.setAttribute('aria-label', `Quitar ${dc.name}`);
  x.onclick = () => removeDecal(dc);
  const note = (dc.noteEl = Object.assign(document.createElement('small'), { className: 'hint g-note' }));
  note.setAttribute('aria-live', 'polite');
  row.append(
    th,
    lab('Nombre', nameIn, 'g-nm'),
    x,
    lab('Centro', dIn, 'g-dd', 'cm desde el hombro'),
    lab('Alto', aIn, 'g-al', 'de arriba abajo, cm'),
    rango,
    lab('Lado', lado, 'g-ld'),
    mover,
    lab('Ángulo alrededor del brazo (°)', ang, 'g-ang'),
    lab('Giro (°)', rot, 'g-rot'),
    note,
  );
  $('decals').append(row);
  sync();
  decalNote(dc);
}
function setMoving(dc) {
  moving = dc;
  document.querySelectorAll('.decal .mover').forEach(b => {
    b.setAttribute('aria-pressed', String(!!dc && b.closest('.decal').dataset.id === String(dc.id)));
  });
  if (dc) {
    if (!mode2d) set2D(true);
    v2d.setMode('tex');
    document.querySelectorAll('#seg2d button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === 'tex'));
    v2d.setTouchScroll(false);
    status(
      `Mueve «${dc.name}»: arrástralo con un dedo; pellízcalo para el tamaño y gíralo con dos dedos. ` +
        'Fuera del recorte, los dedos mueven y acercan la vista.',
    );
  } else if (v2d) v2d.setTouchScroll(NARROW.matches);
}
// «Mover en 2D» (H11): el punto agarrado del recorte sigue al dedo en posición absoluta (no se pierde arrastre);
// el gesto es del recorte sólo si empieza encima de él (si no, mover/acercar la vista).
let grab = null;
const decalEdit = {
  active: () => !!moving && mode2d && v2d.mode === 'tex',
  // (u, v): UV bajo el dedo. ¿Empieza encima de un recorte? (el de encima; si es otro, pasa a moverse ese)
  grab(u, v) {
    const order = [moving, ...decals.filter(d => d !== moving).reverse()];
    for (const dc of order) {
      const p = FO.uvToDecal(decalTris(dc), u, v),
        [Wc, Hc] = decalSize(dc),
        m = 0.6; // cm de margen para el dedo
      if (p && Math.abs(p[0]) <= Wc / 2 + m && Math.abs(p[1]) <= Hc / 2 + m) {
        if (dc !== moving) setMoving(dc);
        grab = { dc, x: p[0], y: p[1] };
        dragging = true;
        return true;
      }
    }
    grab = null;
    return false;
  },
  // pellizco: el punto del recorte bajo el punto medio de los dos dedos pasa a ser el agarrado (si no hay, no se mueve)
  hold(u, v) {
    const dc = grab ? grab.dc : moving;
    if (!dc) return;
    const p = FO.uvToDecal(decalTris(dc), u, v);
    grab = p ? { dc, x: p[0], y: p[1] } : { dc, x: 0, y: 0, fixed: true };
    dragging = true;
  },
  dragTo(u, v) {
    if (!grab || grab.fixed) return;
    const at = locator()(u, v);
    if (!at) return; // fuera del brazo: se espera a que el dedo vuelva (sin perder la posición)
    const pos = FO.placeAt(chart(), grab.dc, grab.x, grab.y, at, decalSize(grab.dc)[0]);
    grab.dc.d = clampD(pos.d);
    grab.dc.ang = Math.round(pos.ang * 10) / 10;
    grab.dc.sync();
    decalNote(grab.dc);
    decalsChanged();
  },
  pinch(scale, dRot) {
    const dc = grab ? grab.dc : moving;
    if (!dc) return;
    dc.alto = Math.min(80, Math.max(0.5, dc.alto * scale));
    dc.rot = FO.pinchRot(decalTris(dc), dc.rot, dRot);
    if (grab) {
      // el punto agarrado se recalcula en el marco nuevo (el pellizco cambia tamaño y giro)
      grab.x *= scale;
      grab.y *= scale;
    }
    dc.sync();
    decalNote(dc);
    decalsChanged();
  },
  end() {
    const dc = grab ? grab.dc : moving;
    grab = null;
    if (!dragging) return;
    dragging = false;
    if (dc) decalNote(dc); // el aviso de deformación, al soltar (H32)
    decalsChanged(); // ahora sí, con guías
  },
};
function guidesLayer([W, H] = texSize()) {
  const c = mkCanvas(W, H);
  drawGuides(c.getContext('2d'), W, H);
  return c;
}
function resetTexture() {
  if (texture) texture.dispose();
  texture = new THREE.CanvasTexture(texCanvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  if (mesh) {
    mesh.material.map = texture;
    mesh.material.needsUpdate = true;
  }
}
let texDirty = false; // la textura del visor 3D está por rehacer (se rehace al volver al 3D)
function paintTexture() {
  // vista previa = base + tatuaje + guías, a tamaño de vista previa
  if (!base) return;
  if (mode2d) {
    // en 2D la textura del visor 3D no se ve: sólo se rehace la vista 2D (al arrastrar, sin las guías) (H26)
    texDirty = true;
    if (v2d) v2d.invalidate(dragging ? 'texOnly' : 'tex');
    return;
  }
  texDirty = false;
  const [W, H] = previewSize();
  if (!texCanvas) texCanvas = mkCanvas(W, H);
  const resized = texCanvas.width !== W || texCanvas.height !== H;
  if (resized) {
    texCanvas.width = W;
    texCanvas.height = H;
  }
  const g = texCanvas.getContext('2d');
  g.clearRect(0, 0, W, H);
  g.fillStyle = PREVIEW_BG;
  g.fillRect(0, 0, W, H); // fondo neutro solo para la vista previa
  g.drawImage(getBaseLayer(), 0, 0, W, H);
  const t = getTattooLayer();
  if (t) g.drawImage(t, 0, 0, W, H);
  if ($('verGuias').checked && !dragging) drawGuides(g, W, H);
  if (texture) {
    if (resized) resetTexture();
    else texture.needsUpdate = true;
  } // three fija el tamaño: si cambia, textura nueva
  if (v2d) v2d.invalidate(dragging ? 'texOnly' : 'tex');
  requestRender();
}
function drawGuides(g, W, H) {
  const P = result ? result.P : base.V0,
    tape = result ? result.report.tape : K.tapeFn(base, base.V0);
  const vals = [];
  for (const t of tattoos()) {
    if (t.foto) continue; // los recortes de foto se marcan con su contorno, no con anillos
    vals.push(t.d);
    if (Number.isFinite(t.w) && t.w > 0) vals.push(t.d + t.w);
  }
  const segs = vals.length ? K.ringSegments(base, P, tape, vals) : [];
  for (const dc of decals) segs.push(...decalOutline(dc));
  if (!segs.length) return;
  g.strokeStyle = TATTOO_BLUE;
  g.lineWidth = Math.max(2, W / 700);
  g.lineCap = 'round';
  g.beginPath();
  for (const [u1, v1, u2, v2] of segs) {
    g.moveTo(u1 * W, (1 - v1) * H);
    g.lineTo(u2 * W, (1 - v2) * H);
  }
  g.stroke();
}
const toPNG = c =>
  new Promise((ok, ko) =>
    c.toBlob(
      b =>
        b
          ? b.arrayBuffer().then(ab => ok(new Uint8Array(ab)), ko)
          : ko(new Error(`Sin memoria para un PNG de ${c.width}×${c.height}. Usa una textura más pequeña.`)),
      'image/png',
    ),
  );
// ---------- capas a exportar (H42) ----------
// Con recortes de la foto y sin «Capa base propia», donde cabe (no en el iPhone) todas las capas se exportan a 4096 px
// (≈ 70 px por cm de piel en vez de ≈ 35): la de tatuaje se pinta con un WebGL temporal, con la comprobación de su
// búfer, que se suelta al acabar; si falla, todo a 2048. La vista previa sigue a 2048. Todas las capas miden lo mismo
// (encajan 1:1 en Procreate).
const EXPORT_HI = 4096;
function tattooLayerAt(S) {
  let gl = null;
  const c = mkCanvas(S, S);
  try {
    gl = new DecalGL(base);
    const g = c.getContext('2d');
    if (tatImg) g.drawImage(tatImg, 0, 0, S, S);
    g.drawImage(gl.render(S, S, decalItems(), (bleedPx * S) / 2048), 0, 0);
    return c;
  } catch (e) {
    console.warn(`La capa de tatuaje a ${S} px no cabe; se exporta a ${texSize()[0]} px.`, e);
    release(c);
    return null;
  } finally {
    if (gl) gl.dispose();
  }
}
function exportLayers() {
  const S0 = texSize(),
    tmp = [];
  let S = S0,
    tat = null;
  if (decals.length && !userImg && !NOGL && MAX_TEX >= EXPORT_HI) {
    tat = tattooLayerAt(EXPORT_HI);
    if (tat) {
      S = [EXPORT_HI, EXPORT_HI];
      tmp.push(tat);
    }
  }
  if (!tat) tat = getTattooLayer();
  const big = S[0] !== S0[0] || S[1] !== S0[1],
    base0 = big ? baseLayer(S) : getBaseLayer();
  if (big) tmp.push(base0);
  return { S, base: base0, tat, free: () => release(...tmp) };
}
async function basePNG(L) {
  // capa base que va dentro del USDZ/OBJ
  const src = L.base,
    tat = $('fundirTat').checked ? L.tat : null;
  if (!$('expGuias').checked && !tat) return toPNG(src);
  const [W, H] = L.S,
    c = mkCanvas(W, H),
    g = c.getContext('2d');
  g.drawImage(src, 0, 0, W, H);
  if (tat) g.drawImage(tat, 0, 0, W, H); // tatuajes fundidos en la piel
  if ($('expGuias').checked) drawGuides(g, W, H);
  try {
    return await toPNG(c);
  } finally {
    release(c);
  }
}
const LEEME_CAPAS = `CAPAS PARA PROCREATE 3D
Procreate importa una sola "Capa base" por modelo. Por eso la piel va dentro del USDZ y el tatuaje y las guías van en PNG aparte,
con el mismo tamaño que la textura, para colocarlos como capas nuevas:
1. Abre el USDZ en Procreate (Galería > Importar).
2. Llave inglesa (Acciones) > 3D > activa "Mostrar textura 2D".
3. Capas > "+" para crear una capa nueva encima de la Capa base.
4. Acciones > Añadir > Insertar un archivo (o Insertar una foto) > elige tatuaje.png o guias.png.
5. Como el PNG mide lo mismo que la textura, debe quedar encajado 1:1. Si no, en Transformar pulsa "Ajustar a pantalla" y luego toca otra herramienta para fijarlo.
6. Desactiva "Mostrar textura 2D" para volver al 3D: la capa se ve sobre el brazo y puedes ocultarla o bajar su opacidad.

guias_medicion.png (opcional): anillos rosas donde se mide cada contorno (axila, mitad bíceps, codo, mitad antebrazo, muñeca).
`;
// ---------- visor 3D (render sólo cuando hace falta) ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
const scene = new THREE.Scene(),
  camera = new THREE.PerspectiveCamera(30, 1, 1, 2000);
const controls = new OrbitControls(camera, renderer.domElement);
let sun = null,
  frameId = 0,
  frames = 0;
function requestRender() {
  if (!frameId && !mode2d) frameId = requestAnimationFrame(frame);
}
function frame() {
  frameId = 0;
  if (mode2d) return;
  const moving = controls.update(); // true mientras dura la inercia del amortiguado
  renderer.render(scene, camera);
  placeLabels();
  frames++;
  if (moving) requestRender();
}
function initViewer() {
  const el = $('viewer');
  renderer.setPixelRatio(Math.min(2, devicePixelRatio));
  el.appendChild(renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x554433, 2.2));
  sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(60, 80, 120);
  scene.add(sun);
  renderer.setClearColor(0x000000, 0);
  controls.enableDamping = true;
  const resize = () => {
    const w = el.clientWidth,
      h = el.clientHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (!fitCamera.done) fitCamera();
    requestRender();
  };
  new ResizeObserver(resize).observe(el);
  resize();
  scene.add(guideGroup);
  controls.addEventListener('change', requestRender);
  controls.addEventListener('start', () => {
    if (NARROW.matches && !touchHintSeen) {
      touchHintSeen = true;
      refreshGuides();
    }
  });
  applyTouchMode();
  NARROW.addEventListener('change', applyTouchMode);
  blockMultiTouchScroll(renderer.domElement);
  // iOS al volver de otra app: three recrea su estado, pero el visor no se repinta hasta tocarlo (H39)
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    if (texture) texture.needsUpdate = true;
    requestRender();
  });
  dbg('__frames', () => frames);
}
// Con touch-action: pan-y el navegador podría quedarse un arrastre vertical de dos dedos como scroll;
// con dos o más dedos el gesto es siempre del modelo (inclinar, girar, zoom), nunca de la página.
function blockMultiTouchScroll(el) {
  el.addEventListener(
    'touchmove',
    e => {
      if (e.touches.length > 1 && e.cancelable) e.preventDefault();
    },
    { passive: false },
  );
}
// En el móvil: un dedo hace scroll de la página y dos dedos giran y hacen zoom.
// Se aplica DESPUÉS de crear OrbitControls, que pone touchAction='none' por su cuenta.
let touchHintSeen = false;
function applyTouchMode() {
  const narrow = NARROW.matches;
  controls.touches = narrow
    ? { ONE: null, TWO: THREE.TOUCH.DOLLY_ROTATE }
    : { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  renderer.domElement.style.touchAction = narrow ? 'pan-y' : 'none';
  if (v2d) v2d.setTouchScroll(narrow && !moving);
  refreshGuides();
}
function fitCamera() {
  // encuadra todo el brazo (con margen para las etiquetas)
  if (!geo) return;
  geo.computeBoundingBox();
  const b = geo.boundingBox,
    c = b.getCenter(new THREE.Vector3()),
    sz = b.getSize(new THREE.Vector3());
  const t = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)),
    dV = sz.y / 2 / t,
    dH = Math.max(sz.x, sz.z) / 2 / (t * camera.aspect);
  const narrow = $('viewer').clientWidth < 600; // en el móvil, más margen arriba para la barra de botones
  const d = Math.max(dV, dH) * (narrow ? 1.32 : 1.18) + sz.z / 2;
  if (narrow) c.y += sz.y * 0.07;
  controls.target.copy(c);
  camera.position.set(c.x, c.y, c.z + d);
  controls.update();
  fitCamera.done = true;
  requestRender();
}
function buildMesh() {
  const F = base.F,
    FT = base.FT,
    VT = base.VT,
    map = new Map(),
    vid = [],
    tid = [],
    index = new Uint32Array(F.length);
  for (let i = 0; i < F.length; i++) {
    const k = F[i] * 1e6 + FT[i];
    let j = map.get(k);
    if (j === undefined) {
      j = vid.length;
      map.set(k, j);
      vid.push(F[i]);
      tid.push(FT[i]);
    }
    index[i] = j;
  }
  idxMap = Int32Array.from(vid);
  const n = vid.length,
    uv = new Float32Array(2 * n);
  tid.forEach((t, j) => {
    uv[2 * j] = VT[2 * t];
    uv[2 * j + 1] = VT[2 * t + 1];
  });
  geo = new THREE.BufferGeometry();
  geo.setIndex(new THREE.BufferAttribute(index, 1));
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(3 * n), 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  paintTexture();
  resetTexture();
  mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: texture, roughness: 0.65 }));
  scene.add(mesh);
  updateMesh(base.V0);
  fitCamera();
}
function updateMesh(P) {
  const N = K.vertexNormals(base, P),
    pa = geo.attributes.position.array,
    na = geo.attributes.normal.array;
  idxMap.forEach((v, j) => {
    for (let c = 0; c < 3; c++) {
      pa[3 * j + c] = P[3 * v + c];
      na[3 * j + c] = N[3 * v + c];
    }
  });
  geo.attributes.position.needsUpdate = geo.attributes.normal.needsUpdate = true;
  geo.computeBoundingSphere();
  requestRender();
}

// ---------- guías de medición (vista 3D) ----------
const GUIDE_NUM = {
  hombro_codo: 1,
  codo_muneca: 2,
  hombro_muneca: 3,
  c_axila: 4,
  c_biceps: 5,
  c_codo: 6,
  c_antebrazo: 7,
  c_muneca: 8,
  largo_mano: 9,
  c_nudillos: 10,
};
const GUIDE_TXT = {
  hombro_codo: 'Hombro → codo',
  codo_muneca: 'Codo → muñeca',
  hombro_muneca: 'Hombro → muñeca',
  c_axila: 'Contorno axila',
  c_biceps: 'Contorno mitad bíceps',
  c_codo: 'Contorno codo',
  c_antebrazo: 'Contorno mitad antebrazo',
  c_muneca: 'Contorno muñeca',
  largo_mano: 'Largo mano',
  c_nudillos: 'Contorno nudillos',
};
const COL = 0xff3d9a,
  HI = 0xffd400;
let guidesOn = false,
  focusId = null;
const guideGroup = new THREE.Group(),
  gItems = {};
const V3 = p => new THREE.Vector3(p[0], p[1], p[2]);
function tube(pts, closed, r = 0.13) {
  const c = new THREE.CatmullRomCurve3(pts.map(V3), closed, 'centripetal');
  return new THREE.TubeGeometry(c, Math.max(48, pts.length * 3), r, 6, closed);
}
function addItem(id, geoms, labelPos, overlay = false) {
  const mat = new THREE.MeshBasicMaterial({ color: COL, transparent: true, opacity: 1, depthTest: !overlay });
  const ms = geoms.map(g => {
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = overlay ? 10 : 1;
    guideGroup.add(m);
    return m;
  });
  const el = document.createElement('div');
  el.className = 'gl';
  el.textContent = GUIDE_NUM[id];
  el.title = GUIDE_TXT[id];
  $('labels').appendChild(el);
  gItems[id] = { mat, ms, el, pos: V3(labelPos), on: false };
}
function buildGuides(P) {
  for (const it of Object.values(gItems)) {
    it.ms.forEach(m => {
      guideGroup.remove(m);
      m.geometry.dispose();
    });
    it.mat.dispose();
    it.el.remove();
  }
  for (const k of Object.keys(gItems)) delete gItems[k];
  const m = base.meta,
    st = K.stationS(base, P),
    tp = st.tp;
  const mer = (lo, hi) =>
    tp.pts
      .map((p, i) => [p, tp.S[i]])
      .filter(([, s]) => s <= hi + 1e-6 && s >= lo - 1e-6)
      .map(([p, s]) => K.outward(base, P, p, s, 0.2));
  const merAt = s => {
    let j = 0,
      b = 1e9;
    tp.S.forEach((x, i) => {
      if (Math.abs(x - s) < b) {
        b = Math.abs(x - s);
        j = i;
      }
    });
    return K.outward(base, P, tp.pts[j], tp.S[j], 0.2);
  };
  const ball = (p, r = 0.55) => new THREE.SphereGeometry(r, 16, 12).translate(p[0], p[1], p[2]);
  const pTip = merAt(m.s_tip),
    pEl = merAt(m.S_EL),
    pWr = merAt(m.S_WR);
  const seg1 = mer(m.S_EL, m.s_tip),
    seg2 = mer(m.S_WR, m.S_EL);
  const { outer: out } = K.armDirections(m);
  const mid = seg => {
    const q = seg[Math.floor(seg.length / 2)];
    return [q[0] + 4.5 * out[0], q[1], q[2] + 4.5 * out[2]];
  }; // etiqueta al lado de la línea, por fuera
  addItem('hombro_codo', [tube(seg1, false), ball(pTip), ball(pEl)], mid(seg1));
  addItem('codo_muneca', [tube(seg2, false), ball(pWr)], mid(seg2));
  addItem('hombro_muneca', [], [pTip[0] - 2.2 * out[0], pTip[1] + 1.2, pTip[2] - 2.2 * out[2]]);
  for (const id of ['c_axila', 'c_biceps', 'c_codo', 'c_antebrazo', 'c_muneca']) {
    const R = K.ringLoop(base, P, st.s[id], 0.18);
    if (!R) continue;
    const q = merAt(st.s[id]);
    let best = R.pts[0],
      bd = 1e9;
    for (const r of R.pts) {
      const d = Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]);
      if (d < bd) {
        bd = d;
        best = r;
      }
    }
    addItem(id, [tube(R.pts, true)], best);
  }
  let hg = null;
  try {
    hg = K.handGuides(base, P);
  } catch (e) {
    console.warn(e);
  }
  if (hg) {
    addItem('largo_mano', [tube([hg.wc, hg.tip], false, 0.1), ball(hg.wc, 0.4), ball(hg.tip, 0.4)], hg.tip, true);
    addItem('c_nudillos', [tube(hg.ring, true)], hg.ring[0]);
  }
  refreshGuides();
}
const members = id => (id === 'hombro_muneca' ? ['hombro_codo', 'codo_muneca', 'hombro_muneca'] : [id]);
function refreshGuides() {
  const act = focusId ? members(focusId) : [];
  guideGroup.visible = guidesOn || !!focusId;
  for (const [id, it] of Object.entries(gItems)) {
    const on = act.includes(id),
      vis = guidesOn || on;
    it.ms.forEach(m => {
      m.visible = vis;
    });
    it.mat.color.setHex(on ? HI : COL);
    it.mat.opacity = focusId && !on ? 0.35 : 1;
    it.el.hidden = !vis;
    it.el.className = 'gl' + (on ? ' on' : focusId ? ' dim' : '');
    it.on = on;
  }
  const b = $('btnGuias');
  b.setAttribute('aria-pressed', guidesOn);
  b.textContent = guidesOn ? '📏 Ocultar guías de medición' : '📏 Mostrar guías de medición';
  const info = $('guiaInfo');
  if (focusId) {
    info.hidden = false;
    const strong = document.createElement('b');
    strong.textContent = `${GUIDE_NUM[focusId]}. ${GUIDE_TXT[focusId]}`;
    info.replaceChildren(strong, ` — ${(part.ayuda || {})[focusId] || ''}`);
  } else if (guidesOn && !mode2d) {
    info.hidden = false;
    info.textContent = 'Los números coinciden con los campos de la ficha. Toca un campo para resaltar dónde se mide.';
  } else if (NARROW.matches && !touchHintSeen && base) {
    info.hidden = false;
    info.textContent = mode2d
      ? '✌️ Usa dos dedos para mover y hacer zoom; con un dedo bajas por la página.'
      : '✌️ Usa dos dedos para girar y hacer zoom; con un dedo bajas por la página.';
  } else info.hidden = true;
  if (v2d) v2d.invalidate('guides');
  requestRender();
}
const _v = new THREE.Vector3();
function placeLabels() {
  // sólo transform: no fuerza recalcular el layout
  if (!guideGroup.visible) return;
  const el = $('viewer'),
    w = el.clientWidth,
    h = el.clientHeight;
  for (const it of Object.values(gItems)) {
    if (it.el.hidden) continue;
    _v.copy(it.pos).project(camera);
    it.el.style.visibility = _v.z > 1 ? 'hidden' : 'visible';
    const x = Math.min(w - 14, Math.max(14, ((_v.x + 1) / 2) * w)),
      y = Math.min(h - 14, Math.max(14, ((1 - _v.y) / 2) * h));
    it.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) translate(-50%,-50%)${it.on ? ' scale(1.25)' : ''}`;
  }
}
function measurementLayer([W, H] = texSize()) {
  // anillos de medición en la textura (capa PNG aparte)
  const c = mkCanvas(W, H),
    g = c.getContext('2d'),
    P = result ? result.P : base.V0,
    st = K.stationS(base, P);
  const segs = K.ringSegments(base, P, st.tp, Object.values(st.tapes));
  g.strokeStyle = GUIDE_PINK;
  g.lineWidth = Math.max(2, W / 600);
  g.lineCap = 'round';
  g.beginPath();
  for (const [u1, v1, u2, v2] of segs) {
    g.moveTo(u1 * W, (1 - v1) * H);
    g.lineTo(u2 * W, (1 - v2) * H);
  }
  g.stroke();
  return c;
}

// ---------- tabla (sin innerHTML con datos del usuario) ----------
function showTable(rep, warn) {
  const tb = $('tabla').tBodies[0];
  tb.replaceChildren();
  for (const [n, t, v] of rep.rows) {
    const d = v - t,
      ok = Math.abs(d) <= K.FIT_TOLERANCE,
      tr = tb.insertRow();
    for (const txt of [n, t.toFixed(1), v.toFixed(1), (d >= 0 ? '+' : '') + d.toFixed(2)])
      tr.insertCell().textContent = txt;
    tr.cells[3].className = ok ? 'ok' : 'bad';
  }
  const ex = $('extra'),
    guias = Object.assign(document.createElement('span'), { id: 'resumenGuias' });
  ex.replaceChildren();
  ex.append(
    `${rep.flips === 0 ? '✓ Malla sin pliegues (0 caras invertidas).' : `⚠ ${rep.flips} caras invertidas.`} Guías: `,
    guias,
    '.',
  );
  for (const w of warn) ex.append(document.createElement('br'), w);
  refreshSummary();
}

// ---------- moldeado en un Web Worker (con respaldo síncrono) ----------
let worker = null,
  workerReady = null,
  jobSeq = 0;
const jobs = new Map();
let workerInit = null;
function startWorker(meta, buf) {
  workerInit = [meta, buf];
  try {
    worker = new Worker(new URL('./fit-worker.js?v=18', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
    return;
  }
  const fail = () => {
    if (worker) worker.terminate();
    worker = null;
    for (const j of jobs.values()) j.ko(new Error('worker'));
    jobs.clear();
  };
  workerReady = new Promise((ok, ko) => {
    worker.onmessage = ({ data: m }) => {
      if (m.type === 'ready') return ok();
      if (m.type === 'fatal') {
        fail();
        return ko(new Error('worker'));
      }
      const job = jobs.get(m.id);
      if (!job) return;
      if (m.type === 'progress') {
        const it = /^iter (\d+)/.exec(m.line);
        if (it) status(`Moldeando… ${+it[1] + 1}/${K.FIT_ITERS}`);
        return;
      }
      jobs.delete(m.id);
      if (m.type === 'done') job.ok(m);
      else job.ko(new Error(m.message));
    };
    worker.onerror = e => {
      e.preventDefault();
      fail();
      ko(new Error('worker'));
    };
  });
  workerReady.catch(() => {});
  const copy = buf.slice(0); // la base del hilo principal queda intacta
  worker.postMessage({ type: 'init', meta, buf: copy, espejo: part.espejo }, [copy]);
}
// Cancelar: se termina el worker (corta el cálculo en seco) y se arranca uno nuevo.
function cancelFit() {
  if (!worker || !jobs.size) return;
  const pend = [...jobs.values()];
  jobs.clear();
  worker.terminate();
  worker = null;
  for (const j of pend) j.ko(new Error('cancelado'));
  startWorker(...workerInit);
}
async function fitAsync(inp) {
  if (worker) {
    try {
      await workerReady;
      const id = ++jobSeq;
      const m = await new Promise((ok, ko) => {
        jobs.set(id, { ok, ko });
        worker.postMessage({ type: 'fit', id, inp });
        $('cancel').hidden = false; // sólo se puede cancelar en el worker
      });
      return { P: m.P, report: { ...m.report, tape: K.tapeFn(base, m.P) }, ms: m.ms, via: 'worker' };
    } catch (e) {
      if (e.message !== 'worker') throw e;
    } // error de medidas → al usuario; worker caído → respaldo
  }
  await tick();
  const t0 = performance.now(),
    r = K.fit(base, inp);
  return { ...r, ms: performance.now() - t0, via: 'main' };
}

// ---------- acciones ----------
let fitting = false,
  exportBusy = false;
function setBusy() {
  // «Moldear» bloqueado mientras se moldea o se exporta (evita la carrera entre ambos)
  $('go').disabled = !base || fitting || exportBusy;
  if (!fitting) $('cancel').hidden = true;
  refreshExportable();
}
function refreshExportable() {
  const ok = fresh() && !!base && !fitting && !exportBusy;
  for (const id of ['dlUsdz', 'dlObj', 'dlCapas']) $(id).disabled = !ok;
  $('dl2D').disabled = !base || (!!result && !ok);
  $('stale').hidden = !result || fresh();
  if ((result && !fresh()) || fitting) {
    $('ready').hidden = true;
    pendingFile = null;
  }
}
async function run(ev) {
  if (ev) ev.preventDefault();
  if (!base) return;
  let r;
  try {
    r = readInputs();
  } catch (e) {
    status('⚠ ' + e.message);
    return;
  }
  const key = inputsKey();
  status('Moldeando…');
  fitting = true;
  setBusy();
  try {
    const out = await fitAsync(r.inp);
    result = out;
    resultKey = key;
    dbg('__result', result);
    updateMesh(result.P);
    if (v2d) v2d.invalidate('all');
    paintTexture();
    buildGuides(result.P);
    showTable(result.report, r.warn);
    status(
      `Listo en ${(out.ms / 1000).toFixed(1)} s. ` +
        (result.report.flips
          ? `⚠ ${result.report.flips} caras invertidas: revisa antes de exportar.`
          : NARROW.matches
            ? 'Gira el modelo con dos dedos.'
            : 'Puedes girar el modelo con el ratón o el dedo.'),
    );
    if (decals.length && !chart()) status(`${$('status').textContent} ${CHART_ERR}`);
    decals.forEach(decalNote);
    if (innerWidth <= 820) $('vista').scrollIntoView({ behavior: 'smooth' });
  } catch (e) {
    if (e.message === 'cancelado') {
      status('Moldeado cancelado.');
    } else {
      console.warn(e);
      resultKey = null;
      status('⚠ ' + e.message + ' Vuelve a moldear cuando lo corrijas.');
    }
  } finally {
    fitting = false;
    setBusy();
  }
}
const fname = () =>
  ($('cliente').value.trim() || 'cliente')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'cliente';
const nombreArchivo = () => `${PART_ID}_${fname()}`;

// Descargas: en iPhone/iPad, hoja de compartir (Procreate, Archivos) en un 2.º toque; si no, descarga directa.
let pendingFile = null,
  pendingURL = null;
function offerFile(bytes, name, type) {
  const file = new File([bytes], name, { type });
  if (pendingURL) URL.revokeObjectURL(pendingURL); // se revoca la anterior, nunca la que se ofrece
  pendingURL = URL.createObjectURL(file);
  pendingFile = file;
  let share = false;
  try {
    share = !!navigator.canShare && navigator.canShare({ files: [file] }) && (IS_IOS || navigator.maxTouchPoints > 0);
  } catch {
    share = false;
  }
  if (!share) {
    const a = document.createElement('a');
    a.href = pendingURL;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  $('readyTxt').textContent = `${name} (${(file.size / 1e6).toFixed(1)} MB) listo.`;
  $('dlLink').href = pendingURL;
  $('dlLink').download = name;
  $('ready').hidden = false;
  $('shareBtn').focus();
}
async function shareNow() {
  // share() es lo primero: conserva el gesto del usuario
  if (!pendingFile) return;
  try {
    await navigator.share({ files: [pendingFile] });
    status('Enviado. Si Procreate no se abrió solo: Galería › Importar.');
  } catch (e) {
    if (e.name !== 'AbortError') status('⚠ No se pudo compartir; usa «Guardar».');
  }
}
addEventListener('pagehide', () => {
  if (pendingURL) URL.revokeObjectURL(pendingURL);
});
const exporting =
  (fn, needsFit = true) =>
  async () => {
    if (needsFit && !fresh()) {
      refreshExportable();
      status('⚠ Las medidas han cambiado: vuelve a moldear.');
      return;
    }
    const R = result; // el resultado se fija al empezar: un moldeado posterior no se mezcla con esta exportación
    if (
      needsFit &&
      R.report.flips &&
      !confirm(`El modelo tiene ${R.report.flips} caras invertidas. ¿Exportar igualmente?`)
    )
      return;
    exportBusy = true;
    setBusy(); // también bloquea «Moldear» y evita el doble toque
    try {
      await fn(R);
    } catch (e) {
      console.warn(e);
      status('⚠ ' + e.message);
    } finally {
      exportBusy = false;
      setBusy();
    }
  };
async function dlUsdz(R) {
  status('Generando USDZ…');
  await tick();
  const L = exportLayers();
  let png;
  try {
    png = await basePNG(L);
  } finally {
    L.free();
  }
  const name = nombreArchivo(),
    prim = part.espejo ? name : `brazo_${fname()}`,
    bytes = K.makeUSDZ(base, R.P, prim, png); // conserva el nombre interno del USDZ derecho
  dbg('__lastUSDZ', bytes);
  offerFile(bytes, `${name}.usdz`, 'model/vnd.usdz+zip');
  status(`USDZ listo (${(bytes.length / 1e6).toFixed(1)} MB). En el iPad: Archivos → abrir con Procreate.`);
}
async function dlObj(R) {
  status('Generando OBJ…');
  await tick();
  const L = exportLayers(),
    name = nombreArchivo();
  let png, capas;
  try {
    png = await basePNG(L);
    capas = await layerFiles(name, L);
  } finally {
    L.free();
  }
  const { obj, mtl } = K.makeOBJ(base, R.P, name, `${name}.mtl`, `${name}.png`),
    enc = new TextEncoder();
  const z = zipSync(
    {
      [`${name}/${name}.obj`]: enc.encode(obj),
      [`${name}/${name}.mtl`]: enc.encode(mtl),
      [`${name}/${name}.png`]: [png, { level: 0 }],
      ...capas,
    },
    { level: 6 },
  );
  dbg('__lastOBJZIP', z);
  offerFile(z, `${name}_OBJ.zip`, 'application/zip');
  status(`ZIP listo (${(z.length / 1e6).toFixed(1)} MB).`);
}
async function layerFiles(name, L) {
  const out = { 'capas/LEEME_capas.txt': new TextEncoder().encode(`${part.nombre}\n\n${LEEME_CAPAS}`) };
  const png = async (key, c, tmp) => {
    try {
      out[key] = [await toPNG(c), { level: 0 }];
    } finally {
      if (tmp) release(c);
    }
  };
  if (!$('expGuias').checked && tattoos().length) await png(`capas/${name}_guias.png`, guidesLayer(L.S), true);
  const t = L.tat;
  // si ya va fundido en la capa base no se repite como capa aparte (saldría dos veces en Procreate)
  if (t && !$('fundirTat').checked) await png(`capas/${name}_tatuaje.png`, t, false); // la libera L.free()
  if ($('expMed').checked) await png(`capas/${name}_guias_medicion.png`, measurementLayer(L.S), true);
  return out;
}
async function dlCapas() {
  status('Generando capas…');
  await tick();
  const name = nombreArchivo(),
    L = exportLayers();
  let f;
  try {
    f = await layerFiles(name, L);
  } finally {
    L.free();
  }
  const z = zipSync(f, { level: 6 });
  dbg('__lastCAPAS', z);
  offerFile(z, `${name}_capas.zip`, 'application/zip');
  const pngs = Object.keys(f)
    .filter(k => k.endsWith('.png'))
    .map(k => k.split('/')[1]);
  status(`Capas listas: ${pngs.join(', ') || 'no hay capas (ni guías ni tatuaje)'}.`);
}

// ---------- vista 2D ----------
let v2d = null,
  mode2d = false;
const silMat = new THREE.MeshStandardMaterial({ color: SKIN_NEUTRAL, roughness: 0.75, metalness: 0 });
function orthoView(d, right, xmin, xmax, ymin, ymax, W, H) {
  // vista ortográfica del brazo ajustado (WebGL), devuelve un canvas
  W = Math.round(W);
  H = Math.round(H);
  const cam = new THREE.OrthographicCamera(xmin, xmax, ymax, ymin, -1000, 1000),
    D = new THREE.Vector3(...d);
  cam.position.copy(D).multiplyScalar(300);
  cam.up.set(0, 1, 0);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const rt = new THREE.WebGLRenderTarget(W, H, { samples: 4 });
  rt.texture.colorSpace = THREE.SRGBColorSpace;
  const gv = guideGroup.visible,
    sp = sun.position.clone();
  guideGroup.visible = false;
  // piel lisa: las siluetas son una referencia de forma y medidas; la tinta y las guías azules fundidas en la textura
  // no se dibujan aquí (se ven en «Textura plana» y en 3D)
  silMat.color.set(skinColor);
  scene.overrideMaterial = silMat;
  sun.position
    .copy(D)
    .multiplyScalar(120)
    .add(new THREE.Vector3(0, 80, 0))
    .addScaledVector(new THREE.Vector3(...right), 40);
  try {
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0xffffff, 0);
    renderer.clear();
    renderer.render(scene, cam);
  } finally {
    renderer.setRenderTarget(null);
    renderer.setClearColor(0x000000, 0);
    scene.overrideMaterial = null;
    guideGroup.visible = gv;
    sun.position.copy(sp);
  }
  const px = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
  rt.dispose();
  const c = mkCanvas(W, H),
    g = c.getContext('2d'),
    im = g.createImageData(W, H),
    row = W * 4,
    a = im.data;
  for (let y = 0; y < H; y++) a.set(px.subarray((H - 1 - y) * row, (H - y) * row), y * row);
  for (let i = 0; i < a.length; i += 4) {
    // desmultiplicar alfa (bordes suaves)
    const al = a[i + 3];
    if (al && al < 255) for (let k = 0; k < 3; k++) a[i + k] = Math.min(255, (a[i + k] * 255) / al);
  }
  g.putImageData(im, 0, 0);
  return c;
}
const ROW_ID = [
  'hombro_codo',
  'codo_muneca',
  'hombro_muneca',
  'c_axila',
  'c_biceps',
  'c_codo',
  'c_antebrazo',
  'c_muneca',
  'largo_mano',
  'c_nudillos',
];
function set2D(on) {
  if (!on && moving) setMoving(null);
  mode2d = on;
  v2d.show(on);
  renderer.domElement.style.display = on ? 'none' : '';
  $('labels').style.display = on ? 'none' : '';
  $('btn2D').setAttribute('aria-pressed', on);
  $('btn2D').textContent = on ? '🧊 Ver en 3D' : '🗺️ Ver en 2D';
  $('bar2d').hidden = !on;
  refreshGuides();
  if (on) {
    v2d._size();
    v2d.fit();
    v2d.draw();
  } else {
    if (texDirty) paintTexture();
    requestRender();
  }
}
function init2D() {
  $('lado2D').textContent = part.nombre;
  v2d = new View2D($('viewer'), {
    K,
    base,
    partName: part.nombre,
    num: GUIDE_NUM,
    txt: GUIDE_TXT,
    members,
    ortho: orthoView,
    P: () => (result ? result.P : base.V0),
    texSize: previewSize,
    exportSize: texSize,
    tattooLayer: getTattooLayer,
    baseLayer: getBaseLayer,
    showTattoo: () => $('verGuias').checked,
    drawTattooGuides: drawGuides,
    guideState: () => ({ on: guidesOn, focus: focusId }),
    values: () => {
      const o = {};
      if (result)
        ROW_ID.forEach((id, i) => {
          o[id] = result.report.rows[i][2];
        });
      return o;
    },
    client: () => $('cliente').value.trim() || 'cliente',
    skin: () => skinColor,
  });
  const setSub = m => {
    if (m !== 'tex' && moving) setMoving(null);
    v2d.setMode(m);
    document.querySelectorAll('#seg2d button').forEach(b => b.setAttribute('aria-pressed', b.dataset.m === m));
    $('nom2D').hidden = m !== 'tex';
  };
  // nombres de las piezas en «Textura plana» (y en su PNG): se pueden ocultar si tapan el dibujo
  $('nom2D').onclick = () => {
    const on = !v2d.labels;
    v2d.setLabels(on);
    $('nom2D').setAttribute('aria-pressed', on);
  };
  $('btn2D').onclick = () => set2D(!mode2d);
  document.querySelectorAll('#seg2d button').forEach(b => {
    b.onclick = () => setSub(b.dataset.m);
  });
  $('dl2D').onclick = exporting(async () => {
    status('Generando PNG 2D…');
    await tick();
    const c = v2d.exportCanvas(),
      w = c.width,
      h = c.height,
      name = `${nombreArchivo()}_2d_${v2d.mode === 'tex' ? 'textura' : 'siluetas'}.png`;
    let bytes;
    try {
      bytes = await toPNG(c);
    } finally {
      release(c);
    }
    dbg('__last2D', { name, w, h, n: bytes.length });
    offerFile(bytes, name, 'image/png');
    status(`PNG 2D listo: ${name} (${w}×${h} px).`);
  }, false);
  v2d.setTouchScroll(NARROW.matches);
  v2d.onGesture = () => {
    if (!touchHintSeen) {
      touchHintSeen = true;
      refreshGuides();
    }
  };
  v2d.editHook = decalEdit;
  dbg('__v2d', v2d);
  dbg('__decals', () => decals);
  dbg('__cmToUV', (d, ang) => chart() && FO.cmToUV(base, chart(), d, ang));
  // con qué se pintaron los recortes: 'webgl2' o '2d' (respaldo; también con ?nogl)
  dbg('__pintor', () => (decalGL ? 'webgl2' : '2d'));
  // cámara mirando el brazo desde un lado (0 exterior, 90 delante) (para capturas y pruebas)
  dbg('__mirar', ang => {
    const { outer: o, back } = K.armDirections(base.meta);
    const f = back.map(v => -v),
      a = (ang * Math.PI) / 180,
      dist = camera.position.distanceTo(controls.target);
    const dir = new THREE.Vector3(...o.map((v, c) => Math.cos(a) * v + Math.sin(a) * f[c])).normalize();
    camera.position.copy(controls.target).addScaledVector(dir, dist);
    controls.update();
    requestRender();
  });
  // alfa y color de la capa de tatuaje en (u, v) (para las pruebas)
  dbg('__tatPixel', (u, v) => {
    const t = getTattooLayer();
    if (!t) return null;
    const x = Math.min(t.width - 1, Math.floor(u * t.width)),
      y = Math.min(t.height - 1, Math.floor((1 - v) * t.height));
    return Array.from(t.getContext('2d').getImageData(x, y, 1, 1).data);
  });
  // medida real (cm, sobre la malla ajustada) de lo PINTADO del recorte i: alfa ≥ 50 % en la capa del tatuaje.
  // op = { tinta: sólo píxeles oscuros (luminancia < 100: la tinta, no la piel que rodeó el lazo),
  //        x: columna (cm del marco) donde se mide el alto, y: fila donde se mide el ancho }
  dbg('__medirRecorte', (i, op = {}) => {
    const dc = decals[i],
      [Wc, Hc] = decalSize(dc),
      tris = decalTris(dc),
      P = result ? result.P : base.V0,
      t = getTattooLayer(),
      px = t.getContext('2d').getImageData(0, 0, t.width, t.height).data,
      x0 = op.x || 0,
      y0 = op.y || 0;
    const keep = ([u, v]) => {
      const x = Math.min(t.width - 1, Math.floor(u * t.width)),
        y = Math.min(t.height - 1, Math.floor((1 - v) * t.height)),
        o = 4 * (y * t.width + x);
      if (px[o + 3] < 128) return false;
      return !op.tinta || 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2] < 100;
    };
    return {
      ancho: FO.measureOnMesh(tris, P, -Wc / 2, y0, Wc / 2, y0, 600, keep),
      alto: FO.measureOnMesh(tris, P, x0, -Hc / 2, x0, Hc / 2, 600, keep),
    };
  });
  // H23: sangrado más grande para las pruebas (px a 2048) y comprobación de que no pinta otras islas UV
  dbg('__sangrado', px => {
    bleedPx = px;
    decalVer++;
    paintTexture();
  });
  const uvTopo = () => {
    // islas UV (componentes por vértices UV compartidos) y aristas de borde (de una sola cara)
    const FT = base.FT,
      nVT = base.meta.nVT,
      par = Int32Array.from({ length: nVT }, (_, k) => k);
    const find = a => {
      while (par[a] !== a) a = par[a] = par[par[a]];
      return a;
    };
    for (let f = 0; f < FT.length; f += 3) {
      par[find(FT[f + 1])] = find(FT[f]);
      par[find(FT[f + 2])] = find(FT[f]);
    }
    const cnt = new Map();
    for (let f = 0; f < FT.length; f += 3)
      for (let k = 0; k < 3; k++) {
        const a = FT[f + k],
          b = FT[f + ((k + 1) % 3)],
          key = Math.min(a, b) * nVT + Math.max(a, b);
        cnt.set(key, (cnt.get(key) || 0) + 1);
      }
    return { find, border: (a, b) => cnt.get(Math.min(a, b) * nVT + Math.max(a, b)) === 1 };
  };
  // aristas de borde de isla de los triángulos del recorte i que caen dentro de la elipse del dibujo
  const bordesRecorte = (dc, topo) => {
    const [Wc, Hc] = decalSize(dc),
      out = [];
    for (const t of decalTris(dc))
      for (let k = 0; k < 3; k++) {
        const k2 = (k + 1) % 3,
          inside = p => (p[0] / (0.42 * Wc)) ** 2 + (p[1] / (0.42 * Hc)) ** 2 < 1;
        if (topo.border(t.t[k], t.t[k2]) && inside(t.p[k]) && inside(t.p[k2])) out.push([t, k, k2]);
      }
    return out;
  };
  // gira el recorte i alrededor del brazo hasta que cruce el borde de una isla UV (una costura) por dentro del dibujo
  dbg('__buscarCostura', i => {
    const dc = decals[i],
      topo = uvTopo();
    let best = { ang: dc.ang, bordes: -1 };
    for (let ang = -180; ang < 180; ang += 10) {
      dc.ang = ang;
      const n = bordesRecorte(dc, topo).length;
      if (n > best.bordes) best = { ang, bordes: n };
    }
    dc.ang = best.ang;
    dc.sync();
    decalVer++;
    paintTexture();
    return best;
  });
  // los n centros de triángulos UV que NO son del recorte más cercanos a su sangrado, y los que caen dentro de alguna de
  // las franjas que extruye el sangrado (al alcance de verdad, aunque la costura sea un zigzag y las islas no estén
  // enfrente): su alfa debe ser 0 (la plantilla protege las islas); y puntos a media distancia del sangrado, por fuera
  // de las islas: allí sí debe haber tinta
  dbg('__sangradoInfo', (i, n = 300) => {
    const dc = decals[i],
      topo = uvTopo(),
      t = getTattooLayer(),
      W = t.width,
      H = t.height,
      px = t.getContext('2d').getImageData(0, 0, W, H).data,
      FT = base.FT,
      VT = base.VT,
      at = (u, v) => 4 * (Math.min(H - 1, Math.floor((1 - v) * H)) * W + Math.min(W - 1, Math.floor(u * W))),
      tris = decalTris(dc),
      mias = new Set(tris.map(q => q.f)),
      bordes = bordesRecorte(dc, topo),
      src = bordes.map(([q, k, k2]) => [((q.q[k][0] + q.q[k2][0]) / 2) * W, ((q.q[k][1] + q.q[k2][1]) / 2) * H]);
    // máscara de las islas (todas las caras UV rellenas): qué píxeles están fuera de las islas
    const m = mkCanvas(W, H),
      mg = m.getContext('2d');
    mg.beginPath();
    for (let f = 0; f < FT.length; f += 3) {
      mg.moveTo(VT[2 * FT[f]] * W, (1 - VT[2 * FT[f] + 1]) * H);
      mg.lineTo(VT[2 * FT[f + 1]] * W, (1 - VT[2 * FT[f + 1] + 1]) * H);
      mg.lineTo(VT[2 * FT[f + 2]] * W, (1 - VT[2 * FT[f + 2] + 1]) * H);
      mg.closePath();
    }
    mg.fill();
    const isla = mg.getImageData(0, 0, W, H).data;
    release(m);
    const islasRecorte = new Set(tris.map(q => topo.find(q.t[0]))),
      cand = [],
      len = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    for (let f = 0; f < FT.length; f += 3) {
      if (mias.has(f) || islasRecorte.has(topo.find(FT[f]))) continue; // sólo las otras islas: el sangrado no entra en la suya
      const [a, b, c] = [0, 1, 2].map(k => [VT[2 * FT[f + k]] * W, VT[2 * FT[f + k] + 1] * H]),
        area2 = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]));
      if (area2 / (len(a, b) + len(b, c) + len(c, a)) < 1.5) continue; // inradio ≥ 1,5 px: el píxel del centro es suyo
      const g = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
      let dmin = Infinity;
      for (const s of src) dmin = Math.min(dmin, len(g, s));
      cand.push([dmin, g[0] / W, g[1] / H, topo.find(FT[f])]);
    }
    cand.sort((p, q) => p[0] - q[0]);
    const islas = new Set(tris.map(q => topo.find(q.t[0]))),
      bpx = (bleedPx * W) / 2048; // px del sangrado a este tamaño
    // franjas del sangrado (px, v hacia arriba como VT): arista a–b extruida bpx hacia fuera de la isla, con 1 px de margen
    const franjas = bordes.map(([q, k, k2]) => {
      const a = [q.q[k][0] * W, q.q[k][1] * H],
        b = [q.q[k2][0] * W, q.q[k2][1] * H],
        c = [q.q[3 - k - k2][0] * W, q.q[3 - k - k2][1] * H],
        e = [b[0] - a[0], b[1] - a[1]],
        L = Math.hypot(...e) || 1;
      let nn = [-e[1] / L, e[0] / L];
      if (nn[0] * (c[0] - a[0]) + nn[1] * (c[1] - a[1]) > 0) nn = [-nn[0], -nn[1]];
      return { a, t: [e[0] / L, e[1] / L], nn, L };
    });
    const enFranja = (x, y) =>
      franjas.some(({ a, t, nn, L }) => {
        const dx = x - a[0],
          dy = y - a[1],
          along = dx * t[0] + dy * t[1],
          out = dx * nn[0] + dy * nn[1];
        return along > 1 && along < L - 1 && out > 1 && out < bpx - 1;
      });
    const alcance = cand.filter(p => enFranja(p[1] * W, p[2] * H)),
      usados = [...new Set([...cand.slice(0, n), ...alcance])];
    let sangrado = 0;
    for (const [q, k, k2] of bordes) {
      // hacia fuera de la isla = lejos del tercer vértice
      const a = q.q[k],
        b = q.q[k2],
        c = q.q[3 - k - k2];
      let nx = -(b[1] - a[1]) * H,
        ny = (b[0] - a[0]) * W;
      const l = Math.hypot(nx, ny) || 1;
      if (nx * (c[0] - a[0]) * W + ny * (c[1] - a[1]) * H > 0) {
        nx = -nx;
        ny = -ny;
      }
      // a 15, 30 y 50 % del sangrado (si otra isla queda muy cerca, alguno cae fuera de las dos)
      const hay = [0.15, 0.3, 0.5].some(f => {
        const o = at((a[0] + b[0]) / 2 + ((nx / l) * f * bpx) / W, (a[1] + b[1]) / 2 + ((ny / l) * f * bpx) / H);
        return !isla[o + 3] && px[o + 3] > 0;
      });
      if (hay) sangrado++;
    }
    return {
      bordes: bordes.length,
      n: usados.length,
      dmin: usados.length ? usados[0][0] / bpx : null, // distancia del triángulo ajeno más cercano, en sangrados
      cerca: usados.filter(p => p[0] < 2 * bpx).length, // a menos de dos sangrados (px a este tamaño)
      otrasIslas: usados.filter(p => !islas.has(p[3])).length,
      pintados: usados.filter(p => px[at(p[1], p[2]) + 3] > 0).length,
      alcance: alcance.length, // triángulos ajenos dentro de las franjas del sangrado
      alcancePintados: alcance.filter(p => px[at(p[1], p[2]) + 3] > 0).length,
      sangrado,
    };
  });
  // color pintado en el punto (x, y) cm del marco del recorte i (x → derecha del dibujo, y → abajo)
  dbg('__recortePixel', (i, x, y) => {
    const h = FO.decalPointUV(decalTris(decals[i]), x, y);
    return h && window.__tatPixel(...h.uv);
  });
  // la guía azul del recorte i: nº de tramos del contorno y color de la capa de guías en el centro del primero
  dbg('__guiaRecorte', i => {
    const segs = decalOutline(decals[i]);
    if (!segs.length) return { tramos: 0 };
    const [u1, v1, u2, v2] = segs[segs.length >> 1],
      c = guidesLayer(),
      x = Math.floor(((u1 + u2) / 2) * c.width),
      y = Math.floor((1 - (v1 + v2) / 2) * c.height);
    let azul = 0;
    const d = c.getContext('2d').getImageData(x - 3, y - 3, 7, 7).data;
    for (let k = 0; k < d.length; k += 4) if (d[k + 3] > 100 && d[k + 2] > d[k] + 40) azul++;
    release(c);
    return { tramos: segs.length, azul };
  });
  // posición en pantalla (cliente) de un punto (x, y) cm del recorte i en la vista 2D
  dbg('__recorteEnPantalla', (i, x, y) => {
    const h = FO.decalPointUV(decalTris(decals[i]), x, y),
      r = v2d.cv.getBoundingClientRect(),
      [W, H] = v2d.layerSize;
    return [r.left + v2d.v.tx + h.uv[0] * W * v2d.v.s, r.top + v2d.v.ty + (1 - h.uv[1]) * H * v2d.v.s];
  });
  // caja de la tinta del recorte i (cm de su marco, origen en el centro) (H31)
  dbg('__tintaCm', i => decalInk(decals[i]));
  // H31: distancia 3D (cm, malla ajustada) del punto (x, y) cm del recorte i al anillo azul que «Tatuajes existentes»
  // dibuja a T cm del hombro (la misma iso-línea de la cinta que K.ringSegments, pero en 3D)
  dbg('__distAnillo', (i, T, x, y) => {
    const P = result ? result.P : base.V0,
      tape = result ? result.report.tape : K.tapeFn(base, base.V0),
      h = FO.decalPoint3D(decalTris(decals[i]), P, x, y);
    if (!h) return null;
    const sv = base.sv,
      F = base.F,
      tv = Float64Array.from(sv, s => (s > base.meta.S_WR - 1 ? tape(s) : -1e3)),
      at = (a, b, w) => [0, 1, 2].map(c => P[3 * a + c] + w * (P[3 * b + c] - P[3 * a + c])),
      sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
      dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let best = Infinity;
    for (let f = 0; f < F.length; f += 3) {
      const ids = [F[f], F[f + 1], F[f + 2]],
        a = ids.map(k => tv[k]);
      if (Math.min(...a) > T || Math.max(...a) < T) continue;
      const pts = [];
      for (const [p, q] of [
        [0, 1],
        [1, 2],
        [2, 0],
      ])
        if ((a[p] - T) * (a[q] - T) < 0) pts.push(at(ids[p], ids[q], (T - a[p]) / (a[q] - a[p])));
      if (pts.length < 2) continue;
      const d = sub(pts[1], pts[0]),
        t = Math.min(1, Math.max(0, dot3(sub(h.pos, pts[0]), d) / (dot3(d, d) || 1))),
        e = sub(h.pos, [pts[0][0] + t * d[0], pts[0][1] + t * d[1], pts[0][2] + t * d[2]]);
      best = Math.min(best, Math.sqrt(dot3(e, e)));
    }
    return best;
  });
  // H40: pintados de recortes en el último segundo (arrastre en 2D; medir en el iPad)
  dbg('__fps', () => {
    const now = performance.now();
    return fpsT.filter(t => now - t < 1000).length;
  });
  // H37: control negativo del sangrado (sin la plantilla de las islas: el sangrado SÍ debe pisar triángulos ajenos)
  dbg('__sinPlantilla', on => {
    sinPlantilla = !!on;
    decalVer++;
    paintTexture();
  });
  // H39: pierde y recupera el contexto WebGL de los recortes / del visor 3D (como iOS al volver de otra app)
  const espera = ms => new Promise(r => setTimeout(r, ms));
  dbg('__perderContexto', async () => {
    const ext = decalGL && decalGL.gl.getExtension('WEBGL_lose_context');
    if (!ext) return false;
    ext.loseContext();
    await espera(200);
    ext.restoreContext();
    await espera(600);
    return true;
  });
  dbg('__perderContexto3D', async () => {
    renderer.forceContextLoss();
    await espera(200);
    const f0 = frames;
    renderer.forceContextRestore();
    await espera(600);
    return frames - f0;
  });
}

// ---------- imágenes subidas ----------
function loadImageFile(file, onOk) {
  if (file.size > MAX_UPLOAD_MB * 1e6) {
    status(`⚠ La imagen pesa más de ${MAX_UPLOAD_MB} MB.`);
    return;
  }
  const url = URL.createObjectURL(file),
    img = new Image();
  img.onload = () => {
    URL.revokeObjectURL(url);
    if (Math.max(img.naturalWidth, img.naturalHeight) > MAX_UPLOAD_PX) {
      status(`⚠ La imagen supera ${MAX_UPLOAD_PX} px de lado.`);
      return;
    }
    onOk(img);
  };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    status('⚠ No se pudo leer la imagen (¿dañada o en HEIC? Usa PNG o JPG).');
  };
  img.src = url;
}
// ---------- foto del brazo: editor, tono de piel ----------
let editor = null,
  reloadingForUpdate = false; // el aviso de versión nueva ya dice que se pierden los recortes
function setSkin(hex, save = true) {
  if (!FO.rgbOf(hex)) return;
  skinColor = hex.toLowerCase();
  $('tono').value = skinColor;
  $('tonoHex').textContent = skinColor === SKIN_NEUTRAL ? `${skinColor} (neutro)` : skinColor;
  if (save)
    try {
      if (skinColor === SKIN_NEUTRAL) sessionStorage.removeItem(SKIN_KEY);
      else sessionStorage.setItem(SKIN_KEY, skinColor);
    } catch {
      /* modo privado: no se guarda */
    }
  if (v2d) v2d.invalidate('sil'); // las siluetas se pintan con el tono de piel
  paintTexture();
}
function wireFoto() {
  const toCm = t => {
    const v = Number(String(t).trim().replace(',', '.'));
    return Number.isFinite(v) ? v : NaN;
  };
  editor = new FotoEditor({
    toCm,
    onTone: hex => {
      setSkin(hex);
      status(
        userImg
          ? `Tono ${hex} guardado, pero no se ve: estás usando una «Capa base propia» (quítala para ver el tono).`
          : `Tono de piel ${hex} aplicado. Puedes afinarlo con «Tono de piel».`,
      );
    },
    onCut: c => addDecal(c),
  });
  const open = e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    status('Abriendo foto…');
    loadImageFile(f, img => {
      editor.open(img); // el editor se queda sólo con la copia reducida (≤ 2048 px): la original se suelta
      $('fotoEditar').hidden = false;
      status('Foto abierta en el editor.');
    });
  };
  $('fotoCam').onchange = open;
  $('fotoGal').onchange = open;
  // la foto actual del editor (quizá enderezada o girada: H29), no un lienzo ya liberado
  $('fotoEditar').onclick = () => {
    if (editor.src && editor.src.width) editor.open(editor.src);
  };
  // Intro en los campos de un recorte no vuelve a moldear (están dentro del formulario)
  $('decals').addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault();
      e.target.blur();
    }
  });
  // aviso al salir/recargar con recortes (no se guardan)
  // (Safari de escritorio necesita returnValue; Safari de iOS no avisa nunca: ahí está el aviso fijo #avisoRecortes)
  addEventListener('beforeunload', e => {
    if (!decals.length || reloadingForUpdate || cambiandoBrazo) return;
    e.preventDefault();
    e.returnValue = '';
  });
  $('tono').addEventListener('input', () => setSkin($('tono').value));
  $('tonoReset').onclick = () => setSkin(SKIN_NEUTRAL);
  let saved = null;
  try {
    saved = sessionStorage.getItem(SKIN_KEY); // sólo esta sesión: el siguiente cliente empieza con piel neutra
  } catch {
    saved = null;
  }
  if (saved) setSkin(saved, false);
  dbg('__editor', editor);
  // alfa del PNG del recorte i: cuántos píxeles son sólidos, intermedios o vacíos (v14, borde suave / borrador)
  dbg('__recorteAlfa', i => {
    const c = decals[i] && decals[i].canvas;
    if (!c) return null;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let mid = 0,
      solid = 0,
      empty = 0;
    for (let k = 3; k < d.length; k += 4) {
      const a = d[k];
      if (a === 0) empty++;
      else if (a === 255) solid++;
      else mid++;
    }
    return { mid, solid, empty, w: c.width, h: c.height };
  });
}
function wireUploads() {
  $('tex').onchange = e => {
    const f = e.target.files[0];
    if (!f) return;
    loadImageFile(f, img => {
      userImg = img;
      const [W, H] = texSize();
      $('texInfo').textContent =
        `Tu textura: ${f.name} (${img.naturalWidth}×${img.naturalHeight})` +
        (W !== img.naturalWidth || H !== img.naturalHeight ? ` → se usa a ${W}×${H}` : '');
      paintTexture();
    });
  };
  $('texReset').onclick = () => {
    userImg = null;
    $('tex').value = '';
    $('texInfo').textContent = 'Piel neutra solo dentro de la silueta del brazo y las manos';
    paintTexture();
  };
  $('tat').onchange = e => {
    const f = e.target.files[0];
    if (!f) return;
    loadImageFile(f, img => {
      tatImg = img;
      const [W, H] = texSize();
      $('tatInfo').textContent =
        `Tatuaje: ${f.name} (${img.naturalWidth}×${img.naturalHeight})` +
        (img.naturalWidth !== W || img.naturalHeight !== H ? ` ⚠ se escala a ${W}×${H}` : '');
      paintTexture();
    });
  };
  $('tatReset').onclick = () => {
    tatImg = null;
    $('tat').value = '';
    $('tatInfo').textContent = 'Sin capa de tatuaje';
    paintTexture();
  };
}

// ---------- service worker: sin conexión + aviso de versión nueva ----------
async function initSW() {
  if (!('serviceWorker' in navigator)) return;
  let accepted = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (accepted) location.reload();
  });
  const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => null);
  if (!reg) return;
  const offer = w => {
    decalsCount(); // «se pierden los recortes»: también se actualiza al añadir o quitar recortes
    $('update').hidden = false;
    $('updBtn').onclick = () => {
      accepted = true;
      reloadingForUpdate = true;
      $('updBtn').disabled = true;
      w.postMessage({ type: 'SKIP_WAITING' });
      setTimeout(() => location.reload(), 3000);
    };
    $('updLater').onclick = () => {
      $('update').hidden = true;
    };
  };
  if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
  reg.addEventListener('updatefound', () => {
    const w = reg.installing;
    if (!w) return;
    w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) offer(w);
    });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') reg.update().catch(() => {});
  });
}

// ---------- arranque ----------
async function loadPart() {
  const url = ext => part.data + ext + (part.version || '');
  const [mr, br] = await Promise.all([fetch(url('.json')), fetch(url('.bin'))]);
  if (!mr.ok || !br.ok) throw new Error(`No se pudo descargar el modelo base (${mr.ok ? br.status : mr.status}).`);
  return [await mr.json(), await br.arrayBuffer()];
}
async function start() {
  initSW();
  buildForm();
  initViewer();
  wireUploads();
  wireFoto();
  $('form').onsubmit = run;
  $('dlUsdz').onclick = exporting(dlUsdz);
  $('dlObj').onclick = exporting(dlObj);
  $('dlCapas').onclick = exporting(dlCapas);
  $('shareBtn').onclick = shareNow;
  $('form').addEventListener('input', e => {
    fichaEditada = true;
    if (MEDIDA_IDS().includes(e.target.id)) refreshExportable();
  });
  $('form').addEventListener('change', () => {
    fichaEditada = true;
  });
  $('verGuias').onchange = () => paintTexture();
  $('btnGuias').onclick = () => {
    guidesOn = !guidesOn;
    refreshGuides();
  };
  let meta, buf;
  try {
    [meta, buf] = await loadPart();
    base = K.loadBase(meta, buf, part.espejo);
    buildMesh();
    buildGuides(base.V0);
  } catch (e) {
    console.warn(e);
    base = null;
    status(`⚠ ${e.message || 'No se pudo cargar el modelo base.'} Comprueba la conexión y recarga la página.`);
    return;
  }
  startWorker(meta, buf);
  init2D();
  for (const id of ['texReset', 'tatReset', 'btn2D', 'btnGuias']) $(id).disabled = false;
  $('cancel').onclick = cancelFit;
  setBusy();
  status('Modelo base cargado. Escribe las medidas (o «Cargar ejemplo») y pulsa «Moldear».');
  window.__ready = true;
}
start();
