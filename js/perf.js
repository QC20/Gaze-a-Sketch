/**
 * Notices when a computer can't keep up with the full look, so the costly effects (blend-mode grain,
 * background blur, soft inner shadows) can be switched off. It only watches how far apart frames are.
 */
const WINDOW_MS = 1500;
const SLOW_MS = 40; // a typical frame slower than this means under 25 a second (30 fps caps don't count)
const WINDOWS = 3; // in a row: one busy moment is not a slow computer

export class FrameWatch {
  constructor() {
    this.frames = [];
    this.time = 0;
    this.slow = 0;
  }

  /**
   * @param {number} ms since the previous frame
   * @returns {boolean} true once frames have stayed slow for a few seconds
   */
  push(ms) {
    if (!(ms > 0) || ms > 500) return false; // a stall (tab switch, something loading) says nothing about drawing
    this.frames.push(ms);
    this.time += ms;
    if (this.time < WINDOW_MS) return false;
    const median = this.frames.sort((a, b) => a - b)[this.frames.length >> 1];
    this.frames = [];
    this.time = 0;
    this.slow = median > SLOW_MS ? this.slow + 1 : 0;
    return this.slow >= WINDOWS;
  }
}
