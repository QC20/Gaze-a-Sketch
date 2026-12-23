/**
 * Trace guide: a faint dotted outline on the screen, plus a "magnet" that gently pulls the pen toward it.
 *
 * Noisy gaze can't place a line within a few pixels, but it can usually stay within ~50 px of a shape.
 * The magnet turns "roughly following the outline" into "drawing the outline": inside a capture radius
 * the target is pulled toward the nearest point of the guide, harder the closer you are and the higher
 * the assist setting. Outside the radius nothing changes, so you can still wander off and draw freely.
 */
export class Guide {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} host element whose layout size the canvas should match
   */
  constructor(canvas, host) {
    this.canvas = canvas;
    this.host = host;
    this.ctx = canvas.getContext('2d');
    this.pts = null; // [[u, v], ...]
    this.id = null;
    this.title = '';
    this.w = 1;
    this.h = 1;
    this.px = null; // Float32Array of x,y in px
    this.night = false;
  }

  setNight(on) {
    this.night = on;
    this.redraw();
  }

  get active() {
    return !!this.pts;
  }

  set(id, title, pts) {
    this.id = id;
    this.title = title;
    this.pts = pts;
    this.rebuild();
  }

  clear() {
    this.pts = null;
    this.id = null;
    this.px = null;
    this.redraw();
  }

  resize() {
    const w = this.host.offsetWidth || 1;
    const h = this.host.offsetHeight || 1;
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.rebuild();
  }

  rebuild() {
    if (this.pts) {
      this.px = new Float32Array(this.pts.length * 2);
      this.pts.forEach(([u, v], i) => {
        this.px[i * 2] = u * this.w;
        this.px[i * 2 + 1] = v * this.h;
      });
    }
    this.redraw();
  }

  redraw() {
    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.px) return;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const p = this.px;
    const lw = Math.max(2, this.w / 420);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    // soft halo so the dotted line stays visible over any pen color
    for (const [style, width, dash] of [
      [this.night ? 'rgba(0,0,0,.5)' : 'rgba(255,255,255,.55)', lw * 2.6, [lw * 3.2, lw * 4.4]],
      [this.night ? 'rgba(150,175,255,.75)' : 'rgba(24,72,190,.62)', lw * 1.15, [lw * 3.2, lw * 4.4]],
    ]) {
      c.strokeStyle = style;
      c.lineWidth = width;
      c.setLineDash(dash);
      c.beginPath();
      c.moveTo(p[0], p[1]);
      for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
      c.stroke();
    }
    c.setLineDash([]);
    const n = p.length;
    const dot = (x, y, fill) => {
      c.fillStyle = fill;
      c.beginPath();
      c.arc(x, y, lw * 3.2, 0, Math.PI * 2);
      c.fill();
      c.strokeStyle = 'rgba(255,255,255,.9)';
      c.lineWidth = lw * 0.9;
      c.stroke();
    };
    // finish first, so that on a closed shape (start == finish) the green start dot stays on top
    if (Math.hypot(p[n - 2] - p[0], p[n - 1] - p[1]) > lw * 12) dot(p[n - 2], p[n - 1], 'rgba(214,58,38,.95)');
    dot(p[0], p[1], 'rgba(36,160,92,.95)'); // start
  }

  /**
   * Pull a target toward the guide.
   * @param {number} u @param {number} v target in 0..1
   * @param {number} assist 0..1 (0 = off)
   * @returns {[number, number]} the (possibly pulled) target in 0..1
   */
  magnet(u, v, assist) {
    if (!this.px || assist <= 0.001) return [u, v];
    const x = u * this.w;
    const y = v * this.h;
    const R = (0.012 + 0.09 * assist) * this.w; // capture radius
    const R2 = R * R;
    const p = this.px;
    let best = Infinity;
    let bx = 0;
    let by = 0;
    for (let i = 0; i < p.length; i += 2) {
      const dx = p[i] - x;
      const dy = p[i + 1] - y;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
        bx = p[i];
        by = p[i + 1];
      }
    }
    if (best >= R2) return [u, v];
    const s = Math.min(1, assist * 1.5 * (1 - best / R2));
    return [(x + (bx - x) * s) / this.w, (y + (by - y) * s) / this.h];
  }
}
