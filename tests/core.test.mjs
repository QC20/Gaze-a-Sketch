// Run with:  node tests/core.test.mjs
// Zero dependencies - just node:assert. Tests the pure maths behind the eye tracker.
import assert from 'node:assert/strict';
import { OneEuro2D } from '../js/gaze/filters.js';
import { GazeModel, solve, trimOutliers, meanFeatures } from '../js/gaze/model.js';
import { extractFeatures, eyeRegion } from '../js/gaze/features.js';
import { HeadShakeDetector, WinkDetector } from '../js/gaze/gestures.js';
import { followStep, penConfig, lazyRadius, sliderToSpeed, speedToSlider, DEFAULT_SPEED } from '../js/stylus.js';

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


// ---------------------------------------------------------------- model selection
function curvedPerson(x, y, noise = 0.003) {
  const u = (x - 960) / 960;
  const v = (y - 540) / 540;
  return { gh: -0.06 * u + 0.03 * u * u + gauss() * noise, gv: 0.035 * v + 0.022 * v * v + 0.01 * u * v + gauss() * noise,
    vl: 0.03 * v + gauss() * noise * 1.5, op: 0.28 - 0.025 * v + gauss() * noise, bx: 0.25 * u - 0.1 * u * u + gauss() * 0.02, by: -0.2 * v + 0.08 * v * v + gauss() * 0.02,
    hx: gauss() * 0.004, hy: gauss() * 0.004 };
}
const GRID25 = Array.from({ length: 25 }, (_, i) => [0.06 + 0.22 * (i % 5), 0.09 + 0.205 * Math.floor(i / 5)]);
const groupsFor = (pts, fn) => pts.map(([u, v], i) => { const x = 200 + u * 1500; const y = 120 + v * 850; return { id: `p${i}`, x, y, w: 1, frames: Array.from({ length: 22 }, () => fn(x, y)) }; });
const heldOutRms = (m, fn) => { const e = []; for (let i = 0; i < 300; i++) { const x = 200 + (0.04 + rnd() * 0.92) * 1500; const y = 120 + (0.04 + rnd() * 0.92) * 850; const p = m.predict(fn(x, y)); e.push(Math.hypot(p.x - x, p.y - y)); } return Math.sqrt(e.reduce((s, v) => s + v * v, 0) / e.length); };

test('model selection picks the curved mapping when the eye-to-screen mapping really is curved', () => {
  const groups = groupsFor(GRID25, curvedPerson);
  const m = new GazeModel();
  assert.ok(m.calibrate(groups));
  assert.equal(m.config.quad, true, `expected curved model, got ${JSON.stringify(m.config)}`);
  const linear = new GazeModel();
  linear.groups = groups.map((g) => ({ ...g, kind: 'cal' }));
  linear.refit(false); // forced default (linear) config
  const a = heldOutRms(m, curvedPerson);
  const b = heldOutRms(linear, curvedPerson);
  assert.ok(a < b * 0.8, `curved ${a.toFixed(0)}px should clearly beat linear ${b.toFixed(0)}px on held-out looks`);
});

const linearPerson = (x, y, noise = 0.003) => { const u = (x - 960) / 960; const v = (y - 540) / 540; return { gh: -0.06 * u + 0.004 * v + gauss() * noise, gv: 0.035 * v + 0.006 * u + gauss() * noise, vl: 0.03 * v + gauss() * noise * 1.5, op: 0.28 - 0.025 * v + gauss() * noise, bx: 0.25 * u + gauss() * 0.012, by: -0.2 * v + gauss() * 0.012, hx: gauss() * 0.004, hy: gauss() * 0.004 }; };
test('model selection keeps the simple model when the mapping is truly linear, at 13 and 25 points', () => {
  for (const pts of [CAL, GRID25]) {
  const groups = groupsFor(pts, linearPerson);
  const m = new GazeModel();
  assert.ok(m.calibrate(groups));
  const best = Math.min(...m.selection.map((c) => c.rms));
  const chosen = m.selection.find((c) => c.quad === m.config.quad && c.lam === m.config.lam);
  assert.ok(chosen.rms <= best * 1.0001, 'the chosen candidate has the best cross-validated error');
  assert.ok(!m.config.quad, `a linear person should not need curved terms with ${pts.length} points (${JSON.stringify(m.config)})`);
  }
});

test('curved terms do not explode on a glance far outside the calibrated range', () => {
  const m = new GazeModel();
  m.calibrate(groupsFor(GRID25, curvedPerson));
  const far = curvedPerson(200 + 4 * 1500, 120 + 4 * 850); // 4 screens away
  const p = m.predict(far);
  assert.ok(Math.abs(p.x) < 20000 && Math.abs(p.y) < 20000, `prediction ${p.x.toFixed(0)},${p.y.toFixed(0)} stays finite`);
});

// ---------------------------------------------------------------- pen speed
const ST = () => ({ u: 0.5, v: 0.5, speed: 0 });
test('slower pen speed means far less scribble from noisy gaze, and defaults are ~3x slower', () => {
  const scribble = (mult) => {
    const st = ST();
    const cfg = { W: 1100, H: 619, ...penConfig('eye', mult), lazy: lazyRadius('eye', 0.78, 1100) };
    let len = 0;
    for (let i = 0; i < 60 * 8; i++) {
      if (i % 2 === 0) var tgt = [0.5 + gauss() * 0.03, 0.5 + gauss() * 0.045];
      const { du, dv } = followStep(st, tgt, 1 / 60, cfg);
      len += Math.hypot(du * 1100, dv * 619);
    }
    return len;
  };
  const slow = scribble(DEFAULT_SPEED.eye);
  const fast = scribble(1);
  assert.ok(slow < fast * 0.6, `slow pen scribbles ${slow.toFixed(0)}px vs fast ${fast.toFixed(0)}px`);
  assert.ok(Math.abs(penConfig('eye', 1).cap / penConfig('eye', DEFAULT_SPEED.eye).cap - 3) < 0.2, 'default eye pen is ~3x slower than the old speed');
});

test('speed cap: crossing the screen takes ~1/cap seconds', () => {
  const cross = (mult) => {
    const st = { u: 0.1, v: 0.5, speed: 0 };
    const cfg = { W: 1100, H: 619, ...penConfig('eye', mult), lazy: 0 };
    let t = 0;
    while (st.u < 0.1 + 0.9 * 0.8 && t < 30) { followStep(st, [0.9, 0.5], 1 / 60, cfg); t += 1 / 60; }
    return t;
  };
  assert.ok(cross(0.33) > 0.85 && cross(0.33) < 1.3, `slow crossing ${cross(0.33).toFixed(2)}s (0.72 screens at 0.79 screens/s ≈ 0.91s)`);
  assert.ok(cross(1) < 0.55, `fast crossing ${cross(1).toFixed(2)}s`);
});

test('speed slider maps round-trip on a log scale', () => {
  for (const s of [0.06, 0.1, 0.33, 0.8, 1]) assert.ok(Math.abs(sliderToSpeed(speedToSlider(s)) / s - 1) < 0.06, `speed ${s}`);
  assert.equal(speedToSlider(0.06), 0);
  assert.equal(speedToSlider(1), 100);
});

// ---------------------------------------------------------------- gestures
const feed = (det, fn, seconds, hz = 30) => { let fired = false; for (let i = 0; i < seconds * hz; i++) if (det.push(i / hz, fn(i / hz))) fired = true; return fired; };

test('head shake: a quick "no" triggers, normal scanning and jitter do not', () => {
  assert.ok(feed(new HeadShakeDetector(), (t) => 0.25 * Math.sin(2 * Math.PI * 1.8 * t), 2), 'quick shake fires');
  assert.ok(feed(new HeadShakeDetector(), (t) => 0.2 * Math.sin(2 * Math.PI * 1.4 * t), 2), 'moderate shake fires');
  assert.ok(!feed(new HeadShakeDetector(), (t) => 0.1 * Math.sin(2 * Math.PI * 0.3 * t), 12), 'slow gaze-scanning head turns do not fire');
  assert.ok(!feed(new HeadShakeDetector(), () => gauss() * 0.01, 10), 'jitter does not fire');
  assert.ok(!feed(new HeadShakeDetector(), (t) => (t < 1 ? 0 : 0.3), 6), 'one head turn does not fire');
  assert.ok(!feed(new HeadShakeDetector(), (t) => 0.05 * Math.sin(2 * Math.PI * 2 * t), 6), 'small fast wiggles do not fire');
});

test('head shake: cooldown prevents a retrigger while still shaking', () => {
  const d = new HeadShakeDetector();
  let n = 0;
  for (let i = 0; i < 30 * 3; i++) if (d.push(i / 30, 0.25 * Math.sin(2 * Math.PI * 1.8 * (i / 30)))) n++;
  assert.equal(n, 1, `fired ${n} times in 3s`);
});

test('wink: one eye held shut fires once; ordinary blinks do not', () => {
  const run = (fn, seconds) => { const d = new WinkDetector(); const out = []; let winking = false; for (let i = 0; i < seconds * 30; i++) { const t = i / 30; const [l, r] = fn(t); const w = d.push(t, l, r); if (w) out.push(w); winking ||= d.winking; } return { out, winking }; };
  assert.deepEqual(run((t) => (t > 0.2 && t < 1.2 ? [0.9, 0.05] : [0.05, 0.05]), 2).out, ['left']);
  assert.deepEqual(run((t) => (t > 0.2 && t < 1.2 ? [0.05, 0.85] : [0.05, 0.05]), 2).out, ['right']);
  assert.deepEqual(run((t) => (t > 0.5 && t < 0.7 ? [0.95, 0.95] : [0.05, 0.05]), 2).out, [], 'a two-eyed blink is not a wink');
  assert.deepEqual(run((t) => (t > 0.5 && t < 0.7 ? [0.9, 0.05] : [0.05, 0.05]), 2).out, [], 'a quick one-eyed twitch is not a wink');
  assert.deepEqual(run(() => [0.45, 0.4], 2).out, [], 'squinting both eyes is not a wink');
  assert.ok(run((t) => (t > 0.2 ? [0.9, 0.05] : [0.05, 0.05]), 1).winking, 'tracking is frozen early while a wink is in progress');
});

console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
