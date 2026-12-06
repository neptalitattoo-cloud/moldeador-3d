// Vista 2D: (a) textura plana con capas y guías, (b) siluetas ortográficas del brazo ajustado con medidas.
// Zoom con pellizco / rueda, arrastrar para mover, doble toque para encajar.
import { dot, cross, norm, smoothUVLoops } from './core.js?v=18';
const PINK = '#ff3d9a',
  PINK_D = '#d81b72',
  HI = '#ffc400',
  HI_D = '#f29900';
const neg = a => a.map(x => -x);
// Piezas de la textura plana: color del borde por isla (clave del horneado) y medidas a 2048 px de textura
const ISLA_COL = { brazo: '#f0a27a', tapa: '#8fc1e8', dorso: '#b5d98a', palma: '#e9c46a' },
  ISLA_COL_OTRA = '#d9c7b8',
  GAP_2K = 5, // px (a 2048) entre la piel y el borde de color
  BORDE_2K = 3.5, // px (a 2048) de grosor del borde
  SOMBRA = 'rgba(0,0,0,0.42)';
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
// ¿la pieza con esta clave? (sin meta.islas, todas «otra»)
const islaCol = info => (info && ISLA_COL[info.clave]) || ISLA_COL_OTRA;
const mk = (W, H) => {
  const c = document.createElement('canvas');
  c.width = Math.round(W);
  c.height = Math.round(H);
  return c;
};
const SHORT = {
  hombro_codo: 'Hombro→codo',
  codo_muneca: 'Codo→muñeca',
  hombro_muneca: 'Hombro→muñeca',
  c_axila: 'Axila',
  c_biceps: 'Bíceps',
  c_codo: 'Codo',
  c_antebrazo: 'Antebrazo',
  c_muneca: 'Muñeca',
  largo_mano: 'Largo mano',
  c_nudillos: 'Nudillos',
};
const SIL_BORDE = '#d9926c', // borde de las siluetas (el mismo tono que el del brazo en la textura plana)
  SIL_PPCM = 13, // px por cm de las siluetas en pantalla (unidades de diseño)
  SIL_MAX_PX = 16e6; // píxeles máximos del lienzo de siluetas (límite de canvas de iOS: 16,7 M)
const fmt = v => (v == null || !isFinite(v) ? '' : v.toFixed(1).replace('.', ',') + ' cm');

export class View2D {
  constructor(host, api) {
    this.host = host;
    this.api = api;
    this.mode = 'tex';
    this.active = false;
    this.cache = {};
    this.v = { s: 1, tx: 0, ty: 0 };
    this.labels = true; // nombres de las piezas en «Textura plana» (interruptor «Nombres»)
    this.ls = 1; // unidades de diseño por píxel de capa (las siluetas se pintan a más resolución: ls < 1)
    this.cv = document.createElement('canvas');
    this.cv.className = 'v2d';
    this.cv.style.display = 'none';
    host.appendChild(this.cv);
    this._pointers();
    new ResizeObserver(() => {
      if (this.active) {
        const cols = this._cols();
        if (cols !== this.lastCols) this._free(['sil', 'silG']);
        this._size();
        this.ensure();
        this.fit();
        this.draw();
      }
    }).observe(host);
  }
  _cols() {
    return this.host.clientWidth < this.host.clientHeight * 1.3 ? 2 : 4;
  }
  show(on) {
    this.active = on;
    this.cv.style.display = on ? 'block' : 'none';
    if (on) {
      this._size();
      this.ensure();
      this.fit();
      this.draw();
      this._maybeSharpen();
    } else {
      this._free(Object.keys(this.cache));
      this.cv.width = this.cv.height = 0;
    }
  }
  _free(keys) {
    // libera la memoria de los canvas en caché (importante en iOS)
    for (const k of keys) {
      const c = this.cache[k],
        cv = c && (c.canvas || c);
      if (cv && cv.width) cv.width = cv.height = 0;
      delete this.cache[k];
    }
  }
  setMode(m) {
    this.mode = m;
    if (this.active) {
      this.ensure();
      this.fit();
      this.draw();
      this._maybeSharpen();
    }
  }
  invalidate(what) {
    // las capas viejas se siguen viendo hasta que se rehacen en el próximo fotograma (sin parpadeo ni huecos)
    const keys =
      what === 'all'
        ? Object.keys(this.cache)
        : what === 'tex'
          ? ['tex', 'texG']
          : what === 'texOnly'
            ? ['tex']
            : what === 'guides'
              ? ['texG', 'silG']
              : what === 'sil'
                ? ['sil', 'silG']
                : [];
    if (!this.active) return this._free(keys);
    this.stale = new Set([...(this.stale || []), ...keys]);
    this._schedule();
  }
  // un solo redibujado por frame aunque lleguen varias invalidaciones seguidas
  _schedule() {
    if (!this.active || this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this._redraw();
    });
  }
  // lo pendiente, ya (H40: el arrastre pinta la vista 2D en el mismo fotograma, no en el siguiente)
  flush() {
    if (!this._raf) return;
    cancelAnimationFrame(this._raf);
    this._raf = 0;
    this._redraw();
  }
  _redraw() {
    if (!this.active) return;
    const stale = [...(this.stale || [])];
    this.stale = null;
    const keep = this.mode === 'tex' && stale.includes('tex') ? this.cache.tex : null;
    for (const k of stale) if (k !== 'tex' || !keep) this._free([k]);
    if (keep) delete this.cache.tex;
    this.ensure(keep); // la capa de textura se repinta sobre el mismo canvas
    this.draw();
  }
  ensure(reuse = null) {
    const c = this.cache;
    if (this.mode === 'tex') {
      if (!c.tex) c.tex = this.renderTex(this.api.texSize(), reuse);
      else if (reuse && reuse !== c.tex) reuse.width = reuse.height = 0;
      if (!c.texG) c.texG = this.renderTexGuides();
      // la piel y el tatuaje se recortan al contorno de cada pieza al dibujar (vectorial, a la escala de la pantalla)
      this.layers = [c.tex, c.texG];
      this.layerSize = [c.tex.width, c.tex.height];
      this.ls = 1;
      this.bg = '#2b2724';
    } else {
      this.lastCols = this._cols();
      // resolución según devicePixelRatio (y el zoom, al soltar): nítidas en iPhone/iPad
      const k = this._silK();
      if (c.sil && c.sil.k !== k) this._free(['sil', 'silG']);
      if (!c.sil) {
        c.sil = this.renderSil(SIL_PPCM * k, this.lastCols);
        c.sil.k = k;
        this._silUnits = [c.sil.canvas.width / k, c.sil.canvas.height / k];
      }
      if (!c.silG) c.silG = this.renderSilGuides(c.sil);
      this.layers = [c.sil.canvas, c.silG];
      this.ls = 1 / c.sil.k;
      this.bg = '#ffffff';
    }
  }
  _size() {
    const d = Math.min(3, devicePixelRatio || 1),
      w = this.host.clientWidth,
      h = this.host.clientHeight;
    this.dpr = d;
    this.cv.width = w * d;
    this.cv.height = h * d;
    this.cv.style.width = w + 'px';
    this.cv.style.height = h + 'px';
  }
  fit() {
    const L = this.layers[0],
      w = this.host.clientWidth,
      h = this.host.clientHeight,
      bar = this.host.querySelector('.vbar'),
      top = bar ? bar.offsetTop + bar.offsetHeight + 6 : 56,
      bot = 8;
    const LW = L.width * this.ls,
      LH = L.height * this.ls;
    const s = Math.min((w - 16) / LW, (h - top - bot) / LH);
    this.v = { s, tx: (w - LW * s) / 2, ty: top + (h - top - bot - LH * s) / 2 };
  }
  draw() {
    if (!this.active) return;
    const g = this.cv.getContext('2d'),
      d = this.dpr;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = this.bg;
    g.fillRect(0, 0, this.cv.width, this.cv.height);
    const k = d * this.v.s * this.ls;
    g.setTransform(k, 0, 0, k, d * this.v.tx, d * this.v.ty);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    if (this.mode === 'tex') return this._drawTex(g);
    // una capa liberada por invalidate() (ancho 0) se omite: el redibujado ya está programado
    for (const L of this.layers) if (L && L.width && L.height) g.drawImage(L, 0, 0);
  }
  // escala de las siluetas: píxeles de lienzo por unidad de diseño = píxeles de pantalla por unidad (devicePixelRatio ×
  // zoom), nunca menos de 1 y con tope de memoria (iOS no deja lienzos de más de 16,7 M píxeles)
  _silK() {
    const d = this.dpr || Math.min(3, devicePixelRatio || 1),
      s = this.mode === 'sil' && this.v ? this.v.s : 1,
      [w, h] = this._silUnits || [1, 1],
      cap = Math.max(1, Math.sqrt(SIL_MAX_PX / (w * h)));
    // escalones de 0,5 para no rehacer el lienzo por cada pellizco pequeño
    return Math.min(Math.floor(cap * 2) / 2, Math.max(1, Math.ceil(d * s * 2) / 2));
  }
  // al soltar un zoom grande, las siluetas se vuelven a pintar a la resolución nueva (nunca se amplía un bitmap)
  _maybeSharpen() {
    if (!this.active || this.mode !== 'sil' || !this.cache.sil) return;
    clearTimeout(this._sharpT);
    this._sharpT = setTimeout(() => {
      const c = this.cache;
      if (!this.active || this.mode !== 'sil' || !c.sil || this._silK() === c.sil.k) return;
      const old = c.sil.k,
        v = this.v;
      this._free(['sil', 'silG']);
      this.ensure();
      // mismo encuadre: las unidades de diseño no cambian, sólo los píxeles por unidad
      if (old !== c.sil.k) this.v = v;
      this.draw();
    }, 250);
  }
  // ---------- textura plana: piezas con contorno vectorial ----------
  _paths(W, H) {
    const key = `${W}x${H}`;
    if (this._pathKey === key) return this._pathCache;
    const { base } = this.api,
      info = base.meta.islas || [],
      all = new Path2D(),
      pieces = [];
    for (const l of smoothUVLoops(base)) {
      const p = new Path2D(),
        P = l.pts;
      for (let i = 0; i < P.length; i += 2) {
        const x = P[i] * W,
          y = (1 - P[i + 1]) * H;
        if (i) p.lineTo(x, y);
        else p.moveTo(x, y);
      }
      p.closePath();
      all.addPath(p);
      pieces.push({ path: p, isla: l.isla, info: info[l.isla] });
    }
    this._pathKey = key;
    return (this._pathCache = { all, pieces });
  }
  // borde de color con margen y sombra suave bajo cada pieza; el interior y el margen quedan del color de fondo
  // (pantalla) o transparentes (PNG: transparent = true). Medidas en unidades del contexto.
  _decorate(g, P, { gap, bw, blur, offY }, transparent = false) {
    g.save();
    g.lineJoin = 'round';
    g.lineCap = 'round';
    for (const pc of P.pieces) {
      g.shadowColor = SOMBRA;
      g.shadowBlur = blur;
      g.shadowOffsetX = 0;
      g.shadowOffsetY = offY;
      g.strokeStyle = islaCol(pc.info);
      g.lineWidth = 2 * (gap + bw);
      g.stroke(pc.path);
    }
    g.shadowColor = 'transparent';
    g.shadowBlur = 0;
    g.shadowOffsetY = 0;
    if (transparent) g.globalCompositeOperation = 'destination-out';
    g.fillStyle = g.strokeStyle = transparent ? '#000' : this.bg;
    g.lineWidth = 2 * gap;
    for (const pc of P.pieces) {
      g.fill(pc.path);
      g.stroke(pc.path);
    }
    g.restore();
  }
  // piel + tatuaje recortados al contorno (clip antialiasado), en el contexto ya transformado a píxeles de capa
  _pieces(g, P, W, H, src) {
    g.save();
    g.clip(P.all);
    for (const L of src) if (L && L.width && L.height) g.drawImage(L, 0, 0, W, H);
    g.restore();
  }
  _drawTex(g) {
    const [W, H] = this.layerSize,
      [tex, guides] = this.layers,
      d = this.dpr,
      s = this.v.s,
      px = 1 / s, // píxeles de capa por píxel CSS
      sc = W / 2048,
      P = this._paths(W, H);
    if (!tex || !tex.width) return; // capa liberada por invalidate(): el redibujado ya está programado
    this._decorate(g, P, {
      gap: clamp(GAP_2K * sc, px, 4 * px),
      bw: clamp(BORDE_2K * sc, px, 3 * px),
      blur: 10 * d,
      offY: 2 * d,
    });
    this._pieces(g, P, W, H, [tex]);
    if (guides && guides.width) g.drawImage(guides, 0, 0);
    if (this.labels) {
      // nombres en píxeles de pantalla (no crecen con el zoom): discretos, en el punto más alejado del borde
      g.setTransform(d, 0, 0, d, 0, 0);
      for (const pc of P.pieces) {
        const e = pc.info && pc.info.etiqueta;
        if (!e || pc.info.radio * W * s < 24) continue;
        this._label(g, pc.info.nombre, this.v.tx + e[0] * W * s, this.v.ty + (1 - e[1]) * H * s, 12);
      }
    }
  }
  _label(g, txt, x, y, size) {
    g.save();
    g.font = `600 ${size}px -apple-system,Helvetica,Arial,sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const w = g.measureText(txt).width + size,
      h = size * 1.6;
    g.fillStyle = 'rgba(24,20,18,0.5)';
    g.beginPath();
    if (g.roundRect) g.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
    else g.rect(x - w / 2, y - h / 2, w, h);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,0.92)';
    g.fillText(txt, x, y + size * 0.05);
    g.restore();
  }
  setLabels(on) {
    this.labels = on;
    if (this.active && this.mode === 'tex') this.draw();
  }
  setTouchScroll(on) {
    this.touchScroll = on;
    this.cv.style.touchAction = on ? 'pan-y' : 'none';
  }
  _pointers() {
    const P = new Map(),
      kind = new Map(), // tipo de cada puntero: con el Apple Pencil apoyado, la palma (touch) no cuenta (H39)
      cv = this.cv;
    let last = null;
    const zoomAt = (f, x, y) => {
      const v = this.v;
      const s2 = Math.min(40, Math.max(0.02, v.s * f));
      f = s2 / v.s;
      v.tx = x - (x - v.tx) * f;
      v.ty = y - (y - v.ty) * f;
      v.s = s2;
      this.draw();
      this._maybeSharpen();
    };
    const xy = e => {
      const r = cv.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    };
    // «Mover en 2D»: el gesto es del recorte si el primer dedo empieza encima de él; si no, de la vista
    let gesture = null;
    const toUV = ([x, y]) => {
      const [W, H] = this.layerSize || [1, 1];
      return [(x - this.v.tx) / this.v.s / W, 1 - (y - this.v.ty) / this.v.s / H];
    };
    cv.addEventListener('pointerdown', e => {
      // la misma regla que el editor: con el lápiz apoyado, la palma no pellizca ni gira el recorte
      if (e.pointerType === 'touch' && [...kind.values()].includes('pen')) return;
      if (e.pointerType === 'pen' && P.size) {
        // la palma llegó antes que el lápiz: se olvida y el gesto empieza de nuevo con el lápiz
        for (const [id, t] of [...kind])
          if (t !== 'pen') {
            P.delete(id);
            kind.delete(id);
          }
        if (gesture === 'decal' && this.editHook) this.editHook.end();
        gesture = null;
      }
      try {
        cv.setPointerCapture(e.pointerId);
      } catch {
        // puntero ya suelto o sintético: se sigue sin captura
      }
      P.set(e.pointerId, xy(e));
      kind.set(e.pointerId, e.pointerType);
      last = null;
      if (P.size === 1) {
        const editing = this.editHook && this.editHook.active();
        gesture = editing && this.editHook.grab(...toUV(xy(e))) ? 'decal' : 'view';
      } else if (P.size === 2) {
        // segundo dedo: el pellizco cuenta desde ya (no se pierde el primer movimiento)
        const [a, b] = [...P.values()],
          mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        last = { dist: Math.hypot(a[0] - b[0], a[1] - b[1]), mid };
        if (gesture === 'decal') {
          last.ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
          this.editHook.hold(...toUV(mid)); // el recorte se mueve con el punto medio de los dedos
        }
      }
    });
    cv.addEventListener('pointermove', e => {
      if (!P.has(e.pointerId)) return;
      const prev = P.get(e.pointerId),
        cur = xy(e);
      P.set(e.pointerId, cur);
      moved += Math.hypot(cur[0] - prev[0], cur[1] - prev[1]);
      if (gesture === 'decal') {
        if (P.size === 1)
          this.editHook.dragTo(...toUV(cur)); // posición absoluta: no se pierde arrastre
        else if (P.size === 2) {
          const [a, b] = [...P.values()],
            dist = Math.hypot(a[0] - b[0], a[1] - b[1]),
            ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI,
            mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
          if (last && last.ang != null) {
            let dr = ang - last.ang;
            dr = ((dr + 540) % 360) - 180;
            this.editHook.pinch(dist / last.dist, dr);
            this.editHook.dragTo(...toUV(mid)); // y se desplaza con el punto medio
          }
          last = { dist, ang, mid };
        }
        return;
      }
      if (P.size === 1) {
        if (this.touchScroll && e.pointerType === 'touch') return; // en el móvil un dedo hace scroll de la página
        this.v.tx += cur[0] - prev[0];
        this.v.ty += cur[1] - prev[1];
        this.draw();
      } else if (P.size === 2) {
        const [a, b] = [...P.values()],
          dist = Math.hypot(a[0] - b[0], a[1] - b[1]),
          mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (this.onGesture) this.onGesture();
        if (last) {
          this.v.tx += mid[0] - last.mid[0];
          this.v.ty += mid[1] - last.mid[1];
          zoomAt(dist / last.dist, mid[0], mid[1]);
        }
        last = { dist, mid };
      }
    });
    let tap = null,
      moved = 0; // doble toque por pointer (dblclick no siempre llega en iOS)
    cv.addEventListener('pointerdown', () => {
      moved = 0;
    });
    const up = e => {
      if (!P.has(e.pointerId)) return; // palma ignorada
      P.delete(e.pointerId);
      kind.delete(e.pointerId);
      last = null;
      if (!P.size) {
        if (gesture === 'decal' && this.editHook) this.editHook.end();
        gesture = null;
      } else if (gesture === 'decal' && P.size === 1 && !this.editHook.grab(...toUV([...P.values()][0]))) {
        // tras el pellizco, el dedo que queda no está sobre un recorte: mueve la vista
        this.editHook.end();
        gesture = 'view';
      }
      if (e.type !== 'pointerup' || P.size || moved > 10) return;
      const [x, y] = xy(e),
        now = performance.now();
      if (tap && now - tap.t < 300 && Math.hypot(x - tap.x, y - tap.y) < 20) {
        tap = null;
        this.fit();
        this.draw();
      } else tap = { t: now, x, y };
    };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    // dos o más dedos: el gesto es del dibujo (mover/zoom), nunca scroll de la página
    cv.addEventListener(
      'touchmove',
      e => {
        if (e.touches.length > 1 && e.cancelable) e.preventDefault();
      },
      { passive: false },
    );
    cv.addEventListener(
      'wheel',
      e => {
        e.preventDefault();
        const [x, y] = xy(e);
        zoomAt(Math.exp(-e.deltaY * 0.0015), x, y);
      },
      { passive: false },
    );
  }
  // ---------- (a) textura plana ----------
  _uvTables() {
    if (this.uvT) return this.uvT;
    const { base } = this.api,
      F = base.F,
      FT = base.FT,
      VT = base.VT;
    const v2t = new Int32Array(base.meta.nV).fill(-1);
    for (let i = 0; i < F.length; i++) if (v2t[F[i]] < 0) v2t[F[i]] = FT[i];
    const m = base.meta,
      mer = [];
    let o = 0;
    m.mer_s.forEach((s, i) => {
      let u = 0,
        v = 0;
      const n = m.mer_n[i];
      o = base.merStart[i];
      for (let q = 0; q < n; q++) {
        const t = v2t[base.mer[o + q]];
        u += VT[2 * t];
        v += VT[2 * t + 1];
      }
      mer.push([s, u / n, v / n]);
    });
    const tt = v2t[m.tip];
    mer.unshift([m.s_tip, VT[2 * tt], VT[2 * tt + 1]]);
    return (this.uvT = { v2t, mer });
  }
  // piel + tatuaje (el contorno de las piezas se añade al dibujar: vectorial, sin el borde dentado del trazo por triángulo)
  renderTex(size = this.api.texSize(), reuse = null) {
    const { api } = this,
      [W, H] = size,
      c = reuse && reuse.width === Math.round(W) && reuse.height === Math.round(H) ? reuse : mk(W, H),
      g = c.getContext('2d');
    if (reuse && c !== reuse) reuse.width = reuse.height = 0;
    g.clearRect(0, 0, W, H);
    g.drawImage(api.baseLayer(), 0, 0, W, H);
    const t = api.tattooLayer();
    if (t) g.drawImage(t, 0, 0, W, H);
    return c;
  }
  renderTexGuides(size = this.api.texSize(), target = null) {
    // target: dibuja directamente sobre ese canvas (exportación sin canvas intermedio)
    const { api } = this,
      { K, base } = api,
      [W, H] = size,
      c = target || mk(W, H),
      g = c.getContext('2d');
    if (api.showTattoo()) api.drawTattooGuides(g, W, H);
    const st = api.guideState();
    if (!st.on && !st.focus) return c;
    const P = api.P(),
      S = K.stationS(base, P),
      act = st.focus ? api.members(st.focus) : [];
    const ids = st.on
      ? ['hombro_codo', 'codo_muneca', 'hombro_muneca', 'c_axila', 'c_biceps', 'c_codo', 'c_antebrazo', 'c_muneca']
      : act;
    const { mer } = this._uvTables(),
      sc = W / 2048,
      m = base.meta;
    const merAt = s => {
      let b = mer[0],
        d = 1e9;
      for (const q of mer)
        if (Math.abs(q[0] - s) < d) {
          d = Math.abs(q[0] - s);
          b = q;
        }
      return [b[1] * W, (1 - b[2]) * H];
    };
    const style = id => {
      const on = act.includes(id);
      g.globalAlpha = st.focus && !on ? 0.35 : 1;
      g.strokeStyle = on ? HI : PINK;
      g.lineWidth = (on ? 9 : 5) * sc;
      g.lineCap = 'round';
      return on ? HI : PINK;
    };
    const badges = [];
    for (const id of ids) {
      if (id.startsWith('c_')) {
        const col = style(id),
          segs = K.ringSegments(base, P, S.tp, [S.tapes[id]]);
        g.beginPath();
        for (const [u1, v1, u2, v2] of segs) {
          g.moveTo(u1 * W, (1 - v1) * H);
          g.lineTo(u2 * W, (1 - v2) * H);
        }
        g.stroke();
        const q = merAt(S.s[id]);
        let best = q,
          bd = 1e9;
        for (const [u1, v1, u2, v2] of segs) {
          const x = ((u1 + u2) / 2) * W,
            y = (1 - (v1 + v2) / 2) * H,
            d = Math.hypot(x - q[0], y - q[1]);
          if (d < bd) {
            bd = d;
            best = [x, y];
          }
        }
        badges.push([id, best, col, g.globalAlpha]);
      } else if (id !== 'hombro_muneca') {
        const [lo, hi] = id === 'hombro_codo' ? [m.S_EL, m.s_tip] : [m.S_WR, m.S_EL],
          col = style(id);
        const pts = mer.filter(q => q[0] >= lo - 1e-6 && q[0] <= hi + 1e-6).map(q => [q[1] * W, (1 - q[2]) * H]);
        g.beginPath();
        pts.forEach((p, i) => {
          if (i && Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.06 * W) g.moveTo(...p);
          else i ? g.lineTo(...p) : g.moveTo(...p);
        });
        g.stroke();
        const mp = pts[Math.floor(pts.length / 2)];
        badges.push([id, [mp[0] - 34 * sc, mp[1]], col, g.globalAlpha]);
      } else {
        const col = act.includes(id) ? HI : PINK;
        badges.push([id, merAt(m.s_tip), col, st.focus && !act.includes(id) ? 0.35 : 1]);
      }
    }
    for (const [id, [x, y], col, a] of badges) this._badge(g, x, y, api.num[id], col, 22 * sc, a);
    g.globalAlpha = 1;
    return c;
  }
  _badge(g, x, y, n, col, r, alpha = 1) {
    g.globalAlpha = alpha;
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.fillStyle = col;
    g.fill();
    g.lineWidth = r * 0.15;
    g.strokeStyle = '#fff';
    g.stroke();
    g.fillStyle = col === HI || col === HI_D ? '#1d1b1a' : '#fff';
    g.font = `700 ${Math.round(r * 1.1)}px -apple-system,Helvetica,Arial,sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(n), x, y + r * 0.05);
    g.globalAlpha = 1;
  }
  // ---------- (b) siluetas ----------
  renderSil(ppcm, cols = 4) {
    const { api } = this,
      { base } = api,
      P = api.P(),
      m = base.meta,
      F = base.F,
      n = m.nV,
      up = [0, 1, 0];
    const { outer: o, back: b } = api.K.armDirections(m);
    const views = [
      ['Exterior', o],
      ['Frente', neg(b)],
      ['Interior', neg(o)],
      ['Espalda', b],
    ];
    let ymin = 1e9,
      ymax = -1e9;
    for (let i = 0; i < n; i++) {
      ymin = Math.min(ymin, P[3 * i + 1]);
      ymax = Math.max(ymax, P[3 * i + 1]);
    }
    const VW = views.map(([name, d]) => {
      const right = norm(cross(neg(d), up));
      let xmin = 1e9,
        xmax = -1e9;
      for (let i = 0; i < n; i++) {
        const x = P[3 * i] * right[0] + P[3 * i + 1] * right[1] + P[3 * i + 2] * right[2];
        xmin = Math.min(xmin, x);
        xmax = Math.max(xmax, x);
      }
      return { name, d, right, xmin, xmax };
    });
    const ML = 12.5,
      MR = 10.5,
      HEAD = 5,
      FOOT = 6,
      gap = 1; // márgenes en cm (etiquetas de largos a la izquierda, contornos a la derecha)
    const pw = Math.max(...VW.map(v => v.xmax - v.xmin)) + ML + MR,
      ph = ymax - ymin + 4;
    const rows = Math.ceil(4 / cols),
      W = (cols * pw + gap) * ppcm,
      H = (HEAD + rows * (ph + 3) + FOOT) * ppcm,
      c = mk(W, H),
      g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, W, H);
    VW.forEach((v, k) => {
      const col = k % cols,
        row = Math.floor(k / cols);
      v.X0 = (col * pw + ML + 0.5 - v.xmin) * ppcm;
      v.Y0 = (HEAD + row * (ph + 3) + 2 + ymax) * ppcm;
      v.ppcm = ppcm;
      v.px = p => [v.X0 + dot(p, v.right) * ppcm, v.Y0 - p[1] * ppcm];
      // imagen de la vista (W×H px): render ortográfico de WebGL con piel lisa (sin tinta ni guías fundidas) o, sin
      // WebGL, la silueta plana (todos los triángulos visibles en UN solo relleno: sin facetas ni rendijas)
      const x0 = v.X0 + (v.xmin - 0.5) * ppcm,
        y0 = v.Y0 - (ymax + 0.5) * ppcm,
        w = Math.round((v.xmax - v.xmin + 1) * ppcm),
        h = Math.round((ymax - ymin + 1) * ppcm);
      let img = null;
      try {
        if (api.ortho) img = api.ortho(v.d, v.right, v.xmin - 0.5, v.xmax + 0.5, ymin - 0.5, ymax + 0.5, w, h);
      } catch (e) {
        console.warn(e);
      }
      if (!img) {
        img = mk(w, h);
        const q = img.getContext('2d');
        q.fillStyle = api.skin ? api.skin() : '#e3c2aa';
        q.beginPath();
        for (let f = 0; f < F.length; f += 3) {
          const [a, bb, cc] = [F[f], F[f + 1], F[f + 2]];
          const nn = cross(
            [P[3 * bb] - P[3 * a], P[3 * bb + 1] - P[3 * a + 1], P[3 * bb + 2] - P[3 * a + 2]],
            [P[3 * cc] - P[3 * a], P[3 * cc + 1] - P[3 * a + 1], P[3 * cc + 2] - P[3 * a + 2]],
          );
          if (dot(nn, v.d) <= 0) continue;
          for (let k2 = 0; k2 < 3; k2++) {
            const i = F[f + k2],
              x = (P[3 * i] * v.right[0] + P[3 * i + 1] * v.right[1] + P[3 * i + 2] * v.right[2] - v.xmin + 0.5) * ppcm,
              y = (ymax + 0.5 - P[3 * i + 1]) * ppcm;
            if (k2) q.lineTo(x, y);
            else q.moveTo(x, y);
          }
          q.closePath();
        }
        q.fill();
      }
      this._silDeco(g, img, x0, y0, w, h, ppcm);
      img.width = img.height = 0;
      g.fillStyle = '#3a332e';
      g.font = `700 ${Math.round(0.95 * ppcm)}px -apple-system,Helvetica,Arial,sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillText(v.name, v.X0 + ((v.xmin + v.xmax) / 2) * ppcm, (HEAD + row * (ph + 3) + 1.2) * ppcm);
    });
    // cabecera y barra de escala
    g.textAlign = 'left';
    g.fillStyle = '#1d1b1a';
    g.font = `700 ${Math.round(1.4 * ppcm)}px -apple-system,Helvetica,Arial,sans-serif`;
    g.fillText(`Moldeador 3D · ${api.client()} · ${new Date().toLocaleDateString('es-ES')}`, 1 * ppcm, 2.3 * ppcm);
    g.font = `400 ${Math.round(0.8 * ppcm)}px -apple-system,Helvetica,Arial,sans-serif`;
    g.fillStyle = '#6b625b';
    g.fillText(
      `${api.partName} · los números coinciden con la ficha · líneas discontinuas = cara oculta`,
      1 * ppcm,
      3.7 * ppcm,
    );
    const by = H - 3 * ppcm,
      bx = 1.5 * ppcm;
    g.strokeStyle = '#1d1b1a';
    g.fillStyle = '#1d1b1a';
    g.lineWidth = Math.max(1.5, 0.08 * ppcm);
    g.fillRect(bx, by, 10 * ppcm, 0.35 * ppcm);
    for (let i = 0; i <= 10; i++) {
      g.beginPath();
      g.moveTo(bx + i * ppcm, by);
      g.lineTo(bx + i * ppcm, by - (i % 5 ? 0.4 : 0.8) * ppcm);
      g.stroke();
    }
    g.font = `600 ${Math.round(0.85 * ppcm)}px -apple-system,Helvetica,Arial,sans-serif`;
    g.fillText('0', bx - 0.25 * ppcm, by - 1.1 * ppcm);
    g.fillText('10 cm', bx + 9.3 * ppcm, by - 1.1 * ppcm);
    return { canvas: c, views: VW, ppcm, P };
  }
  // borde de color con margen blanco y sombra suave alrededor de la silueta (dilatación por sellos: 24 copias
  // desplazadas en círculo; conserva el alfa suave del borde)
  _silDeco(g, img, x, y, w, h, ppcm) {
    const gap = 0.12 * ppcm,
      bw = 0.08 * ppcm,
      pad = Math.ceil(gap + bw + 2),
      ring = (R, col) => {
        const c = mk(w + 2 * pad, h + 2 * pad),
          q = c.getContext('2d');
        for (let i = 0; i < 24; i++) {
          const a = (i * Math.PI) / 12;
          q.drawImage(img, pad + R * Math.cos(a), pad + R * Math.sin(a), w, h);
        }
        q.globalCompositeOperation = 'source-in';
        q.fillStyle = col;
        q.fillRect(0, 0, c.width, c.height);
        return c;
      };
    const outer = ring(gap + bw, SIL_BORDE),
      inner = ring(gap, '#ffffff');
    g.save();
    g.shadowColor = 'rgba(0,0,0,0.22)';
    g.shadowBlur = 0.45 * ppcm;
    g.shadowOffsetY = 0.1 * ppcm;
    g.drawImage(outer, x - pad, y - pad);
    g.restore();
    g.drawImage(inner, x - pad, y - pad);
    g.drawImage(img, x, y, w, h);
    outer.width = outer.height = inner.width = inner.height = 0;
  }
  renderSilGuides(sil) {
    const { api } = this,
      { K, base } = api,
      P = sil.P,
      m = base.meta,
      ppcm = sil.ppcm,
      c = mk(sil.canvas.width, sil.canvas.height),
      g = c.getContext('2d');
    const st = api.guideState(),
      act = st.focus ? api.members(st.focus) : [],
      vals = api.values(),
      S = K.stationS(base, P);
    const tp = S.tp,
      rings = {};
    for (const id of ['c_axila', 'c_biceps', 'c_codo', 'c_antebrazo', 'c_muneca'])
      rings[id] = K.ringLoop(base, P, S.s[id], 0.12);
    const hg = K.handGuides(base, P);
    const merPts = tp.pts.map((p, i) => ({
      s: tp.S[i],
      p: K.outward(base, P, p, tp.S[i], 0.12),
      c: (K.ringLoop(base, P, tp.S[i], 0) || { centre: p }).centre,
    }));
    const font = (w, s) => `${w} ${Math.round(s * ppcm)}px -apple-system,Helvetica,Arial,sans-serif`;
    for (const v of sil.views) {
      const sty = id => {
        const on = act.includes(id);
        g.globalAlpha = st.focus && !on ? 0.3 : 1;
        const col = on ? HI_D : PINK_D;
        g.strokeStyle = col;
        g.lineWidth = (on ? 0.22 : 0.13) * ppcm;
        return col;
      };
      const poly = (pts, closed, centre) => {
        // tramos visibles continuos, ocultos discontinuos
        const N = pts.length,
          segN = closed ? N : N - 1;
        for (let i = 0; i < segN; i++) {
          const a = pts[i],
            b = pts[(i + 1) % N],
            ce = centre(i),
            mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
          const front = dot([mid[0] - ce[0], mid[1] - ce[1], mid[2] - ce[2]], v.d) >= -0.05;
          g.setLineDash(front ? [] : [0.35 * ppcm, 0.3 * ppcm]);
          const pa = v.px(a),
            pb = v.px(b);
          g.beginPath();
          g.moveTo(...pa);
          g.lineTo(...pb);
          g.stroke();
        }
        g.setLineDash([]);
      };
      const label = (id, anchor, side, col) => {
        // insignia + texto con línea guía
        const tx = side > 0 ? v.X0 + (v.xmax + 1.6) * ppcm : v.X0 + (v.xmin - 1.6) * ppcm,
          ty = anchor[1];
        g.lineWidth = 0.05 * ppcm;
        g.strokeStyle = col;
        g.setLineDash([0.2 * ppcm, 0.2 * ppcm]);
        g.beginPath();
        g.moveTo(...anchor);
        g.lineTo(tx - side * 0.8 * ppcm, ty);
        g.stroke();
        g.setLineDash([]);
        this._badge(g, tx, ty, api.num[id], col, 0.7 * ppcm, g.globalAlpha);
        g.fillStyle = '#1d1b1a';
        g.textBaseline = 'middle';
        g.textAlign = side > 0 ? 'left' : 'right';
        g.font = font(700, 0.95);
        g.fillText(SHORT[id], tx + side * 0.95 * ppcm, ty - 0.5 * ppcm);
        g.font = font(400, 0.95);
        g.fillText(vals[id] != null ? fmt(vals[id]) : '—', tx + side * 0.95 * ppcm, ty + 0.6 * ppcm);
        g.globalAlpha = 1;
      };
      // contornos (derecha)
      for (const id of Object.keys(rings)) {
        const R = rings[id];
        if (!R) continue;
        const col = sty(id);
        poly(R.pts, true, () => R.centre);
        let best = R.pts[0];
        for (const q of R.pts) if (dot(q, v.right) > dot(best, v.right)) best = q;
        g.globalAlpha = st.focus && !act.includes(id) ? 0.3 : 1;
        label(id, v.px(best), 1, col);
      }
      if (hg) {
        let col = sty('c_nudillos');
        poly(hg.ring, true, () =>
          hg.ring.reduce(
            (s, q) => [s[0] + q[0] / hg.ring.length, s[1] + q[1] / hg.ring.length, s[2] + q[2] / hg.ring.length],
            [0, 0, 0],
          ),
        );
        let best = hg.ring[0];
        for (const q of hg.ring) if (dot(q, v.right) > dot(best, v.right)) best = q;
        label('c_nudillos', v.px(best), 1, col);
        col = sty('largo_mano');
        g.setLineDash([0.3 * ppcm, 0.2 * ppcm]);
        g.beginPath();
        g.moveTo(...v.px(hg.wc));
        g.lineTo(...v.px(hg.tip));
        g.stroke();
        g.setLineDash([]);
        label('largo_mano', v.px(hg.tip), -1, col);
      }
      // largos (izquierda)
      for (const [id, lo, hi] of [
        ['hombro_codo', m.S_EL, m.s_tip],
        ['codo_muneca', m.S_WR, m.S_EL],
      ]) {
        const col = sty(id),
          Q = merPts.filter(q => q.s >= lo - 1e-6 && q.s <= hi + 1e-6);
        poly(
          Q.map(q => q.p),
          false,
          i => Q[i].c,
        );
        for (const q of [Q[0], Q[Q.length - 1]]) {
          const p = v.px(q.p);
          g.beginPath();
          g.arc(p[0], p[1], 0.3 * ppcm, 0, 7);
          g.fillStyle = col;
          g.fill();
        }
        const mid = Q[Math.floor(Q.length / 2)];
        const lp = v.px(mid.p);
        label(id, lp, -1, col);
      }
      {
        const col = act.includes('hombro_muneca') ? HI_D : PINK_D;
        g.globalAlpha = st.focus && !act.includes('hombro_muneca') ? 0.3 : 1;
        label('hombro_muneca', v.px(merPts[0].p), -1, col);
      }
      g.globalAlpha = 1;
    }
    return c;
  }
  // ---------- exportación ----------
  exportCanvas() {
    // a resolución completa, sin duplicar la caché de pantalla
    const free = c => {
      c.width = c.height = 0;
    };
    if (this.mode === 'tex') {
      // el mismo aspecto que en pantalla, a tamaño completo y sobre transparencia: borde con margen, sombra, piezas
      // recortadas al contorno (sin el sangrado, que es sólo para la textura del USDZ), guías y nombres
      const S = this.api.exportSize(),
        [W, H] = S,
        c = mk(W, H),
        g = c.getContext('2d'),
        sc = W / 2048,
        P = this._paths(W, H);
      this._decorate(g, P, { gap: GAP_2K * sc, bw: BORDE_2K * sc, blur: 12 * sc, offY: 3 * sc }, true);
      this._pieces(g, P, W, H, [this.api.baseLayer(), this.api.tattooLayer()]);
      this.renderTexGuides(S, c);
      if (this.labels)
        for (const pc of P.pieces) {
          const e = pc.info && pc.info.etiqueta;
          if (e) this._label(g, pc.info.nombre, e[0] * W, (1 - e[1]) * H, Math.round(22 * sc));
        }
      const brazo = this.api.base.meta.islas?.find(isla => isla.clave === 'brazo');
      const x = brazo ? ((brazo.caja[0] + brazo.caja[2]) / 2) * W : W / 2;
      this._label(g, this.api.partName, x, H - Math.min(42 * sc, 0.035 * H), 30 * sc);
      return c;
    }
    const sil = this.renderSil(28, 4),
      gd = this.renderSilGuides(sil);
    sil.canvas.getContext('2d').drawImage(gd, 0, 0);
    free(gd);
    return sil.canvas;
  }
}
