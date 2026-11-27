/**
 * Gaze model: maps per-frame eye/head features to a point on the monitor.
 *
 * Why a small regression instead of geometry? Webcams are low-res and every
 * person/camera/screen setup differs, so we *learn* the mapping from a short
 * on-screen calibration (look at the dots), then evaluate it every frame.
 *
 * Details that matter:
 *  - Ridge regression, solved exactly with a tiny Gaussian elimination.
 *  - Each output (x, y) has "primary" features (the ones that should drive it)
 *    with almost no penalty, and "secondary" cross-terms with a firm penalty.
 *    With only ~13 distinct calibration points this keeps the fit from
 *    chasing noise.
 *  - Head-pose features are scaled by FIXED constants rather than by their
 *    (tiny) calibration variance. Otherwise a still head during calibration
 *    would make later head movement look enormous.
 *  - Each calibration target is one "group" whose total weight is equal no
 *    matter how many frames it collected.
 *  - Leave-one-target-out cross-validation gives an honest accuracy number.
 */

export const FEATURE_KEYS = ['gh', 'gv', 'vl', 'op', 'bx', 'by', 'hx', 'hy'];

const SCALE_FLOOR = { gh: 0.004, gv: 0.004, vl: 0.004, op: 0.004, bx: 0.01, by: 0.01 };
const FIXED_SCALE = { hx: 0.08, hy: 0.08 };
const PRIMARY = { x: new Set(['gh', 'bx']), y: new Set(['gv', 'vl', 'op', 'by']) };
const HEAD = new Set(['hx', 'hy']);
const LAMBDA = { primary: 0.05, secondary: 1.5, head: 8 };

const lambdaFor = (out, key) =>
  HEAD.has(key) ? LAMBDA.head : PRIMARY[out].has(key) ? LAMBDA.primary : LAMBDA.secondary;

/** Solve A x = b by Gaussian elimination with partial pivoting. Returns null if singular. */
export function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** @typedef {{[k:string]:number}} Features */
/** @typedef {{f:Features,x:number,y:number,w:number}} Sample */

function fitSamples(samples) {
  if (samples.length < 4) return null;
  const W = samples.reduce((s, a) => s + a.w, 0);
  const mu = {};
  const sigma = {};
  for (const k of FEATURE_KEYS) {
    let m = 0;
    for (const s of samples) m += s.w * (s.f[k] ?? 0);
    m /= W;
    mu[k] = m;
    if (k in FIXED_SCALE) {
      sigma[k] = FIXED_SCALE[k];
      continue;
    }
    let v = 0;
    for (const s of samples) v += s.w * ((s.f[k] ?? 0) - m) ** 2;
    sigma[k] = Math.max(Math.sqrt(v / W), SCALE_FLOOR[k]);
  }

  const n = FEATURE_KEYS.length + 1;
  const beta = {};
  for (const o of ['x', 'y']) {
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (const s of samples) {
      const z = [1, ...FEATURE_KEYS.map((k) => ((s.f[k] ?? 0) - mu[k]) / sigma[k])];
      for (let i = 0; i < n; i++) {
        b[i] += s.w * z[i] * s[o];
        for (let j = 0; j < n; j++) A[i][j] += s.w * z[i] * z[j];
      }
    }
    for (let i = 1; i < n; i++) A[i][i] += lambdaFor(o, FEATURE_KEYS[i - 1]);
    const sol = solve(A, b);
    if (!sol) return null;
    beta[o] = sol;
  }
  return { mu, sigma, bx: beta.x, by: beta.y };
}

function predictWith(m, f) {
  let x = m.bx[0];
  let y = m.by[0];
  for (let i = 0; i < FEATURE_KEYS.length; i++) {
    const k = FEATURE_KEYS[i];
    const z = ((f[k] ?? 0) - m.mu[k]) / m.sigma[k];
    x += m.bx[i + 1] * z;
    y += m.by[i + 1] * z;
  }
  return { x, y };
}

export function meanFeatures(list) {
  const out = {};
  for (const k of FEATURE_KEYS) {
    let s = 0;
    for (const f of list) s += f[k] ?? 0;
    out[k] = s / list.length;
  }
  return out;
}

/** Drop frames that disagree wildly with the rest of a fixation (MAD-based). */
export function trimOutliers(frames, keys = ['gh', 'gv', 'bx', 'by'], limit = 3.5) {
  if (frames.length < 10) return frames;
  const med = (arr) => {
    const a = [...arr].sort((p, q) => p - q);
    const m = a.length >> 1;
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  };
  const stats = keys.map((k) => {
    const vals = frames.map((f) => f[k] ?? 0);
    const m = med(vals);
    const mad = Math.max(med(vals.map((v) => Math.abs(v - m))) * 1.4826, SCALE_FLOOR[k] ?? 1e-3);
    return { k, m, mad };
  });
  const kept = frames.filter((f) => stats.every(({ k, m, mad }) => Math.abs((f[k] ?? 0) - m) / mad <= limit));
  return kept.length >= Math.min(8, frames.length) ? kept : frames;
}

/**
 * A group is one fixation target: many feature frames that all belong to one
 * known on-screen point.  @typedef {{id:string,kind:'cal'|'click',frames:Features[],x:number,y:number,w:number}} Group
 */
export class GazeModel {
  constructor() {
    /** @type {Group[]} */
    this.groups = [];
    this.fit = null;
    this.bias = { x: 0, y: 0 };
    this.maxClickGroups = 60;
  }

  get ready() {
    return !!this.fit;
  }

  clear() {
    this.groups = [];
    this.fit = null;
    this.bias = { x: 0, y: 0 };
  }

  /** Replace everything with a fresh calibration. */
  calibrate(groups) {
    this.groups = groups.map((g) => ({ ...g, kind: 'cal' }));
    this.bias = { x: 0, y: 0 };
    return this.refit();
  }

  /** Teach the model one extra (features -> point) pair, e.g. from a click. */
  addClickSample(frames, x, y, w = 1.5) {
    if (!this.ready || !frames.length) return false;
    this.groups.push({ id: `click-${Date.now()}`, kind: 'click', frames, x, y, w });
    const clicks = this.groups.filter((g) => g.kind === 'click');
    if (clicks.length > this.maxClickGroups) {
      const drop = clicks.slice(0, clicks.length - this.maxClickGroups);
      this.groups = this.groups.filter((g) => !drop.includes(g));
    }
    this.bias = { x: 0, y: 0 };
    return this.refit();
  }

  refit() {
    const samples = [];
    for (const g of this.groups) {
      const each = g.w / g.frames.length;
      for (const f of g.frames) samples.push({ f, x: g.x, y: g.y, w: each });
    }
    this.fit = fitSamples(samples);
    return !!this.fit;
  }

  /** Prediction in monitor pixels, including the quick re-center bias. */
  predict(f) {
    const p = predictWith(this.fit, f);
    return { x: p.x + this.bias.x, y: p.y + this.bias.y };
  }

  predictRaw(f) {
    return predictWith(this.fit, f);
  }

  /** One-point drift correction: shift the whole mapping so `frames` land on (x, y). */
  recenter(frames, x, y) {
    if (!this.ready || !frames.length) return false;
    const m = meanFeatures(frames);
    const p = predictWith(this.fit, m);
    this.bias = { x: x - p.x, y: y - p.y };
    return true;
  }

  /**
   * Leave-one-target-out cross-validation over the calibration points.
   * Returns RMS error in monitor pixels (how far a *new* look would be off).
   */
  crossValidate() {
    const cal = this.groups.filter((g) => g.kind === 'cal');
    const errors = [];
    for (const g of cal) {
      const rest = [];
      for (const o of this.groups) {
        if (o === g) continue;
        const each = o.w / o.frames.length;
        for (const f of o.frames) rest.push({ f, x: o.x, y: o.y, w: each });
      }
      const m = fitSamples(rest);
      if (!m) continue;
      const p = predictWith(m, meanFeatures(g.frames));
      errors.push({ id: g.id, err: Math.hypot(p.x - g.x, p.y - g.y) });
    }
    if (!errors.length) return { rms: Infinity, max: Infinity, errors };
    const rms = Math.sqrt(errors.reduce((s, e) => s + e.err * e.err, 0) / errors.length);
    return { rms, max: Math.max(...errors.map((e) => e.err)), errors };
  }

  /** In-sample error (optimistic; useful for sanity checks only). */
  trainingError() {
    const errs = this.groups
      .filter((g) => g.kind === 'cal')
      .map((g) => {
        const p = predictWith(this.fit, meanFeatures(g.frames));
        return Math.hypot(p.x - g.x, p.y - g.y);
      });
    return Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / Math.max(1, errs.length));
  }
}
