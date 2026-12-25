/**
 * The Share dialog: a picture of your drawing in the toy, or a time-lapse video of it being drawn.
 * Everything is made in the browser; nothing is uploaded. The camera image is never included.
 */
import { ToyRenderer, SIZE, captionFor } from './toy-render.js';
import { timeRange, visibleCount } from './ink.js';
import { encodeDrawing } from './link.js';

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
   * @param {() => void} o.onReplay replay the drawing on the toy itself
   */
  constructor({ dialog, ink, onReplay }) {
    Object.assign(this, { dialog, ink });
    const $ = (s) => dialog.querySelector(s);
    this.canvas = $('#shareCanvas');
    this.g = this.canvas.getContext('2d');
    this.canvas.width = SIZE.w;
    this.canvas.height = SIZE.h;
    this.bar = $('#shareBar');
    this.videoBtn = $('#shareVideo');
    this.ready = $('#shareReady');
    this.sendBtn = $('#videoSend');
    this.linkBtn = $('#shareLinkBtn');
    this.urlBox = $('#shareUrl');
    this.status = $('#shareStatus');
    this.url = Promise.resolve(null);
    this.linkBtn.addEventListener('click', () => this.shareLink());
    this.linkBtn.hidden = typeof CompressionStream !== 'function'; // a few older browsers can't make links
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
    this.say('');
    this.urlBox.hidden = true;
    this.linkBtn.textContent = 'Copy a link';
    this.readyUrl = null;
    // made now rather than on click: Safari only lets you copy straight from the click
    this.url = encodeDrawing(this.strokes)
      .then((payload) => (this.readyUrl = payload && `${location.origin}${location.pathname}#d=${payload}`))
      .catch(() => null);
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
      this.say('Couldn’t prepare the picture in this browser.');
    }
  }

  paint(upTo, showPen = false) {
    const { tip, angles } = penStateAt(this.strokes, upTo);
    this.renderer.draw(this.g, { strokes: this.strokes, upTo, night: this.ink.night, angles, tip: showPen ? tip : null, caption: captionFor(this.strokes) });
  }

  /** A toast would sit behind the dialog, so messages go inside it. */
  say(message) {
    this.status.textContent = message;
  }

  async shareLink() {
    const url = this.readyUrl ?? (await this.url);
    if (!url) return this.say('This drawing is too detailed to fit in a link. Send the video instead.');
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try {
        return await navigator.share({ url, title: 'Gaze-a-Sketch', text: 'Watch my drawing appear:' });
      } catch (e) {
        if (e.name === 'AbortError') return undefined;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      this.linkBtn.textContent = 'Link copied ✓';
      this.say('Anyone who opens it can watch your drawing appear.');
    } catch {
      this.urlBox.hidden = false;
      this.urlBox.value = url;
      this.urlBox.select();
      this.say('Copy the link above.');
    }
    return undefined;
  }

  async savePicture() {
    await this.renderer.prepare();
    this.paint(Infinity);
    this.canvas.toBlob((blob) => {
      if (!blob) return this.say('Couldn’t save the picture.');
      download(blob, `gaze-a-sketch-${stamp()}.png`);
      this.say('Saved your picture.');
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
    // one piece, no timeslice: WebKit writes bogus frame durations into videos recorded in small slices
    recorder.start();

    const t0 = performance.now();
    await new Promise((resolve) => {
      const frame = (now) => {
        if (job !== this.job) return resolve();
        const t = Math.max(0, now - t0); // the frame's timestamp can be a hair before t0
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
      if (e.name !== 'AbortError') this.say('Sharing didn’t work. Use Download instead.');
    }
  }
}
