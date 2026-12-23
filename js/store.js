/**
 * What the toy remembers between visits - all in this browser's localStorage, never sent anywhere:
 * the calibration (numbers describing eye positions, no images), the drawing and your best scores.
 */
import { GazeModel } from './gaze/model.js';

const KEY = {
  calibration: 'gaze-a-sketch:calibration',
  drawing: 'gaze-a-sketch:drawing',
  bests: 'gaze-a-sketch:bests',
};
export const CALIBRATION_MAX_AGE = 14 * 24 * 3600 * 1000;
const DRAWING_MAX_CHARS = 1_500_000;

function browserStorage() {
  try {
    return window.localStorage;
  } catch {
    return null; // blocked storage: everything still works, it just isn't remembered
  }
}

export function createStore(storage = browserStorage(), now = () => Date.now()) {
  const read = (k) => {
    try {
      return JSON.parse(storage.getItem(k));
    } catch {
      return null;
    }
  };
  const write = (k, v) => {
    try {
      storage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  };
  const drop = (k) => {
    try {
      storage.removeItem(k);
    } catch {
      /* nothing to drop */
    }
  };

  return {
    /** @param {string} screenKey identifies the monitor the calibration is valid on */
    saveCalibration(model, screenKey) {
      return write(KEY.calibration, { at: now(), screenKey, model: model.toJSON() });
    },
    /** @returns {GazeModel|null} null if missing, stale or made on another screen */
    loadCalibration(screenKey) {
      const d = read(KEY.calibration);
      if (!d || d.screenKey !== screenKey || !(now() - d.at < CALIBRATION_MAX_AGE)) return null;
      return GazeModel.fromJSON(d.model);
    },
    forgetCalibration: () => drop(KEY.calibration),

    saveDrawing(strokes) {
      if (!strokes.length) return void drop(KEY.drawing);
      const r = (n) => Math.round(n * 1e4) / 1e4;
      const text = JSON.stringify(strokes.map((s) => ({ ...s, w: Math.round(s.w * 1e6) / 1e6, pts: s.pts.map(r) })));
      if (text.length <= DRAWING_MAX_CHARS) write(KEY.drawing, text);
    },
    loadDrawing() {
      const d = read(KEY.drawing);
      if (!Array.isArray(d)) return [];
      return d.filter((s) => typeof s?.c === 'string' && Number.isFinite(s.w) && Number.isFinite(s.t) && Array.isArray(s.pts) && s.pts.length >= 2 && s.pts.every(Number.isFinite));
    },

    bests: () => read(KEY.bests) ?? {},
    /**
     * Keep the best result per challenge (higher `score` wins).
     * @returns {boolean} true if this beat an earlier result
     */
    recordBest(id, result) {
      const all = read(KEY.bests) ?? {};
      const old = all[id];
      if (old && old.score >= result.score) return false;
      all[id] = result;
      write(KEY.bests, all);
      return !!old;
    },
  };
}
