// Run with:  node tests/core.test.mjs
// Zero dependencies - just node:assert. Tests the pure maths behind the eye tracker.
import assert from 'node:assert/strict';
import { OneEuro2D } from '../js/gaze/filters.js';
import { GazeModel, solve, trimOutliers, meanFeatures } from '../js/gaze/model.js';
import { extractFeatures, eyeRegion } from '../js/gaze/features.js';

let passed = 0;
const test = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`FAIL  ${name}\n${e.stack}`);
    process.exitCode = 1;
  }
};

// Deterministic RNG so failures are reproducible.
let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());

// ---------------------------------------------------------------- solve
test('solve() solves a small linear system', () => {
  const x = solve([[2, 1], [1, 3]], [5, 10]);
  assert.ok(Math.abs(x[0] - 1) < 1e-9 && Math.abs(x[1] - 3) < 1e-9);
  assert.equal(solve([[1, 2], [2, 4]], [1, 2]), null, 'singular -> null');
});

// ---------------------------------------------------------------- OneEuro2D
test('OneEuro2D (gaze defaults) removes jitter at rest', () => {
  const f = new OneEuro2D(); // defaults are tuned for webcam-gaze noise
  const raw = [];
  const out = [];
  for (let i = 0; i < 300; i++) {
    const nx = 500 + gauss() * 30;
    const ny = 300 + gauss() * 30;
    const p = f.filter(nx, ny, i / 30);
    if (i > 60) {
      raw.push(nx);
      out.push(p.x);
    }
  }
  const sd = (a) => Math.sqrt(a.reduce((s, v) => s + (v - a.reduce((p, q) => p + q, 0) / a.length) ** 2, 0) / a.length);
  assert.ok(sd(out) < sd(raw) * 0.5, `output sd ${sd(out).toFixed(1)} should be << input sd ${sd(raw).toFixed(1)}`);
});

test('OneEuro2D (gaze defaults) still lands a saccade within ~200 ms', () => {
  const f = new OneEuro2D();
  let frames = -1;
  for (let i = 0; i < 200; i++) {
    const tx = i < 60 ? 300 : 900;
    const p = f.filter(tx + gauss() * 30, 300 + gauss() * 30, i / 30);
    if (i >= 60 && frames < 0 && p.x >= 300 + 0.9 * 600) frames = i - 60;
  }
  assert.ok(frames >= 0 && frames <= 6, `reached 90% after ${frames} frames`);
});

test('OneEuro2D keeps up with fast movement better than a fixed low-pass', () => {
  const adaptive = new OneEuro2D({ minCutoff: 0.8, beta: 0.02 });
  const fixed = new OneEuro2D({ minCutoff: 0.8, beta: 0 });
  let la = 0;
  let lf = 0;
  for (let i = 0; i < 60; i++) {
    const x = i * 40; // 1200 px/s sweep at 30 fps
    la = x - adaptive.filter(x, 0, i / 30).x;
    lf = x - fixed.filter(x, 0, i / 30).x;
  }
  assert.ok(la < lf * 0.6, `adaptive lag ${la.toFixed(0)}px should be well under fixed lag ${lf.toFixed(0)}px`);
});

// ---------------------------------------------------------------- GazeModel
/** Fake "person": features are a noisy, slightly nonlinear, slightly cross-coupled function of the gaze point. */
function person(x, y, { noise = 0.003, head = [0, 0] } = {}) {
  const u = (x - 960) / 960;
  const v = (y - 540) / 540;
  return {
    gh: -0.06 * u + 0.004 * v + 0.004 * u * u + gauss() * noise,
    gv: 0.035 * v + 0.006 * u + gauss() * noise,
    vl: 0.03 * v + gauss() * noise * 1.5,
    op: 0.28 - 0.025 * v + gauss() * noise,
    bx: 0.25 * u + gauss() * 0.01,
    by: -0.2 * v + gauss() * 0.01,
    hx: head[0] + gauss() * 0.004,
    hy: head[1] + gauss() * 0.004,
  };
}

const CAL = [
  [0.5, 0.5], [0.06, 0.08], [0.5, 0.08], [0.94, 0.08], [0.94, 0.5], [0.94, 0.92], [0.5, 0.92], [0.06, 0.92],
  [0.06, 0.5], [0.28, 0.3], [0.72, 0.3], [0.72, 0.7], [0.28, 0.7],
];
function calibrate(model, opts) {
  const groups = CAL.map(([u, v], i) => {
    const x = 200 + u * 1500;
    const y = 120 + v * 850;
    return { id: `p${i}`, x, y, w: 1, frames: Array.from({ length: 24 }, () => person(x, y, opts)) };
  });
  assert.ok(model.calibrate(groups));
}

test('GazeModel learns a plausible person and generalises to unseen points', () => {
  const m = new GazeModel();
  calibrate(m);
  const errs = [];
  for (let i = 0; i < 300; i++) {
    const x = 200 + (0.05 + rnd() * 0.9) * 1500;
    const y = 120 + (0.05 + rnd() * 0.9) * 850;
    const p = m.predict(person(x, y));
    errs.push(Math.hypot(p.x - x, p.y - y));
  }
  const rms = Math.sqrt(errs.reduce((s, e) => s + e * e, 0) / errs.length);
  assert.ok(rms < 90, `RMS error ${rms.toFixed(0)}px on a 1500x850 area should be < 90px`);
});

test('crossValidate() reports an honest, finite error', () => {
  const m = new GazeModel();
  calibrate(m);
  const cv = m.crossValidate();
  assert.ok(Number.isFinite(cv.rms) && cv.rms > 0 && cv.rms < 200, `cv rms ${cv.rms}`);
  assert.equal(cv.errors.length, CAL.length);
  assert.ok(cv.rms >= m.trainingError() * 0.9, 'CV error should not be (much) below training error');
});

test('head-pose features cannot blow up the estimate when the head later moves', () => {
  const m = new GazeModel();
  calibrate(m); // head perfectly still (variance ~ 0.004) during calibration
  const x = 900;
  const y = 500;
  const still = m.predict(person(x, y));
  const moved = m.predict(person(x, y, { head: [0.12, -0.1] })); // a big head turn
  const shift = Math.hypot(still.x - moved.x, still.y - moved.y);
  assert.ok(shift < 450, `big head turn shifted estimate ${shift.toFixed(0)}px - should stay bounded`);
});

test('recenter() removes a constant drift', () => {
  const m = new GazeModel();
  calibrate(m);
  const target = { x: 950, y: 550 };
  const drifted = () => ({ ...person(target.x, target.y), gh: person(target.x, target.y).gh + 0.02 });
  const before = m.predict(drifted());
  const frames = Array.from({ length: 20 }, drifted);
  assert.ok(m.recenter(frames, target.x, target.y));
  const after = m.predict(meanFeatures(frames));
  assert.ok(Math.hypot(after.x - target.x, after.y - target.y) < 1e-6);
  assert.ok(Math.hypot(before.x - target.x, before.y - target.y) > 50, 'the drift should have mattered');
});

test('addClickSample() pulls the model toward a corrected point', () => {
  const m = new GazeModel();
  calibrate(m);
  const t = { x: 1500, y: 300 };
  const biased = () => ({ ...person(t.x, t.y), gh: person(t.x, t.y).gh + 0.01 });
  const err0 = Math.hypot(m.predict(biased()).x - t.x, m.predict(biased()).y - t.y);
  for (let i = 0; i < 5; i++) m.addClickSample(Array.from({ length: 8 }, biased), t.x, t.y);
  const err1 = Math.hypot(m.predict(biased()).x - t.x, m.predict(biased()).y - t.y);
  assert.ok(err1 < err0, `error should shrink after teaching: ${err0.toFixed(0)} -> ${err1.toFixed(0)}`);
});

test('trimOutliers() drops a wild frame but keeps the fixation', () => {
  const frames = Array.from({ length: 30 }, () => ({ gh: 0.01 + gauss() * 0.002, gv: 0, bx: 0, by: 0 }));
  frames.push({ gh: 0.4, gv: 0, bx: 0, by: 0 });
  const kept = trimOutliers(frames);
  assert.equal(kept.length, 30);
});

// ---------------------------------------------------------------- features
/** Build a 478-landmark face with two simple eyes. Iris offsets are in eye-widths. */
function fakeFace({ irisDx = 0, irisDy = 0, W = 1280, H = 720, open = 0.32 } = {}) {
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  const put = (i, px, py) => (lm[i] = { x: px / W, y: py / H, z: 0 });
  const eye = (cfg, cx, cy, w) => {
    const hw = w / 2;
    const hh = (w * open) / 2;
    cfg.contour.forEach((idx, k) => {
      const a = (k / cfg.contour.length) * Math.PI * 2;
      put(idx, cx + Math.cos(a) * hw, cy + Math.sin(a) * hh);
    });
    put(cfg.a, cx - hw, cy);
    put(cfg.b, cx + hw, cy);
    put(cfg.up, cx, cy - hh);
    put(cfg.lo, cx, cy + hh);
    const ix = cx + irisDx * w;
    const iy = cy + irisDy * w;
    put(cfg.iris[0], ix, iy);
    [[3, 0], [-3, 0], [0, 3], [0, -3]].forEach(([dx, dy], j) => put(cfg.iris[j + 1], ix + dx, iy + dy));
  };
  eye({ contour: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], iris: [468, 469, 470, 471, 472], a: 33, b: 133, up: 159, lo: 145 }, 480, 300, 90);
  eye({ contour: [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398], iris: [473, 474, 475, 476, 477], a: 362, b: 263, up: 386, lo: 374 }, 800, 300, 90);
  return lm;
}

test('extractFeatures: horizontal iris shift gives a signed, symmetric gh', () => {
  const c = extractFeatures(fakeFace(), 1280, 720).f;
  const r = extractFeatures(fakeFace({ irisDx: 0.12 }), 1280, 720).f;
  const l = extractFeatures(fakeFace({ irisDx: -0.12 }), 1280, 720).f;
  assert.ok(Math.abs(c.gh) < 1e-9, 'centred iris -> gh ~ 0');
  assert.ok(Math.abs(r.gh - 0.12) < 1e-6 && Math.abs(l.gh + 0.12) < 1e-6, `gh ${r.gh} / ${l.gh}`);
  assert.ok(Math.abs(r.gv) < 1e-9, 'horizontal shift should not leak into gv');
});

test('extractFeatures: vertical iris shift moves gv/vl, not gh', () => {
  const d = extractFeatures(fakeFace({ irisDy: 0.05 }), 1280, 720).f;
  assert.ok(Math.abs(d.gv - 0.05) < 1e-6, `gv ${d.gv}`);
  assert.ok(d.vl > 0.04, `vl ${d.vl}`);
  assert.ok(Math.abs(d.gh) < 1e-9);
});

test('extractFeatures: blendshapes + head matrix + blink are wired through', () => {
  const bs = { eyeLookInLeft: 0.6, eyeLookOutRight: 0.4, eyeLookUpLeft: 0.2, eyeBlinkLeft: 0.8, eyeBlinkRight: 0.6 };
  const mat = new Array(16).fill(0);
  mat[8] = 0.11;
  mat[9] = -0.07;
  const out = extractFeatures(fakeFace(), 1280, 720, bs, mat);
  assert.ok(Math.abs(out.f.bx - 0.5) < 1e-9 && Math.abs(out.f.by - 0.1) < 1e-9, `bx ${out.f.bx} by ${out.f.by}`);
  assert.ok(Math.abs(out.blink - 0.7) < 1e-9);
  assert.equal(out.f.hx, 0.11);
  assert.equal(out.f.hy, -0.07);
  assert.ok(Math.abs(out.eyePx - 90) < 1e-6);
});

test('eyeRegion() boxes both eyes', () => {
  const r = eyeRegion(fakeFace(), 1280, 720);
  assert.ok(r.x0 < 440 && r.x1 > 840 && r.w > 400 && r.h > 20);
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
