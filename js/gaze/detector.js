/**
 * One face detector, two places it can run. Both return `{ res, ms }` from `detect(video, ts)`:
 *  - in a Web Worker (preferred): inference never blocks drawing;
 *  - on the main thread (fallback for browsers where the worker can't start).
 */
const OPTIONS = {
  runningMode: 'VIDEO',
  numFaces: 1,
  outputFaceBlendshapes: true,
  outputFacialTransformationMatrixes: true,
  minFaceDetectionConfidence: 0.5,
  minFacePresenceConfidence: 0.5,
  minTrackingConfidence: 0.5,
};
const INIT_TIMEOUT = 25000;
const FRAME_TIMEOUT = 8000; // once warm; the very first frame gets INIT_TIMEOUT (shaders compile on it)

export const canUseWorker = () => typeof Worker === 'function' && typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function';

/**
 * @param {{bundle:string, loader:string}} assets
 * @param {string} wasmUrl   blob URL of the WebAssembly binary
 * @param {ArrayBuffer} model
 * @param {'GPU'|'CPU'} delegate
 */
export async function workerDetector(assets, wasmUrl, model, delegate) {
  const worker = new Worker(new URL('./worker.js', import.meta.url));
  let pending = null;
  let sent = 0;
  let warm = false;
  const settle = (fn, value) => {
    const p = pending;
    pending = null;
    if (!p) return;
    clearTimeout(p.timer);
    p[fn](value);
  };
  const request = (message, transfer, timeout) =>
    new Promise((resolve, reject) => {
      const id = ++sent;
      pending = { id, resolve, reject, timer: setTimeout(() => settle('reject', new Error('The tracking worker stopped answering.')), timeout) };
      worker.postMessage({ ...message, id }, transfer);
    });
  worker.onmessage = ({ data }) => {
    // a reply that comes after we gave up on it must not pass for the answer to the next frame
    if (data.id !== undefined && data.id !== pending?.id) return; // (no id: an older cached worker.js)
    if (data.type === 'error') settle('reject', new Error(data.message));
    else settle('resolve', data);
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    settle('reject', new Error(e.message || 'The tracking worker could not start.'));
  };

  const copy = model.slice(0);
  try {
    await request({ type: 'init', bundle: assets.bundle, fileset: { wasmLoaderPath: assets.loader, wasmBinaryPath: wasmUrl }, options: OPTIONS, model: copy, delegate }, [copy], INIT_TIMEOUT);
  } catch (e) {
    worker.terminate();
    throw e;
  }
  return {
    where: 'worker',
    delegate,
    async detect(video, ts) {
      const frame = await createImageBitmap(video);
      const out = await request({ type: 'detect', frame, ts }, [frame], warm ? FRAME_TIMEOUT : INIT_TIMEOUT);
      warm = true;
      return { res: out.res, ms: out.ms };
    },
    close: () => worker.terminate(),
  };
}

export async function mainDetector(assets, wasmUrl, model, delegate) {
  const { FaceLandmarker } = await import(/* @vite-ignore */ assets.bundle);
  const landmarker = await FaceLandmarker.createFromOptions(
    { wasmLoaderPath: assets.loader, wasmBinaryPath: wasmUrl },
    { ...OPTIONS, baseOptions: { modelAssetBuffer: new Uint8Array(model.slice(0)), delegate } },
  );
  return {
    where: 'main',
    delegate,
    async detect(video, ts) {
      const t0 = performance.now();
      const res = landmarker.detectForVideo(video, ts);
      return { res, ms: performance.now() - t0 };
    },
    close: () => landmarker.close?.(),
  };
}
