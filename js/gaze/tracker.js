/**
 * Camera + MediaPipe Face Landmarker, wrapped in a small event-style API.
 *
 *   const tracker = new GazeTracker(videoElement);
 *   await Promise.all([tracker.loadModel(onProgress), tracker.startCamera()]);
 *   tracker.start();
 *   const off = tracker.subscribe((frame) => { ... });
 *
 * A `frame` is either `{ t, face:false }` or
 * `{ t, face:true, blink, f, eyePx, iris, lm, W, H }` (see features.js).
 *
 * Everything runs locally: video frames go straight from the camera into a
 * WebAssembly model in this tab. Nothing is uploaded.
 */
import { extractFeatures } from './features.js';
import { workerDetector, mainDetector, canUseWorker } from './detector.js';

const BASE = new URL('../../vendor/mediapipe/', import.meta.url);
const ASSET = {
  bundle: new URL('vision_bundle.mjs', BASE).href,
  loader: new URL('wasm/vision_wasm_internal.js', BASE).href,
  wasm: new URL('wasm/vision_wasm_internal.wasm', BASE).href,
  model: new URL('models/face_landmarker.task', BASE).href,
};
// Uncompressed sizes, only used to draw an honest progress bar.
const SIZE = { wasm: 14665716, model: 3758596 };

export class TrackerError extends Error {
  /** @param {'unsupported'|'denied'|'nocamera'|'busy'|'model'|'insecure'} kind */
  constructor(kind, message, cause) {
    super(message);
    this.kind = kind;
    this.cause = cause;
  }
}

async function fetchBlob(url, type, onBytes) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  if (!res.body?.getReader) {
    const b = await res.blob();
    onBytes(b.size);
    return new Blob([b], { type });
  }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    onBytes(n);
  }
  return new Blob(chunks, { type });
}

export class GazeTracker {
  /** @param {HTMLVideoElement} video */
  constructor(video) {
    this.video = video;
    this.detector = null;
    this.busy = false; // a frame is being analysed; newer ones are dropped, never queued
    this.stream = null;
    this.running = false;
    this.listeners = new Set();
    this.lastTs = 0;
    this.lastVideoTime = -1;
    this.W = 0;
    this.H = 0;
    this.fps = 0;
    this.inferMs = 0;
    this.errors = 0;
    this._lumaCanvas = null;
    this.hd = false; // ask the camera for 1080p (more pixels on the iris; heavier on slow machines)
    this.skipN = 1; // adaptive: run the model on every Nth camera frame
    this._frameN = 0;
  }

  get hasModel() {
    return !!this.detector;
  }

  /** 'worker' (off the main thread) or 'main'. */
  get where() {
    return this.detector?.where ?? null;
  }

  get hasCamera() {
    return !!this.stream && this.stream.getTracks().some((t) => t.readyState === 'live');
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(frame) {
    for (const fn of this.listeners) fn(frame);
  }

  /** Download + initialise the model. `onProgress(0..1)`. Safe to call twice. */
  async loadModel(onProgress = () => {}) {
    if (this.detector) return;
    if (this._loading) return this._loading;
    this._loading = (async () => {
      try {
        if (typeof WebAssembly !== 'object') throw new TrackerError('unsupported', 'WebAssembly is not available in this browser.');
        const got = { wasm: 0, model: 0 };
        const report = () => onProgress(Math.min(1, (got.wasm + got.model) / (SIZE.wasm + SIZE.model)));
        const [wasmBlob, modelBlob] = await Promise.all([
          fetchBlob(ASSET.wasm, 'application/wasm', (n) => ((got.wasm = n), report())),
          fetchBlob(ASSET.model, 'application/octet-stream', (n) => ((got.model = n), report())),
        ]);
        this._modelBytes = await modelBlob.arrayBuffer();
        this._wasmUrl = URL.createObjectURL(wasmBlob);

        const params = new URLSearchParams(location.search);
        const delegates = params.get('delegate') === 'cpu' ? ['CPU'] : ['GPU', 'CPU'];
        const places = params.get('worker') !== '0' && canUseWorker() ? [workerDetector, mainDetector] : [mainDetector];
        this.detector = await this.createDetector(places, delegates);
        onProgress(1);
      } catch (e) {
        this._loading = null;
        if (e instanceof TrackerError) throw e;
        throw new TrackerError('model', 'The eye-tracking model could not be loaded.', e);
      }
    })();
    return this._loading;
  }

  /** The first place + delegate combination that starts. */
  async createDetector(places, delegates) {
    let lastErr;
    for (const make of places) {
      for (const d of delegates) {
        try {
          return await make(ASSET, this._wasmUrl, this._modelBytes, d);
        } catch (e) {
          lastErr = e;
          console.warn(`[gaze] ${make.name} with the ${d} delegate failed, trying next`, e);
        }
      }
    }
    throw lastErr;
  }

  async startCamera({ hd = this.hd } = {}) {
    if (this.hasCamera) return;
    this.hd = hd;
    if (!window.isSecureContext) throw new TrackerError('insecure', 'Camera access needs a secure (https) page.');
    if (!navigator.mediaDevices?.getUserMedia) throw new TrackerError('unsupported', 'This browser cannot access the camera.');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: hd ? 1920 : 1280 },
          height: { ideal: hd ? 1080 : 720 },
          frameRate: { ideal: 30, max: 60 },
        },
        audio: false,
      });
    } catch (e) {
      const n = e?.name;
      if (n === 'NotAllowedError' || n === 'SecurityError' || n === 'PermissionDeniedError') throw new TrackerError('denied', 'Camera permission was denied.', e);
      if (n === 'NotFoundError' || n === 'OverconstrainedError' || n === 'DevicesNotFoundError') throw new TrackerError('nocamera', 'No camera was found.', e);
      throw new TrackerError('busy', 'The camera could not be started (is another app using it?).', e);
    }
    const v = this.video;
    v.muted = true;
    v.playsInline = true;
    v.srcObject = this.stream;
    await v.play();
    if (!v.videoWidth) await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
    this.W = v.videoWidth;
    this.H = v.videoHeight;
    this.stream.getVideoTracks()[0]?.addEventListener('ended', () => this.emit({ t: performance.now() / 1000, face: false, ended: true }));
  }

  /** Switch camera resolution on the fly (keeps the model and the processing loop). */
  async restartCamera({ hd }) {
    const wasRunning = this.running;
    this.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    await this.startCamera({ hd });
    this.lastVideoTime = -1;
    if (wasRunning) this.start();
  }

  stopCamera() {
    this.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  start() {
    if (this.running || !this.detector || !this.hasCamera) return;
    this.running = true;
    this.lastVideoTime = -1;
    // Same pattern as MediaPipe's own demos: poll on every animation frame and only run the
    // model when the video has a new frame. (requestVideoFrameCallback can silently stall on
    // tiny/invisible <video> elements in some browsers; rAF never does.)
    const tick = () => {
      if (!this.running) return;
      this.process();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
  }

  process() {
    const v = this.video;
    if (this.busy || v.readyState < 2 || !v.videoWidth) return;
    if (v.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = v.currentTime;
    this.W = v.videoWidth;
    this.H = v.videoHeight;

    // On the main thread, inference blocks the page. On a slow computer, only run the model on every
    // Nth camera frame so the pen keeps moving smoothly. (A worker never blocks, so it needs none of this.)
    if (this.detector.where === 'main') {
      if (this.inferMs > 34) this.skipN = Math.min(4, Math.max(this.skipN, Math.ceil(this.inferMs / 30)));
      else if (this.inferMs < 20 && this.skipN > 1) this.skipN--;
      if (++this._frameN % this.skipN !== 0) return;
    } else this.skipN = 1;

    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 1; // MediaPipe needs strictly increasing timestamps
    const dt = ts - this.lastTs;
    this.lastTs = ts;
    if (dt > 0 && dt < 500) this.fps += (1000 / dt - this.fps) * 0.1;

    const detector = this.detector;
    this.busy = true;
    detector
      .detect(v, ts)
      .then(({ res, ms }) => {
        this.errors = 0;
        this.inferMs += (ms - this.inferMs) * 0.1;
        if (this.running && detector === this.detector) this.handle(res, ts / 1000);
      })
      .catch((e) => {
        if (!this.running || detector !== this.detector) return;
        if (++this.errors === 1) console.warn('[gaze] detect failed', e);
        // Some GPUs initialise fine and then fail on every frame: fall back to the CPU once.
        if (this.errors === 8 && detector.delegate === 'GPU') this.fallbackToCpu();
        else if (this.errors === 60) this.emit({ t: ts / 1000, face: false, error: e });
      })
      .finally(() => (this.busy = false));
  }

  async fallbackToCpu() {
    console.warn('[gaze] GPU inference keeps failing - switching to the CPU delegate');
    const was = this.running;
    this.running = false;
    try {
      this.detector?.close();
      this.detector = await this.createDetector(this.where === 'worker' ? [workerDetector, mainDetector] : [mainDetector], ['CPU']);
      this.errors = 0;
    } catch (e) {
      this.emit({ t: performance.now() / 1000, face: false, error: e });
      return;
    }
    if (was) this.start();
  }

  get delegate() {
    return this.detector?.delegate ?? null;
  }

  handle(res, t) {
    const lm = res.faceLandmarks?.[0];
    if (!lm || lm.length < 478) {
      this.emit({ t, face: false });
      return;
    }
    const bs = {};
    const cats = res.faceBlendshapes?.[0]?.categories;
    if (cats) for (const c of cats) bs[c.categoryName] = c.score;
    const mat = res.facialTransformationMatrixes?.[0]?.data ?? null;
    const ex = extractFeatures(lm, this.W, this.H, bs, mat);
    this.emit({
      t,
      face: true,
      blink: ex.blink > 0.5,
      blinkScore: ex.blink,
      blinkL: ex.blinkL,
      blinkR: ex.blinkR,
      f: ex.f,
      eyePx: ex.eyePx,
      iris: ex.iris,
      lm,
      W: this.W,
      H: this.H,
    });
  }

  /** Average brightness (0-255) of the face region, for the "is it too dark?" check. */
  faceLuma(lm) {
    const v = this.video;
    if (!v.videoWidth) return 0;
    let x0 = 1;
    let y0 = 1;
    let x1 = 0;
    let y1 = 0;
    for (let i = 0; i < 468; i += 6) {
      x0 = Math.min(x0, lm[i].x);
      x1 = Math.max(x1, lm[i].x);
      y0 = Math.min(y0, lm[i].y);
      y1 = Math.max(y1, lm[i].y);
    }
    const c = (this._lumaCanvas ||= Object.assign(document.createElement('canvas'), { width: 24, height: 24 }));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(v, x0 * v.videoWidth, y0 * v.videoHeight, (x1 - x0) * v.videoWidth, (y1 - y0) * v.videoHeight, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    let s = 0;
    for (let i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / (d.length / 4);
  }
}
