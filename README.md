<p align="center">
  <img src="assets/screenshot.jpg" width="860" alt="Gaze-a-Sketch: a red, widescreen sketch toy with a sailboat, sun and fish drawn on its grey screen">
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

## What you can do

- **Draw** — ten colors, a custom picker, a rainbow pen, four line weights, mirror and kaleidoscope symmetry.
- **Catch stars** — look at each star until its ring closes. It shows right away that the toy knows where you're looking,
  and each catch teaches the tracker a little more.
- **Trace shapes for a score** — twelve one-line outlines, Easy to Tricky, up to three stars each. Best results are kept.
- **Share it** — a link that draws it again for whoever opens it, a picture of your drawing inside the toy, or a
  time-lapse video.
- **Switch the lights off** — a night screen with glowing lines.
- **Play music with your eyes** — *Sound → Music* turns where you look into notes.
- **Draw on a phone or tablet** — use a finger, and shake the device to clear the screen.

## How to use it

1. Open the site and choose **Start with eye tracking** (or **Try it with my mouse**).
2. Allow the camera. Center your face in the oval — sit about an arm's length away with light on your face.
3. **Calibrate:** follow the dots with your eyes, keeping your head fairly still (13 dots, about 20 seconds). If the
   result is good, your first round of stars starts by itself.
4. Look around. The line never lifts — hold your gaze on the red **Shake** button for a moment (or press <kbd>E</kbd>) to erase.

Curious how good it got? *Tune → Check tracking accuracy* has you look at five dots that were not part of the
calibration, then shows a small map of where you looked and where it saw you looking.

Next time, on the same screen, you only look at one dot and carry on: the calibration (up to two weeks old) and your
last drawing are remembered.

### Making eye-drawing practical

Webcam gaze is noisy, so the app is built to make a noisy gaze draw something meaningful:

- **Pen speed** (*Pen* menu, <kbd>[</kbd> <kbd>]</kbd>): the stylus is deliberately slow — a slow pen averages out jitter and hides lag on older computers. Set it anywhere from "Crawl" to "Quick", separately for eyes and mouse.
- **Trace guide + magnet** (*Gallery → Trace*): a dotted outline appears and the pen is gently pulled along it. Scoring starts when the pen reaches the green dot. Magnet strength is adjustable, and you can turn it off.
- **Gallery:** twelve one-line drawings you can **Watch** draw themselves or **Trace**. They are *simulated*: a clean outline is walked by a pretend gaze with realistic jitter and drift, then pushed through this app's real smoothing and pen (`scripts/make-examples.mjs`) — so the wobble is authentic, but they are not recordings of a person.

### Accuracy options (*Tune*)

- **Precise calibration** (25 dots): after each calibration the app picks the best mapping by leave-one-out cross-validation; with enough dots a *curved* mapping can win, which captures the nonlinearity of eye-to-screen geometry near the edges.
- **High-detail camera (1080p):** more pixels on your irises (heavier on slow machines).
- **Slow computer?** Face tracking runs in a background thread, so the page and pen stay smooth while it works.
- **Drifting?** Press <kbd>R</kbd> and look at the dot, or click a spot while looking at it — every click teaches the tracker.
- **Stuttering?** *Tune → Light graphics* drops the costly screen effects. It switches itself on when frames stay slow.

### Playful controls

- **Stare at a knob:** the left knob changes color, the right knob changes line weight (clicking them works too).
- **Shake your head** to shake the toy — <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Z</kbd> (or the *Undo* button in the toast) brings the drawing back.
- **Wink** — or hold <kbd>Space</kbd> — to lift the pen. Looking away from the screen lifts it too.
- Shake it the classic way: drag the red frame and fling it, press <kbd>E</kbd>, or hold your gaze on **Shake**.
- The buttons on a game's result card work by looking at them.

| Key | Action |
| --- | --- |
| <kbd>E</kbd> | Shake the screen clean |
| <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>Z</kbd> | Undo the last shake |
| <kbd>P</kbd> / <kbd>G</kbd> | Open the Pen menu / the Gallery |
| <kbd>T</kbd> | Catch stars |
| <kbd>S</kbd> | Share: link, picture or time-lapse video |
| <kbd>1</kbd>–<kbd>0</kbd> | Pen color |
| <kbd>[</kbd> <kbd>]</kbd> | Slower / faster pen |
| <kbd>Space</kbd> (hold) | Lift the pen |
| <kbd>R</kbd> | Re-center: look at the dot to cancel slow drift |
| <kbd>C</kbd> | Run the full calibration again |
| <kbd>M</kbd> | Switch between eye tracking and mouse |
| <kbd>F</kbd> | Fullscreen |
| <kbd>H</kbd> | Help |
| <kbd>Esc</kbd> | Cancel a calibration, leave a game, stop a replay, close the Pen menu |

> Webcam gaze tracking is approximate — this is a toy, not a lab instrument. Accuracy depends on light, camera,
> distance, glasses and how still you sit. After calibrating, the app reports a cross-validated error estimate.

## Privacy

Everything runs in your browser. Camera frames are never recorded, stored or uploaded, and there are no analytics: the
page requests only its own files. So that you can pick up where you left off, your browser's local storage keeps your
calibration (numbers describing eye positions, no images), your current drawing and your best scores. *Tune* can forget
the calibration. Shared pictures and videos contain the toy and your drawing, never the camera. A shared link carries
the drawing itself, compressed, after the `#`, which browsers do not send to the server: nothing is uploaded.

## How it works

```text
webcam ─▶ MediaPipe Face Landmarker ─▶ eye features ─▶ calibrated regression ─▶ One-Euro filter ─▶ lazy-brush pen ─▶ ink
          (478 landmarks, iris,        (iris offset,    (13 or 25 dots, ridge   (de-jitter at     (slow, steady,
           blendshapes, head pose;      lid opening,     regression; model       rest, stay        optionally pulled
           runs in a Web Worker)        eyeLook scores,  chosen by CV)           responsive when   toward a guide)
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
- **Threading** (`js/gaze/detector.js`, `worker.js`): the face model runs off the main thread on the GPU, falling back
  to the main thread or the CPU where a browser can't do that.
- **Gestures** (`js/gaze/gestures.js`): a head-shake detector and a wink detector — small state machines, strict
  enough that scanning the screen or blinking doesn't trigger them, and unit-tested for exactly that.
- **The toy** (`js/ink.js`, `js/device.js`): the drawing is a list of colored, time-stamped strokes in normalised
  coordinates (so it survives resizes, Undo is trivial and it can be replayed), erased with a speckle dissolve, plus a
  damped-spring frame (`v -= v/5 + x/10`) for shaking. A phone's motion sensor pushes the same spring
  (`js/motion.js`), so a bump only wobbles it and a real shake erases.
- **Links** (`js/link.js`): lines are simplified, delta-coded and deflated into the URL, and replayed with their
  original timing. Anyone can write a link by hand, so decoding caps every size and rejects anything odd.
- **Offline** (`sw.js`, `manifest.webmanifest`): after the first visit the model (~18 MB) is served from the browser's
  cache, the app works without a network, and browsers that support it can install it.

## Run it locally

No build step — it's static files. Camera access works on `localhost` and `https`.

```bash
git clone https://github.com/QC20/Gaze-a-Sketch.git
cd Gaze-a-Sketch
npm start          # → http://localhost:8080   (uses python3's built-in server)
npm test           # unit tests: gaze maths, pen, gestures, games, storage, links, offline files
npm run examples   # regenerate the gallery drawings (js/examples/data.js)
```

Query parameters for debugging: `?nosw` (no service worker), `?worker=0` (track on the main thread),
`?delegate=cpu` (don't use the GPU).

## Deploy (GitHub Pages)

The repository root *is* the site. In **Settings → Pages**, set **Source** to *Deploy from a branch*, choose
`main` and `/ (root)`. The site then lives at `https://<user>.github.io/Gaze-a-Sketch/`. All asset paths are relative,
and `.nojekyll` keeps GitHub from processing the files.

Returning visitors get new app code straight away. Files under `vendor/` and `assets/fonts/` are served from their
cache, whose name in `sw.js` is a fingerprint of those files. New scripts go in the `SHELL` list there. `npm test`
checks both, tells you the new cache name when it changes, and runs on every push (`.github/workflows/test.yml`).

## Project layout

```text
index.html            page structure, SVG artwork for the toy, overlays, dialogs
css/style.css         look & feel, day and night
js/main.js            app state machine, input sources, render loop, replay, pen/gallery UI
js/device.js          sizing, knobs, shake physics
js/ink.js             colored-stroke drawing layer, symmetry, erase dissolve, PNG export
js/stylus.js          the pen: lazy brush + smoothing + speed cap (shared with the example generator)
js/guide.js           trace guide + magnet
js/activities.js      the two games (stars, scored tracing) and their result cards
js/pop.js             the star-catching game
js/challenge.js       trace scoring
js/share.js           share dialog: link, picture and time-lapse video
js/link.js            a drawing packed into a URL, and safely back out
js/motion.js          shake the phone, shake the toy
js/perf.js            notices slow frames and asks for lighter graphics
js/toy-render.js      draws the whole toy onto a canvas for sharing
js/store.js           what is remembered between visits (localStorage)
js/fx.js, peek.js     sparkles and bursts; the cartoon eyes that watch you
js/palette.js         pen colors and line weights
js/examples/          clean outlines (paths.js) and the generated gallery recordings (data.js)
js/eyestrip.js        the eye-sensor window + camera-check preview
js/audio.js           optional synthesised sound effects and music
js/gaze/              tracker (camera + worker), features, calibration, accuracy check, regression, filters, gestures
sw.js                 offline cache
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
