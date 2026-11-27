/**
 * Tiny synthesised sound: a scratchy stylus whose pitch/volume follow its speed,
 * and a rattle while the toy is shaken. No audio files - filtered noise only.
 * Off by default; created lazily after a user gesture (browser autoplay rules).
 */
export class Sound {
  constructor() {
    this.ctx = null;
    this.enabled = false;
  }

  async enable() {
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
    this.enabled = true;
    return true;
  }

  disable() {
    this.enabled = false;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.scratch.gain.gain.setTargetAtTime(0, t, 0.03);
    this.rattle.gain.gain.setTargetAtTime(0, t, 0.03);
  }

  /** @param {number} stylusSpeed px/s   @param {number} shakeSpeed px/step */
  update(stylusSpeed, shakeSpeed) {
    if (!this.enabled || !this.ctx) return;
    const t = this.ctx.currentTime;
    const s = Math.min(1, stylusSpeed / 900);
    this.scratch.gain.gain.setTargetAtTime(s * 0.1, t, 0.04);
    this.scratch.filter.frequency.setTargetAtTime(1500 + s * 2800, t, 0.05);
    const r = Math.min(1, shakeSpeed / 12);
    this.rattle.gain.gain.setTargetAtTime(r * 0.45, t, 0.03);
    this.rattle.filter.frequency.setTargetAtTime(500 + r * 1500, t, 0.05);
  }

  /** A short soft "tick" - used when a calibration dot completes. */
  tick(freq = 660) {
    if (!this.enabled || !this.ctx) return;
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = freq;
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.25);
  }
}
