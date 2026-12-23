/**
 * "Catch the stars": look at a star until its ring closes. The first thing you do after calibrating -
 * it shows, right away, that the toy knows where you're looking.
 *
 * Deliberately forgiving: the catch area is bigger than the star, progress drains slowly instead of
 * resetting, and a star that stays uncaught grows an ever larger catch area.
 */
import { clamp } from './gaze/filters.js';

export const popStarsFor = (secondsPerStar) => (secondsPerStar <= 1.5 ? 3 : secondsPerStar <= 2.6 ? 2 : 1);

export class PopGame {
  constructor({ count = 8, dwell = 0.55, random = Math.random } = {}) {
    Object.assign(this, { count, dwell, random });
    this.index = 0;
    this.fill = 0;
    this.age = 0; // seconds the current star has been up
    this.elapsed = 0;
    this.on = false;
    this.target = { u: 0.3, v: 0.36 };
  }

  get done() {
    return this.index >= this.count;
  }

  radius(W) {
    return 0.042 * W;
  }

  hitRadius(W) {
    return this.radius(W) * Math.min(3, 1.75 + Math.max(0, this.age - 4) * 0.2);
  }

  /** A new spot, well away from the last one, so every star needs a real glance. */
  place(prev) {
    for (let i = 0; i < 40; i++) {
      const u = 0.12 + this.random() * 0.76;
      const v = 0.17 + this.random() * 0.66;
      if (Math.hypot((u - prev.u) * (16 / 9), v - prev.v) > 0.6) return { u, v };
    }
    return { u: 1 - prev.u, v: 1 - prev.v };
  }

  /**
   * @param {number} dt seconds
   * @param {[number, number]|null} gaze where you are looking (0..1 of the screen)
   * @returns {{u:number, v:number, near:boolean}|null} the star just caught, if any
   */
  update(dt, gaze, W, H) {
    if (this.done) return null;
    this.elapsed += dt;
    this.age += dt;
    const d = gaze ? Math.hypot((gaze[0] - this.target.u) * W, (gaze[1] - this.target.v) * H) : Infinity;
    this.on = d <= this.hitRadius(W);
    this.fill = clamp(this.fill + (this.on ? dt / this.dwell : -dt / (this.dwell * 2.5)), 0, 1);
    if (this.fill < 1) return null;
    const caught = { ...this.target, near: d <= this.radius(W) };
    this.index++;
    this.fill = 0;
    this.age = 0;
    this.on = false;
    if (!this.done) this.target = this.place(caught);
    return caught;
  }

  draw(c, W, H, now) {
    if (this.done) return;
    const x = this.target.u * W;
    const y = this.target.v * H;
    const R = this.radius(W);
    const pulse = 1 + Math.sin(now / 220) * 0.05;
    const appear = Math.min(1, this.age * 6);
    const r = R * pulse * appear * (1 + this.fill * 0.18);

    c.save();
    c.translate(x, y);
    const glow = c.createRadialGradient(0, 0, r * 0.3, 0, 0, r * 2.2);
    glow.addColorStop(0, `rgba(255, 196, 40, ${0.45 + this.fill * 0.35})`);
    glow.addColorStop(1, 'rgba(255, 196, 40, 0)');
    c.fillStyle = glow;
    c.beginPath();
    c.arc(0, 0, r * 2.2, 0, Math.PI * 2);
    c.fill();

    // the ring that closes while you look
    c.lineWidth = R * 0.16;
    c.lineCap = 'round';
    c.strokeStyle = 'rgba(120, 90, 30, 0.22)';
    c.beginPath();
    c.arc(0, 0, r * 1.28, 0, Math.PI * 2);
    c.stroke();
    c.strokeStyle = '#d42c1d';
    c.beginPath();
    c.arc(0, 0, r * 1.28, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * this.fill);
    c.stroke();

    c.rotate(Math.sin(now / 600) * 0.12);
    c.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const k = i % 2 ? r * 0.46 : r;
      c.lineTo(Math.cos(a) * k, Math.sin(a) * k);
    }
    c.closePath();
    const gold = c.createLinearGradient(0, -r, 0, r);
    gold.addColorStop(0, '#fff0a8');
    gold.addColorStop(1, '#f0a400');
    c.fillStyle = gold;
    c.lineJoin = 'round';
    c.lineWidth = R * 0.14;
    c.strokeStyle = '#8a5a00';
    c.stroke();
    c.fill();
    c.restore();
  }
}
