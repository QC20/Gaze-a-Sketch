/**
 * The Share dialog: a picture of your drawing in the toy, or a time-lapse video of it being drawn.
 * Everything is made in the browser; nothing is uploaded. The camera image is never included.
 */
import { ToyRenderer, SIZE, captionFor } from './toy-render.js';
import { timeRange, visibleCount } from './ink.js';

const VIDEO_TYPES = ['video/mp4;codecs=avc1.42E01F', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export const videoType = () => (typeof MediaRecorder === 'function' && HTMLCanvasElement.prototype.captureStream ? VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) : undefined);

/** How long the time-lapse runs: about 3× real drawing speed, but always watchable. */
export const lapseMs = (ticks) => Math.min(12000, Math.max(3500, (ticks / 60 / 3) * 1000));

export function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function download(blob, name) {
  const a = document.createElement('a');
  a.download = name;
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/** The pen position and knob angles at tick `T` (knobs turn with horizontal / vertical travel). */
export function penStateAt(strokes, T) {
  let tip = null;
  let last = -Infinity;
  let x = 0;
  let y = 0;
  for (const s of strokes) {
    const n = visibleCount(s, T);
    if (!n) continue;
    if (s.t + n - 1 > last) {
      last = s.t + n - 1;
      tip = [s.pts[(n - 1) * 2], s.pts[(n - 1) * 2 + 1]];
      x = tip[0];
      y = tip[1];
    }
  }
  return { tip, angles: [x * 360 * 2.2, -y * 360 * 2.2 * (9 / 16)] };
}

export class ShareDialog {
  /**
   * @param {object} o
   * @param {HTMLDialogElement} o.dialog
   * @param {import('./ink.js').Ink} o.ink
   * @param {(msg:string, ms?:number) => void} o.toast
   * @param {() => void} o.onReplay replay the drawing on the toy itself
   */
  constructor({ dialog, ink, toast, onReplay }) {
    Object.assign(this, { dialog, ink, toast });
    const $ = (s) => dialog.querySelector(s);
    this.canvas = $('#shareCanvas');
    this.g = this.canvas.getContext('2d');
    this.canvas.width = SIZE.w;
    this.canvas.height = SIZE.h;
    this.bar = $('#shareBar');
    this.videoBtn = $('#shareVideo');
    this.ready = $('#shareReady');
    this.sendBtn = $('#videoSend');
    this.renderer = new ToyRenderer();
    this.strokes = [];
    this.video = null;
    this.job = 0;

    this.videoBtn.addEventListener('click', () => this.makeVideo());
    $('#sharePicture').addEventListener('click', () => this.savePicture());
    $('#sheetOnly').addEventListener('click', async () => download(await this.ink.exportPNG(), `gaze-a-sketch-screen-${stamp()}.png`));
    $('#shareReplay').addEventListener('click', () => {
      dialog.close();
      onReplay();
    });
    $('#videoSave').addEventListener('click', () => this.video && download(this.video, this.video.name));
    this.sendBtn.addEventListener('click', () => this.send(this.video));
    dialog.addEventListener('close', () => this.job++); // stops a recording in progress
  }

  async open() {
    this.strokes = this.ink.strokes.map((s) => ({ ...s, pts: s.pts.slice() }));
    this.video = null;
    this.job++;
    this.ready.hidden = true;
    this.bar.hidden = true;
    const type = videoType();
    this.videoBtn.hidden = !type;
    this.videoBtn.disabled = false;
    this.videoBtn.textContent = 'Make a time-lapse video';
    this.dialog.showModal();
    try {
      await this.renderer.prepare();
      this.paint(Infinity);
    } catch (e) {
      console.warn('[share]', e);
      this.toast('Couldn’t prepare the picture in this browser.');
    }
  }

  paint(upTo, showPen = false) {
    const { tip, angles } = penStateAt(this.strokes, upTo);
    this.renderer.draw(this.g, { strokes: this.strokes, upTo, night: this.ink.night, angles, tip: showPen ? tip : null, caption: captionFor(this.strokes) });
  }

  async savePicture() {
    await this.renderer.prepare();
    this.paint(Infinity);
    this.canvas.toBlob((blob) => {
      if (!blob) return this.toast('Couldn’t save the picture.');
      download(blob, `gaze-a-sketch-${stamp()}.png`);
      this.toast('Saved your picture.', 1800);
    }, 'image/png');
  }

  async makeVideo() {
    const type = videoType();
    if (!type) return;
    const job = ++this.job;
    this.videoBtn.disabled = true;
    this.videoBtn.textContent = 'Recording…';
    this.ready.hidden = true;
    this.bar.hidden = false;
    await this.renderer.prepare();

    const [from, to] = timeRange(this.strokes);
    const run = lapseMs(to - from);
    const hold = 1600;
    this.paint(from);
    const stream = this.canvas.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 6_000_000 });
    const chunks = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const stopped = new Promise((res) => (recorder.onstop = res));
    recorder.start(200);

    const t0 = performance.now();
    await new Promise((resolve) => {
      const frame = (now) => {
        if (job !== this.job) return resolve();
        const t = now - t0;
        const k = Math.min(1, t / run);
        this.paint(k < 1 ? from + (to - from) * k : Infinity, k < 1);
        this.bar.style.setProperty('--p', Math.min(1, t / (run + hold)));
        t < run + hold ? requestAnimationFrame(frame) : resolve();
      };
      requestAnimationFrame(frame);
    });
    recorder.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    if (job !== this.job) return;

    const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
    this.video = new File(chunks, `gaze-a-sketch-${stamp()}.${ext}`, { type: type.split(';')[0] });
    this.bar.hidden = true;
    this.videoBtn.disabled = false;
    this.videoBtn.textContent = 'Record again';
    this.ready.hidden = false;
    this.sendBtn.hidden = !navigator.canShare?.({ files: [this.video] });
  }

  async send(file) {
    try {
      await navigator.share({ files: [file], title: 'Gaze-a-Sketch', text: 'Look what I made on Gaze-a-Sketch: https://qc20.github.io/Gaze-a-Sketch/' });
    } catch (e) {
      if (e.name !== 'AbortError') this.toast('Sharing didn’t work — use Download instead.');
    }
  }
}
