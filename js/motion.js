/**
 * Shake the phone, shake the toy. devicemotion readings become pushes on the on-screen frame, so the
 * spring physics decides what happens: a small bump only wobbles it, a real shake erases.
 */
// Checked against the toy's spring in tests/core.test.mjs: walking, fidgeting and knocks keep the drawing.
const DEAD = 7; // m/s² of movement before anything happens
const GAIN = 1; // on-screen px per step for each m/s² above that
const MAX = 20;
const STEP_MS = 1000 / 60; // the toy's physics step

export class ShakeSensor {
  constructor() {
    this.gravity = null;
  }

  /**
   * One accelerationIncludingGravity reading, `ms` after the previous one. Phones report anywhere from
   * 30 to 200 times a second, so everything is weighted by time rather than per reading.
   * @returns {{x:number, y:number}|null} how hard to push the frame, or null when the phone is calm
   */
  push(ax, ay, az, ms = STEP_MS) {
    const a = [ax, ay, az];
    if (!a.every(Number.isFinite)) return null;
    if (!this.gravity) {
      this.gravity = a;
      return null;
    }
    // a slow average is gravity; what is left over is the shaking
    const steps = Math.min(3, Math.max(0.2, ms / STEP_MS));
    const follow = 1 - 0.9 ** steps;
    this.gravity = this.gravity.map((g, i) => g + (a[i] - g) * follow);
    const [x, y, z] = a.map((v, i) => v - this.gravity[i]);
    const size = Math.hypot(x, y, z);
    if (size <= DEAD) return null;
    const k = (Math.min(MAX, (size - DEAD) * GAIN) * steps) / size;
    return { x: -x * k, y: (y + z) * k };
  }
}

/**
 * Start listening. iOS only allows this from a tap, so call it straight from a click handler.
 * @returns {Promise<boolean>} false if this device has no motion sensor or permission was refused
 */
export async function listenForShake(onPush) {
  if (typeof DeviceMotionEvent !== 'function') return false;
  if (typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      if ((await DeviceMotionEvent.requestPermission()) !== 'granted') return false;
    } catch {
      return false;
    }
  }
  const sensor = new ShakeSensor();
  let last = null;
  window.addEventListener('devicemotion', (e) => {
    const a = e.accelerationIncludingGravity;
    // timeStamp rather than e.interval: browsers disagree on the unit of the latter
    const push = a && sensor.push(a.x, a.y, a.z, last === null ? STEP_MS : e.timeStamp - last);
    last = e.timeStamp;
    if (push) onPush(push);
  });
  return true;
}
