/**
 * Paints the whole red toy (with your drawing) onto a canvas, for pictures and time-lapse videos.
 * The body and knobs are the very same SVG artwork the page uses, rasterised once.
 */
import { ART, SCREEN } from './device.js';
import { paintStroke, paintScreen } from './ink.js';

export const SIZE = { w: 1280, h: 900 };
const TOY = { x: 40, y: 36, w: 1200, h: 810 };
const URL_TEXT = 'qc20.github.io/Gaze-a-Sketch';

/** Honest captions: "with my eyes" only when every line really was drawn that way. */
export function captionFor(strokes) {
  if (strokes.length && strokes.every((s) => s.src === 'eye')) return 'drawn with my eyes';
  if (strokes.length && strokes.every((s) => s.src === 'demo')) return 'a simulated example';
  return 'Gaze A Sketch';
}

function loadImage(svg) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not render the artwork.'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
}

function svgImage(el, viewBox, width, height) {
  const defs = document.getElementById('art-defs').innerHTML;
  const copy = el.cloneNode(true);
  copy.querySelector('[data-grain]')?.remove(); // noise makes pictures and videos huge
  return loadImage(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="${width}" height="${height}"><defs>${defs}</defs>${copy.innerHTML}</svg>`);
}

export class ToyRenderer {
  constructor() {
    this.art = null;
    this.screens = {};
  }

  async prepare() {
    if (this.art) return;
    const knob = Math.round(TOY.w * 0.12);
    const part = (cls) => svgImage(document.querySelector(`.knob-left .${cls}`), '0 0 200 200', knob, knob);
    const [body, base, spin, gloss] = await Promise.all([
      svgImage(document.querySelector('.device-art'), `0 0 ${ART.w} ${ART.h}`, TOY.w, TOY.h),
      part('knob-base'),
      part('knob-spin'),
      part('knob-gloss'),
      document.fonts.load('40px Pacifico'),
      document.fonts.load('900 20px Nunito'),
    ]);
    this.art = { body, base, spin, gloss, knob };
  }

  /** The parts that never change, painted once per theme. */
  backdrop(night) {
    const key = night ? 'night' : 'day';
    if (this.screens[key]) return this.screens[key];
    const c = Object.assign(document.createElement('canvas'), { width: SIZE.w, height: SIZE.h });
    const g = c.getContext('2d');
    const paper = g.createRadialGradient(SIZE.w / 2, SIZE.h * 0.42, 60, SIZE.w / 2, SIZE.h / 2, SIZE.w * 0.72);
    paper.addColorStop(0, night ? '#2a2130' : '#fcf8f0');
    paper.addColorStop(1, night ? '#120e16' : '#e9decb');
    g.fillStyle = paper;
    g.fillRect(0, 0, SIZE.w, SIZE.h);

    g.save();
    g.shadowColor = night ? 'rgba(0,0,0,.65)' : 'rgba(92,30,8,.38)';
    g.shadowBlur = 40;
    g.shadowOffsetY = 24;
    g.drawImage(this.art.body, TOY.x, TOY.y, TOY.w, TOY.h);
    g.restore();

    const sr = this.screenRect();
    g.save();
    g.beginPath();
    g.roundRect(sr.x, sr.y, sr.w, sr.h, 9);
    g.clip();
    paintScreen(g, sr.x, sr.y, sr.w, sr.h, night);
    g.restore();

    this.plate(g);
    this.screens[key] = c;
    return c;
  }

  screenRect() {
    return { x: TOY.x + SCREEN.l * TOY.w, y: TOY.y + SCREEN.t * TOY.h, w: SCREEN.w * TOY.w, h: SCREEN.h * TOY.h };
  }

  /** The gold lettering on the top edge. */
  plate(g) {
    const y = TOY.y + TOY.h * 0.033;
    const mid = TOY.x + TOY.w / 2;
    const gold = g.createLinearGradient(0, y - 18, 0, y + 14);
    gold.addColorStop(0, '#fff0b8');
    gold.addColorStop(0.5, '#ecc96f');
    gold.addColorStop(1, '#b78a2c');
    g.save();
    g.fillStyle = gold;
    g.textBaseline = 'middle';
    g.textAlign = 'center';
    g.shadowColor = 'rgba(78,8,2,.85)';
    g.shadowOffsetY = 1.5;
    g.font = `${Math.round(TOY.w * 0.029)}px Pacifico, cursive`;
    g.fillText('Gaze A Sketch', mid, y);
    const half = g.measureText('Gaze A Sketch').width / 2;
    g.font = `900 ${Math.round(TOY.w * 0.0115)}px Nunito, sans-serif`;
    g.letterSpacing = '6px';
    g.fillText('LOOK', mid - half - 70, y);
    g.fillText('DRAW', mid + half + 70, y);
    g.restore();
  }

  /**
   * @param {CanvasRenderingContext2D} g a context of SIZE.w × SIZE.h
   * @param {object} o
   * @param {Array} o.strokes
   * @param {number} [o.upTo] show the drawing as it was at this tick
   * @param {boolean} [o.night]
   * @param {[number, number]} [o.angles] knob angles in degrees
   * @param {[number, number]|null} [o.tip] pen position (0..1) to show the stylus at
   * @param {string} o.caption
   */
  draw(g, { strokes, upTo = Infinity, night = false, angles = [0, 0], tip = null, caption }) {
    g.drawImage(this.backdrop(night), 0, 0);
    const sr = this.screenRect();

    g.save();
    g.beginPath();
    g.roundRect(sr.x, sr.y, sr.w, sr.h, 9);
    g.clip();
    g.translate(sr.x, sr.y);
    // a little bolder than on screen: pictures and videos are usually seen small
    for (const s of strokes) paintStroke(g, s, sr.w, sr.h, { upTo, night, glow: night ? 12 : 0, thicken: 1.5 });
    if (tip) {
      g.beginPath();
      g.arc(tip[0] * sr.w, tip[1] * sr.h, 11, 0, Math.PI * 2);
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(224,58,40,.95)';
      g.stroke();
    }
    // inner shadow along the top of the screen well
    const shade = g.createLinearGradient(0, 0, 0, 22);
    shade.addColorStop(0, 'rgba(0,0,0,.28)');
    shade.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = shade;
    g.fillRect(0, 0, sr.w, 22);
    g.restore();

    const { base, spin, gloss, knob } = this.art;
    [0.11875, 0.88125].forEach((fx, i) => {
      const x = TOY.x + TOY.w * fx;
      const y = TOY.y + TOY.h * 0.9;
      g.drawImage(base, x - knob / 2, y - knob / 2);
      g.save();
      g.translate(x, y);
      g.rotate((angles[i] * Math.PI) / 180);
      g.drawImage(spin, -knob / 2, -knob / 2);
      g.restore();
      g.drawImage(gloss, x - knob / 2, y - knob / 2);
    });

    // the sensor window doubles as the caption plate
    const cx = TOY.x + TOY.w / 2;
    const cy = TOY.y + (TOY.h * 972) / ART.h;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#c8ffe0';
    g.font = `${Math.round(TOY.w * 0.026)}px Pacifico, cursive`;
    g.fillText(caption, cx, cy - 12);
    g.fillStyle = 'rgba(200,255,224,.6)';
    g.font = `800 ${Math.round(TOY.w * 0.0115)}px Nunito, sans-serif`;
    g.fillText(URL_TEXT, cx, cy + 25);
  }
}
