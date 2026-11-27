<p align="center">
  <img src="assets/screenshot.jpg" width="860" alt="Gaze-a-Sketch: a red, widescreen sketch toy with an eye drawn on its grey screen">
</p>

<h1 align="center">Gaze-a-Sketch</h1>

<p align="center">
  <b>Draw with your eyes.</b><br>
  A widescreen, shake-to-erase sketch toy whose stylus follows your gaze — using nothing but your webcam.
</p>

<p align="center">
  <a href="https:// qc20.github.io/Gaze-a-Sketch/"><b>▶ Try it live</b></a>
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
2. Allow the camera. Center your face in the oval — sit about an arm's length away with light on your face.
3. **Calibrate:** follow the dots with your eyes, keeping your head fairly still (13 dots, about 20 seconds).
4. Look around. The line never lifts — hold your gaze on the red **Shake** button for a moment (or press <kbd>E</kbd>) to erase.

### Making eye-drawing practical

Webcam gaze is noisy, so the app is built to make a noisy gaze draw something meaningful:

- **Pen speed** (*Pen* menu, <kbd>[</kbd> <kbd>]</kbd>): the stylus starts about 3× slower than it first did, on purpose — a slow pen averages out jitter and hides lag on older computers. Set it anywhere from "Crawl" to "Quick", separately for eyes and mouse.
- **Trace guide + magnet** (*Gallery → Trace*): a dotted outline appears and the pen is gently pulled along it. Staying within ~50 px of a shape is easy even with noisy gaze; the magnet turns that into a clean line. Strength is adjustable.
- **Colors, weight, symmetry** (*Pen* menu): ten colors, a custom picker, a rainbow pen, four line weights, and mirror / kaleidoscope drawing. Press <kbd>1</kbd>–<kbd>0</kbd> for the palette.
- **Gallery:** nine one-line drawings you can **Watch** draw themselves or **Trace**. They are *simulated*: a clean outline is walked by a pretend gaze with realistic jitter and drift, then pushed through this app's real smoothing and pen (`scripts/make-examples.mjs`) — so the wobble is authentic, but they are not recordings of a person.

### Accuracy options (*Tune*)

- **Precise calibration** (25 dots): after each calibration the app picks the best mapping by leave-one-out cross-validation; with enough dots a *curved* mapping can win, which captures the nonlinearity of eye-to-screen geometry near the edges.
- **High-detail camera (1080p):** more pixels on your irises (heavier on slow machines).
- **Slow computer?** Tracking automatically skips frames so the page and pen stay smooth.
- **Drifting?** Press <kbd>R</kbd> and look at the dot, or click a spot while looking at it — every click teaches the tracker.

### Playful controls

- **Stare at a knob:** the left knob changes color, the right knob changes line weight (clicking them works too).
- **Shake your head** to shake the toy — <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Z</kbd> (or the *Undo* button in the toast) brings the drawing back.
- **Wink** — or hold <kbd>Space</kbd> — to lift the pen. Looking away from the screen lifts it too.
- Shake it the classic way: drag the red frame and fling it, press <kbd>E</kbd>, or hold your gaze on **Shake**.

| Key | Action |
| --- | --- |
| <kbd>E</kbd> | Shake the screen clean |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Z</kbd> | Undo the last shake |
| <kbd>P</kbd> / <kbd>G</kbd> | Open the Pen menu / the Gallery |
| <kbd>1</kbd>–<kbd>0</kbd> | Pen color |
| <kbd>[</kbd> <kbd>]</kbd> | Slower / faster pen |
| <kbd>Space</kbd> (hold) | Lift the pen |
| <kbd>R</kbd> | Re-center: look at the dot to cancel slow drift |
| <kbd>C</kbd> | Run the full calibration again |
| <kbd>M</kbd> | Switch between eye tracking and mouse |
| <kbd>S</kbd> | Save the drawing as a PNG |
| <kbd>F</kbd> | Fullscreen |
| <kbd>Esc</kbd> | Cancel a calibration, stop a replay, close the Pen menu |

> Webcam gaze tracking is approximate — this is a toy, not a lab instrument. Accuracy depends on light, camera,
> distance, glasses and how still you sit. After calibrating, the app reports a cross-validated error estimate.

## How it works

```text
webcam ─▶ MediaPipe Face Landmarker ─▶ eye features ─▶ calibrated regression ─▶ One-Euro filter ─▶ lazy-brush pen ─▶ ink
          (478 landmarks, iris,        (iris offset,    (13 or 25 dots, ridge   (de-jitter at     (slow, steady,
           blendshapes, head pose)      lid opening,     regression; model       rest, stay        optionally pulled
                                        eyeLook scores,  chosen by CV)           responsive when   toward a guide)
                                        head direction)                          you look away)
```

- **Features** (`js/gaze/features.js`): iris position relative to each eye's contour and lids, how open the eye is, the
  model's `eyeLook{In,Out,Up,Down}` blendshapes, and the head's facing direction.
- **Calibration** (`js/gaze/calibration.js`, `model.js`): a ridge regression maps features → screen point. Primary
  features are barely regularised, cross-terms and head pose are penalised, and head pose uses fixed scales so a
  motionless head during calibration can't make later head movement explode. Leave-one-target-out cross-validation
  gives the accuracy estimate *and* chooses between a linear and a curved model. It's stored in *monitor*
  coordinates, so resizing the window or going fullscreen doesn't invalidate it.
- **Smoothing** (`js/gaze/filters.js`, `js/stylus.js`): a [One Euro filter](https://gery.casiez.net/1euro/) (steady when
  you fixate, quick when you look elsewhere), then a "lazy brush" so staring at a point draws a clean stop, then a
  slow, speed-capped pen.
- **Gestures** (`js/gaze/gestures.js`): a head-shake detector and a wink detector — small state machines, strict
  enough that scanning the screen or blinking doesn't trigger them, and unit-tested for exactly that.
- **The toy** (`js/ink.js`, `js/device.js`): the drawing is a list of colored strokes in normalised coordinates (so it
  survives resizes and Undo is trivial), erased with a speckle dissolve, plus a damped-spring frame (`v -= v/5 + x/10`)
  for shaking.
- **Everything is local.** The model and WebAssembly runtime are vendored in `vendor/mediapipe/`; the page makes no
  network requests besides its own files, and there are no analytics.

## Run it locally

No build step — it's static files. Camera access works on `localhost` and `https`.

```bash
git clone https://github.com/QC20/Gaze-a-Sketch.git
cd Gaze-a-Sketch
npm start          # → http://localhost:8080   (uses python3's built-in server)
npm test           # unit tests: filter, regression + model selection, pen speed, gestures, features
npm run examples   # regenerate the gallery drawings (js/examples/data.js)
```

## Deploy (GitHub Pages)

The repository root *is* the site. In **Settings → Pages**, set **Source** to *Deploy from a branch*, choose
`main` and `/ (root)`. The site then lives at `https://<user>.github.io/Gaze-a-Sketch/`. All asset paths are relative,
and `.nojekyll` keeps GitHub from processing the files.

## Project layout

```text
index.html            page structure, SVG artwork for the toy, overlays, dialogs
css/style.css         look & feel
js/main.js            app state machine, input sources, render loop, replay, pen/gallery UI
js/device.js          sizing, knobs, shake physics
js/ink.js             colored-stroke drawing layer, symmetry, erase dissolve, PNG export
js/stylus.js          the pen: lazy brush + smoothing + speed cap (shared with the example generator)
js/guide.js           trace guide + magnet
js/palette.js         pen colors and line weights
js/examples/          clean outlines (paths.js) and the generated gallery recordings (data.js)
js/eyestrip.js        the eye-sensor window + camera-check preview
js/audio.js           optional synthesised scratch/rattle sounds
js/gaze/              tracker (camera + MediaPipe), features, calibration, regression, filters, gestures
scripts/              make-examples.mjs generates the gallery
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
