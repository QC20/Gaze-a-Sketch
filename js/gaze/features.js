/**
 * Turn MediaPipe Face Landmarker output into a handful of gaze features.
 *
 * Pure functions (no DOM, no MediaPipe import) so they can be unit-tested.
 *
 * Landmark topology (478-point mesh with iris refinement):
 *   - "right" eye = the subject's right eye = left side of an un-mirrored image
 *   - iris center landmarks are 468 (right) and 473 (left), each followed by 4 ring points
 *
 * Image-space conventions: x grows right, y grows DOWN. We never need to know
 * which direction maps to which screen direction - the calibration regression
 * learns signs and scales - we only need features that vary smoothly and
 * consistently with where the eyes point.
 */

const EYES = {
  right: {
    contour: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246],
    iris: [468, 469, 470, 471, 472],
    a: 33, // outer corner (image-left of the eye)
    b: 133, // inner corner (image-right of the eye)
    up: 159,
    lo: 145,
  },
  left: {
    contour: [362, 382, 381, 380, 374, 373, 390, 249, 263, 466, 388, 387, 386, 385, 384, 398],
    iris: [473, 474, 475, 476, 477],
    a: 362, // inner corner (image-left of the eye)
    b: 263, // outer corner (image-right of the eye)
    up: 386,
    lo: 374,
  },
};

/** Both eyes' axes (a -> b) point toward image-right, so signed offsets average cleanly. */
function eyeGeometry(lm, W, H, cfg) {
  let cx = 0;
  let cy = 0;
  for (const i of cfg.contour) {
    cx += lm[i].x * W;
    cy += lm[i].y * H;
  }
  cx /= cfg.contour.length;
  cy /= cfg.contour.length;

  const ax = lm[cfg.a].x * W;
  const ay = lm[cfg.a].y * H;
  const bx = lm[cfg.b].x * W;
  const by = lm[cfg.b].y * H;
  const ex = bx - ax;
  const ey = by - ay;
  const w = Math.hypot(ex, ey) || 1;
  const ux = ex / w;
  const uy = ey / w;
  const nx = -uy; // eye "down" axis (rotates with head roll)
  const ny = ux;

  let ix = 0;
  let iy = 0;
  for (const i of cfg.iris) {
    ix += lm[i].x * W;
    iy += lm[i].y * H;
  }
  ix /= cfg.iris.length;
  iy /= cfg.iris.length;

  const upX = lm[cfg.up].x * W;
  const upY = lm[cfg.up].y * H;
  const loX = lm[cfg.lo].x * W;
  const loY = lm[cfg.lo].y * H;
  const mx = (upX + loX) / 2;
  const my = (upY + loY) / 2;

  const dx = ix - cx;
  const dy = iy - cy;
  let ir = 0;
  for (let k = 1; k < cfg.iris.length; k++) {
    ir += Math.hypot(lm[cfg.iris[k]].x * W - ix, lm[cfg.iris[k]].y * H - iy);
  }
  ir /= Math.max(1, cfg.iris.length - 1);
  return {
    ir, // iris radius in px (for drawing only)
    h: (dx * ux + dy * uy) / w, // iris offset along the eye axis, in eye-widths
    v: (dx * nx + dy * ny) / w, // iris offset across the eye axis vs the contour center
    vl: ((ix - mx) * nx + (iy - my) * ny) / w, // iris offset vs the lid midpoint
    op: Math.hypot(upX - loX, upY - loY) / w, // how open the eye is
    w,
    ix,
    iy,
  };
}

/**
 * @param {{x:number,y:number,z?:number}[]} lm normalized landmarks
 * @param {number} W video pixel width
 * @param {number} H video pixel height
 * @param {Record<string,number>} [bs] blendshape scores by name
 * @param {ArrayLike<number>|null} [mat] 4x4 facial transformation matrix (column-major)
 */
export function extractFeatures(lm, W, H, bs = {}, mat = null) {
  const R = eyeGeometry(lm, W, H, EYES.right);
  const L = eyeGeometry(lm, W, H, EYES.left);

  // MediaPipe blendshapes are named from the SUBJECT's point of view.
  // "In" = toward the nose. Positive bx = toward the subject's right.
  const g = (k) => bs[k] ?? 0;
  const bx = (g('eyeLookInLeft') + g('eyeLookOutRight') - g('eyeLookOutLeft') - g('eyeLookInRight')) / 2;
  const by = (g('eyeLookUpLeft') + g('eyeLookUpRight') - g('eyeLookDownLeft') - g('eyeLookDownRight')) / 2;
  const blinkL = g('eyeBlinkLeft');
  const blinkR = g('eyeBlinkRight');
  const blink = (blinkL + blinkR) / 2;

  // Head direction: the face's local +Z axis expressed in camera space (3rd column).
  const hx = mat && mat.length >= 16 ? mat[8] : 0;
  const hy = mat && mat.length >= 16 ? mat[9] : 0;

  const f = {
    gh: (R.h + L.h) / 2,
    gv: (R.v + L.v) / 2,
    vl: (R.vl + L.vl) / 2,
    op: (R.op + L.op) / 2,
    bx,
    by,
    hx,
    hy,
  };

  return {
    f,
    blink,
    blinkL,
    blinkR,
    eyePx: (R.w + L.w) / 2,
    iris: { right: [R.ix, R.iy], left: [L.ix, L.iy], radius: (R.ir + L.ir) / 2 },
  };
}

/** Bounding box (in video pixels) around both eyes, for the eye-sensor crop. */
export function eyeRegion(lm, W, H) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const cfg of [EYES.right, EYES.left]) {
    for (const i of cfg.contour) {
      const x = lm[i].x * W;
      const y = lm[i].y * H;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return { x0, y0, x1, y1, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: x1 - x0, h: y1 - y0 };
}

export const EYE_CONTOURS = [EYES.right.contour, EYES.left.contour];
