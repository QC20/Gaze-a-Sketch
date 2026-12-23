/**
 * Scoring for "trace the outline" challenges. Pure maths, unit-tested.
 *
 *  - coverage: how much of the outline your line has visited
 *  - accuracy: how much of your line stayed on the outline
 *  - score:    their harmonic mean (0..100), so neither scribbling everywhere nor drawing
 *              one perfect little corner does well
 */
import { clamp } from './gaze/filters.js';

/** How close (px) counts as "on the line", for a screen `W` px wide. */
export const toleranceFor = (W) => Math.max(12, 0.028 * W);

export const starsFor = (score) => (score >= 85 ? 3 : score >= 70 ? 2 : score >= 50 ? 1 : 0);

export class TraceScore {
  /** @param {number} points number of points in the outline (evenly spaced) */
  constructor(points) {
    this.hit = new Uint8Array(points);
    this.reset();
  }

  reset() {
    this.hit.fill(0);
    this.covered = 0;
    this.inLen = 0;
    this.len = 0;
  }

  /**
   * The pen drew a segment.
   * @param {ArrayLike<number>} px outline as [x0, y0, x1, y1, ...] in the same px as the segment
   */
  add(px, x0, y0, x1, y1, tol) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const L = Math.hypot(dx, dy);
    if (L < 1e-6) return;
    const t2 = tol * tol;
    const mx = x0 + dx / 2;
    const my = y0 + dy / 2;
    let nearest = Infinity;
    for (let i = 0, k = 0; i < px.length; i += 2, k++) {
      const gx = px[i];
      const gy = px[i + 1];
      nearest = Math.min(nearest, (gx - mx) ** 2 + (gy - my) ** 2);
      if (this.hit[k]) continue;
      const t = clamp(((gx - x0) * dx + (gy - y0) * dy) / (L * L), 0, 1);
      if ((gx - x0 - t * dx) ** 2 + (gy - y0 - t * dy) ** 2 <= t2) {
        this.hit[k] = 1;
        this.covered++;
      }
    }
    this.len += L;
    if (nearest <= t2) this.inLen += L;
  }

  get coverage() {
    return this.hit.length ? this.covered / this.hit.length : 0;
  }

  get accuracy() {
    return this.len ? this.inLen / this.len : 0;
  }

  get score() {
    const c = this.coverage;
    const a = this.accuracy;
    return c + a > 0 ? Math.round((200 * c * a) / (c + a)) : 0;
  }
}
