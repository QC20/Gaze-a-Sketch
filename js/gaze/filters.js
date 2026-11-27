/**
 * One Euro filter for 2D points (Casiez, Roussel & Vogel, CHI 2012).
 *
 * Gaze estimates are jittery when you stare at something and fast when you
 * look somewhere new. The One Euro filter smooths heavily at low speed (kills
 * jitter) and lightly at high speed (kills lag) by letting the cutoff
 * frequency rise with the signal's own speed. Both axes share one cutoff,
 * driven by the 2D speed, so diagonal motion is smoothed isotropically.
 */
export class OneEuro2D {
  /**
   * @param {object} [o]
   * @param {number} [o.minCutoff] Hz - smoothing at rest (lower = steadier).
   * @param {number} [o.beta]      cutoff increase per px/s of speed (higher = snappier).
   * @param {number} [o.dCutoff]   Hz - smoothing of the speed estimate itself.
   *
   * Defaults are tuned for webcam gaze (tens of px of noise at ~30 fps). Keep
   * `beta` small: with noisy input the speed estimate is dominated by noise, so
   * a large beta silently disables the smoothing.
   */
  constructor({ minCutoff = 0.9, beta = 0.0015, dCutoff = 1 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.reset();
  }

  reset() {
    this.t = null;
    this.x = 0;
    this.y = 0;
    this.px = 0;
    this.py = 0;
    this.dx = 0;
    this.dy = 0;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  /**
   * @param {number} px raw x
   * @param {number} py raw y
   * @param {number} t  timestamp in seconds
   * @returns {{x:number,y:number}} filtered point
   */
  filter(px, py, t) {
    if (this.t === null) {
      this.t = t;
      this.x = this.px = px;
      this.y = this.py = py;
      return { x: px, y: py };
    }
    let dt = t - this.t;
    if (!(dt > 1e-4)) dt = 1 / 60;
    this.t = t;

    const ad = OneEuro2D.alpha(this.dCutoff, dt);
    this.dx += ad * ((px - this.px) / dt - this.dx);
    this.dy += ad * ((py - this.py) / dt - this.dy);
    const speed = Math.hypot(this.dx, this.dy);

    const a = OneEuro2D.alpha(this.minCutoff + this.beta * speed, dt);
    this.x += a * (px - this.x);
    this.y += a * (py - this.y);
    this.px = px;
    this.py = py;
    return { x: this.x, y: this.y };
  }
}

/** Frame-rate independent exponential approach: returns the new value of `cur` moving toward `target`. */
export function approach(cur, target, rate, dt) {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
