/**
 * Face gestures as playful controls. Pure state machines (timestamps in seconds) so they can be
 * unit-tested without a camera.
 *
 *  - HeadShakeDetector: shake your head "no" (left-right-left...) -> shake the toy.
 *  - WinkDetector:      close one eye on purpose -> lift / lower the pen.
 *
 * Both are deliberately strict: natural movement (scanning the screen, ordinary two-eyed blinks)
 * must not trigger them, because one of them erases the drawing (and has an Undo, but still).
 */

/**
 * Feed it the head's sideways facing direction (≈ sin(yaw), the `hx` feature).
 * Fires after `swings` direction reversals, each at least `amp` apart, inside `window` seconds.
 * amp 0.12 ≈ ±3.5° ... a real "no" is easily ±15° (0.26).
 */
export class HeadShakeDetector {
  constructor({ amp = 0.12, swings = 3, window = 1.6, cooldown = 2.5 } = {}) {
    Object.assign(this, { amp, swings, window, cooldown });
    this.reset();
  }

  reset() {
    this.pivot = null;
    this.dir = 0;
    this.times = [];
    this.until = 0;
  }

  /** @returns {boolean} true on the sample that completes a shake */
  push(t, x) {
    if (t < this.until) return false;
    if (this.pivot === null) {
      this.pivot = x;
      return false;
    }
    if (this.dir === 0) {
      if (Math.abs(x - this.pivot) >= this.amp) {
        this.dir = x > this.pivot ? 1 : -1;
        this.pivot = x;
      }
      return false;
    }
    if (this.dir === 1) {
      if (x > this.pivot) this.pivot = x;
      else if (this.pivot - x >= this.amp) this.turn(t, -1, x);
    } else if (x < this.pivot) this.pivot = x;
    else if (x - this.pivot >= this.amp) this.turn(t, 1, x);

    while (this.times.length && t - this.times[0] > this.window) this.times.shift();
    if (this.times.length >= this.swings) {
      this.times = [];
      this.pivot = null;
      this.dir = 0;
      this.until = t + this.cooldown;
      return true;
    }
    return false;
  }

  turn(t, dir, x) {
    this.times.push(t);
    this.dir = dir;
    this.pivot = x;
  }
}

/**
 * Feed it both eyes' blink scores (0 open .. 1 closed). A wink is one eye closed (>= closed) while
 * the other stays open (<= open) for `hold` seconds. `winking` turns true early (after `freezeAfter`)
 * so the caller can stop trusting gaze samples while one eye is shut.
 */
export class WinkDetector {
  constructor({ closed = 0.6, open = 0.3, hold = 0.45, freezeAfter = 0.12, cooldown = 0.8 } = {}) {
    Object.assign(this, { closed, open, hold, freezeAfter, cooldown });
    this.reset();
  }

  reset() {
    this.side = null;
    this.since = 0;
    this.fired = false;
    this.winking = false;
    this.until = 0;
  }

  /** @param {number} l subject's left-eye blink @param {number} r right-eye blink @returns {'left'|'right'|null} */
  push(t, l, r) {
    const side = l >= this.closed && r <= this.open ? 'left' : r >= this.closed && l <= this.open ? 'right' : null;
    if (side !== this.side) {
      this.side = side;
      this.since = t;
      this.fired = false;
    }
    this.winking = !!side && t - this.since >= this.freezeAfter;
    if (side && !this.fired && t - this.since >= this.hold && t >= this.until) {
      this.fired = true;
      this.until = t + this.cooldown;
      return side;
    }
    return null;
  }
}
