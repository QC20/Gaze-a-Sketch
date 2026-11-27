<p align="center">
  <img src="assets/screenshot.jpg" width="860" alt="Gaze-a-Sketch: a red, widescreen sketch toy with an eye drawn on its grey screen">
</p>

<h1 align="center">Gaze-a-Sketch</h1>

<p align="center">
  <b>Draw with your eyes.</b><br>
  A widescreen, shake-to-erase sketch toy whose stylus follows your gaze — using nothing but your webcam.
</p>

<p align="center">
  <a href="https://qc20.github.io/Gaze-a-Sketch/"><b>▶ Try it live</b></a>
  &nbsp;·&nbsp; runs entirely in your browser &nbsp;·&nbsp; your camera never leaves your device
</p>

---

## What is this?

The classic toy has two knobs and one rule: the line never lifts. Here the knobs are replaced by your eyes. Look around
the screen and the stylus follows; the knobs on the toy turn by themselves as it moves. Shake the toy to wipe the screen.

It's a sibling of the round [Non-Cartesian Etch-A-Sketch](https://github.com/QC20/non-cartesian-etch-a-sketch) — same
red-plastic look and the same spring-based shake — reshaped into a rectangle with a 16:9 screen to match a normal
widescreen monitor.

## How to use it

1. Open the site and choose **Start with eye tracking** (or **Try it with my mouse**).
2. Allow the camera. Centre your face in the oval — sit about an arm's length away with light on your face.
3. **Calibrate:** follow 13 dots with your eyes, keeping your head fairly still (about 20 seconds).
4. Look around. The line never lifts — look at the red **Shake** button for a moment (or press <kbd>E</kbd>) to erase.

| Key | Action |
| --- | --- |
| <kbd>E</kbd> | Shake the screen clean (also: drag the red frame, or dwell your gaze on **Shake**) |
| <kbd>R</kbd> | Re-center: look at the dot to cancel slow drift |
| <kbd>C</kbd> | Run the full calibration again |
| <kbd>M</kbd> | Switch between eye tracking and mouse |
| <kbd>S</kbd> | Save the drawing as a PNG |
| <kbd>F</kbd> | Fullscreen |
| <kbd>Esc</kbd> | Cancel a calibration |

Tips: **click** a spot on the screen while looking at it to teach the tracker (it learns from every click). Use
**Tune → Gaze smoothing** if lines are too jittery or too sluggish. Look off the screen (toolbar, knobs, another
window) and the pen lifts, so glances don't scribble.

> Webcam gaze tracking is approximate — this is a toy, not a lab instrument. Accuracy depends on light, camera,
> distance, glasses and how still you sit. After calibrating, the app reports a cross-validated error estimate.

## How it works

```text
webcam ─▶ MediaPipe Face Landmarker ─▶ eye features ─▶ calibrated regression ─▶ One-Euro filter ─▶ lazy-brush stylus ─▶ ink
          (478 landmarks, iris,        (iris offset,    (13 dots → ridge       (de-jitter at     (ignores jitter,
           blendshapes, head pose)      lid opening,     regression, in         rest, stay        pulled along on a
                                        eyeLook scores,  monitor coordinates)   responsive when   short leash)
                                        head direction)                         you look away)
```

- **Features** (`js/gaze/features.js`): iris position relative to each eye's contour and lids, how open the eye is, the
  model's `eyeLook{In,Out,Up,Down}` blendshapes, and the head's facing direction.
- **Calibration** (`js/gaze/calibration.js`, `model.js`): a ridge regression maps features → screen point. Primary
  features are barely regularised, cross-terms and head pose are penalised, and head pose uses fixed scales so a
  motionless head during calibration can't make later head movement explode. Leave-one-target-out cross-validation
  gives the accuracy estimate. It's stored in *monitor* coordinates, so resizing the window or going fullscreen
  doesn't invalidate it.
- **Smoothing** (`js/gaze/filters.js`): a [One Euro filter](https://gery.casiez.net/1euro/) (steady when you fixate,
  quick when you look elsewhere), then a "lazy brush" so staring at a point draws a clean stop, not a tangle.
- **The toy** (`js/ink.js`, `js/device.js`): a single continuous path stored in normalised coordinates (so it survives
  resizes), erased with a speckle dissolve, and a damped-spring frame (`v -= v/5 + x/10`) for shaking.
- **Everything is local.** The model and WebAssembly runtime are vendored in `vendor/mediapipe/`; the page makes no
  network requests besides its own files, and there are no analytics.

## Run it locally

No build step — it's static files. Camera access works on `localhost` and `https`.

```bash
git clone https://github.com/QC20/Gaze-a-Sketch.git
cd Gaze-a-Sketch
npm start          # → http://localhost:8080   (uses python3's built-in server)
npm test           # unit tests: filter, regression, feature extraction
```

## Deploy (GitHub Pages)

The repository root *is* the site. In **Settings → Pages**, set **Source** to *Deploy from a branch*, choose
`main` and `/ (root)`. The site then lives at `https://<user>.github.io/Gaze-a-Sketch/`. All asset paths are relative,
and `.nojekyll` keeps GitHub from processing the files.

## Project layout

```text
index.html            page structure, SVG artwork for the toy, overlays
css/style.css         look & feel
js/main.js            app state machine, input sources, render loop
js/device.js          sizing, knobs, shake physics
js/ink.js             drawing layer, erase dissolve, PNG export
js/eyestrip.js        the eye-sensor window + camera-check preview
js/audio.js           optional synthesised scratch/rattle sounds
js/gaze/              tracker (camera + MediaPipe), features, calibration, regression, filters
vendor/mediapipe/     MediaPipe Tasks Vision (wasm), Face Landmarker model
tests/core.test.mjs   zero-dependency unit tests
```

## Credits & licenses

- Code: [Apache-2.0](LICENSE).
- [MediaPipe](https://github.com/google-ai-edge/mediapipe) Tasks Vision & Face Landmarker — Apache-2.0.
- Fonts: [Nunito](https://github.com/googlefonts/nunito) and [Pacifico](https://github.com/googlefonts/Pacifico) — SIL OFL 1.1.
- Full details in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- Etch A Sketch® is a trademark of its owner. Gaze-a-Sketch is an independent fan project, not affiliated with or
  endorsed by its makers.
