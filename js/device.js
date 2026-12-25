/**
 * The red toy: sizing, knobs, and the shake physics.
 *
 * The spring model is the one from the round Etch-A-Sketch project:
 *     v -= v/5 + x/10;  x += v      (a damped spring pulling the frame back to rest)
 * run at a fixed 60 Hz so it behaves the same on any monitor.
 */
import { clamp } from './gaze/filters.js';

/** Artwork geometry (matches the SVG viewBox in index.html). */
export const ART = { w: 1600, h: 1080 };
export const SCREEN = { l: 115 / ART.w, t: 84 / ART.h, w: 1370 / ART.w, h: 770 / ART.h };
export const RATIO = ART.w / ART.h;

const STEP = 1 / 60;

export class Device {
  /**
   * @param {object} el
   * @param {HTMLElement} el.fit     the box the device must fit inside
   * @param {HTMLElement} el.frame   layout box (sized by us, never transformed)
   * @param {HTMLElement} el.root    the transformed toy
   * @param {HTMLElement} el.knobL
   * @param {HTMLElement} el.knobR
   */
  constructor({ fit, frame, root, knobL, knobR }) {
    Object.assign(this, { fit, frame, root });
    this.spinL = knobL.querySelector('.knob-spin');
    this.spinR = knobR.querySelector('.knob-spin');
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    this.px = 0;
    this.py = 0;
    this.held = false;
    this.acc = 0;
    this.kicks = 0;
    this.kickClock = 0;
    this.kickDir = 1;
    this.listeners = new Set();

    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(fit);
    this.layout();
    this.bindDrag();
  }

  onLayout(fn) {
    this.listeners.add(fn);
  }

  /** Fit the toy in the available space, keeping its proportions. */
  layout() {
    const w = this.fit.clientWidth;
    const h = this.fit.clientHeight;
    if (!w || !h) return;
    const width = Math.floor(Math.min(w, h * RATIO));
    this.frame.style.width = `${width}px`;
    this.frame.style.height = `${Math.round(width / RATIO)}px`;
    this.listeners.forEach((fn) => fn());
  }

  /** Layout rect of the drawing screen in client coordinates (ignores shake transforms). */
  screenRect() {
    const r = this.frame.getBoundingClientRect();
    return {
      left: r.left + SCREEN.l * r.width,
      top: r.top + SCREEN.t * r.height,
      width: SCREEN.w * r.width,
      height: SCREEN.h * r.height,
    };
  }

  setKnobs(angleL, angleR) {
    this.spinL.style.transform = `rotate(${angleL}deg)`;
    this.spinR.style.transform = `rotate(${angleR}deg)`;
  }

  /** Throw the toy around for ~0.8 s. Resolves when it has settled. */
  shake() {
    if (this.kicks > 0) return this.shakePromise;
    const amp = this.reduced ? 0.35 : 1;
    this.kicks = 15;
    this.kickClock = 0;
    this.kickAmp = amp;
    this.shakePromise = new Promise((res) => (this.shakeDone = res));
    return this.shakePromise;
  }

  /** A shove from outside (the phone being shaken); the spring takes it from there. */
  push(x, y) {
    if (this.held) return;
    this.vx = clamp(this.vx + x, -40, 40);
    this.vy = clamp(this.vy + y, -30, 30);
  }

  get shaking() {
    return this.kicks > 0;
  }

  /** Speed of the frame in px per step (for sound and erase decisions). */
  get speed() {
    return Math.hypot(this.vx, this.vy);
  }

  /**
   * Advance the physics by real elapsed seconds.
   * @returns {number} the largest per-step movement this call (px)
   */
  update(dt) {
    this.acc += Math.min(dt, 0.1);
    let moved = 0;
    while (this.acc >= STEP) {
      this.acc -= STEP;
      if (this.kicks > 0) {
        if (++this.kickClock % 3 === 0) {
          this.kickDir *= -1;
          this.vx += this.kickDir * 17 * this.kickAmp;
          this.vy += (Math.random() - 0.5) * 13 * this.kickAmp;
          if (--this.kicks === 0) this.shakeDone?.();
        }
      }
      if (!this.held) {
        this.vx -= this.vx / 5 + this.x / 10;
        this.vy -= this.vy / 5 + this.y / 10;
        this.x += this.vx;
        this.y += this.vy;
      }
      moved = Math.max(moved, Math.abs(this.px - this.x) + Math.abs(this.py - this.y));
      this.px = this.x;
      this.py = this.y;
    }
    const rot = clamp(this.x * 0.05 + this.vx * 0.14, -4, 4);
    const still = Math.abs(this.x) < 0.05 && Math.abs(this.y) < 0.05 && Math.abs(rot) < 0.01;
    this.root.style.transform = still ? '' : `translate3d(${this.x.toFixed(2)}px, ${this.y.toFixed(2)}px, 0) rotate(${rot.toFixed(3)}deg)`;
    return moved;
  }

  /** Grab the red frame and fling it - releasing hands the velocity to the spring. A press-and-release without moving is a "tap". */
  bindDrag() {
    const root = this.root;
    root.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      if (e.target.closest('.screen')) return; // the screen is for drawing / click-teaching
      this.held = true;
      const down = e.target;
      const sx = e.clientX;
      const sy = e.clientY;
      const ox = this.x;
      const oy = this.y;
      let far = false;
      root.setPointerCapture(e.pointerId);
      document.body.classList.add('is-dragging');
      const move = (ev) => {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) far = true;
        this.x = clamp(ox + ev.clientX - sx, -260, 260);
        this.y = clamp(oy + ev.clientY - sy, -160, 160);
      };
      const up = (ev) => {
        root.removeEventListener('pointermove', move);
        root.removeEventListener('pointerup', up);
        root.removeEventListener('pointercancel', up);
        document.body.classList.remove('is-dragging');
        this.vx = clamp(this.x - this.px, -40, 40);
        this.vy = clamp(this.y - this.py, -40, 40);
        this.held = false;
        if (!far && ev.type === 'pointerup') this.onTap?.(down);
      };
      root.addEventListener('pointermove', move);
      root.addEventListener('pointerup', up);
      root.addEventListener('pointercancel', up);
      e.preventDefault();
    });
  }
}
