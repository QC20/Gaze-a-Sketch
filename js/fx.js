/** Little particles on their own canvas over the screen: the pen's sparkle trail and celebration bursts. */
const GOLD = ['#ffd34d', '#fff0a8', '#ff8a3d', '#ff5c8a', '#5ec8ff', '#7ee08a'];

export class Fx {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} host element whose layout size the canvas should match
   */
  constructor(canvas, host) {
    this.canvas = canvas;
    this.host = host;
    this.ctx = canvas.getContext('2d');
    this.parts = [];
    this.dirty = false;
    this.calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.w = 1;
    this.h = 1;
    this.dpr = 1;
  }

  resize() {
    this.w = this.host.offsetWidth || 1;
    this.h = this.host.offsetHeight || 1;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(this.w * this.dpr);
    this.canvas.height = Math.round(this.h * this.dpr);
    this.dirty = true;
  }

  add(x, y, vx, vy, life, size, color, gravity) {
    if (this.parts.length < 500) this.parts.push({ x, y, vx, vy, life, age: 0, size, color, gravity });
  }

  burst(x, y, n = 34, colors = GOLD) {
    const count = this.calm ? Math.round(n / 4) : n;
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = (0.08 + Math.random() * 0.3) * this.w;
      this.add(x, y, Math.cos(a) * s, Math.sin(a) * s - this.w * 0.07, 0.6 + Math.random() * 0.6, this.w * (0.003 + Math.random() * 0.005), colors[i % colors.length], this.w * 0.45);
    }
  }

  sparkle(x, y, color) {
    if (this.calm) return;
    const j = this.w * 0.012;
    this.add(x + (Math.random() - 0.5) * j, y + (Math.random() - 0.5) * j, (Math.random() - 0.5) * j * 2, (Math.random() - 0.2) * j * 3, 0.35 + Math.random() * 0.4, this.w * (0.002 + Math.random() * 0.0035), Math.random() < 0.4 ? '#ffffff' : color, 0);
  }

  /**
   * @param {number} dt seconds
   * @param {((c: CanvasRenderingContext2D) => void)|null} [underlay] drawn first (the star game)
   */
  frame(dt, underlay = null) {
    if (!underlay && !this.parts.length && !this.dirty) return; // idle: costs nothing
    const c = this.ctx;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, this.w, this.h);
    this.dirty = false;
    if (underlay) {
      underlay(c);
      this.dirty = true;
    }
    this.parts = this.parts.filter((p) => (p.age += dt) < p.life);
    for (const p of this.parts) {
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const k = 1 - p.age / p.life;
      c.globalAlpha = Math.min(1, k * 1.6);
      c.fillStyle = p.color;
      c.beginPath();
      const s = p.size * (0.4 + k);
      // a four-point twinkle
      c.moveTo(p.x, p.y - s * 1.8);
      c.quadraticCurveTo(p.x, p.y, p.x + s * 1.8, p.y);
      c.quadraticCurveTo(p.x, p.y, p.x, p.y + s * 1.8);
      c.quadraticCurveTo(p.x, p.y, p.x - s * 1.8, p.y);
      c.quadraticCurveTo(p.x, p.y, p.x, p.y - s * 1.8);
      c.fill();
      this.dirty = true;
    }
    c.globalAlpha = 1;
  }
}
