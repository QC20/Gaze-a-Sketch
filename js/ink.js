/**
 * The drawing layer.
 *
 * A drawing is a list of STROKES, each with its own color and width and a polyline of points in
 * normalised screen coordinates (0..1). That makes it resolution-independent (the path is simply
 * redrawn on resize / export), lets every part of the line have its own color, and makes Undo
 * trivial (keep the old list).
 *
 * The line is still "continuous" in spirit: changing color or weight starts a new stroke from the
 * exact point where the old one ended, so there is no visible gap. Only a deliberate pen lift
 * (looking away, winking, Space) breaks the line.
 *
 * Symmetry modes drive several "pens" at once, each writing mirrored strokes.
 *
 * Erasing mimics powder settling back over the screen: `fadeStep()` removes the ink through a random
 * speckle mask so the line dissolves into grains.
 */
export const DEFAULT_COLOR = '#2f2f35';

function makeSpeckle(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = img.data[i + 1] = img.data[i + 2] = 0;
    img.data[i + 3] = Math.pow(Math.random(), 0.55) * 255;
  }
  g.putImageData(img, 0, 0);
  return c;
}

const SYMMETRY = {
  off: [(u, v) => [u, v]],
  mirror: [(u, v) => [u, v], (u, v) => [1 - u, v]],
  kaleido: [(u, v) => [u, v], (u, v) => [1 - u, v], (u, v) => [u, 1 - v], (u, v) => [1 - u, 1 - v]],
};

export class Ink {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} host the element whose layout size the canvas should match
   */
  constructor(canvas, host) {
    this.canvas = canvas;
    this.host = host;
    this.ctx = canvas.getContext('2d');
    /** @type {{c:string, w:number, pts:number[]}[]} w is the line width as a fraction of the screen width */
    this.strokes = [];
    this.symmetry = 'off';
    this.pens = SYMMETRY.off.map((map) => ({ map, cur: null, last: null }));
    this.color = DEFAULT_COLOR;
    this.rainbow = false;
    this.hue = 200;
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
    this.weight = 0.5; // 0..1 user setting; applies to NEW strokes
    this.speckle = makeSpeckle();
    this.pattern = null;
  }

  get isEmpty() {
    return this.strokes.length === 0;
  }

  /** The color the next segment will be drawn in. */
  get currentColor() {
    return this.rainbow ? `hsl(${Math.round(this.hue / 6) * 6} 78% 48%)` : this.color;
  }

  /** Line thickness in CSS px for a screen `w` px wide and the current weight setting. */
  lineWidth(w = this.w, weight = this.weight) {
    return Math.max(1.5, w / 420) * (0.55 + weight * 1.15);
  }

  setWeight(weight) {
    this.weight = weight;
  }

  setColor(color) {
    this.color = color;
    this.rainbow = false;
  }

  setRainbow(on) {
    this.rainbow = on;
  }

  setSymmetry(mode) {
    if (!SYMMETRY[mode] || mode === this.symmetry) return;
    this.penUp();
    this.symmetry = mode;
    this.pens = SYMMETRY[mode].map((map) => ({ map, cur: null, last: null }));
  }

  /** Match the canvas to the host (call on layout changes). Redraws everything. */
  resize() {
    const w = this.host.offsetWidth || 1;
    const h = this.host.offsetHeight || 1;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.pattern = null;
    this.redraw();
  }

  /** Paint one stroke onto a context. `W`/`H` are the target size in the context's units. */
  paintStroke(c, s, W, H, scale = 1) {
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = s.c;
    c.fillStyle = s.c;
    const lw = Math.max(1, s.w * W) * scale;
    c.lineWidth = lw;
    const p = s.pts;
    if (p.length < 4) {
      c.beginPath();
      c.arc(p[0] * W * scale, p[1] * H * scale, lw / 2, 0, Math.PI * 2);
      c.fill();
      return;
    }
    c.beginPath();
    c.moveTo(p[0] * W * scale, p[1] * H * scale);
    for (let i = 2; i < p.length; i += 2) c.lineTo(p[i] * W * scale, p[i + 1] * H * scale);
    c.stroke();
  }

  redraw() {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const s of this.strokes) this.paintStroke(c, s, this.w, this.h, this.dpr);
    for (const pen of this.pens) {
      const s = pen.cur;
      pen.last = s ? [s.pts[s.pts.length - 2] * this.w, s.pts[s.pts.length - 1] * this.h] : null;
    }
  }

  /** Extend the line to (u, v) in 0..1 screen coordinates. */
  lineTo(u, v) {
    const color = this.currentColor;
    let travelled = 0;
    for (const pen of this.pens) {
      const [pu, pv] = pen.map(u, v);
      travelled = Math.max(travelled, this.penTo(pen, pu, pv, color));
    }
    if (this.rainbow) this.hue = (this.hue + travelled * 0.45) % 360; // a full spectrum every ~800 px
  }

  /** @returns {number} px travelled by this pen */
  penTo(pen, u, v, color) {
    const c = this.ctx;
    const x = u * this.w;
    const y = v * this.h;
    const rel = this.lineWidth() / this.w;
    let s = pen.cur;

    if (s && (s.c !== color || Math.abs(s.w - rel) > 1e-6)) {
      // style changed: carry on from exactly where the line ended, as a new stroke
      s = pen.cur = this.newStroke(color, rel, s.pts[s.pts.length - 2], s.pts[s.pts.length - 1]);
    }
    if (!s) {
      s = pen.cur = this.newStroke(color, rel, u, v);
      c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.paintStroke(c, s, this.w, this.h);
      pen.last = [x, y];
      return 0;
    }
    const dx = x - pen.last[0];
    const dy = y - pen.last[1];
    const d2 = dx * dx + dy * dy;
    if (d2 < 0.12) return 0; // sub-pixel: skip
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.lineCap = 'round';
    c.strokeStyle = s.c;
    c.lineWidth = Math.max(1, s.w * this.w);
    c.beginPath();
    c.moveTo(pen.last[0], pen.last[1]);
    c.lineTo(x, y);
    c.stroke();
    s.pts.push(u, v);
    pen.last = [x, y];
    return Math.sqrt(d2);
  }

  newStroke(c, w, u, v) {
    const s = { c, w, pts: [u, v] };
    this.strokes.push(s);
    return s;
  }

  /** Lift the pen: the next lineTo() starts a new, disconnected stroke. */
  penUp() {
    for (const pen of this.pens) {
      pen.cur = null;
      pen.last = null;
    }
  }

  /** Forget everything immediately. */
  clear() {
    this.strokes = [];
    this.penUp();
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** Forget the path now; visually fade the existing pixels over several calls to fadeStep(). */
  beginDissolve() {
    this.strokes = [];
    this.penUp();
  }

  /** A deep copy of the drawing, for Undo. */
  snapshot() {
    return this.strokes.map((s) => ({ c: s.c, w: s.w, pts: s.pts.slice() }));
  }

  /** Put a snapshot back (underneath anything drawn since). */
  restore(snap) {
    this.strokes = [...snap, ...this.strokes];
    this.penUp();
    this.redraw();
  }

  /** Remove a random fraction of the ink through the speckle mask. */
  fadeStep(strength = 0.16) {
    const c = this.ctx;
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalCompositeOperation = 'destination-out';
    c.globalAlpha = strength;
    if (!this.pattern) this.pattern = c.createPattern(this.speckle, 'repeat');
    this.pattern.setTransform?.(new DOMMatrix().translate(Math.random() * 128, Math.random() * 128));
    c.fillStyle = this.pattern;
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    c.restore();
  }

  /** Render the drawing on a powder-grey background as a PNG blob. */
  exportPNG(width = 2400) {
    const W = width;
    const H = Math.round((width * this.h) / this.w);
    const c = document.createElement('canvas');
    c.width = W;
    c.height = H;
    const g = c.getContext('2d');

    // Paint the powder-grey gradient small and scale it up: a full-size canvas gradient is dithered
    // by the browser, which makes the PNG ~6x bigger for no visible benefit.
    const sw = 192;
    const sh = Math.max(2, Math.round((sw * H) / W));
    const small = document.createElement('canvas');
    small.width = sw;
    small.height = sh;
    const sg = small.getContext('2d');
    const bg = sg.createRadialGradient(sw * 0.42, sh * 0.38, sh * 0.1, sw / 2, sh / 2, sw * 0.72);
    bg.addColorStop(0, '#d2d2ce');
    bg.addColorStop(1, '#b4b4af');
    sg.fillStyle = bg;
    sg.fillRect(0, 0, sw, sh);
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(small, 0, 0, W, H);

    // Sparse powder specks. (A full-image noise layer looks similar but is incompressible: ~6 MB PNGs.)
    let seed = 7;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0, n = Math.round((W * H) / 160); i < n; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,255,255,.17)' : 'rgba(40,40,40,.1)';
      g.fillRect((rnd() * W) | 0, (rnd() * H) | 0, rnd() < 0.15 ? 2 : 1, 1); // integer coords: no anti-aliased smear
    }

    for (const s of this.strokes) this.paintStroke(g, s, W, H);

    g.font = `italic ${Math.round(W / 70)}px Pacifico, cursive`;
    g.fillStyle = 'rgba(60,60,66,.55)';
    g.textAlign = 'right';
    g.fillText('Gaze-a-Sketch', W - W / 60, H - H / 40);
    return new Promise((res) => c.toBlob(res, 'image/png'));
  }
}
