/**
 * Calibration: show a dot, wait for the eyes to land, record ~1 s of features,
 * repeat. The resulting (features -> screen point) pairs train a GazeModel.
 *
 * Targets are expressed as fractions of the drawing screen, so calibration
 * covers exactly the area you will draw in. Samples are stored in monitor
 * coordinates (see coords.js) so resizing/fullscreen later is harmless.
 */
import { GazeModel, trimOutliers } from './model.js';
import { clientToScreen } from './coords.js';
import { CHECK_POINTS } from './accuracy.js';

/** Standard: centre first, then a loop around the edge, then four inner points (13 dots, ~20 s). */
export const POINTS_STANDARD = [
  [0.5, 0.5],
  [0.06, 0.09], [0.5, 0.09], [0.94, 0.09],
  [0.94, 0.5],
  [0.94, 0.91], [0.5, 0.91], [0.06, 0.91],
  [0.06, 0.5],
  [0.28, 0.3], [0.72, 0.3], [0.72, 0.7], [0.28, 0.7],
];

/** Precise: a 5x5 grid walked in a snake so each jump is short (25 dots, ~40 s). Enough points for a curved model. */
export const POINTS_PRECISE = Array.from({ length: 25 }, (_, i) => {
  const row = Math.floor(i / 5);
  const col = row % 2 ? 4 - (i % 5) : i % 5;
  return [0.06 + 0.22 * col, 0.09 + 0.205 * row];
});

export const POINT_SETS = { standard: POINTS_STANDARD, precise: POINTS_PRECISE };

const SETTLE_MS = 700; // let the eyes land on the dot
const COLLECT_FRAMES = 24;
const COLLECT_MAX_MS = 2600;
const MIN_FRAMES = 8;

const abortError = () => new DOMException('Calibration cancelled', 'AbortError');
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

export class Calibrator {
  /**
   * @param {object} o
   * @param {import('./tracker.js').GazeTracker} o.tracker
   * @param {() => {left:number,top:number,width:number,height:number}} o.getRect client rect of the drawing screen
   * @param {{dot:(u:number,v:number)=>void, progress:(p:number)=>void, step:(i:number,n:number)=>void, paused:(b:boolean)=>void, retry:()=>void, done?:(i:number)=>void}} o.ui
   */
  constructor({ tracker, getRect, ui }) {
    this.tracker = tracker;
    this.getRect = getRect;
    this.ui = ui;
  }

  /** Collect frames while the user looks at (u, v). Resolves with [{f, x, y}] in monitor coords. */
  collectAt(u, v, { frames = COLLECT_FRAMES, settle = SETTLE_MS, maxMs = COLLECT_MAX_MS } = {}, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(abortError());
      this.ui.dot(u, v);
      this.ui.progress(0);
      const samples = [];
      let phase = 'settle';
      let active = 0;
      let last = performance.now();
      let lastFrameAt = last;

      const finish = (fn, val) => {
        unsub();
        clearInterval(watchdog);
        signal?.removeEventListener('abort', onAbort);
        fn(val);
      };
      const onAbort = () => finish(reject, abortError());
      signal?.addEventListener('abort', onAbort, { once: true });

      // If the camera stalls entirely, don't hang forever.
      const watchdog = setInterval(() => {
        if (performance.now() - lastFrameAt > 4000) finish(reject, new Error('The camera stopped sending frames.'));
      }, 500);

      const unsub = this.tracker.subscribe((frame) => {
        const now = performance.now();
        const dt = Math.min(100, now - last);
        last = now;
        lastFrameAt = now;

        if (!frame.face) return this.ui.paused(true);
        this.ui.paused(false);
        active += dt;

        if (phase === 'settle') {
          if (active >= settle) {
            phase = 'collect';
            active = 0;
          }
          return;
        }
        if (!frame.blink) {
          const r = this.getRect();
          const s = clientToScreen(r.left + u * r.width, r.top + v * r.height);
          samples.push({ f: frame.f, x: s.x, y: s.y });
          this.ui.progress(Math.min(1, samples.length / frames));
        }
        if (samples.length >= frames || active >= maxMs) finish(resolve, samples);
      });
    });
  }

  /**
   * Full calibration. Resolves `{ model, cv }`; rejects with AbortError if cancelled.
   * @param {AbortSignal} [signal]
   * @param {{detail?: 'standard'|'precise'}} [opts]
   */
  async run(signal, { detail = 'standard' } = {}) {
    const points = POINT_SETS[detail] ?? POINTS_STANDARD;
    const frames = detail === 'precise' ? 20 : COLLECT_FRAMES; // slightly shorter holds keep the long version bearable
    const groups = [];
    for (let i = 0; i < points.length; i++) {
      const [u, v] = points[i];
      this.ui.step(i, points.length);
      let samples = await this.collectAt(u, v, { frames }, signal);
      if (samples.length < MIN_FRAMES) {
        this.ui.retry();
        samples = await this.collectAt(u, v, { frames, maxMs: COLLECT_MAX_MS * 1.5 }, signal);
      }
      this.ui.done?.(i);
      if (samples.length < MIN_FRAMES) continue; // give up on this point, keep going
      groups.push({
        id: `p${i}`,
        kind: 'cal',
        frames: trimOutliers(samples.map((s) => s.f)),
        x: mean(samples.map((s) => s.x)),
        y: mean(samples.map((s) => s.y)),
        w: 1,
      });
    }
    if (groups.length < Math.ceil(points.length * 0.7)) throw new Error('Not enough steady eye samples - try again with your face well lit and in view.');
    const model = new GazeModel();
    if (!model.calibrate(groups)) throw new Error('Calibration failed - please try again.');
    return { model, cv: model.crossValidate() };
  }

  /**
   * Accuracy check: look at spots that weren't calibration dots and note where the model puts your gaze.
   * @returns {Promise<{u:number, v:number, seen:{u:number, v:number}[]}[]>} for scoreAccuracy()
   */
  async check(model, signal) {
    const looks = [];
    for (let i = 0; i < CHECK_POINTS.length; i++) {
      const [u, v] = CHECK_POINTS[i];
      this.ui.step(i, CHECK_POINTS.length);
      const samples = await this.collectAt(u, v, {}, signal);
      this.ui.done?.(i);
      if (samples.length < MIN_FRAMES) continue;
      const r = this.getRect();
      const seen = samples.map((s) => {
        const p = model.predict(s.f);
        return { u: u + (p.x - s.x) / r.width, v: v + (p.y - s.y) / r.height };
      });
      looks.push({ u, v, seen });
    }
    if (looks.length < 3) throw new Error("Couldn't see your eyes steadily enough - try again.");
    return looks;
  }

  /** Quick drift fix: look at the center dot, shift the mapping so it lands there. */
  async recenter(model, signal) {
    this.ui.step(0, 1);
    const samples = await this.collectAt(0.5, 0.5, { frames: 20, settle: 600 }, signal);
    if (samples.length < MIN_FRAMES) throw new Error("Couldn't see your eyes steadily enough - try again.");
    return model.recenter(
      trimOutliers(samples.map((s) => s.f)),
      mean(samples.map((s) => s.x)),
      mean(samples.map((s) => s.y)),
    );
  }
}
