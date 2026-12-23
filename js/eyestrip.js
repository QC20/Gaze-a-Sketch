/**
 * Two small views of the camera, drawn from the (hidden) <video> onto canvases:
 *   - EyeStrip:  the tight "eye sensor" window set into the toy's chin
 *   - FacePreview: the full-frame preview used while you position yourself
 * Both canvases are mirrored with CSS so they behave like a mirror.
 */
import { eyeRegion, EYE_CONTOURS } from './gaze/features.js';

export class EyeStrip {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {HTMLElement} root  the window element (gets data-state)
   * @param {HTMLElement} caption
   */
  constructor(canvas, root, caption) {
    this.canvas = canvas;
    this.root = root;
    this.caption = caption;
    this.ctx = canvas.getContext('2d');
    this.crop = null; // smoothed {cx, cy, w}
    this.visible = true;
    this.set('off', 'camera off');
  }

  /** @param {'off'|'ok'|'warn'|'busy'|'peek'} state ('peek': the cartoon eyes draw on this canvas) */
  set(state, text) {
    this.root.dataset.state = state;
    this.caption.textContent = text;
    if (state === 'peek') this.crop = null;
    if (state === 'off') {
      this.crop = null;
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  setVisible(v) {
    this.visible = v;
    this.root.classList.toggle('feed-hidden', !v);
    if (!v) this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  update(frame, video) {
    if (!this.visible || !frame.face) return;
    const { canvas: cv, ctx } = this;
    const reg = eyeRegion(frame.lm, frame.W, frame.H);
    const aspect = cv.width / cv.height;
    const w = Math.max(reg.w * 1.75, 140);
    const c = (this.crop ||= { cx: reg.cx, cy: reg.cy, w });
    const k = 0.25;
    c.cx += (reg.cx - c.cx) * k;
    c.cy += (reg.cy - c.cy) * k;
    c.w += (w - c.w) * k;
    const h = c.w / aspect;
    const sx = c.cx - c.w / 2;
    const sy = c.cy - h / 2;
    ctx.drawImage(video, sx, sy, c.w, h, 0, 0, cv.width, cv.height);

    const s = cv.width / c.w;
    const rad = Math.max(5, (frame.iris.radius || 8) * s);
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(80, 255, 170, .95)';
    ctx.fillStyle = 'rgba(80, 255, 170, .95)';
    for (const [x, y] of [frame.iris.right, frame.iris.left]) {
      const px = (x - sx) * s;
      const py = (y - sy) * s;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export class FacePreview {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
  }

  update(frame, video) {
    const { canvas: cv, ctx } = this;
    if (!video.videoWidth) return;
    if (cv.width !== video.videoWidth || cv.height !== video.videoHeight) {
      cv.width = video.videoWidth;
      cv.height = video.videoHeight;
    }
    ctx.drawImage(video, 0, 0, cv.width, cv.height);
    if (!frame.face) return;
    // the whole face mesh, with a scan line sweeping over it: "it sees me"
    const sweep = ((performance.now() / 1600) % 1) * cv.height;
    const dot = Math.max(1.5, cv.width / 640);
    for (const p of frame.lm) {
      const near = Math.max(0, 1 - Math.abs(p.y * cv.height - sweep) / (cv.height * 0.09));
      ctx.fillStyle = `rgba(150, 255, 210, ${0.28 + near * 0.72})`;
      ctx.fillRect(p.x * cv.width - dot / 2, p.y * cv.height - dot / 2, dot * (1 + near), dot * (1 + near));
    }
    ctx.strokeStyle = 'rgba(80, 255, 170, .9)';
    ctx.lineWidth = Math.max(2, cv.width / 400);
    for (const contour of EYE_CONTOURS) {
      ctx.beginPath();
      contour.forEach((i, k) => {
        const p = frame.lm[i];
        k ? ctx.lineTo(p.x * cv.width, p.y * cv.height) : ctx.moveTo(p.x * cv.width, p.y * cv.height);
      });
      ctx.closePath();
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(80, 255, 170, .95)';
    for (const [x, y] of [frame.iris.right, frame.iris.left]) {
      ctx.beginPath();
      ctx.arc(x, y, Math.max(3, cv.width / 300), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
