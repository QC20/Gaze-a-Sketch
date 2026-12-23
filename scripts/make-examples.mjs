// Generates js/examples/data.js: believable "drawn with the eyes" recordings for the gallery.
//
//   node scripts/make-examples.mjs
//
// Honest provenance: these are SIMULATED. A clean outline (js/examples/paths.js) is walked by a
// pretend gaze with realistic jitter and slow drift, then pushed through the *same* One-Euro filter
// and lazy-brush pen (js/gaze/filters.js, js/stylus.js) the live app uses, at the default pen speed.
// The wobble, rounded corners and little loops at slow-downs therefore come from the real pipeline.
// Deterministic (seeded), so re-running reproduces the same files.
import fs from 'node:fs';
import { SHAPES, resample, toUV } from '../js/examples/paths.js';
import { OneEuro2D } from '../js/gaze/filters.js';
import { followStep, penConfig, lazyRadius, DEFAULT_SPEED } from '../js/stylus.js';

const W = 1100; // a typical drawing-screen size in px (16:9)
const H = Math.round((W * 9) / 16);
const FPS = 30; // recording rate
const SIM_HZ = 60; // pen update rate
const SMOOTH = 0.7; // a little lighter than the app default, so small details survive
const COLORS = { heart: '#d42c1d', star: '#d99a00', house: '#2f2f35', spiral: '#7a3fc4', boat: '#1f78d1', tree: '#3ea04a', fish: '#0fa3a3', sun: '#e8731c', flower: '#d6407f', moon: '#4a5fd0', cat: '#b8620a', rocket: '#d42c1d' };

const mulberry32 = (a) => () => {
  a |= 0; a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

function simulate(shape, seed) {
  const rnd = mulberry32(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
  const path = toUV(resample(shape.build(), 0.003)).map(([u, v]) => [u * W, v * H]); // px
  // arc length + local turning angle (people slow down for corners)
  const len = [0];
  for (let i = 1; i < path.length; i++) len.push(len[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const total = len[len.length - 1];
  const at = (s) => {
    s = Math.min(Math.max(s, 0), total);
    let lo = 0, hi = len.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (len[m] <= s) lo = m; else hi = m; }
    const k = (s - len[lo]) / Math.max(1e-6, len[hi] - len[lo]);
    return [path[lo][0] + (path[hi][0] - path[lo][0]) * k, path[lo][1] + (path[hi][1] - path[lo][1]) * k];
  };
  const turn = (s) => {
    const a = at(s - 22), b = at(s), c = at(s + 22);
    const d1 = Math.atan2(b[1] - a[1], b[0] - a[0]), d2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    let d = Math.abs(d2 - d1); if (d > Math.PI) d = 2 * Math.PI - d;
    return d;
  };

  const filter = new OneEuro2D({ minCutoff: 2.0 + (0.6 - 2.0) * SMOOTH, beta: 0.003 + (0.0008 - 0.003) * SMOOTH, dCutoff: 1 });
  const cfg = { W, H, ...penConfig('eye', DEFAULT_SPEED.eye), lazy: lazyRadius('eye', SMOOTH, W) };
  const st = { u: path[0][0] / W, v: path[0][1] / H, speed: 0 };
  let tgt = [st.u, st.v];

  // gaze noise: slow wander (AR1, ~0.5 s) + per-frame jitter
  let wx = 0, wy = 0;
  const frames = [];
  let s = 0;
  let t = 0;
  const dt = 1 / SIM_HZ;
  const holdStart = 0.6, holdEnd = 1.6;
  let holdUntil = 0;
  const dwells = (shape.dwells ?? []).map(([x, y, sec]) => ({ x: (0.5 + x / (16 / 9)) * W, y: (0.5 + y) * H, sec, used: false }));
  let endAt = null;
  for (let step = 0; ; step++) {
    t = step * dt;
    // where is the looker?
    if (t >= holdStart && s < total) {
      const v0 = 270; // px/s along the line: slow and deliberate (the default pen is slow too)
      if (t >= holdUntil) s += (v0 * Math.max(0.28, 1 / (1 + 3 * turn(s)))) * dt;
    } else if (s >= total && endAt === null) endAt = t;
    let look = at(s);
    for (const d of dwells) if (!d.used && Math.hypot(look[0] - d.x, look[1] - d.y) < 5) { d.used = true; d.t0 = t; holdUntil = t + d.sec; }
    // A lazy-brush pen draws nothing while you stare at one spot, so a person making a "dot" does a
    // small circular scribble there (it must be bigger than the lazy radius after filtering, or nothing is drawn).
    for (const d of dwells) if (d.used && t < d.t0 + d.sec) { const a = ((t - d.t0) / 0.9) * 2 * Math.PI; look = [d.x + 40 * Math.cos(a), d.y + 40 * Math.sin(a)]; }
    // 30 Hz gaze samples
    if (step % (SIM_HZ / 30) === 0) {
      const a = Math.exp(-(1 / 30) / 0.5);
      wx = a * wx + Math.sqrt(1 - a * a) * 9 * gauss();
      wy = a * wy + Math.sqrt(1 - a * a) * 7 * gauss();
      const gx = look[0] + wx + 14 * gauss();
      const gy = look[1] + wy + 11 * gauss();
      const f = filter.filter(gx, gy, t);
      tgt = [Math.min(Math.max(f.x / W, 0), 1), Math.min(Math.max(f.y / H, 0), 1)];
    }
    followStep(st, tgt, dt, cfg);
    if (step % (SIM_HZ / FPS) === 0) frames.push(Math.round(st.u * 1000), Math.round(st.v * 1000));
    if (endAt !== null && t - endAt > holdEnd) break;
    if (step > SIM_HZ * 90) throw new Error('simulation ran away: ' + shape.id);
  }
  return frames;
}

let out = '// Generated by scripts/make-examples.mjs - do not edit by hand.\n';
out += '// Simulated eye-drawn recordings (see that script for how they are made).\n';
out += '// frames: [u0, v0, u1, v1, ...] at FPS, as integers 0..1000 of the screen width / height.\n';
out += `export const FPS = ${FPS};\nexport const EXAMPLES = [\n`;
SHAPES.forEach((shape, i) => {
  const frames = simulate(shape, 1000 + i * 17);
  console.log(`${shape.title.padEnd(7)} ${(frames.length / 2 / FPS).toFixed(1)}s  ${frames.length / 2} frames`);
  out += `  { id: '${shape.id}', title: '${shape.title}', color: '${COLORS[shape.id]}', frames: [${frames.join(',')}] },\n`;
});
out += '];\n';
fs.writeFileSync(new URL('../js/examples/data.js', import.meta.url), out);
console.log(`wrote js/examples/data.js (${(out.length / 1024).toFixed(0)} KB)`);
