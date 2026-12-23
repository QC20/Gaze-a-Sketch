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
 *  - Leave-one-target-out cross-validation gives an honest accuracy number - and is also used to
 *    CHOOSE the model: after each calibration we try a few candidates (linear vs. curved mapping,
 *    different regularisation strengths) and keep whichever predicts the held-out dots best. The
 *    curved mapping can capture the nonlinearity of eye-to-screen geometry near the edges, but only
 *    pays off with enough calibration points, so it must win on held-out error to be used.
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

const QUAD_PAIRS = [[0, 0], [1, 1], [0, 1]]; // gh², gv², gh·gv (indices into FEATURE_KEYS)
const QUAD_LAMBDA = 1.2;
const Z_CLAMP = 2.5; // curved terms must not explode when a glance lands far outside the calibrated range

const clampZ = (z) => (z < -Z_CLAMP ? -Z_CLAMP : z > Z_CLAMP ? Z_CLAMP : z);

function designRow(z, quad) {
  const row = [1, ...z];
  if (quad) for (const [i, j] of QUAD_PAIRS) row.push(clampZ(z[i]) * clampZ(z[j]));
  return row;
}

export const DEFAULT_CONFIG = Object.freeze({ quad: false, lam: 1 });

function fitSamples(samples, cfg = DEFAULT_CONFIG) {
  const { quad = false, lam = 1 } = cfg;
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

  const n = 1 + FEATURE_KEYS.length + (quad ? QUAD_PAIRS.length : 0);
  const rows = samples.map((s) => designRow(FEATURE_KEYS.map((k) => ((s.f[k] ?? 0) - mu[k]) / sigma[k]), quad));
  const beta = {};
  for (const o of ['x', 'y']) {
    const A = Array.from({ length: n }, () => new Array(n).fill(0));
    const b = new Array(n).fill(0);
    for (let r = 0; r < samples.length; r++) {
      const z = rows[r];
      const w = samples[r].w;
      for (let i = 0; i < n; i++) {
        b[i] += w * z[i] * samples[r][o];
        for (let j = 0; j < n; j++) A[i][j] += w * z[i] * z[j];
      }
    }
    for (let i = 1; i < n; i++) {
      const k = i - 1;
      const pen = k < FEATURE_KEYS.length ? lambdaFor(o, FEATURE_KEYS[k]) * (HEAD.has(FEATURE_KEYS[k]) || PRIMARY[o].has(FEATURE_KEYS[k]) ? 1 : lam) : QUAD_LAMBDA * lam;
      A[i][i] += pen;
    }
    const sol = solve(A, b);
    if (!sol) return null;
    beta[o] = sol;
  }
  return { mu, sigma, quad, bx: beta.x, by: beta.y };
}

function predictWith(m, f) {
  const z = FEATURE_KEYS.map((k) => ((f[k] ?? 0) - m.mu[k]) / m.sigma[k]);
  const row = designRow(z, m.quad);
  let x = 0;
  let y = 0;
  for (let i = 0; i < row.length; i++) {
    x += m.bx[i] * row[i];
    y += m.by[i] * row[i];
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
/** Candidate models tried after each calibration (simplest first). */
const CANDIDATES = [
  { quad: false, lam: 1 },
  { quad: false, lam: 0.35 },
  { quad: false, lam: 3 },
  { quad: true, lam: 1 },
  { quad: true, lam: 3 },
];
// Leave-one-out error on a handful of points is noisy, so a curved model must earn its place:
// enough calibration points to fit it at all, and a clear (>= 7%) win over the best linear model.
const CURVED_MUST_WIN_BY = 0.93;
const MIN_GROUPS_FOR_SELECTION = 11;
const MIN_GROUPS_FOR_CURVED = 18;

function groupSamples(groups, skip = null) {
  const out = [];
  for (const g of groups) {
    if (g === skip) continue;
    const each = g.w / g.frames.length;
    for (const f of g.frames) out.push({ f, x: g.x, y: g.y, w: each });
  }
  return out;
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
    this.config = DEFAULT_CONFIG;
    this.bias = { x: 0, y: 0 };
    this.maxClickGroups = 60;
  }

  get ready() {
    return !!this.fit;
  }

  clear() {
    this.groups = [];
    this.fit = null;
    this.config = DEFAULT_CONFIG;
    this.bias = { x: 0, y: 0 };
  }

  /** A compact, plain-data copy (the calibration samples, chosen model and drift correction). */
  toJSON() {
    const r = (n) => Math.round(n * 1e6) / 1e6;
    return {
      v: 1,
      keys: FEATURE_KEYS,
      config: this.config,
      bias: this.bias,
      groups: this.groups.map((g) => ({ id: g.id, k: g.kind, x: r(g.x), y: r(g.y), w: g.w, f: g.frames.map((f) => FEATURE_KEYS.map((k) => r(f[k] ?? 0))) })),
    };
  }

  /** Rebuild from toJSON(). Returns null for anything damaged or from an incompatible version. */
  static fromJSON(d) {
    if (d?.v !== 1 || !Array.isArray(d.groups) || String(d.keys) !== String(FEATURE_KEYS)) return null;
    const ok = (g) =>
      [g?.x, g?.y, g?.w].every(Number.isFinite) && Array.isArray(g.f) && g.f.length > 0 && g.f.every((row) => Array.isArray(row) && row.length === FEATURE_KEYS.length && row.every(Number.isFinite));
    if (!d.groups.every(ok) || d.groups.filter((g) => g.k === 'cal').length < 6) return null;
    const m = new GazeModel();
    m.groups = d.groups.map((g) => ({ id: g.id, kind: g.k === 'click' ? 'click' : 'cal', x: g.x, y: g.y, w: g.w, frames: g.f.map((row) => Object.fromEntries(FEATURE_KEYS.map((k, i) => [k, row[i]]))) }));
    m.config = { quad: !!d.config?.quad, lam: Number(d.config?.lam) || 1 };
    if (!m.refit(false)) return null;
    if (Number.isFinite(d.bias?.x) && Number.isFinite(d.bias?.y)) m.bias = { x: d.bias.x, y: d.bias.y };
    return m;
  }

  /** Replace everything with a fresh calibration (and pick the best model for it). */
  calibrate(groups) {
    this.groups = groups.map((g) => ({ ...g, kind: 'cal' }));
    this.bias = { x: 0, y: 0 };
    return this.refit(true);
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
    return this.refit(false);
  }

  refit(select = false) {
    if (select) this.config = this.selectConfig();
    this.fit = fitSamples(groupSamples(this.groups), this.config);
    return !!this.fit;
  }

  /** Leave-one-target-out search over CANDIDATES. Falls back to the default with too few points. */
  selectConfig() {
    const cal = this.groups.filter((g) => g.kind === 'cal');
    if (cal.length < MIN_GROUPS_FOR_SELECTION) return DEFAULT_CONFIG;
    const allowCurved = cal.length >= MIN_GROUPS_FOR_CURVED;
    const scored = CANDIDATES.filter((c) => allowCurved || !c.quad).map((cfg) => ({ cfg, rms: this.crossValidate(cfg).rms }));
    this.selection = scored.map((c) => ({ ...c.cfg, rms: c.rms }));
    const best = (list) => (list.length ? list.reduce((a, b) => (b.rms < a.rms ? b : a)) : null);
    const lin = best(scored.filter((c) => !c.cfg.quad));
    const curved = best(scored.filter((c) => c.cfg.quad));
    return curved && curved.rms < lin.rms * CURVED_MUST_WIN_BY ? curved.cfg : lin.cfg;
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
  crossValidate(cfg = this.config) {
    const cal = this.groups.filter((g) => g.kind === 'cal');
    const errors = [];
    for (const g of cal) {
      const m = fitSamples(groupSamples(this.groups, g), cfg);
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
