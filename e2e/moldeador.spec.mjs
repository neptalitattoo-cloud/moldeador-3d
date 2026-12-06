import { test, expect, devices } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sitio, lista, moldear, vigilarErrores, leerZip, tamPNG } from './sitio.mjs';
import { fotoPNG, girar, cilindroPNG, CIL, FOTO } from './fixture.mjs';

let S;
test.beforeAll(async () => {
  S = await sitio();
});
test.afterAll(async () => {
  if (S) await S.cerrar();
});

// Lee el USDZ (ZIP sin compresión): primer archivo = .usda
function abrirUSDZ(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength),
    files = {};
  let off = 0;
  while (dv.getUint32(off, true) === 0x04034b50) {
    const n = dv.getUint16(off + 26, true),
      x = dv.getUint16(off + 28, true),
      size = dv.getUint32(off + 18, true),
      d = off + 30 + n + x;
    files[buf.subarray(off + 30, off + 30 + n).toString('utf8')] = { d, data: buf.subarray(d, d + size) };
    off = d + size;
  }
  return files;
}

test('moldear el ejemplo → exportar USDZ → reabrirlo; medidas a ±0,05 cm; 0 fotogramas en reposo', async ({ page }) => {
  const errs = vigilarErrores(page);
  await page.goto(S.url + '?debug');
  await lista(page);
  await page.click('#ejemplo');
  await page.fill('#cliente', 'Ana-María');
  await moldear(page);
  const r = await page.evaluate(() => ({
    flips: window.__result.report.flips,
    rows: window.__result.report.rows.map(r => [r[0], r[1], r[2]]),
    P: Array.from(window.__result.P),
  }));
  expect(r.flips).toBe(0);
  for (const [n, t, v] of r.rows) expect(Math.abs(v - t), n).toBeLessThanOrEqual(0.05);

  // sin interacción no se dibuja nada (render a demanda)
  await page.waitForTimeout(800);
  const quietos = await page.evaluate(async () => {
    const a = window.__frames();
    await new Promise(r => setTimeout(r, 1500));
    return window.__frames() - a;
  });
  expect(quietos).toBe(0);

  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlUsdz')]);
  expect(dl.suggestedFilename()).toMatch(/^brazo_derecho_Ana-Mar[ií]a\.usdz$/);
  const buf = fs.readFileSync(await dl.path());
  const files = abrirUSDZ(buf),
    nombres = Object.keys(files);
  expect(nombres[0]).toMatch(/^[A-Za-z_][A-Za-z0-9_]*\.usda$/);
  for (const k of nombres) expect(files[k].d % 64, k).toBe(0);
  const usda = files[nombres[0]].data.toString('utf8');
  expect(usda).not.toMatch(/NaN|Infinity/);
  const pts = usda
    .match(/point3f\[\] points = \[([^\]]*)\]/)[1]
    .match(/-?[\d.]+(e-?\d+)?/g)
    .map(Number);
  expect(pts.length).toBe(r.P.length);
  let maxd = 0;
  for (let i = 0; i < pts.length; i++) maxd = Math.max(maxd, Math.abs(pts[i] - r.P[i]));
  expect(maxd).toBeLessThan(0.01); // la malla reabierta es la moldeada
  expect(errs).toEqual([]);
});

test('cambiar una medida desactiva las descargas hasta volver a moldear', async ({ page }) => {
  await page.goto(S.url);
  await lista(page);
  await page.click('#ejemplo');
  await moldear(page);
  await expect(page.locator('#dlUsdz')).toBeEnabled();
  await page.fill('#c_biceps', '34');
  await expect(page.locator('#dlUsdz')).toBeDisabled();
  await expect(page.locator('#dlObj')).toBeDisabled();
  await expect(page.locator('#stale')).toBeVisible();
  await page.fill('#c_biceps', '33'); // vuelve a la medida moldeada
  await expect(page.locator('#dlUsdz')).toBeEnabled();
  await page.fill('#largo_mano', '-5');
  await page.click('#go');
  await expect(page.locator('#status')).toContainText('Revisa');
});

test('cancelar el moldeado y volver a moldear', async ({ page }) => {
  await page.goto(S.url);
  await lista(page);
  await page.click('#ejemplo');
  await page.click('#go');
  await expect(page.locator('#cancel')).toBeVisible();
  await expect(page.locator('#go')).toBeDisabled();
  await page.click('#cancel');
  await expect(page.locator('#status')).toContainText('cancelado');
  await expect(page.locator('#go')).toBeEnabled();
  await expect(page.locator('#cancel')).toBeHidden();
  await moldear(page); // el worker nuevo funciona
  await expect(page.locator('#dlUsdz')).toBeEnabled();
});

test('CSP real: 0 errores de consola al cargar, moldear y ver en 2D', async ({ page }) => {
  const errs = vigilarErrores(page);
  await page.goto(S.url);
  await lista(page);
  await page.click('#ejemplo');
  await moldear(page);
  await page.click('#btn2D');
  await page.waitForTimeout(800);
  expect(errs).toEqual([]);
});

test('sin conexión: la app abre y moldea', async ({ page, context }) => {
  await page.goto(S.url);
  await lista(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  await context.setOffline(true);
  await page.reload();
  await lista(page);
  await page.click('#ejemplo');
  await moldear(page);
  await expect(page.locator('#dlUsdz')).toBeEnabled();
  await context.setOffline(false);
});

test('actualización N → N+1: aviso «Nueva versión», recarga y caché nueva', async ({ page }) => {
  await page.goto(S.url);
  await lista(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });
  const n = S.version(),
    n1 = S.subirVersion();
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update());
  await expect(page.locator('#update')).toBeVisible({ timeout: 60_000 });
  await Promise.all([page.waitForEvent('load', { timeout: 60_000 }), page.click('#updBtn')]);
  await lista(page);
  const estado = await page.evaluate(async () => ({
    caches: await caches.keys(),
    app: [...document.scripts].map(s => s.src).find(s => /app\.js/.test(s)),
  }));
  expect(estado.caches).toContain(`moldeador-v${n1}`);
  expect(estado.caches).not.toContain(`moldeador-v${n}`);
  expect(estado.app).toContain(`?v=${n1}`);
});

const esperarSW = page =>
  page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
  });

test('red colgada: el SW sirve la copia guardada tras el tiempo límite de 3 s', async ({ page }) => {
  await page.goto(S.url);
  await lista(page);
  await esperarSW(page);
  S.colgarRed(true); // la página nunca responde (pero hay «conexión»)
  try {
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 30_000 });
    const ms = Date.now() - t0; // sólo la página: el arranque de la app (WebGL) no cuenta
    expect(ms).toBeGreaterThanOrEqual(2_500); // esperó a la red…
    expect(ms).toBeLessThan(10_000); // …pero no para siempre: sirvió la copia guardada
    await lista(page);
  } finally {
    S.colgarRed(false);
  }
});

test('caras invertidas: confirm() antes de exportar; «Cancelar» no descarga, «Aceptar» sí', async ({ page }) => {
  await page.goto(S.url + '?debug');
  await lista(page);
  await page.click('#ejemplo');
  await moldear(page);
  await page.evaluate(() => {
    window.__result.report.flips = 3; // simula una malla con 3 caras invertidas
  });
  let msg = '';
  let descargas = 0;
  page.on('download', () => descargas++);
  page.once('dialog', d => {
    msg = d.message();
    d.dismiss();
  });
  await page.click('#dlUsdz');
  await page.waitForTimeout(1500);
  expect(msg).toContain('3 caras invertidas');
  expect(descargas).toBe(0);
  await expect(page.locator('#go')).toBeEnabled(); // no quedó bloqueado
  page.once('dialog', d => d.accept());
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dlUsdz')]);
  expect(dl.suggestedFilename()).toMatch(/\.usdz$/);
});

test('descargas OBJ, capas y PNG 2D con contenido correcto', async ({ page }) => {
  const errs = vigilarErrores(page);
  await page.goto(S.url + '?debug');
  await lista(page);
  await page.click('#ejemplo');
  await page.fill('#cliente', 'Ana');
  await page.check('#expMed');
  await moldear(page);
  const nV = await page.evaluate(() => window.__result.P.length / 3);
  const bajar = async sel => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click(sel)]);
    return { nombre: d.suggestedFilename(), buf: fs.readFileSync(await d.path()) };
  };

  // OBJ + MTL + PNG (+ capas) en un ZIP
  const obj = await bajar('#dlObj');
  expect(obj.nombre).toBe('brazo_derecho_Ana_OBJ.zip');
  const zo = leerZip(obj.buf);
  const o = zo['brazo_derecho_Ana/brazo_derecho_Ana.obj'].toString('utf8'),
    mtl = zo['brazo_derecho_Ana/brazo_derecho_Ana.mtl'].toString('utf8');
  expect(o).toMatch(/^mtllib brazo_derecho_Ana\.mtl$/m);
  expect(o.match(/^v /gm).length).toBe(nV);
  expect(o.match(/^f /gm).length).toBeGreaterThan(nV);
  expect(o).not.toMatch(/NaN|Infinity/);
  expect(mtl).toMatch(/map_Kd brazo_derecho_Ana\.png/);
  expect(tamPNG(zo['brazo_derecho_Ana/brazo_derecho_Ana.png'])).not.toBeNull();
  // v17: la piel base se rellena por el contorno de las islas y su sangrado tiene el borde suave (alfa intermedia en una
  // franja de ≈ 1 px), no la escalera del trazo de 12 px por triángulo
  await decodificar(page, zo['brazo_derecho_Ana/brazo_derecho_Ana.png']);
  const piel = await page.evaluate(() => {
    const { d } = window.__png;
    let inter = 0,
      opaco = 0;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i] === 255) opaco++;
      else if (d[i] > 0) inter++;
    }
    return { inter, opaco };
  });
  expect(piel.inter).toBeGreaterThan(3000);
  expect(piel.opaco).toBeGreaterThan(100 * piel.inter);
  expect(Object.keys(zo)).toContain('capas/LEEME_capas.txt');

  // Capas PNG: guías de tatuaje y de medición, a la resolución de la textura
  const capas = await bajar('#dlCapas');
  expect(capas.nombre).toBe('brazo_derecho_Ana_capas.zip');
  const zc = leerZip(capas.buf);
  for (const k of ['capas/brazo_derecho_Ana_guias.png', 'capas/brazo_derecho_Ana_guias_medicion.png']) {
    const t = tamPNG(zc[k]);
    expect(t, k).not.toBeNull();
    expect(t[0], k).toBe(t[1]);
    expect(t[0], k).toBeGreaterThanOrEqual(1024);
  }
  expect(zc['capas/LEEME_capas.txt'].toString('utf8')).toContain('Procreate');

  // PNG 2D
  await page.click('#btn2D');
  await page.waitForTimeout(800);
  const p2 = await bajar('#dl2D');
  expect(p2.nombre).toMatch(/\.png$/);
  const info = await page.evaluate(() => window.__last2D);
  expect(tamPNG(p2.buf)).toEqual([info.w, info.h]);
  expect(p2.buf.length).toBe(info.n);
  expect(errs).toEqual([]);
});

// ---------- v17: textura plana y siluetas (contornos limpios) ----------
// PNG → { w, h, d: RGBA } decodificado en la página (sin fetch: la CSP no deja connect-src a data:)
async function decodificar(page, buf) {
  return page.evaluate(async b64 => {
    const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)),
      bm = await createImageBitmap(new Blob([bytes], { type: 'image/png' }), {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      }),
      c = document.createElement('canvas');
    c.width = bm.width;
    c.height = bm.height;
    const g = c.getContext('2d');
    g.drawImage(bm, 0, 0);
    window.__png = { w: c.width, h: c.height, d: g.getImageData(0, 0, c.width, c.height).data };
    return [c.width, c.height];
  }, buf.toString('base64'));
}
// muestras a lo largo del contorno suavizado de cada pieza (el mismo que dibuja la vista), sobre el último PNG
// decodificado: el píxel del contorno, y a ±1,5 px y a 3 px / 6,75 px hacia fuera (margen / borde de color, a 2048)
async function perfilContorno(page) {
  return page.evaluate(() => {
    const { w: W, h: H, d } = window.__png,
      base = window.__v2d.api.base,
      sc = W / 2048,
      at = (x, y) => {
        const i = 4 * (Math.floor(y) * W + Math.floor(x));
        return [d[i], d[i + 1], d[i + 2], d[i + 3]];
      },
      r = { borde: 0, inter: 0, dentro: 0, dentroOk: 0, margen: 0, margenOk: 0, aro: 0, aroOk: 0 };
    for (const l of base._lazosS2048) {
      const P = l.pts,
        n = P.length / 2;
      for (let i = 0; i < n; i += 3) {
        const j = (i + 1) % n,
          x0 = P[2 * i] * W,
          y0 = (1 - P[2 * i + 1]) * H,
          x1 = P[2 * j] * W,
          y1 = (1 - P[2 * j + 1]) * H,
          L = Math.hypot(x1 - x0, y1 - y0);
        if (L < 1e-6) continue;
        // la isla queda a la izquierda en (u, v): en la imagen (y hacia abajo), fuera = (−dy, dx)/L
        const nx = -(y1 - y0) / L,
          ny = (x1 - x0) / L,
          px = (k, s) => [x0 + nx * k * s, y0 + ny * k * s];
        const e = at(x0, y0);
        r.borde++;
        if (e[3] > 0 && e[3] < 255) r.inter++;
        r.dentro++;
        if (at(...px(-1.5, 1))[3] === 255) r.dentroOk++;
        r.margen++;
        if (at(...px(1.5 + 0.5 * sc, 1))[3] === 0 && at(...px(3, sc))[3] === 0) r.margenOk++;
        r.aro++;
        if (at(...px(6.75, sc))[3] === 255) r.aroOk++;
      }
    }
    return r;
  });
}
test('PNG 2D (v17): piezas con contorno antialiasado, margen y borde de color, nombres con interruptor; siluetas', async ({
  page,
}) => {
  const errs = vigilarErrores(page);
  await page.goto(S.url + '?debug');
  await lista(page);
  await page.click('#ejemplo');
  await moldear(page);
  await page.click('#btn2D');
  await page.waitForTimeout(800);
  const bajar = async () => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#dl2D')]);
    return fs.readFileSync(await d.path());
  };
  await expect(page.locator('#nom2D')).toBeVisible();
  const con = await bajar();
  expect(await decodificar(page, con)).toEqual([2048, 2048]);
  const p = await perfilContorno(page);
  console.log(`e2e PNG 2D contorno: ${JSON.stringify(p)}`);
  // antialiasado: el píxel por el que pasa el contorno tiene cobertura parcial (con el borde binario de antes, 0 %)
  expect(p.inter / p.borde).toBeGreaterThan(0.6); // medido: 0,74 en Chromium, 0,91 en WebKit
  // sin escalones ni el sangrado de 12 px: opaco 1,5 px dentro, transparente en el margen, y el aro de color fuera
  expect(p.dentroOk / p.dentro).toBeGreaterThan(0.97);
  expect(p.margenOk / p.margen).toBeGreaterThan(0.9);
  expect(p.aroOk / p.aro).toBeGreaterThan(0.85);
  // nombres: con «Nombres» y sin él, las dos imágenes sólo difieren en la pastilla de cada pieza (texto sobre la piel)
  await page.evaluate(() => (window.__pngCon = window.__png));
  await page.click('#nom2D');
  await expect(page.locator('#nom2D')).toHaveAttribute('aria-pressed', 'false');
  await decodificar(page, await bajar());
  const dif = await page.evaluate(() => {
    const { w: W, h: H, d } = window.__png,
      c = window.__pngCon.d,
      islas = window.__v2d.api.base.meta.islas,
      cajas = islas.map(x => [x.etiqueta[0] * W, (1 - x.etiqueta[1]) * H]),
      enCaja = (x, y) => cajas.some(([cx, cy]) => Math.abs(x - cx) < 110 && Math.abs(y - cy) < 20),
      out = islas.map(x => [x.nombre, 0]);
    let fuera = 0;
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const i = 4 * (y * W + x);
        if (
          Math.abs(d[i] - c[i]) +
            Math.abs(d[i + 1] - c[i + 1]) +
            Math.abs(d[i + 2] - c[i + 2]) +
            Math.abs(d[i + 3] - c[i + 3]) <
          30
        )
          continue;
        const k = cajas.findIndex(([cx, cy]) => Math.abs(x - cx) < 110 && Math.abs(y - cy) < 20);
        if (k >= 0) out[k][1]++;
        else if (!enCaja(x, y)) fuera++;
      }
    return { out, fuera };
  });
  expect(dif.out.map(q => q[0])).toEqual(['Brazo', 'Tapa del hombro', 'Dorso de la mano', 'Palma']);
  for (const [nombre, n] of dif.out) expect(n, nombre).toBeGreaterThan(200);
  expect(dif.fuera).toBe(0);
  // siluetas: lámina con las cuatro vistas, borde de color alrededor y sin el modo «Nombres»
  await page.click('button[data-m="sil"]');
  await page.waitForTimeout(800);
  await expect(page.locator('#nom2D')).toBeHidden();
  const [sw, sh] = await decodificar(page, await bajar());
  const info = await page.evaluate(() => window.__last2D);
  expect([sw, sh]).toEqual([info.w, info.h]);
  const sil = await page.evaluate(() => {
    const { d } = window.__png;
    let aro = 0,
      inter = 0;
    for (let i = 0; i < d.length; i += 4) {
      // borde #d9926c (con su antialiasado sobre blanco)
      if (Math.abs(d[i] - 0xd9) < 12 && Math.abs(d[i + 1] - 0x92) < 16 && Math.abs(d[i + 2] - 0x6c) < 20) aro++;
      if (d[i + 3] > 0 && d[i + 3] < 255) inter++;
    }
    return { aro, inter };
  });
  console.log(`e2e PNG siluetas ${sw}×${sh}: ${sil.aro} px de borde de color`);
  expect(sil.aro).toBeGreaterThan(5000);
  expect(errs).toEqual([]);
});

// ---------- foto del brazo ----------
// La imagen de prueba (e2e/fixture.mjs) es generada: tinta en el rectángulo 200–400 × 250–500 px (200 × 250 px),
// con un círculo claro en el centro y una marca roja arriba a la derecha. Escala con «Alto 10»: 0,04 cm/px.
function elipse(cx, cy, rx, ry, n = 48) {
  const pts = [];
  for (let k = 0; k <= n; k++) {
    const t = (2 * Math.PI * k) / n;
    pts.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
  }
  return pts;
}
// lazo HOLGADO como el de un dedo (H9): deja 25 px de piel arriba y abajo y corta las esquinas de la tinta
const LAZO_HOLGADO = elipse(300, 375, 125, 150);
// lazo DESCENTRADO (H31): 30 px más arriba que la tinta (95 px de piel arriba y 35 abajo)
const LAZO_ALTO = elipse(300, 345, 135, 190);
// imagen generada (nunca fotos reales) en un archivo temporal
function archivoFoto(buf = fotoPNG()) {
  const foto = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'foto-')), 'brazo.png');
  fs.writeFileSync(foto, buf);
  return foto;
}
async function abrirFoto(page, query, buf = fotoPNG()) {
  const foto = archivoFoto(buf);
  await page.goto(S.url + query);
  await lista(page);
  await page.click('#ejemplo');
  await page.fill('#c_nudillos', '21'); // contorno de nudillos (antes «ancho»: 21 se rechazaba)
  await moldear(page);
  await page.setInputFiles('#fotoGal', foto);
  await expect(page.locator('#editor')).toBeVisible();
}
const lum = p => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];
// arrastre con el ratón por puntos de la foto (px de la imagen)
async function trazar(page, pts) {
  // el lienzo se vuelve a encajar cuando el panel cambia de alto (otra herramienta): se espera a que se asiente
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const cl = await page.evaluate(ps => ps.map(([x, y]) => window.__editor.imgToClient(x, y)), pts);
  await page.mouse.move(...cl[0]);
  await page.mouse.down();
  for (const q of cl.slice(1)) await page.mouse.move(...q);
  await page.mouse.up();
}
// lazo (por defecto el holgado) + «Alto» SIN «Medir» (+ «Marcar el alto» si se pide; si no, se confirma la caja
// azul: H30) → recorte colocado con el centro a d cm, por fuera
async function recortar(page, { marcar = false, lazo = LAZO_HOLGADO, alto = 10, d = 38 } = {}) {
  await page.click('#edTools button[data-t="lazo"]');
  await trazar(page, lazo);
  if (marcar) {
    await page.click('#edMarcar');
    await trazar(page, [
      [300, 250],
      [300, 500],
    ]); // de arriba abajo de la tinta
    const r = await page.evaluate(() => window.__editor.refH());
    expect(r.por).toBe('marca');
    expect(Math.abs(r.h - 250)).toBeLessThan(2);
    await expect(page.locator('#edTinta')).toContainText('Alto marcado');
    await expect(page.locator('#edCajaOk')).toBeHidden(); // con el alto marcado no hace falta confirmar la caja
  }
  await page.fill('#edAlto', String(alto)); // alto de la TINTA ⇒ ancho = 200/250 × 10 = 8 cm
  if (!marcar) {
    // H30: sin el alto marcado a mano, «Añadir recorte» espera a que se confirme la caja azul
    await expect(page.locator('#edRecortar')).toBeDisabled();
    await expect(page.locator('#edTinta')).toContainText('compruébalo con la regla');
    await page.click('#edCajaOk');
    await expect(page.locator('#edCajaOk')).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(page.locator('#edRecortar')).toBeEnabled();
  await page.click('#edRecortar');
  await expect(page.locator('#edAlto')).toHaveValue(''); // sin calibrar, el alto no se arrastra al siguiente recorte
  // H41: se anuncia dentro del editor y el foco pasa al nombre del siguiente (no se queda en un botón apagado)
  await expect(page.locator('#edAviso')).toContainText('añadido');
  expect(await page.evaluate(() => document.activeElement.id)).toBe('edNombre');
  expect(await page.evaluate(() => window.__editor.brazo)).toBeNull(); // H33: el desenrollado era de este recorte
  await page.click('#edListo');
  await expect(page.locator('#editor')).toBeHidden();
  await expect(page.locator('#decals .decal')).toHaveCount(1);
  await page.evaluate(() => (window.__antes = window.__result));
  await page.fill('#decals .dd', String(d));
  await page.locator('#decals .dd').press('Enter');
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => window.__result === window.__antes)).toBe(true); // Intro no vuelve a moldear
}
// lo pintado de la TINTA (oscuro) mide 8 × 10 cm en la malla ajustada (±0,3 cm), aunque el lazo rodee más piel;
// se mide fuera del círculo claro y de la marca roja: alto en x = −2,5 cm, ancho en y = +3 cm
async function comprobarMedidas(page, que) {
  const med = await page.evaluate(() => ({
    tinta: window.__medirRecorte(0, { tinta: true, x: -2.5, y: 3 }),
    alfa: window.__medirRecorte(0, { y: 3 }), // con la piel que rodeó el lazo (alto por el centro: 300 px)
  }));
  console.log(
    `e2e ${que}: tinta ${med.tinta.ancho.toFixed(2)} × ${med.tinta.alto.toFixed(2)} cm (8 × 10); ` +
      `con la piel del lazo ${med.alfa.ancho.toFixed(2)} × ${med.alfa.alto.toFixed(2)} cm`,
  );
  expect(Math.abs(med.tinta.ancho - 8)).toBeLessThan(0.3);
  expect(Math.abs(med.tinta.alto - 10)).toBeLessThan(0.3);
  expect(med.alfa.alto).toBeGreaterThan(med.tinta.alto + 1); // el lazo holgado sí pinta piel (≈ 12 cm por el centro)
  // sin espejo: la marca roja está arriba a la DERECHA del dibujo (x +2,3 cm, y −3,1 cm), y a la izquierda no
  const roja = await page.evaluate(() => [window.__recortePixel(0, 2.3, -3.1), window.__recortePixel(0, -2.3, -3.1)]);
  expect(roja[0][0]).toBeGreaterThan(170);
  expect(roja[0][1]).toBeLessThan(110);
  expect(roja[1][0]).toBeLessThan(110);
}
const hayWebGL2 = page => page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));

async function probarBrazoIzquierdo(page, context, movil = false) {
  const errs = vigilarErrores(page);
  const dialogos = [];
  let aceptar = false;
  page.on('dialog', async d => {
    dialogos.push([d.type(), d.message()]);
    await (aceptar ? d.accept() : d.dismiss());
  });
  // Ejercita la descarga directa también con la emulación táctil.
  await page.addInitScript(() => Object.defineProperty(navigator, 'canShare', { value: () => false }));
  await page.goto(S.url + '?debug');
  await lista(page);
  const derecha = page.getByRole('button', { name: 'Brazo derecho', exact: true }),
    izquierda = page.getByRole('button', { name: 'Brazo izquierdo', exact: true });
  await expect(derecha).toHaveAttribute('aria-pressed', 'true');
  await expect(izquierda).toHaveAttribute('aria-pressed', 'false');
  expect((await izquierda.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await esperarSW(page);
  await context.setOffline(true);
  try {
    await (movil ? izquierda.tap() : izquierda.click());
    await expect(page).toHaveURL(/parte=brazo_izquierdo/);
    await lista(page);
  } finally {
    await context.setOffline(false);
  }
  expect(dialogos).toEqual([]);
  await expect(izquierda).toHaveAttribute('aria-pressed', 'true');
  await expect(derecha).toHaveAttribute('aria-pressed', 'false');
  await page.click('#ejemplo');
  await moldear(page);
  const molde = await page.evaluate(() => ({
    lado: window.__v2d.api.base.meta.lado,
    via: window.__result.via,
    flips: window.__result.report.flips,
    error: Math.max(...window.__result.report.rows.map(([, t, v]) => Math.abs(v - t))),
  }));
  expect(molde).toMatchObject({ lado: 'izquierdo', via: 'worker', flips: 0 });
  expect(molde.error).toBeLessThan(0.05);

  await page.setInputFiles('#fotoGal', { name: 'brazo.png', mimeType: 'image/png', buffer: fotoPNG() });
  await expect(page.locator('#editor')).toBeVisible();
  await recortar(page);
  await comprobarMedidas(page, 'brazo izquierdo, lazo de la foto');
  await derecha.click();
  expect(dialogos).toEqual([['confirm', expect.stringContaining('se perderá la ficha abierta')]]);
  await expect(izquierda).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#hombro_codo')).toHaveValue('32');
  await expect(page.locator('#tatuajes .tat')).toHaveCount(3);
  await expect(page.locator('#decals .decal')).toHaveCount(1);
  await expect(page.locator('#fotoEditar')).toBeVisible();
  await expect(page.locator('#dlUsdz')).toBeEnabled();

  const bajar = async (id, nombre) => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.locator(id).click()]);
    expect(d.suggestedFilename()).toBe(`brazo_izquierdo_Ejemplo${nombre}`);
    return fs.readFileSync(await d.path());
  };
  await page.click('#btn2D');
  await expect(page.getByRole('heading', { name: 'Brazo izquierdo' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Textura plana' })).toHaveAttribute('aria-pressed', 'true');
  expect(tamPNG(await bajar('#dl2D', '_2d_textura.png'))).toEqual([2048, 2048]);
  await page.click('button[data-m="sil"]');
  const vistas = await page.evaluate(() => window.__v2d.cache.sil.views.map(v => [v.name, v.d[0], v.d[2]]));
  expect(vistas.map(v => v[0])).toEqual(['Exterior', 'Frente', 'Interior', 'Espalda']);
  expect(vistas[0][1]).toBeGreaterThan(0.9);
  expect(vistas[2][1]).toBeLessThan(-0.9);
  expect(vistas[1][2]).toBeGreaterThan(0.9);
  expect(vistas[3][2]).toBeLessThan(-0.9);
  expect(tamPNG(await bajar('#dl2D', '_2d_siluetas.png'))).not.toBeNull();
  await page.getByRole('button', { name: /Ver en 3D/ }).click();
  await expect(page.locator('#viewer canvas').first()).toBeVisible();
  await expect(page.locator('#lado2D')).toBeHidden();

  await page.check('#expMed');
  const capas = leerZip(await bajar('#dlCapas', '_capas.zip'));
  const res = movil ? 2048 : 4096;
  for (const capa of ['guias', 'guias_medicion', 'tatuaje'])
    expect(tamPNG(capas[`capas/brazo_izquierdo_Ejemplo_${capa}.png`])).toEqual([res, res]);
  expect(capas['capas/LEEME_capas.txt'].toString()).toContain('Brazo izquierdo');
  const obj = leerZip(await bajar('#dlObj', '_OBJ.zip'));
  expect(obj['brazo_izquierdo_Ejemplo/brazo_izquierdo_Ejemplo.obj'].toString()).toContain('o brazo_izquierdo_Ejemplo');
  const usd = abrirUSDZ(await bajar('#dlUsdz', '.usdz'));
  expect(usd['brazo_izquierdo_Ejemplo.usda'].data.toString()).toContain('defaultPrim = "brazo_izquierdo_Ejemplo"');
  expect(tamPNG(usd['textures/piel.png'].data)).toEqual([res, res]);

  aceptar = true;
  await derecha.click();
  await expect(page).toHaveURL(/parte=brazo_derecho/);
  await lista(page);
  await expect(derecha).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#hombro_codo')).toHaveValue('');
  await expect(page.locator('#decals .decal')).toHaveCount(0);
  expect(dialogos.map(([tipo]) => tipo)).toEqual(['confirm', 'confirm']); // sin un segundo aviso beforeunload
  expect(errs).toEqual([]);
}

test('v18: brazo izquierdo, recorte 8 × 10, vistas, exportaciones y confirmación de cambio', async ({
  page,
  context,
}) => {
  await probarBrazoIzquierdo(page, context);
});

test('foto: cuentagotas → tono, lazo holgado, colocar a X cm y mover en 2D', async ({ page, browserName }) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug');
  // 1) cuentagotas sobre la piel (con poros oscuros que debe ignorar)
  await trazar(page, [[80, 100]]);
  await expect(page.locator('#edHex')).toContainText(/#[0-9a-f]{6}/);
  await page.click('#edUsarTono');
  const tono = await page.inputValue('#tono');
  const rgb = [1, 3, 5].map(k => parseInt(tono.slice(k, k + 2), 16));
  [200, 152, 122].forEach((v, k) => expect(Math.abs(rgb[k] - v)).toBeLessThan(6));
  // 2) lazo holgado: la tinta se detecta sola dentro (caja azul) y a ella se aplica el alto (H9)
  await page.click('#edTools button[data-t="lazo"]');
  await trazar(page, LAZO_HOLGADO);
  const ink = await page.evaluate(() => window.__editor.lasso.ink);
  expect(ink).not.toBeNull();
  for (const [v, t] of [
    [ink.top, 250],
    [ink.bottom, 499],
    [ink.left, 200],
    [ink.right, 399],
  ])
    expect(Math.abs(v - t)).toBeLessThanOrEqual(2);
  await expect(page.locator('#edTinta')).toContainText('Tinta detectada');
  expect(ink.dudoso).toBe(false);
  await expect(page.locator('#edCajaOk')).toBeVisible();
  // H30: el ancho resultante en cm, para comprobarlo con la regla (200 × 250 px de tinta, «Alto 10» ⇒ 8,0 cm)
  await page.fill('#edAlto', '10');
  await expect(page.locator('#edTinta')).toContainText(/el dibujo mide (7,9|8,0|8,1) cm de ancho/);
  await page.click('#edBorrar');
  await page.fill('#edAlto', '');
  // 3) recorte con «Alto 10» sin «Medir», colocado el centro a 38 cm del hombro, por fuera
  await recortar(page);
  // H34: la línea «arriba · abajo» del recorte (centro 38, alto 10) y la del resumen bajo la tabla coinciden
  const rango = page.locator('#decals .g-rango');
  await expect(rango).toHaveText('arriba 33,0 · abajo 43,0 cm');
  await expect(page.locator('#resumenGuias')).toContainText(`tatuaje 1: ${await rango.textContent()} (alto 10)`);
  await expect(page.locator('#tatuajes .t-rango').nth(2)).toHaveText('arriba 39,0 · abajo 45,0 cm'); // «Bandas»
  await expect(page.locator('#resumenGuias')).toContainText('Bandas: arriba 39,0 · abajo 45,0 cm (largo 6)');
  await expect(page.locator('#decals .mover')).toHaveAttribute('aria-label', /^Mover /);
  expect(await page.evaluate(() => document.getElementById('updWarn').hidden)).toBe(false); // H28
  await expect(page.locator('#avisoRecortes')).toBeHidden(); // sólo en iOS (donde beforeunload no avisa)
  const px = await page.evaluate(() => ({
    centro: window.__tatPixel(...window.__cmToUV(38, 0)),
    lejos: window.__tatPixel(...window.__cmToUV(20, 0)),
    otroLado: window.__tatPixel(...window.__cmToUV(38, 180)),
  }));
  expect(px.centro[3]).toBeGreaterThan(200);
  expect(px.lejos[3]).toBe(0);
  expect(px.otroLado[3]).toBe(0);
  // pintado con WebGL2 (Chromium lo tiene siempre en CI; WebKit, si lo da)
  const gl2 = await hayWebGL2(page);
  if (browserName === 'chromium') expect(gl2).toBe(true);
  expect(await page.evaluate(() => window.__pintor())).toBe(gl2 ? 'webgl2' : '2d');
  // cm reales de la tinta y marca roja
  await comprobarMedidas(page, gl2 ? 'webgl2' : '2d');
  // la guía azul del recorte existe en la capa de guías
  const guia = await page.evaluate(() => window.__guiaRecorte(0));
  expect(guia.tramos).toBeGreaterThan(40);
  expect(guia.azul).toBeGreaterThan(0);
  // H42: con recortes, las capas se exportan a 4096 px donde cabe (Chromium sí; si no, 2048), todas del mismo tamaño
  const [dlc] = await Promise.all([page.waitForEvent('download'), page.click('#dlCapas')]);
  const zc = leerZip(fs.readFileSync(await dlc.path())),
    tTat = tamPNG(zc['capas/brazo_derecho_Ejemplo_tatuaje.png']),
    tGuias = tamPNG(zc['capas/brazo_derecho_Ejemplo_guias.png']);
  console.log(`e2e exportación: tatuaje ${tTat.join('×')} px, guías ${tGuias.join('×')} px`);
  expect(tTat).toEqual(tGuias);
  expect([2048, 4096]).toContain(tTat[0]);
  if (browserName === 'chromium') expect(tTat[0]).toBe(4096);
  // la vista previa sigue a 2048 (el recorte se sigue viendo en su sitio)
  expect((await page.evaluate(() => window.__tatPixel(...window.__cmToUV(38, 0))))[3]).toBeGreaterThan(200);
  // 4) mover en 2D: lo agarrado sigue al dedo (dirección y cantidad)
  await page.click('#decals .mover');
  await expect(page.locator('#btn2D')).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(300);
  const d0 = await page.evaluate(() => window.__decals()[0].d);
  const [sx, sy] = await page.evaluate(() => window.__recorteEnPantalla(0, 0, 0));
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  for (let k = 1; k <= 6; k++) await page.mouse.move(sx + 3 * k, sy + 6 * k);
  await page.mouse.up();
  await page.waitForTimeout(300);
  const [ex, ey] = await page.evaluate(() => window.__recorteEnPantalla(0, 0, 0));
  console.log(
    `e2e arrastre: dedo (+18, +36) px, centro del recorte (${(ex - sx).toFixed(1)}, ${(ey - sy).toFixed(1)}) px`,
  );
  expect(Math.hypot(ex - sx - 18, ey - sy - 36)).toBeLessThan(4);
  const d1 = await page.evaluate(() => window.__decals()[0].d);
  expect(d1).not.toBe(d0);
  // un arrastre que empieza fuera del recorte mueve la vista, no el recorte
  const box = await page.locator('canvas.v2d').boundingBox();
  const antes = await page.evaluate(() => ({ ...window.__decals()[0], tx: window.__v2d.v.tx }));
  await page.mouse.move(box.x + 12, box.y + box.height - 12);
  await page.mouse.down();
  await page.mouse.move(box.x + 52, box.y + box.height - 12, { steps: 4 });
  await page.mouse.up();
  const despues = await page.evaluate(() => ({ ...window.__decals()[0], tx: window.__v2d.v.tx }));
  expect([despues.d, despues.ang]).toEqual([antes.d, antes.ang]);
  expect(despues.tx - antes.tx).toBeCloseTo(40, 0);
  // pellizco con dos dedos (táctil) sobre el recorte: separarlos agranda, girarlos gira el dibujo en pantalla lo mismo
  // y hacia el mismo lado (ángulo en pantalla del eje x del recorte, como angImg en las pruebas unitarias)
  const pin = await page.evaluate(async () => {
    const cv = document.querySelector('canvas.v2d'),
      [x, y] = window.__recorteEnPantalla(0, 0, 0);
    const ev = (t, id, px, py) =>
      cv.dispatchEvent(
        new PointerEvent(t, { pointerId: id, clientX: px, clientY: py, pointerType: 'touch', bubbles: true }),
      );
    const angPantalla = () => {
      const a = window.__recorteEnPantalla(0, -2, 0),
        b = window.__recorteEnPantalla(0, 2, 0);
      return (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
    };
    const a0 = window.__decals()[0].alto,
      g0 = angPantalla(),
      r0 = window.__decals()[0].rot;
    ev('pointerdown', 11, x - 20, y);
    ev('pointerdown', 12, x + 20, y);
    for (let k = 1; k <= 5; k++) {
      const R = 20 + 4 * k,
        t = (k * 3 * Math.PI) / 180; // gira 15° en el sentido de las agujas del reloj (pantalla)
      ev('pointermove', 11, x - R * Math.cos(t), y - R * Math.sin(t));
      ev('pointermove', 12, x + R * Math.cos(t), y + R * Math.sin(t));
    }
    ev('pointerup', 11, x, y);
    ev('pointerup', 12, x, y);
    await new Promise(r => setTimeout(r, 300));
    const d = window.__decals()[0],
      [x2, y2] = window.__recorteEnPantalla(0, 0, 0);
    let pantalla = angPantalla() - g0;
    pantalla -= 360 * Math.round(pantalla / 360);
    return { escala: d.alto / a0, giro: d.rot - r0, pantalla, centro: Math.hypot(x2 - x, y2 - y) };
  });
  console.log(
    `e2e pellizco: dedos +15°, dibujo ${pin.pantalla.toFixed(1)}° en pantalla; escala ${pin.escala.toFixed(2)}; ` +
      `el centro se movió ${pin.centro.toFixed(1)} px`,
  );
  expect(pin.escala).toBeGreaterThan(1.3);
  // H36: en la vista plana el dibujo gira lo mismo que los dedos y hacia el mismo lado (antes, 19,9° por 15°); sobre la
  // piel el giro es el que hace falta para eso (la UV no conserva los ángulos)
  expect(Math.abs(pin.pantalla - 15)).toBeLessThan(2);
  expect(Math.abs(pin.giro)).toBeGreaterThan(5);
  expect(pin.centro).toBeLessThan(6); // el punto medio de los dedos no se movió: el recorte tampoco (H28)
  // 5) tono sólo para esta sesión (el siguiente cliente empieza con piel neutra)
  expect(await page.evaluate(() => sessionStorage.getItem('moldeador.tono'))).toBe(tono);
  expect(await page.evaluate(() => localStorage.getItem('moldeador.tono'))).toBe(null);
  // 6) quitar el recorte libera su lienzo (y el contexto WebGL) y el aviso de la versión nueva ya no habla de recortes
  await page.click('#decals .decal button[aria-label^="Quitar"]');
  await expect(page.locator('#decals .decal')).toHaveCount(0);
  expect(await page.evaluate(() => document.getElementById('updWarn').hidden)).toBe(true);
  expect(errs).toEqual([]);
});

test('respaldo 2D (?nogl) y alto marcado a mano: mismas medidas de la tinta y marca roja', async ({ page }) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug&nogl');
  await recortar(page, { marcar: true });
  expect(await page.evaluate(() => window.__pintor())).toBe('2d');
  await comprobarMedidas(page, '2d (?nogl)');
  expect(errs).toEqual([]);
});

test('sangrado WebGL de 20 px y uno grande (160–480): nada en triángulos ajenos (con control sin plantilla), sí fuera de las islas', async ({
  page,
  browserName,
}) => {
  await abrirFoto(page, '?debug');
  const gl2 = await hayWebGL2(page);
  test.skip(!gl2 && browserName !== 'chromium', 'este navegador no da WebGL2');
  expect(gl2).toBe(true);
  await recortar(page);
  const cost = await page.evaluate(() => window.__buscarCostura(0)); // el recorte cruza el borde de una isla UV
  expect(cost.bordes).toBeGreaterThan(10);
  await page.evaluate(() => window.__sangrado(20));
  expect(await page.evaluate(() => window.__pintor())).toBe('webgl2');
  const s20 = await page.evaluate(() => window.__sangradoInfo(0, 300));
  expect(s20.pintados).toBe(0);
  expect(s20.sangrado).toBeGreaterThanOrEqual(5);
  // H37: con 20 px la isla ajena más cercana queda fuera de alcance (≈ 6 sangrados) y la prueba pasaría aunque la
  // plantilla no funcionara: se repite con un sangrado grande que SÍ llega a otras islas (lo demuestra el control sin
  // plantilla). v16: con la UV de la malla nueva la isla ajena más cercana a la costura (la tapa del hombro, un disco)
  // puede quedar a más de 160 px: se usa el primero de 160, 240, 320 y 480 px que tenga triángulos ajenos a su alcance
  let B = 160,
    s = null;
  for (const b of [160, 240, 320, 480]) {
    B = b;
    await page.evaluate(px => window.__sangrado(px), b);
    s = await page.evaluate(() => window.__sangradoInfo(0, 300));
    if (s.alcance > 0) break;
  }
  console.log(
    `e2e sangrado ${B} px (${cost.ang}°, ${s.bordes} aristas de borde): ${s.pintados}/${s.n} triángulos ajenos pintados ` +
      `(${s.cerca} a menos de dos sangrados, ${s.otrasIslas} de otras islas); sangrado fuera de las islas en ${s.sangrado}`,
  );
  expect(s.n).toBeGreaterThanOrEqual(200);
  // H37: la prueba no puede pasar vacía: aristas de borde donde se comprueba que sí hay sangrado, y el control negativo
  // de abajo (sin la plantilla, los mismos triángulos ajenos SÍ se pintan) demuestra que están a su alcance
  expect(s.pintados).toBe(0);
  expect(s.sangrado).toBeGreaterThanOrEqual(5);
  // v16: la costura de la malla nueva es un zigzag y las otras islas no siempre quedan enfrente: además de los 300 más
  // cercanos se miran los triángulos ajenos que caen dentro de las franjas que extruye el sangrado (los que de verdad
  // están a su alcance); tiene que haber alguno para que el control de abajo tenga sentido
  expect(s.alcance).toBeGreaterThan(0);
  // control negativo: sin la plantilla de las islas y con el mismo sangrado SÍ se pisan triángulos ajenos, así que
  // la prueba de arriba puede fallar si la máscara vuelve a romperse
  await page.evaluate(px => {
    window.__sinPlantilla(true);
    window.__sangrado(px);
  }, B);
  const ctl = await page.evaluate(() => window.__sangradoInfo(0, 300));
  console.log(
    `e2e sangrado sin plantilla (control): ${ctl.pintados}/${ctl.n} triángulos ajenos pintados ` +
      `(${ctl.alcancePintados}/${ctl.alcance} de los que caen en las franjas del sangrado); el más cercano a ${ctl.dmin.toFixed(1)} sangrados`,
  );
  expect(ctl.alcancePintados).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__sinPlantilla(false);
    window.__sangrado(6);
  });
});

test('foto girada 10° (H29): «⟲ Enderezar» con dos toques → la tinta mide 8 × 10 cm', async ({ page }) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug', fotoPNG({ giro: 10 }));
  // dos toques a lo largo del brazo (el eje x = 300 de la escena derecha): primero hacia el hombro, luego hacia la mano
  await page.click('#edEnderezar');
  await expect(page.locator('#edAviso')).toContainText('cerca del hombro');
  await trazar(page, [girar(300, 120, 10)]);
  await expect(page.locator('#edAviso')).toContainText('cerca de la mano');
  await trazar(page, [girar(300, 680, 10)]);
  await expect(page.locator('#edAviso')).toContainText('Foto enderezada');
  await expect(page.locator('#edEnderezar')).toHaveAttribute('aria-pressed', 'false');
  // la foto girada (más grande, con las esquinas transparentes) lleva la escena derecha en su centro
  const g = await page.evaluate(() => ({ w: window.__editor.src.width, h: window.__editor.src.height }));
  const dx = g.w / 2 - FOTO.w / 2,
    dy = g.h / 2 - FOTO.h / 2,
    mover = pts => pts.map(([x, y]) => [x + dx, y + dy]);
  expect(g.w).toBeGreaterThan(FOTO.w);
  // la caja de la tinta vuelve a ser la de la escena derecha (±3 px)
  await page.click('#edTools button[data-t="lazo"]');
  await trazar(page, mover(LAZO_HOLGADO));
  const ink = await page.evaluate(() => window.__editor.lasso.ink);
  console.log(`e2e enderezar: foto ${g.w}×${g.h}, tinta ${JSON.stringify(ink)} (desplazamiento ${dx}, ${dy})`);
  for (const [v, t] of [
    [ink.top, 250 + dy],
    [ink.bottom, 499 + dy],
    [ink.left, 200 + dx],
    [ink.right, 399 + dx],
  ])
    expect(Math.abs(v - t)).toBeLessThanOrEqual(3);
  await page.click('#edBorrar');
  // lazo holgado + «Alto 10» sin «Medir» → lo pintado mide 8 × 10 cm (sin enderezar saldría ≈ 9,4 % más pequeño)
  await recortar(page, { lazo: mover(LAZO_HOLGADO) });
  await comprobarMedidas(page, 'foto girada 10° y enderezada');
  // «Volver al editor» abre la foto ya enderezada (no un lienzo liberado)
  await page.click('#fotoEditar');
  await expect(page.locator('#editor')).toBeVisible();
  expect(await page.evaluate(() => [window.__editor.src.width, window.__editor.src.height])).toEqual([g.w, g.h]);
  await page.click('#edGirar');
  expect(await page.evaluate(() => [window.__editor.src.width, window.__editor.src.height])).toEqual([g.h, g.w]);
  expect(errs).toEqual([]);
});

test('lazo descentrado 30 px hacia arriba (H31): centrado en la tinta, mismas medidas', async ({ page }) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug');
  await recortar(page, { lazo: LAZO_ALTO });
  const r = await page.evaluate(() => {
    const dc = window.__decals()[0];
    return { b: dc.inkBox, w: dc.canvas.width, h: dc.canvas.height, tinta: window.__tintaCm(0) };
  });
  console.log(`e2e lazo descentrado: lienzo ${r.w}×${r.h}, tinta ${JSON.stringify(r.b)}`);
  // la tinta en el centro del lienzo (±2 px) y sus bordes a ±5 cm del centro (alto 10)
  expect(Math.abs((r.b.y0 + r.b.y1) / 2 - r.h / 2)).toBeLessThanOrEqual(2);
  expect(Math.abs((r.b.x0 + r.b.x1) / 2 - r.w / 2)).toBeLessThanOrEqual(2);
  expect(Math.abs(r.tinta.y0 + 5)).toBeLessThan(0.1);
  expect(Math.abs(r.tinta.y1 - 5)).toBeLessThan(0.1);
  await comprobarMedidas(page, 'lazo descentrado');
  // lo pintado: tinta justo dentro de su borde de arriba (y = −4,8 cm) y piel justo fuera (−5,3 cm), en 5 columnas
  // (sin centrar en la tinta, el borde caería 1,2 cm más abajo)
  const px = await page.evaluate(() =>
    [-3.5, -2.5, -1.5, -0.5, 0.5].map(x => [window.__recortePixel(0, x, -4.8), window.__recortePixel(0, x, -5.3)]),
  );
  expect(px.filter(([dentro]) => lum(dentro) < 100).length).toBeGreaterThanOrEqual(4);
  expect(px.filter(([, fuera]) => fuera[3] < 128 || lum(fuera) > 100).length).toBeGreaterThanOrEqual(4);
  expect(errs).toEqual([]);
});

test('ejemplo del LEEME (H31): existente borde 36 + largo 15 y recorte alto 15 con centro 43,5 → anillos en el borde de la tinta', async ({
  page,
}) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug');
  await recortar(page, { alto: 15, d: 43.5 });
  // el mismo tatuaje apuntado en «Tatuajes existentes»: anillos azules a 36 y a 51 cm
  await page.click('#addTat');
  const fila = page.locator('#tatuajes .tat').last();
  await fila.locator('.tn').fill('mismo');
  await fila.locator('.td').fill('36');
  await fila.locator('.tw').fill('15');
  await expect(fila.locator('.t-rango')).toHaveText('arriba 36,0 · abajo 51,0 cm');
  await expect(page.locator('#decals .g-rango')).toHaveText('arriba 36,0 · abajo 51,0 cm');
  const res = {};
  for (const [lado, ang] of [
    ['exterior', 0],
    ['delante', 90],
    ['interior', 180],
  ]) {
    await page.selectOption('#decals .dl', lado);
    res[ang] = await page.evaluate(() => {
      // bordes de la tinta PINTADA en la columna x = −2,5 cm del recorte (fuera del círculo claro): primer y último
      // tramo de al menos 0,3 cm seguidos de tinta (un poro suelto no cuenta)
      const x = -2.5,
        paso = 0.02,
        lum = p => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2],
        oscuro = y => {
          const p = window.__recortePixel(0, x, y);
          return !!p && p[3] > 128 && lum(p) < 100;
        };
      const tramos = [];
      let ini = null;
      for (let y = -9; y <= 9; y += paso) {
        if (oscuro(y)) ini ??= y;
        else if (ini != null) {
          if (y - ini >= 0.3) tramos.push([ini, y - paso]);
          ini = null;
        }
      }
      const arriba = tramos[0][0],
        abajo = tramos[tramos.length - 1][1];
      return {
        arriba,
        abajo,
        d36: window.__distAnillo(0, 36, x, arriba),
        d51: window.__distAnillo(0, 51, x, abajo),
      };
    });
  }
  console.log(
    'e2e ejemplo del LEEME (distancia anillo ↔ borde de la tinta, mm): ' +
      Object.entries(res)
        .map(([a, v]) => `${a}°: arriba ${(10 * v.d36).toFixed(1)}, abajo ${(10 * v.d51).toFixed(1)}`)
        .join(' · '),
  );
  // por la cara externa (donde se miden las distancias) el anillo pasa a menos de 5 mm del borde de la tinta;
  // delante e interior se registran en el log (no se exigen: la carta y la cinta sólo coinciden exactamente a 0°)
  expect(Math.abs(res[0].arriba + 7.5)).toBeLessThan(0.15);
  expect(Math.abs(res[0].abajo - 7.5)).toBeLessThan(0.15);
  // los anillos siguen las rodajas de la malla y el recorte la carta: junto al codo (36 cm, codo a 32) se separan
  // ≈ 4 mm, más abajo < 1 mm (límite documentado en el LEEME)
  expect(res[0].d36).toBeLessThan(0.5);
  expect(res[0].d51).toBeLessThan(0.5);
  expect(errs).toEqual([]);
});

test('«↔ Desenrollar» en el editor (H33): brazo cilíndrico → 8 cm de ancho ±3 %; el siguiente recorte, sin desenrollar', async ({
  page,
}) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug', cilindroPNG());
  const { xc, yc, R } = CIL;
  await page.click('#edTools button[data-t="lazo"]');
  await page.click('#edDesenrollar');
  await trazar(page, [[xc - R + 1, yc]]); // borde izquierdo del brazo, a la altura del tatuaje
  await trazar(page, [[xc + R - 1, yc]]); // y el derecho
  const brazo = await page.evaluate(() => window.__editor.brazo);
  expect(brazo).not.toBeNull();
  expect(Math.abs(brazo[0] - (xc - R + 1))).toBeLessThan(2);
  expect(Math.abs(brazo[1] - (xc + R - 1))).toBeLessThan(2);
  await expect(page.locator('#edBrazoQuitar')).toBeVisible();
  // lazo holgado alrededor del tatuaje (8 cm de arco = ±88,8 px de cuerda; 10 cm = ±125 px)
  await recortar(page, { lazo: elipse(xc, yc, 100, 150) });
  const med = await page.evaluate(() => window.__medirRecorte(0, { tinta: true, x: 0, y: 0 }));
  console.log(
    `e2e desenrollar: tinta ${med.ancho.toFixed(2)} × ${med.alto.toFixed(2)} cm (8 × 10; sin desenrollar ≈ 7,1)`,
  );
  expect(Math.abs(med.ancho - 8) / 8).toBeLessThan(0.03);
  expect(Math.abs(med.alto - 10)).toBeLessThan(0.3);
  // el siguiente recorte de la misma foto empieza sin desenrollar (el radio era el de ESTE tatuaje)
  await page.click('#fotoEditar');
  await expect(page.locator('#editor')).toBeVisible();
  await page.click('#edTools button[data-t="lazo"]');
  expect(await page.evaluate(() => window.__editor.brazo)).toBeNull();
  await expect(page.locator('#edBrazoQuitar')).toBeHidden();
  await expect(page.locator('#edDesenrollar')).toHaveAttribute('aria-pressed', 'false');
  expect(errs).toEqual([]);
});

test('contexto WebGL perdido y recuperado (H39): los recortes y el visor 3D se vuelven a pintar', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'WEBGL_lose_context sólo se prueba en Chromium');
  await abrirFoto(page, '?debug');
  await recortar(page);
  expect(await page.evaluate(() => window.__pintor())).toBe('webgl2');
  expect(await page.evaluate(() => window.__perderContexto())).toBe(true);
  // se creó un contexto nuevo (no se pasó al dibujo 2D) y el recorte sigue pintado en su centro
  expect(await page.evaluate(() => window.__pintor())).toBe('webgl2');
  expect((await page.evaluate(() => window.__tatPixel(...window.__cmToUV(38, 0))))[3]).toBeGreaterThan(200);
  // el visor 3D se repinta solo al recuperar su contexto (sin tocarlo)
  expect(await page.evaluate(() => window.__perderContexto3D())).toBeGreaterThan(0);
});

test('foto JPEG con EXIF «girada 90°» (Orientation = 6): el editor la ve derecha', async ({ page }) => {
  const errs = vigilarErrores(page);
  await page.goto(S.url + '?debug');
  await lista(page);
  // JPEG 60 × 40 (izquierda roja, derecha azul) hecho por el propio navegador
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 60;
    c.height = 40;
    const g = c.getContext('2d');
    g.fillStyle = '#e00000';
    g.fillRect(0, 0, 30, 40);
    g.fillStyle = '#0000e0';
    g.fillRect(30, 0, 30, 40);
    return c.toDataURL('image/jpeg', 0.95).split(',')[1];
  });
  const jpg = Buffer.from(b64, 'base64');
  // segmento APP1 Exif con Orientation = 6 (girar 90° a la derecha al mostrar), justo tras SOI
  const tiff = Buffer.from([
    0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
  ]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255]), body]);
  const foto = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exif-')), 'girada.jpg');
  fs.writeFileSync(foto, Buffer.concat([jpg.subarray(0, 2), app1, jpg.subarray(2)]));
  await page.setInputFiles('#fotoGal', foto);
  await expect(page.locator('#editor')).toBeVisible();
  const r = await page.evaluate(() => {
    const s = window.__editor.src,
      g = s.getContext('2d'),
      p = (x, y) => Array.from(g.getImageData(x, y, 1, 1).data);
    return { w: s.width, h: s.height, arriba: p(20, 10), abajo: p(20, 50) };
  });
  expect([r.w, r.h]).toEqual([40, 60]);
  expect(r.arriba[0]).toBeGreaterThan(150); // lo que era la izquierda (rojo) queda arriba
  expect(r.abajo[2]).toBeGreaterThan(150);
  // el foco entra en el editor y vuelve al cerrar
  expect(await page.evaluate(() => !!document.activeElement.closest('#editor'))).toBe(true);
  expect(await page.evaluate(() => document.querySelector('main').inert)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('#editor')).toBeHidden();
  expect(await page.evaluate(() => document.querySelector('main').inert)).toBe(false);
  expect(errs).toEqual([]);
});

test('pincel y borrador suave (v14–v15): retocan la máscara, el borde tiene alfa intermedio, deshacer funciona, 8 × 10 no se estropea', async ({
  page,
}) => {
  const errs = vigilarErrores(page);
  await abrirFoto(page, '?debug');
  await page.click('#edTools button[data-t="lazo"]');
  await trazar(page, LAZO_HOLGADO);
  await page.fill('#edAlto', '10');
  await page.click('#edCajaOk');
  await expect(page.locator('#edRetoque')).toBeVisible();
  // v15: al pintar, la vista pasa sola a capa roja; el tamaño se ve en px y mm
  await page.selectOption('#edMaskVista', 'off');
  await page.click('#edPincel');
  await expect(page.locator('#edPincel')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#edMaskVista')).toHaveValue('rojo');
  await expect(page.locator('#edBrochaVal')).toContainText('px');
  await expect(page.locator('#edBrochaVal')).toContainText('mm');
  await page.selectOption('#edMaskVista', 'rojo');
  // borde suave a 0: el alfa intermedio tiene que venir del borrador, no del deslizador
  await page.locator('#edBorde').evaluate(el => {
    el.value = '0';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  // borra con un sello suave en la piel del margen izquierdo del lazo (fuera de la tinta 200–400)
  const before = await page.evaluate(() => window.__editor.mask[375 * window.__editor.src.width + 185]);
  expect(before).toBe(255); // el lazo holgado cubre x = 185
  await page.evaluate(() => window.__editor.paintStroke(185, 375, 185, 375, { r: 14, hardness: 0, erase: true }));
  const erased = await page.evaluate(() => {
    const e = window.__editor,
      w = e.src.width,
      mid = [];
    for (let y = 360; y <= 390; y++)
      for (let x = 170; x <= 200; x++) {
        const v = e.mask[y * w + x];
        if (v > 0 && v < 255) mid.push(v);
      }
    return { mid: mid.length, at: e.mask[375 * w + 185] };
  });
  expect(erased.mid).toBeGreaterThan(20);
  expect(erased.at).toBeLessThan(20);
  // deshacer restaura
  expect(await page.evaluate(() => window.__editor.undoMask())).toBe(true);
  const back = await page.evaluate(() => window.__editor.mask[375 * window.__editor.src.width + 185]);
  expect(back).toBe(255);
  expect(await page.evaluate(() => window.__editor.redoMask())).toBe(true);
  // pincel duro: recupera un trozo (vuelve a 255)
  await page.evaluate(() => window.__editor.paintStroke(185, 375, 185, 375, { r: 16, hardness: 1, erase: false }));
  const painted = await page.evaluate(() => window.__editor.mask[375 * window.__editor.src.width + 185]);
  expect(painted).toBe(255);
  // otra pasada de borrador suave para el PNG, y se añade el recorte
  await page.evaluate(() => window.__editor.paintStroke(185, 375, 185, 375, { r: 14, hardness: 0, erase: true }));
  await expect(page.locator('#edRecortar')).toBeEnabled();
  await page.click('#edRecortar');
  await page.click('#edListo');
  await page.fill('#decals .dd', '38');
  await page.locator('#decals .dd').press('Enter');
  await page.waitForTimeout(600);
  await comprobarMedidas(page, 'recortado con borrador suave (margen)');
  const alfa = await page.evaluate(() => window.__recorteAlfa(0));
  console.log(`e2e máscara: ${alfa.mid} intermedios, ${alfa.solid} sólidos de ${alfa.w}×${alfa.h}`);
  expect(alfa.mid).toBeGreaterThan(30);
  expect(alfa.solid).toBeGreaterThan(100);
  expect(errs).toEqual([]);
});

const { defaultBrowserType, ...iphone } = devices['iPhone 15']; // eslint-disable-line no-unused-vars
test.describe('iPhone', () => {
  test.use(iphone);
  test.skip(({ browserName }) => browserName !== 'webkit', 'emulación de iPhone sólo en WebKit');
  test('v18: brazo izquierdo desde el selector táctil, recorte, vistas y exportaciones', async ({ page, context }) => {
    await probarBrazoIzquierdo(page, context, true);
  });
  test('un dedo hace scroll; aviso «Usa dos dedos para girar»', async ({ page }) => {
    await page.goto(S.url);
    await lista(page);
    await page.click('#ejemplo');
    await moldear(page);
    const ta = await page.evaluate(() => document.querySelector('#viewer canvas').style.touchAction);
    expect(ta).toBe('pan-y');
    await expect(page.locator('#guiaInfo')).toContainText('dos dedos');
    // touchmove con 2 dedos se cancela (no mueve la página); con 1 dedo no (scroll normal)
    const cancelado = await page.evaluate(() => {
      const cv = document.querySelector('#viewer canvas');
      // WebKit no deja construir Touch: evento genérico con «touches» simulado (el manejador sólo mira cuántos hay)
      const ev = n => {
        const e = new Event('touchmove', { bubbles: true, cancelable: true });
        Object.defineProperty(e, 'touches', { value: { length: n } });
        return e;
      };
      const dos = ev(2),
        uno = ev(1);
      cv.dispatchEvent(dos);
      cv.dispatchEvent(uno);
      return [dos.defaultPrevented, uno.defaultPrevented];
    });
    expect(cancelado).toEqual([true, false]);
  });
  test('v17: «Textura plana» y «Siluetas» se abren sin errores, nítidas (devicePixelRatio 3) y con contorno', async ({
    page,
  }) => {
    const errs = vigilarErrores(page);
    await page.goto(S.url + '?debug');
    await lista(page);
    await page.click('#ejemplo');
    await moldear(page);
    await page.click('#btn2D');
    await page.waitForTimeout(1000);
    const tex = await page.evaluate(() => {
      const v = window.__v2d,
        r = v.cv.getBoundingClientRect();
      return { dpr: v.dpr, w: v.cv.width, cssW: r.width, mode: v.mode, piezas: v._paths(...v.layerSize).pieces.length };
    });
    expect(tex.dpr).toBe(3);
    expect(tex.w).toBe(Math.round(tex.cssW * 3));
    expect(tex.piezas).toBe(4);
    await page.click('button[data-m="sil"]');
    await page.waitForTimeout(1500);
    const sil = await page.evaluate(() => {
      const v = window.__v2d,
        c = v.cache.sil;
      // en el centro de alguna vista hay brazo (no blanco)
      const g = v.cv.getContext('2d'),
        px = g.getImageData(0, 0, v.cv.width, v.cv.height).data;
      let piel = 0;
      for (let i = 0; i < px.length; i += 4 * 7) if (px[i] < 245 && px[i] > 120 && px[i + 2] < px[i]) piel++;
      return { k: c.k, w: c.canvas.width, h: c.canvas.height, piel, mode: v.mode };
    });
    console.log(`e2e iPhone siluetas: ${JSON.stringify(sil)}`);
    expect(sil.mode).toBe('sil');
    expect(sil.w * sil.h).toBeLessThanOrEqual(16e6); // límite de lienzo de iOS
    expect(sil.piel).toBeGreaterThan(1000);
    // zoom ×12 (encajadas en el iPhone, s ≈ 0,09) y al soltar: las siluetas se vuelven a pintar con más píxeles por
    // unidad (no se amplía el bitmap), sin pasar del límite de lienzo
    await page.evaluate(() => {
      const v = window.__v2d;
      v.v.s *= 12;
      v.draw();
      v._maybeSharpen();
    });
    await page.waitForTimeout(1500);
    const k2 = await page.evaluate(() => [
      window.__v2d.cache.sil.k,
      window.__v2d.cache.sil.canvas.width * window.__v2d.cache.sil.canvas.height,
    ]);
    expect(k2[0]).toBeGreaterThan(sil.k);
    expect(k2[1]).toBeLessThanOrEqual(16e6);
    expect(errs).toEqual([]);
  });
  test('editor (H38): con el panel de «Recortar» abierto la foto ocupa al menos la mitad del alto visible', async ({
    page,
  }) => {
    await page.goto(S.url + '?debug');
    await lista(page);
    await page.setInputFiles('#fotoGal', archivoFoto());
    await expect(page.locator('#editor')).toBeVisible();
    await page.click('#edTools button[data-t="lazo"]');
    await page.fill('#edAlto', '10');
    const r = await page.evaluate(() => ({
      foto: document.getElementById('edCanvas').getBoundingClientRect().height,
      visible: window.visualViewport ? window.visualViewport.height : innerHeight,
    }));
    console.log(`e2e iPhone: foto ${r.foto.toFixed(0)} px de ${r.visible.toFixed(0)} px visibles`);
    expect(r.foto).toBeGreaterThanOrEqual(0.5 * r.visible - 1);
  });
});
