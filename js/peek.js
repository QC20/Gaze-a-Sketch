/**
 * While the camera is off, the toy's sensor window has a pair of cartoon eyes that watch you:
 * they follow your pointer (or the demo pen), and blink now and then.
 */
import { approach, clamp } from './gaze/filters.js';

export class Peek {
  /** @param {HTMLCanvasElement} canvas the sensor-window canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.x = 0;
    this.y = 0;
    this.nextBlink = 2500;
    this.blinkAt = -1e9;
  }

  /**
   * @param {number} now ms   @param {number} dt seconds
   * @param {{x:number, y:number}} target point to look at, client px
   */
  draw(now, dt, target) {
    const { canvas: cv, ctx: c } = this;
    const r = cv.getBoundingClientRect();
    const dx = clamp((target.x - (r.left + r.width / 2)) / (innerWidth * 0.35), -1, 1);
    const dy = clamp((target.y - (r.top + r.height / 2)) / (innerHeight * 0.45), -1, 1);
    this.x = approach(this.x, dx, 9, dt);
    this.y = approach(this.y, dy, 9, dt);
    if (now > this.nextBlink) {
      this.blinkAt = now;
      this.nextBlink = now + 2200 + Math.random() * 4200;
    }
    const b = (now - this.blinkAt) / 190; // 0..1 during a blink
    const open = b >= 0 && b <= 1 ? Math.abs(1 - b * 2) : 1;

    const W = cv.width;
    const H = cv.height;
    c.clearRect(0, 0, W, H);
    for (const side of [-1, 1]) {
      const cx = W / 2 + side * H * 0.66;
      const cy = H / 2;
      const rx = H * 0.44;
      const ry = H * 0.36 * Math.max(0.06, open);
      c.save();
      c.beginPath();
      c.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      c.fillStyle = '#fdf8f0';
      c.fill();
      c.clip();
      const px = cx + this.x * rx * 0.46;
      const py = cy + this.y * H * 0.13;
      c.fillStyle = '#2e8f83';
      c.beginPath();
      c.arc(px, py, H * 0.21, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = '#10201e';
      c.beginPath();
      c.arc(px, py, H * 0.11, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = 'rgba(255,255,255,.95)';
      c.beginPath();
      c.arc(px - H * 0.075, py - H * 0.075, H * 0.048, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
  }
}
