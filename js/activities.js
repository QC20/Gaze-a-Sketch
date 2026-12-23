/**
 * The things to do on the toy besides free drawing: the "catch the stars" game and the scored
 * "trace the outline" challenges, plus the result card both finish with.
 *
 * The result card's buttons work with a click or by holding your gaze on them.
 */
import { TraceScore, toleranceFor, starsFor } from './challenge.js';
import { PopGame, popStarsFor } from './pop.js';
import { SHAPES, guideFor } from './examples/paths.js';

/** Challenges in the order "Next shape" walks through them: easiest first. */
export const CHALLENGES = [...SHAPES].sort((a, b) => a.level - b.level);
const pct = (x) => `${Math.round(x * 100)}%`;
const DWELL_GRACE_MS = 900; // don't let a gaze that happens to rest there press a button at once

export class Activities {
  /**
   * @param {object} d collaborators from main.js
   */
  constructor(d) {
    this.d = d;
    this.trace = null;
    this.game = null;
    this.token = 0;
    this.lastShape = null;
    this.resultAt = 0;
    this.el = d.result;
  }

  get kind() {
    return this.game ? 'pop' : this.trace ? 'trace' : null;
  }

  get resultOpen() {
    return !this.el.hidden;
  }

  /** May the pen leave ink right now? */
  get canDraw() {
    return !this.game && !this.resultOpen && (!this.trace || this.trace.armed);
  }

  dwellBlocked(el) {
    return this.el.contains(el) && performance.now() - this.resultAt < DWELL_GRACE_MS;
  }

  stop() {
    this.token++;
    const was = this.kind;
    if (this.trace) this.d.guide.clear();
    this.trace = this.game = null;
    this.el.hidden = true;
    if (was) this.d.onChange(was);
  }

  /* ───── trace challenge ───── */

  async startTrace(id) {
    const shape = SHAPES.find((s) => s.id === id);
    if (!shape) return;
    this.stop();
    const token = this.token;
    await this.d.clearScreen();
    if (token !== this.token) return;
    const { guide } = this.d;
    guide.set(shape.id, shape.title, guideFor(shape.id));
    this.trace = { id, title: shape.title, score: new TraceScore(guide.pts.length), armed: false, t0: 0, full: 0 };
    this.lastShape = id;
    this.d.onChange('trace');
  }

  /** The screen was shaken: the attempt starts over. */
  onShake() {
    if (this.el.hidden === false) this.el.hidden = true;
    if (!this.trace?.armed) return;
    this.trace.armed = false;
    this.trace.score.reset();
    this.d.onChange('trace');
  }

  /** The pen drew from (x0, y0) to (x1, y1), in screen px. */
  onDraw(x0, y0, x1, y1) {
    if (this.trace?.armed) this.trace.score.add(this.d.guide.px, x0, y0, x1, y1, toleranceFor(this.d.ink.w));
  }

  finishTrace() {
    const t = this.trace;
    if (!t) return;
    if (!t.armed || t.score.coverage < 0.05) return this.stop();
    const { score } = t;
    const stars = starsFor(score.score);
    const secs = (performance.now() - t.t0) / 1000;
    const pure = this.d.prefs.assist < 0.05;
    const key = `trace:${t.id}`;
    const previous = this.d.store.bests()[key];
    const beat = this.d.store.recordBest(key, { score: score.score, stars, secs: Math.round(secs), pure });
    this.stop();
    this.celebrate(stars);
    this.show({
      stars,
      title: `${t.title}: ${score.score}%`,
      lines: [
        `${pct(score.coverage)} of the outline · ${pct(score.accuracy)} on the line · ${secs.toFixed(0)} s${pure ? ' · no magnet!' : ''}`,
        beat ? '<b>New personal best!</b>' : previous ? `Your best is ${previous.score}%.` : stars < 3 ? 'Tip: a slower pen (the <kbd>[</kbd> key) scores higher.' : '',
      ],
      buttons: [
        ['Again', 'ch-again'],
        ['Next shape', 'ch-next', 'primary'],
        ['Share', 'share'],
        ['Keep drawing', 'ch-close'],
      ],
    });
  }

  next() {
    const i = CHALLENGES.findIndex((s) => s.id === this.lastShape);
    return this.startTrace(CHALLENGES[(i + 1) % CHALLENGES.length].id);
  }

  again() {
    return this.startTrace(this.lastShape);
  }

  /* ───── catch the stars ───── */

  startPop() {
    this.stop();
    this.d.ink.penUp();
    this.game = new PopGame();
    this.d.onChange('pop');
  }

  finishPop() {
    const { game } = this;
    const secs = game.elapsed;
    const stars = popStarsFor(secs / game.count);
    const previous = this.d.store.bests().pop;
    const beat = this.d.store.recordBest('pop', { score: -Math.round(secs * 10), secs });
    this.stop();
    this.celebrate(stars);
    this.show({
      stars,
      title: `${game.count} stars in ${secs.toFixed(1)} s`,
      lines: [this.d.isEye() ? 'That was all your eyes. Now draw with them.' : 'Now try it with your eyes!', beat ? '<b>New personal best!</b>' : previous ? `Your best is ${previous.secs.toFixed(1)} s.` : ''],
      buttons: [
        ['Again', 'play'],
        ['Start drawing', 'ch-close', 'primary'],
        ['Trace a shape', 'ch-next'],
      ],
    });
  }

  /* ───── per frame ───── */

  /**
   * @param {number} dt seconds
   * @param {{u:number, v:number}} pen stylus position
   * @param {[number, number]|null} gaze where the player is looking / pointing (0..1)
   */
  update(dt, pen, gaze) {
    const { ink, guide, fx, sound } = this.d;
    const W = ink.w;
    const H = ink.h;
    if (this.game) {
      const hit = this.game.update(dt, gaze, W, H);
      if (!hit) return;
      fx.burst(hit.u * W, hit.v * H);
      sound.tick(523.25 * 2 ** ([0, 2, 4, 7, 9, 12, 14, 16][(this.game.index - 1) % 8] / 12));
      if (hit.near) this.d.teach(hit.u, hit.v);
      if (this.game.done) this.finishPop();
      else this.d.onProgress();
      return;
    }
    const t = this.trace;
    if (!t) return;
    const near = ([u, v], k) => Math.hypot((pen.u - u) * W, (pen.v - v) * H) <= toleranceFor(W) * k;
    if (!t.armed) {
      // the line only starts counting (and appearing) once the pen reaches the green dot
      if (near(guide.pts[0], 2.2)) {
        ink.penUp();
        t.armed = true;
        t.t0 = performance.now();
        sound.tick(880);
        fx.burst(pen.u * W, pen.v * H, 14, ['#2fbf71', '#b8f5d0']);
        this.d.onChange('trace');
      }
      return;
    }
    // Done when the pen reaches the far end of the outline; if it is all covered but the end is
    // never quite hit, finish a moment later.
    const c = t.score.coverage;
    t.full = c >= 0.98 ? t.full + dt : 0;
    if ((c >= 0.9 && near(guide.pts[guide.pts.length - 1], 0.5)) || t.full > 1.8) this.finishTrace();
    else this.d.onProgress();
  }

  /** Short status for the chip under the toy. */
  progress() {
    if (this.game) return `${this.game.index} / ${this.game.count}`;
    if (this.trace) return this.trace.armed ? pct(this.trace.score.coverage) : 'find the green dot';
    return '';
  }

  celebrate(stars) {
    const { fx, sound, ink } = this.d;
    for (let i = 0; i < Math.max(1, stars); i++) setTimeout(() => fx.burst(ink.w * (0.25 + 0.25 * i), ink.h * (0.35 + (i % 2) * 0.15), 40), i * 160);
    sound.fanfare();
  }

  show({ stars, title, lines, buttons }) {
    const el = this.el;
    const row = el.querySelector('#resStars');
    row.innerHTML = [0, 1, 2].map((i) => `<i class="${i < stars ? 'on' : ''}" style="--i:${i}">★</i>`).join('');
    row.setAttribute('aria-label', `${stars} of 3 stars`);
    el.querySelector('#resTitle').textContent = title;
    el.querySelector('#resText').innerHTML = lines.filter(Boolean).join('<br>');
    el.querySelector('#resActions').innerHTML = buttons
      .map(([label, action, cls = '']) => `<button type="button" class="btn sm ${cls}" data-action="${action}" data-dwell data-dwell-time="1.3">${label}</button>`)
      .join('');
    this.resultAt = performance.now();
    el.hidden = false;
    el.querySelector('.primary')?.focus({ preventScroll: true });
  }
}
