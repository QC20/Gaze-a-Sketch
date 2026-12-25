/**
 * "How accurate is it, really?" You look at a few spots that were not calibration dots; we compare
 * them with where the model thinks you looked. Pure maths and a little SVG - no DOM.
 *
 * Positions are fractions of the drawing screen; distances are reported as fractions of its width.
 */
export const CHECK_POINTS = [[0.17, 0.19], [0.83, 0.19], [0.61, 0.6], [0.17, 0.81], [0.83, 0.81]];
export const SHARP = 0.06; // same bands as the message after calibrating
export const USABLE = 0.14;

const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;

/**
 * @param {{u:number, v:number, seen:{u:number, v:number}[]}[]} looks each spot and the estimates made while looking at it
 * @param {number} aspect screen width / height, so that up-down and left-right errors weigh the same
 */
export function scoreAccuracy(looks, aspect = 16 / 9) {
  const far = (du, dv) => Math.hypot(du, dv / aspect);
  const points = looks.map(({ u, v, seen }) => {
    const gu = median(seen.map((p) => p.u));
    const gv = median(seen.map((p) => p.v));
    return { u, v, gu, gv, miss: far(gu - u, gv - v), jitter: median(seen.map((p) => far(p.u - gu, p.v - gv))) };
  });
  const miss = median(points.map((p) => p.miss));
  const jitter = median(points.map((p) => p.jitter));
  // do all the misses point the same way? then a one-dot re-center can take that out
  const du = average(points.map((p) => p.gu - p.u));
  const dv = average(points.map((p) => p.gv - p.v));
  const leaning = far(du, dv) > 0.045 && far(du, dv) > 0.7 * average(points.map((p) => p.miss));
  return { points, miss, jitter, leaning, verdict: miss <= SHARP ? 'sharp' : miss <= USABLE ? 'usable' : 'rough' };
}

/** A small map of the screen: rings where you looked, dots where the tracker thought you looked. */
export function accuracyMap(points) {
  const clamp = (v, max) => Math.max(3, Math.min(max - 3, v)).toFixed(1);
  const marks = points
    .map((p) => {
      const [x, y, gx, gy] = [clamp(p.u * 160, 160), clamp(p.v * 90, 90), clamp(p.gu * 160, 160), clamp(p.gv * 90, 90)];
      return `<line x1="${x}" y1="${y}" x2="${gx}" y2="${gy}"/><circle class="truth" cx="${x}" cy="${y}" r="4.6"/><circle class="guess" cx="${gx}" cy="${gy}" r="2.8"/>`;
    })
    .join('');
  return `<svg class="acc-map" viewBox="0 0 160 90" role="img" aria-label="Map of the screen: where you looked and where the tracker placed your gaze">${marks}</svg>`;
}
