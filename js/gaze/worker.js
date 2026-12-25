/**
 * Runs the face model off the main thread, so the pen and the page stay smooth however long a frame
 * takes. A classic (not module) worker on purpose: MediaPipe loads its WebAssembly glue with
 * importScripts().
 */
/* global self */
let landmarker = null;

self.onmessage = async ({ data: m }) => {
  try {
    if (m.type === 'init') {
      const { FaceLandmarker } = await import(m.bundle);
      landmarker = await FaceLandmarker.createFromOptions(m.fileset, {
        ...m.options,
        baseOptions: { modelAssetBuffer: new Uint8Array(m.model), delegate: m.delegate },
      });
      self.postMessage({ type: 'ready', id: m.id });
    } else if (m.type === 'detect') {
      const t0 = performance.now();
      let res;
      try {
        res = landmarker.detectForVideo(m.frame, m.ts);
      } finally {
        m.frame.close();
      }
      self.postMessage({
        type: 'result',
        id: m.id,
        ms: performance.now() - t0,
        res: { faceLandmarks: res.faceLandmarks, faceBlendshapes: res.faceBlendshapes, facialTransformationMatrixes: res.facialTransformationMatrixes },
      });
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: m.id, message: String(e?.message ?? e) });
  }
};
