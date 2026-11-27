/**
 * The drawing layer: one unbroken line, like the real toy.
 *
 * Points are stored in normalised screen coordinates (0..1) so the drawing
 * survives window resizes (we simply redraw the path) and can be exported at
 * any resolution.
 *
 * Erasing mimics powder settling back over the screen: instead of a hard
 * wipe, `fadeStep()` removes the ink through a random speckle mask so the
 * line dissolves into grains.
 */
const INK = '#2f2f35';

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

export class Ink {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} host the element whose layout size the canvas should match
   */
  constructor(canvas, host) {
    this.canvas = canvas;
    this.host = host;
    this.ctx = canvas.getContext('2d');
    this.pts = [];
    this.last = null;
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
    this.weight = 0.5; // 0..1 user setting
    this.speckle = makeSpeckle();
    this.pattern = null;
  }

  get isEmpty() {
    return this.pts.length < 2;
  }

  /** Line thickness in CSS px for the current screen size. */
  lineWidth(w = this.w) {
    return Math.max(1.5, w / 420) * (0.55 + this.weight * 1.15);
  }

  setWeight(w) {
    this.weight = w;
    this.resize();
  }

  /** Match the canvas to the host (call on layout changes). Redraws the path. */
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

  style(ctx = this.ctx, scale = this.dpr, lw = this.lineWidth()) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = INK;
    ctx.fillStyle = INK;
    ctx.lineWidth = lw;
  }

  /** Trace `pts` (with NaN pen-lift markers) onto a context at the given size. */
  tracePath(c, w, h) {
    const p = this.pts;
    let start = true;
    c.beginPath();
    for (let i = 0; i < p.length; i += 2) {
      const u = p[i];
      if (u !== u) {
        start = true; // NaN marker: the pen was lifted here
        continue;
      }
      const x = u * w;
      const y = p[i + 1] * h;
      if (start) {
        c.moveTo(x, y);
        c.lineTo(x, y); // zero-length segment: a round-capped dot for single points
        start = false;
      } else {
        c.lineTo(x, y);
      }
    }
  }

  redraw() {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.style();
    if (this.pts.length) {
      this.tracePath(c, this.w, this.h);
      c.stroke();
    }
    const n = this.pts.length;
    this.last = n && this.pts[n - 2] === this.pts[n - 2] ? [this.pts[n - 2] * this.w, this.pts[n - 1] * this.h] : null;
  }

  /** Extend the line to (u, v) in 0..1 screen coordinates. */
  lineTo(u, v) {
    const x = u * this.w;
    const y = v * this.h;
    const c = this.ctx;
    if (!this.last) {
      this.pts.push(u, v);
      this.last = [x, y];
      this.style();
      c.beginPath();
      c.arc(x, y, this.lineWidth() / 2, 0, Math.PI * 2);
      c.fill();
      return;
    }
    const dx = x - this.last[0];
    const dy = y - this.last[1];
    if (dx * dx + dy * dy < 0.12) return; // sub-pixel: skip
    this.style();
    c.beginPath();
    c.moveTo(this.last[0], this.last[1]);
    c.lineTo(x, y);
    c.stroke();
    this.pts.push(u, v);
    this.last = [x, y];
  }

  /** Lift the pen: the next lineTo() starts a new, disconnected stroke. */
  penUp() {
    if (this.pts.length && this.pts[this.pts.length - 2] === this.pts[this.pts.length - 2]) this.pts.push(NaN, NaN);
    this.last = null;
  }

  /** Forget the path but keep the pen position (so the next stroke continues from it). */
  clear() {
    this.pts = [];
    this.last = null;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** Forget the path now; visually fade the existing pixels over several calls to fadeStep(). */
  beginDissolve() {
    this.pts = [];
    this.last = null;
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

    this.style(g, 1, this.lineWidth() * (W / this.w));
    if (this.pts.length) {
      this.tracePath(g, W, H);
      g.stroke();
    }

    g.font = `italic ${Math.round(W / 70)}px Pacifico, cursive`;
    g.fillStyle = 'rgba(60,60,66,.55)';
    g.textAlign = 'right';
    g.fillText('Gaze-a-Sketch', W - W / 60, H - H / 40);
    return new Promise((res) => c.toBlob(res, 'image/png'));
  }
}
