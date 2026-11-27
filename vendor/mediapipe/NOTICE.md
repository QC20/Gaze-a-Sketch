# Vendored MediaPipe files

These files are copied unmodified from Google's MediaPipe so the site has no third-party runtime dependencies
(nothing is fetched from a CDN, and your camera frames never leave your browser).

| File | Source | License |
| --- | --- | --- |
| `vision_bundle.mjs`, `wasm/vision_wasm_internal.js`, `wasm/vision_wasm_internal.wasm` | npm package [`@mediapipe/tasks-vision`](https://www.npmjs.com/package/@mediapipe/tasks-vision) v1.2.3 | Apache License 2.0 |
| `models/face_landmarker.task` | [MediaPipe Face Landmarker model](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) (float16, v1) via `storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task` | Apache License 2.0 |

MediaPipe is © Google LLC / The MediaPipe Authors. See <https://github.com/google-ai-edge/mediapipe> and
<https://www.apache.org/licenses/LICENSE-2.0>. The Apache 2.0 text also ships in this repository's top-level `LICENSE`.

To update: `npm pack @mediapipe/tasks-vision`, copy the same three files, and download the model again.
