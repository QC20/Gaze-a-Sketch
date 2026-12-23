/**
 * Clean, single-line outlines for the gallery.
 *
 * Each shape is ONE continuous path (like a real Etch A Sketch drawing): features are joined by
 * connecting strokes, some of them retraced. They are used twice:
 *   1. as the "trace guide" (the pen is magnetically pulled along them), and
 *   2. as the ideal input to scripts/make-examples.mjs, which pushes them through the real pen
 *      pipeline with simulated gaze noise to produce believable eye-drawn recordings.
 *
 * Shape space: units of SCREEN HEIGHT, origin at the centre, y pointing down, so a circle is
 * round. The screen is 16:9, so x spans about ±0.89 and y ±0.5; shapes stay within ±0.42.
 */
export const AR = 16 / 9;
const TAU = Math.PI * 2;

/** Points on an elliptical arc (angles in radians, y down). */
const arc = (cx, cy, rx, ry, a0, a1, n = 72) =>
  Array.from({ length: n + 1 }, (_, i) => {
    const a = a0 + ((a1 - a0) * i) / n;
    return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
  });

/** Uniform Catmull-Rom spline through the points (open). */
function smooth(pts, n = 14) {
  const P = [pts[0], ...pts, pts[pts.length - 1]];
  const out = [];
  for (let i = 1; i < P.length - 2; i++) {
    const [p0, p1, p2, p3] = [P[i - 1], P[i], P[i + 1], P[i + 2]];
    for (let k = 0; k < n; k++) {
      const t = k / n;
      const t2 = t * t;
      const t3 = t2 * t;
      out.push([0, 1].map((d) => 0.5 * (2 * p1[d] + (-p0[d] + p2[d]) * t + (2 * p0[d] - 5 * p1[d] + 4 * p2[d] - p3[d]) * t2 + (-p0[d] + 3 * p1[d] - 3 * p2[d] + p3[d]) * t3)));
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/** Evenly spaced points along a polyline (so speed along the path is easy to control). */
export function resample(pts, step = 0.004) {
  const out = [pts[0]];
  let carry = 0;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1];
    const [x1, y1] = pts[i];
    const d = Math.hypot(x1 - x0, y1 - y0);
    if (d === 0) continue;
    let s = step - carry;
    while (s <= d) {
      out.push([x0 + ((x1 - x0) * s) / d, y0 + ((y1 - y0) * s) / d]);
      s += step;
    }
    carry = d - (s - step);
  }
  const last = pts[pts.length - 1];
  const [lx, ly] = out[out.length - 1];
  if (Math.hypot(last[0] - lx, last[1] - ly) > step * 0.3) out.push(last);
  return out;
}

const join = (...parts) => parts.flat();

/**
 * `level` 1 (easy) .. 3 (tricky) orders the challenges. Add new shapes at the END: the generator seeds
 * each recording by position, so earlier ones stay identical.
 * Optional `dwells: [[x, y, seconds]]` = places the looker stares at for a moment (only used by the generator).
 */
export const SHAPES = [
  {
    id: 'heart',
    level: 1,
    title: 'Heart',
    build() {
      // classic parametric heart, started at the bottom point
      const pts = [];
      for (let i = 0; i <= 160; i++) {
        const t = Math.PI + (TAU * i) / 160;
        const x = 16 * Math.sin(t) ** 3;
        const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
        pts.push([x * 0.026, -(y + 2.5) * 0.026]);
      }
      return pts;
    },
  },
  {
    id: 'star',
    level: 1,
    title: 'Star',
    build() {
      // a pentagram is a single self-crossing stroke
      const P = (k) => [0.43 * Math.cos(-Math.PI / 2 + (k * TAU) / 5), 0.03 + 0.43 * Math.sin(-Math.PI / 2 + (k * TAU) / 5)];
      return [0, 2, 4, 1, 3, 0].map(P);
    },
  },
  {
    id: 'house',
    level: 2,
    title: 'House',
    build() {
      return join(
        [[-0.4, 0.34], [-0.4, -0.04], [0, -0.4]],
        // right roof slope with a chimney sitting on it
        [[0.17, -0.235], [0.17, -0.37], [0.27, -0.37], [0.27, -0.145], [0.4, -0.04]],
        [[0.4, 0.34], [0.12, 0.34], [0.12, 0.04], [-0.12, 0.04], [-0.12, 0.34], [-0.4, 0.34]],
        // a window, reached by retracing the wall
        [[-0.4, 0.1], [-0.26, 0.1], [-0.26, -0.04], [-0.4, -0.04]],
      );
    },
  },
  {
    id: 'spiral',
    level: 1,
    title: 'Spiral',
    build() {
      // an Archimedean spiral, outward from the middle: pure smooth motion
      const turns = 3.2;
      return Array.from({ length: 321 }, (_, i) => {
        const k = i / 320;
        const a = -Math.PI / 2 + TAU * turns * k;
        const r = 0.015 + 0.4 * k;
        return [r * Math.cos(a), r * Math.sin(a)];
      });
    },
  },
  {
    id: 'boat',
    level: 2,
    title: 'Sailboat',
    build() {
      return join(
        [[-0.42, 0.12], [0.42, 0.12], [0.3, 0.3], [-0.3, 0.3], [-0.42, 0.12]],
        [[0, 0.12], [0, -0.4], [0.3, 0.06], [0, 0.06], [-0.24, 0.06], [0, -0.28]],
        // a wavy sea underneath
        smooth([[-0.5, 0.4], [-0.35, 0.34], [-0.2, 0.4], [-0.05, 0.34], [0.1, 0.4], [0.25, 0.34], [0.4, 0.4], [0.5, 0.35]]),
      );
    },
  },
  {
    id: 'tree',
    level: 2,
    title: 'Tree',
    build() {
      // a puffy canopy (scalloped circle), then the trunk (its left edge retraced), then the ground
      const canopy = Array.from({ length: 241 }, (_, i) => {
        const th = Math.PI / 2 + (TAU * i) / 240;
        const r = 0.24 + 0.06 * Math.cos(7 * th);
        return [r * Math.cos(th), -0.15 + r * Math.sin(th)];
      });
      return join(canopy, [[0.06, 0.1], [0.06, 0.38], [-0.06, 0.38], [-0.06, 0.1], [-0.06, 0.38], [-0.4, 0.38], [0.4, 0.38]]);
    },
  },
  {
    id: 'fish',
    level: 2,
    title: 'Fish',
    build() {
      return join(
        smooth([[-0.43, 0], [-0.3, -0.14], [-0.1, -0.21], [0.12, -0.16], [0.24, -0.04]]),
        [[0.42, -0.2], [0.35, 0], [0.42, 0.2], [0.24, 0.04]],
        smooth([[0.24, 0.04], [0.12, 0.16], [-0.1, 0.21], [-0.3, 0.14], [-0.43, 0]]),
        [[-0.28, -0.03]],
        arc(-0.28, -0.07, 0.04, 0.04, Math.PI / 2, Math.PI / 2 + TAU, 30),
        [[-0.12, -0.17]],
        arc(-0.12, 0, 0.07, 0.17, -Math.PI / 2, -(3 * Math.PI) / 2, 40),
      );
    },
  },
  {
    id: 'sun',
    level: 2,
    title: 'Sun',
    build() {
      const rays = [];
      const n = 12;
      for (let i = 0; i <= n * 2; i++) {
        const a = -Math.PI / 2 + (Math.PI * i) / n;
        const r = i % 2 === 0 ? 0.43 : 0.29;
        rays.push([r * Math.cos(a), r * Math.sin(a)]);
      }
      return join(rays, [[0, -0.18]], arc(0, 0, 0.18, 0.18, -Math.PI / 2, -Math.PI / 2 + TAU, 80));
    },
  },
  {
    id: 'flower',
    level: 3,
    title: 'Flower',
    build() {
      // centre first, then the scalloped five-petal head, then down the stem to a leaf
      const cy = -0.15;
      const head = Array.from({ length: 241 }, (_, i) => {
        const th = Math.PI / 2 + (TAU * i) / 240;
        const r = 0.22 + 0.095 * Math.cos(5 * th);
        return [r * Math.cos(th), cy + r * Math.sin(th)];
      });
      return join(
        arc(0, cy, 0.1, 0.1, Math.PI / 2, Math.PI / 2 + TAU, 44),
        [[0, cy + 0.22]],
        head,
        smooth([[0, cy + 0.22], [0.03, 0.12], [-0.02, 0.27], [0, 0.4]]),
        smooth([[0, 0.32], [0.14, 0.22], [0.29, 0.25], [0.14, 0.35], [0, 0.32]]),
      );
    },
  },
  {
    id: 'moon',
    level: 1,
    title: 'Moon',
    build() {
      // a crescent (two arcs that meet at both horns), then a hop out to a little star and back
      const D = Math.PI / 180;
      const star = [0, 2, 4, 1, 3, 0].map((k) => [0.33 + 0.1 * Math.cos(-Math.PI / 2 + (k * TAU) / 5), -0.2 + 0.1 * Math.sin(-Math.PI / 2 + (k * TAU) / 5)]);
      return join(arc(-0.02, 0, 0.38, 0.38, -79.4 * D, -331 * D, 120), arc(0.15, -0.08, 0.31, 0.31, 58.5 * D, 251.2 * D, 90), star, [[0.05, -0.374]]);
    },
  },
  {
    id: 'cat',
    level: 3,
    title: 'Cat',
    build() {
      const eye = (cx) => arc(cx, -0.04, 0.045, 0.06, Math.PI / 2, Math.PI / 2 + TAU, 30);
      return join(
        // head and ears, anticlockwise from the chin
        smooth([[0, 0.34], [-0.22, 0.29], [-0.34, 0.1], [-0.33, -0.12]]),
        [[-0.31, -0.41], [-0.13, -0.25]],
        smooth([[-0.13, -0.25], [0, -0.28], [0.13, -0.25]]),
        [[0.31, -0.41], [0.33, -0.12]],
        smooth([[0.33, -0.12], [0.34, 0.1], [0.22, 0.29], [0, 0.34]]),
        // mouth, nose, eyes
        [[0, 0.19]],
        smooth([[0, 0.19], [-0.05, 0.24], [-0.11, 0.21]]),
        smooth([[-0.11, 0.21], [-0.05, 0.24], [0, 0.19], [0.05, 0.24], [0.11, 0.21]]),
        smooth([[0.11, 0.21], [0.05, 0.24], [0, 0.19]]),
        [[0, 0.14], [-0.045, 0.09], [0.045, 0.09], [0, 0.14]],
        eye(-0.14),
        eye(0.14),
        // whiskers
        [[0.18, 0.11], [0.45, 0.06], [0.19, 0.13], [0.45, 0.2], [0.18, 0.15], [0, 0.14], [-0.18, 0.15], [-0.45, 0.2], [-0.19, 0.13], [-0.45, 0.06], [-0.18, 0.11]],
      );
    },
  },
  {
    id: 'rocket',
    level: 2,
    title: 'Rocket',
    build() {
      return join(
        [[-0.11, 0.2], [-0.11, -0.16]],
        smooth([[-0.11, -0.16], [-0.08, -0.31], [0, -0.43]]),
        smooth([[0, -0.43], [0.08, -0.31], [0.11, -0.16]]),
        [[0.11, 0.2], [-0.11, 0.2]],
        // fins
        [[-0.11, 0.01], [-0.26, 0.25], [-0.11, 0.2], [0.11, 0.2], [0.26, 0.25], [0.11, 0.01]],
        // window
        [[0.065, -0.1]],
        arc(0, -0.1, 0.065, 0.065, 0, TAU, 40),
        // flame
        [[0, 0.2], [-0.08, 0.2], [-0.055, 0.36], [-0.025, 0.28], [0, 0.45], [0.025, 0.28], [0.055, 0.36], [0.08, 0.2]],
      );
    },
  },
];

/** [x, y] in shape space -> [u, v] on the screen (0..1). */
export const toUV = (pts) => pts.map(([x, y]) => [0.5 + x / AR, 0.5 + y]);

/** Dense, evenly spaced guide polyline for a shape, in screen coordinates. */
export function guideFor(id, step = 0.004) {
  const shape = SHAPES.find((s) => s.id === id);
  return toUV(resample(shape.build(), step));
}
