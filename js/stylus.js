/**
 * How the stylus chases its target. Pure functions, shared by the live app and by the script that
 * generates the gallery drawings - so the examples wobble exactly like the real pen does.
 *
 * Three ingredients:
 *  - "lazy brush": the pen only moves once the target is farther than a small radius away, then gets
 *    pulled along on that short leash (kills jitter when you stare at a point);
 *  - exponential approach at `rate` per second (a smoothing time-constant);
 *  - a speed cap in screen-widths per second (like knobs you can only turn so fast).
 *
 * `speed` is a multiplier on the base rate/cap, so "300% slower" is simply speed = 0.33.
 */
import { approach, clamp } from './gaze/filters.js';

export const BASE = {
  eye: { rate: 15, cap: 2.4 },
  mouse: { rate: 26, cap: 7 },
};

export const SPEED_MIN = 0.06;
export const SPEED_MAX = 1;
export const DEFAULT_SPEED = { eye: 0.33, mouse: 0.8 };

const lerp = (a, b, t) => a + (b - a) * t;

/** Rate / cap for an input mode at a speed multiplier. Slower pens also chase less eagerly. */
export function penConfig(mode, speed) {
  const b = BASE[mode] ?? BASE.eye;
  const m = clamp(speed, SPEED_MIN, SPEED_MAX);
  return { rate: b.rate * (0.25 + 0.75 * m), cap: b.cap * m };
}

/** Lazy-brush radius in px. Only eye input is noisy enough to need it. */
export function lazyRadius(mode, smooth, W) {
  return mode === 'eye' ? lerp(1.5, 0.014 * W, smooth) : 0;
}

/** Slider position (0..100) <-> speed multiplier, on a log scale so the slow end has resolution. */
export const speedToSlider = (s) => Math.round((100 * Math.log(clamp(s, SPEED_MIN, SPEED_MAX) / SPEED_MIN)) / Math.log(SPEED_MAX / SPEED_MIN));
export const sliderToSpeed = (p) => SPEED_MIN * Math.pow(SPEED_MAX / SPEED_MIN, clamp(p, 0, 100) / 100);

/**
 * Where a recorded line is `k` samples in. `frames` is [x0, y0, x1, y1, ...] in thousandths of the screen.
 * @returns {[number, number]|null} null once it has run out
 */
export function pathPoint(frames, k) {
  if (k >= frames.length / 2 - 1) return null;
  // an animation frame's timestamp can be a hair earlier than the clock reading that started the replay
  const at = Math.max(0, k);
  const i = Math.floor(at) * 2;
  const t = at % 1;
  return [lerp(frames[i], frames[i + 2], t) / 1000, lerp(frames[i + 1], frames[i + 3], t) / 1000];
}

/**
 * Advance the stylus one step toward `tgt` ([u, v] in 0..1). Mutates `st` ({u, v, speed}).
 * @returns {{du:number, dv:number}} how far it moved (normalised units)
 */
export function followStep(st, tgt, dt, { W, H, rate, cap, lazy = 0 }) {
  let [gu, gv] = tgt;
  if (lazy > 0) {
    const d = Math.hypot((gu - st.u) * W, (gv - st.v) * H);
    const k = d <= lazy ? 0 : (d - lazy) / d;
    gu = st.u + (gu - st.u) * k;
    gv = st.v + (gv - st.v) * k;
  }
  let du = approach(st.u, gu, rate, dt) - st.u;
  let dv = approach(st.v, gv, rate, dt) - st.v;
  const dist = Math.hypot(du * W, dv * H);
  const maxd = cap * W * dt;
  if (dist > maxd) {
    du *= maxd / dist;
    dv *= maxd / dist;
  }
  const nu = clamp(st.u + du, 0, 1);
  const nv = clamp(st.v + dv, 0, 1);
  du = nu - st.u;
  dv = nv - st.v;
  st.u = nu;
  st.v = nv;
  st.speed = (st.speed ?? 0) + (Math.hypot(du * W, dv * H) / dt - (st.speed ?? 0)) * 0.2;
  return { du, dv };
}
