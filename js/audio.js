/**
 * Synthesised sound - no audio files. Two flavours, both off by default and created only after a user
 * gesture (browser autoplay rules):
 *  - 'fx':    a scratchy stylus whose pitch/volume follow its speed, and a rattle while shaking
 *  - 'music': your eyes play it - soft bells on a pentatonic scale (higher on screen = higher note,
 *             left/right pans), so any doodle sounds pleasant
 */
export const MODES = ['off', 'fx', 'music'];
const PENTATONIC = [0, 2, 4, 7, 9];

/** Screen height (0 top .. 1 bottom) -> note frequency, spanning a bit over two octaves of C major pentatonic. */
export function noteFor(v) {
  const i = Math.max(0, Math.min(10, Math.floor((1 - v) * 11)));
  return 261.63 * 2 ** ((PENTATONIC[i % 5] + 12 * Math.floor(i / 5)) / 12);
}

export class Sound {
  constructor() {
    this.ctx = null;
    this.mode = 'off';
    this.lastNote = 0;
    this.lastNoteAt = 0;
  }

  get enabled() {
    return this.mode !== 'off';
  }

  async enable(mode = 'fx') {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      const ctx = (this.ctx = new AC());
      const len = ctx.sampleRate * 2;
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

      const master = (this.master = ctx.createGain());
      master.gain.value = 0.9;
      master.connect(ctx.destination);

      // a short echo that gives the bells some room
      const echo = (this.echo = ctx.createDelay(1));
      echo.delayTime.value = 0.23;
      const feedback = ctx.createGain();
      feedback.gain.value = 0.3;
      echo.connect(feedback).connect(echo);
      echo.connect(master);

      const chain = (freq, q) => {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = freq;
        filter.Q.value = q;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        src.connect(filter).connect(gain).connect(master);
        src.start(0, Math.random() * 1.5);
        return { filter, gain };
      };
      this.scratch = chain(2400, 0.9);
      this.rattle = chain(900, 0.6);
    }
    await this.ctx.resume();
    this.mode = mode;
    if (mode !== 'fx') this.scratch.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.03);
    return true;
  }

  /** Browsers suspend audio in the background (iOS calls it "interrupted"): start it again. */
  wake() {
    if (this.enabled && this.ctx && this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  disable() {
    this.mode = 'off';
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.scratch.gain.gain.setTargetAtTime(0, t, 0.03);
    this.rattle.gain.gain.setTargetAtTime(0, t, 0.03);
  }

  /** @param {number} stylusSpeed px/s   @param {number} shakeSpeed px/step */
  update(stylusSpeed, shakeSpeed) {
    if (!this.enabled || !this.ctx) return;
    const t = this.ctx.currentTime;
    const s = this.mode === 'fx' ? Math.min(1, stylusSpeed / 900) : 0;
    this.scratch.gain.gain.setTargetAtTime(s * 0.1, t, 0.04);
    this.scratch.filter.frequency.setTargetAtTime(1500 + s * 2800, t, 0.05);
    const r = Math.min(1, shakeSpeed / 12);
    this.rattle.gain.gain.setTargetAtTime(r * 0.45, t, 0.03);
    this.rattle.filter.frequency.setTargetAtTime(500 + r * 1500, t, 0.05);
  }

  /** Music mode: play where the pen is, while it is drawing. */
  melody(u, v, speed, now) {
    if (this.mode !== 'music' || speed < 25) return;
    const f = noteFor(v);
    const since = now - this.lastNoteAt;
    if ((f !== this.lastNote && since > 140) || since > 480) {
      this.lastNote = f;
      this.lastNoteAt = now;
      this.bell(f, u * 1.6 - 0.8, 0.09);
    }
  }

  bell(freq, pan = 0, level = 0.11, dur = 1.1, delay = 0) {
    if (!this.enabled || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + delay;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    let out = g;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      g.connect(p);
      out = p;
    }
    out.connect(this.master);
    out.connect(this.echo);
    for (const [mult, amp] of [[1, 1], [2.01, 0.25]]) {
      const o = ctx.createOscillator();
      const a = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = freq * mult;
      a.gain.value = amp;
      o.connect(a).connect(g);
      o.start(t);
      o.stop(t + dur + 0.05);
    }
  }

  /** A short soft "tick" - used when a calibration dot completes or a star is caught. */
  tick(freq = 660) {
    this.bell(freq, 0, 0.12, 0.25);
  }

  /** A rising arpeggio for a finished challenge. */
  fanfare() {
    [0, 4, 7, 12].forEach((semi, i) => this.bell(523.25 * 2 ** (semi / 12), 0, 0.1, 0.9, i * 0.11));
  }
}
