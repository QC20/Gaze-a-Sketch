/**
 * Gaze-a-Sketch - app orchestration.
 *
 * Phases:  intro -> loading -> camcheck -> calibrating -> play
 * Modes:   attract (landing-page demo) | eye | mouse
 *
 * Input sources all produce a target point on the drawing screen (0..1).
 * One render loop moves the stylus toward the target (with a speed limit, like
 * knobs you can only turn so fast), draws the line, spins the knobs, runs the
 * shake physics and erases when the toy is shaken.
 */
import { Device } from './device.js';
import { Ink } from './ink.js';
import { Sound } from './audio.js';
import { EyeStrip, FacePreview } from './eyestrip.js';
import { GazeTracker, TrackerError } from './gaze/tracker.js';
import { Calibrator } from './gaze/calibration.js';
import { OneEuro2D, approach, clamp } from './gaze/filters.js';
import { clientToScreen, screenToClient } from './gaze/coords.js';

const $ = (sel, root = document) => root.querySelector(sel);
const lerp = (a, b, t) => a + (b - a) * t;

/* ───────────────────────── preferences ───────────────────────── */
const PREF_KEY = 'gaze-a-sketch:v1';
const prefs = { sound: false, smooth: 0.78, weight: 0.5, showGaze: false, showEyes: true };
try {
  Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}'));
} catch {
  /* private mode etc. - fine */
}
const savePrefs = () => {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore */
  }
};

/* ───────────────────────── elements & core objects ───────────────────────── */
const els = {
  app: $('#app'),
  flow: $('#flow'),
  status: $('#status'),
  statusText: $('#statusText'),
  hint: $('#hint'),
  toast: $('#toast'),
  screen: $('#screen'),
  stylus: $('#stylus'),
  gazeDot: $('#gazeDot'),
  video: $('#cam'),
  calib: $('#calib'),
  calibDot: $('#calibDot'),
  calibTitle: $('#calibTitle'),
  calibSub: $('#calibSub'),
  calibCount: $('#calibCount'),
  loadBar: $('#loadBar'),
  loadText: $('#loadText'),
  camCanvas: $('#camCanvas'),
  camContinue: $('#camContinue'),
  camHelp: $('#camHelp'),
  checks: $('#checks'),
  errTitle: $('#errTitle'),
  errText: $('#errText'),
};

const device = new Device({
  fit: $('#fit'),
  frame: $('#deviceFrame'),
  root: $('#device'),
  knobL: $('.knob-left'),
  knobR: $('.knob-right'),
});
const ink = new Ink($('#ink'), els.screen);
const sound = new Sound();
const tracker = new GazeTracker(els.video);
const eyeStrip = new EyeStrip($('#eyeStrip'), $('#eyeWindow'), $('#eyeCaption'));
const facePreview = new FacePreview(els.camCanvas);
const filter = new OneEuro2D();

device.onLayout(() => {
  ink.resize();
  if (state.calibTarget) calibUI.dot(...state.calibTarget);
});

/* ───────────────────────── state ───────────────────────── */
const state = {
  phase: 'intro',
  mode: 'attract',
  model: null,
  pointer: null, // last mouse/touch position (client px)
  gazeScreen: null, // smoothed gaze in monitor px
  rawScreen: null,
  recent: [], // last few feature frames (for click-teaching)
  lastFace: 0,
  faceLost: false,
  calibTarget: null,
  abort: null,
  cameraOn: false,
  stableOk: 0,
  frameCount: 0,
  luma: 128,
  // render-loop state
  stylus: { u: 0.5, v: 0.5, speed: 0, angL: 0, angR: 0, hold: 0 },
  away: false,
  rawOutside: 0, // consecutive frames whose raw gaze fell outside the screen
  fadeAcc: 0,
  dissolving: false,
  lastShakeMove: 0,
  attractT0: performance.now(),
  attractShakeAt: performance.now(),
};

/* ───────────────────────── UI helpers ───────────────────────── */
function setStatus(tone, text) {
  els.status.dataset.tone = tone;
  els.statusText.textContent = text;
}

function setHint(html) {
  els.hint.innerHTML = html;
}

let toastTimer = 0;
function toast(msg, ms = 3200) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), ms);
}

function showPane(name) {
  els.flow.hidden = false;
  els.flow.classList.remove('leaving');
  for (const p of els.flow.querySelectorAll('[data-pane]')) p.hidden = p.dataset.pane !== name;
}

function hideFlow() {
  els.flow.classList.add('leaving');
  setTimeout(() => {
    if (els.flow.classList.contains('leaving')) els.flow.hidden = true;
  }, 360);
}

function setPhase(phase) {
  state.phase = phase;
  els.app.dataset.phase = phase;
  refreshChrome();
}

function setMode(mode) {
  state.mode = mode;
  els.app.dataset.mode = mode;
  const btn = $('[data-action="mode"]');
  btn.querySelector('[data-mode-label]').textContent = mode === 'mouse' ? 'Mouse' : 'Eyes';
  btn.querySelector('use').setAttribute('href', mode === 'mouse' ? '#i-mouse' : '#i-eye');
  refreshChrome();
}

/** Keep status pill / hint / eye-window in sync with phase, mode and tracking health. */
function refreshChrome() {
  const { phase, mode, faceLost } = state;
  els.app.dataset.lost = String(phase === 'play' && mode === 'eye' && faceLost);
  if (phase === 'intro') {
    setStatus('idle', 'Demo');
    setHint('');
  } else if (phase === 'loading') {
    setStatus('busy', 'Loading tracker…');
  } else if (phase === 'camcheck') {
    setStatus('busy', 'Finding your face…');
  } else if (phase === 'calibrating') {
    setStatus('busy', 'Calibrating…');
    setHint('');
  } else if (mode === 'mouse') {
    setStatus('idle', 'Mouse mode');
    setHint('Move your mouse over the screen to draw. <b>Drag the red frame</b> to shake it clean.');
  } else if (faceLost) {
    setStatus('warn', 'Can’t see you');
    setHint('<b>I can’t see your face</b> — move back into the camera’s view.');
  } else {
    setStatus('ok', 'Eye tracking');
    setHint('Look around the screen — the stylus follows your gaze. Hold your gaze on <b>Shake</b> (or press <kbd>E</kbd>) to erase.');
  }
  if (phase === 'play' && mode === 'eye') eyeStrip.set(faceLost ? 'warn' : 'ok', faceLost ? 'no face' : 'tracking');
  else if (state.cameraOn) eyeStrip.set('busy', phase === 'calibrating' ? 'calibrating' : 'looking…');
  else eyeStrip.set('off', phase === 'loading' ? 'loading' : 'camera off');
}

/* ───────────────────────── drawing loop ───────────────────────── */
const KNOB_TURNS = 2.2; // knob turns to cross the screen once

function attractUV(t) {
  const a = t * 0.9;
  return [
    0.5 + 0.41 * Math.sin(a + 0.8 * Math.sin(a * 0.23)),
    0.5 + 0.39 * Math.sin(a * 1.37 + 1.1 + 0.6 * Math.sin(a * 0.17)),
  ];
}

/**
 * Is a client-space point clearly off the drawing screen? A small margin still counts as "on" so the
 * stylus can be pinned to the border (edges and corners stay reachable despite tracking error).
 */
function isOutside(x, y, rect) {
  const mx = rect.width * 0.09;
  const my = rect.width * 0.06;
  return x < rect.left - mx || x > rect.left + rect.width + mx || y < rect.top - my || y > rect.top + rect.height + my;
}

/** Where does the active input want the stylus? Returns [u, v] or null (hold still). */
function targetUV(now, rect) {
  if (state.phase === 'intro') return attractUV((now - state.attractT0) / 1000);
  if (state.phase !== 'play') return null;
  if (state.mode === 'mouse') {
    const p = state.pointer;
    if (!p) return null;
    return [clamp((p.x - rect.left) / rect.width, 0, 1), clamp((p.y - rect.top) / rect.height, 0, 1)];
  }
  if (state.mode === 'eye' && state.gazeScreen && !state.faceLost) {
    const c = screenToClient(state.gazeScreen.x, state.gazeScreen.y);
    // Looking clearly away (toolbar, knobs, another window)? Lift the pen. The *raw* gaze is checked
    // too because it jumps instantly, whereas the smoothed gaze lags and would first sweep across
    // the drawing on its way out.
    if (state.rawOutside >= 1 || isOutside(c.x, c.y, rect)) return null;
    return [clamp((c.x - rect.left) / rect.width, 0, 1), clamp((c.y - rect.top) / rect.height, 0, 1)];
  }
  return null;
}

const dwell = { el: null, t: 0, fired: false };
const DWELL_SECONDS = 1.4;

function updateDwell(dt) {
  let el = null;
  if (state.phase === 'play' && state.mode === 'eye' && !state.faceLost && state.gazeScreen) {
    const c = screenToClient(state.gazeScreen.x, state.gazeScreen.y);
    el = document.elementFromPoint(c.x, c.y)?.closest?.('[data-dwell]') ?? null;
  }
  if (el !== dwell.el) {
    dwell.el?.style.setProperty('--dwell', 0);
    Object.assign(dwell, { el, t: 0, fired: false });
  }
  if (!el || dwell.fired) return;
  dwell.t += dt;
  el.style.setProperty('--dwell', Math.min(1, dwell.t / DWELL_SECONDS));
  if (dwell.t >= DWELL_SECONDS) {
    dwell.fired = true;
    el.style.setProperty('--dwell', 0);
    act(el.dataset.action);
  }
}

let lastT = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
  lastT = now;

  /* shake physics + erasing */
  const moved = device.update(dt);
  const shaking = device.shaking || moved > 9;
  if (shaking) {
    if (!state.dissolving) {
      state.dissolving = true;
      state.fadeAcc = 0;
      ink.beginDissolve();
    }
    const s = device.shaking ? 0.2 : 0.14;
    ink.fadeStep(s);
    state.fadeAcc += s;
    state.lastShakeMove = now;
  } else if (state.dissolving && now - state.lastShakeMove > 140) {
    state.dissolving = false;
    if (state.fadeAcc > 1) ink.clear(); // shaken properly -> wipe the last specks
  }

  /* stylus */
  const rect = device.screenRect();
  const W = ink.w;
  const H = ink.h;
  const st = state.stylus;
  const tgt = state.phase === 'calibrating' ? null : targetUV(now, rect);
  const eyePlay = state.phase === 'play' && state.mode === 'eye';
  if (tgt && eyePlay && st.hold > 0.4) {
    // Back after looking away: jump to the new spot with the pen up, so no long connecting line.
    const ju = tgt[0] - st.u;
    const jv = tgt[1] - st.v;
    const degPerPx = (360 * KNOB_TURNS) / W;
    st.angL += ju * W * degPerPx;
    st.angR -= jv * H * degPerPx;
    st.u = tgt[0];
    st.v = tgt[1];
    ink.penUp();
  }
  st.hold = tgt || !eyePlay ? 0 : st.hold + dt;
  const away = eyePlay && !state.faceLost && st.hold > 0.15;
  if (away !== state.away) {
    state.away = away;
    els.app.dataset.away = String(away);
  }
  if (tgt) {
    const attract = state.phase === 'intro';
    const rate = attract ? 9 : state.mode === 'mouse' ? 26 : 15;
    const cap = attract ? 0.5 : state.mode === 'mouse' ? 7 : 2.4; // screen-widths per second

    // "Lazy brush" stabiliser for noisy gaze: the stylus only moves once the target is farther
    // than a small radius away, then gets pulled along on that short leash. Staring at a point
    // therefore draws a clean stop instead of a tangle of jitter.
    let [gu, gv] = tgt;
    if (state.mode === 'eye' && !attract) {
      const lazy = lerp(1.5, 0.014 * W, prefs.smooth);
      const dx = (gu - st.u) * W;
      const dy = (gv - st.v) * H;
      const d = Math.hypot(dx, dy);
      const k = d <= lazy ? 0 : (d - lazy) / d;
      gu = st.u + (gu - st.u) * k;
      gv = st.v + (gv - st.v) * k;
    }

    let du = approach(st.u, gu, rate, dt) - st.u;
    let dv = approach(st.v, gv, rate, dt) - st.v;
    const dist = Math.hypot(du * W, dv * H);
    const maxd = cap * W * dt;
    if (dist > maxd) {
      du *= maxd / dist;
      dv *= maxd / dist;
    }
    st.u = clamp(st.u + du, 0, 1);
    st.v = clamp(st.v + dv, 0, 1);
    st.speed += (Math.hypot(du * W, dv * H) / dt - st.speed) * 0.2;
    if (!state.dissolving && !shaking) ink.lineTo(st.u, st.v);

    // knobs: left = horizontal, right = vertical; same px-per-turn on both
    const degPerPx = (360 * KNOB_TURNS) / W;
    st.angL += du * W * degPerPx;
    st.angR -= dv * H * degPerPx;
    device.setKnobs(st.angL, st.angR);
  } else {
    st.speed *= 0.8;
  }
  els.stylus.style.transform = `translate(${(st.u * W).toFixed(2)}px, ${(st.v * H).toFixed(2)}px)`;

  if (prefs.showGaze && state.gazeScreen && state.mode === 'eye') {
    const c = screenToClient(state.rawScreen?.x ?? state.gazeScreen.x, state.rawScreen?.y ?? state.gazeScreen.y);
    els.gazeDot.hidden = false;
    els.gazeDot.style.transform = `translate(${c.x - rect.left}px, ${c.y - rect.top}px)`;
  } else if (!els.gazeDot.hidden) {
    els.gazeDot.hidden = true;
  }

  updateDwell(dt);
  sound.update(st.speed, device.speed);

  /* landing demo: keep the screen tidy */
  if (state.phase === 'intro' && now - state.attractShakeAt > 26000) {
    state.attractShakeAt = now;
    device.shake();
  }
}

/* ───────────────────────── actions ───────────────────────── */
function act(name) {
  switch (name) {
    case 'shake': return doShake();
    case 'recenter': return doRecenter();
    case 'calibrate': return runCalibration();
    case 'mode': return toggleMode();
    case 'save': return doSave();
    case 'sound': return toggleSound();
    case 'fullscreen': return toggleFullscreen();
    case 'settings': return $('#settings').showModal();
    case 'help': return $('#help').showModal();
    default: return undefined;
  }
}

function doShake() {
  if (state.phase === 'calibrating') return;
  return device.shake();
}

async function doSave() {
  if (ink.isEmpty) return toast('Nothing to save yet — draw something first!');
  const blob = await ink.exportPNG();
  const a = document.createElement('a');
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  a.download = `gaze-a-sketch-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.png`;
  a.href = URL.createObjectURL(blob);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Saved your drawing.', 1800);
}

async function toggleSound(force) {
  const on = force ?? !sound.enabled;
  if (on) {
    if (!(await sound.enable())) return toast('Sound isn’t available in this browser.');
  } else {
    sound.disable();
  }
  prefs.sound = on;
  savePrefs();
  const btn = $('[data-action="sound"]');
  btn.setAttribute('aria-pressed', String(on));
  btn.querySelector('use').setAttribute('href', on ? '#i-sound' : '#i-mute');
  btn.querySelector('[data-sound-label]').textContent = on ? 'Sound on' : 'Sound';
}

function toggleFullscreen() {
  const d = document;
  if (d.fullscreenElement || d.webkitFullscreenElement) return (d.exitFullscreen || d.webkitExitFullscreen).call(d);
  const el = d.documentElement;
  return (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
}

function toggleMode() {
  if (state.phase === 'calibrating' || state.phase === 'loading') return;
  if (state.mode === 'eye') return useMouse();
  return startEye();
}

/* ───────────────────────── mouse mode ───────────────────────── */
async function useMouse() {
  if (prefs.sound && !sound.enabled) toggleSound(true);
  state.abort?.abort();
  tracker.stopCamera();
  state.cameraOn = false;
  state.faceLost = false;
  els.calib.hidden = true;
  const wasIntro = state.phase === 'intro' || state.phase === 'loading' || state.phase === 'camcheck';
  hideFlow();
  setMode('mouse');
  setPhase('play');
  if (wasIntro) device.shake(); // wipe the demo scribble
  toast('Mouse mode — move over the screen to draw.', 2200);
}

/* ───────────────────────── eye mode: onboarding ───────────────────────── */
async function startEye() {
  if (prefs.sound && !sound.enabled) toggleSound(true); // a click is the user gesture browsers require
  const fromIntro = state.phase === 'intro';
  setMode('eye');
  setPhase('loading');
  showPane('loading');
  setLoad(0);
  if (fromIntro) device.shake();
  try {
    await Promise.all([tracker.loadModel(setLoad), tracker.startCamera()]);
  } catch (e) {
    return showError(e);
  }
  state.cameraOn = true;
  state.stableOk = 0;
  tracker.start();
  setPhase('camcheck');
  showPane('camcheck');
  updateChecks({ face: 'idle', light: 'idle', dist: 'idle' });
  els.camContinue.disabled = true;
}

function setLoad(p) {
  els.loadBar.style.setProperty('--p', p);
  els.loadBar.parentElement.setAttribute('aria-valuenow', String(Math.round(p * 100)));
  els.loadText.textContent =
    p < 1
      ? `Allow the camera when your browser asks. Downloading the tracking model (~18 MB, cached after the first visit) — ${Math.round(p * 100)}%`
      : 'Starting the camera…';
}

function showError(e) {
  console.error('[gaze]', e);
  const kind = e instanceof TrackerError ? e.kind : 'model';
  const copy = {
    denied: ['Camera access is blocked', 'Allow camera access for this site (look for the camera or lock icon in your address bar), then try again. Your video never leaves your device.'],
    nocamera: ['No camera found', 'I couldn’t find a webcam. Plug one in, or try Gaze-a-Sketch with your mouse instead.'],
    busy: ['Can’t start the camera', 'Another app (a video call, for instance) may be using it. Close it and try again.'],
    insecure: ['Camera needs a secure page', 'Browsers only allow camera access on https:// pages or localhost.'],
    unsupported: ['This browser can’t do eye tracking', 'Try a recent Chrome, Edge, Safari or Firefox on a laptop or desktop — or use your mouse.'],
    model: ['Couldn’t load the tracking model', 'Check your connection and try again. (The model is ~18 MB; it’s cached after the first load.)'],
  }[kind] ?? ['Something went wrong', e?.message ?? 'Please try again.'];
  els.errTitle.textContent = copy[0];
  els.errText.textContent = copy[1];
  tracker.stopCamera();
  state.cameraOn = false;
  setPhase('intro');
  setMode('attract');
  showPane('error');
}

/** Camera-check helpers */
function updateChecks(states) {
  for (const [k, v] of Object.entries(states)) {
    const li = els.checks.querySelector(`[data-check="${k}"]`);
    if (li) li.dataset.state = v;
  }
}

function checkCamera(frame) {
  facePreview.update(frame, els.video);
  state.frameCount++;
  let msg = 'Center your face in the oval. Sit about an arm’s length from the screen, with light on your face (not behind you).';
  const cs = { face: 'bad', light: 'idle', dist: 'idle' };
  let ok = false;
  if (frame.face) {
    cs.face = 'ok';
    if (state.frameCount % 5 === 0) state.luma = tracker.faceLuma(frame.lm);
    const ipd = Math.hypot(frame.iris.right[0] - frame.iris.left[0], frame.iris.right[1] - frame.iris.left[1]) / frame.W;
    cs.light = state.luma < 65 || state.luma > 225 ? 'bad' : 'ok';
    cs.dist = ipd < 0.052 || ipd > 0.17 ? 'bad' : 'ok';
    if (cs.light === 'bad') msg = state.luma < 65 ? 'It’s a bit dark. Face a window or lamp so light falls on your face.' : 'Your face is washed out — reduce glare or move away from the bright light.';
    else if (cs.dist === 'bad') msg = ipd < 0.052 ? 'Move a little closer to the screen.' : 'Move back a little — you’re very close.';
    else msg = 'Looking good — hold still for a second…';
    ok = cs.face === 'ok' && cs.light === 'ok' && cs.dist === 'ok';
  } else {
    msg = 'I can’t see a face yet. Center yourself in the oval and make sure nothing covers the camera.';
  }
  updateChecks(cs);
  els.camHelp.textContent = msg;
  els.camContinue.disabled = !frame.face;
  $('.cam-preview').toggleAttribute('data-ok', ok);
  state.stableOk = ok ? state.stableOk + 1 : 0;
  if (state.stableOk > 40) finishCamcheck(); // ~1.3 s of everything-good
}

function finishCamcheck() {
  if (state.phase !== 'camcheck') return;
  state.stableOk = 0;
  hideFlow();
  if (state.model?.ready) {
    setPhase('play');
    filter.reset();
    toast('Welcome back — your calibration is still loaded. Press C to redo it.', 3000);
  } else {
    runCalibration();
  }
}

/* ───────────────────────── calibration ───────────────────────── */
const calibUI = {
  dot(u, v) {
    state.calibTarget = [u, v];
    const r = device.screenRect();
    els.calibDot.style.transform = `translate(${r.left + u * r.width}px, ${r.top + v * r.height}px)`;
  },
  progress(p) {
    els.calibDot.style.setProperty('--p', p);
  },
  step(i, n) {
    els.calibCount.textContent = n > 1 ? `${i + 1} / ${n}` : 'hold still';
  },
  paused(b) {
    els.calibDot.toggleAttribute('data-paused', b);
    if (b) els.calibTitle.textContent = 'I can’t see your face — look at the camera';
    else els.calibTitle.textContent = state.calibTitle;
  },
  retry() {
    toast('Let’s try that dot once more…', 1500);
  },
  done(i) {
    sound.tick(520 + i * 45);
  },
};
const calibrator = new Calibrator({ tracker, getRect: () => device.screenRect(), ui: calibUI });

function openCalibOverlay(title, sub) {
  state.calibTitle = title;
  els.calibTitle.textContent = title;
  els.calibSub.firstChild.textContent = sub;
  els.calib.hidden = false;
  els.calibDot.style.transition = 'none';
  calibUI.dot(0.5, 0.5);
  els.calibDot.style.setProperty('--p', 0);
  requestAnimationFrame(() => (els.calibDot.style.transition = ''));
}

async function runCalibration() {
  if (state.phase === 'calibrating' || !tracker.hasCamera) {
    if (!tracker.hasCamera) return startEye();
    return;
  }
  setPhase('calibrating');
  openCalibOverlay('Follow the dot with your eyes', 'Keep your head still · ');
  state.abort = new AbortController();
  try {
    const { model, cv } = await calibrator.run(state.abort.signal);
    state.model = model;
    filter.reset();
    state.gazeScreen = null;
    state.recent = [];
    els.calib.hidden = true;
    state.calibTarget = null;
    setPhase('play');
    reportQuality(cv);
  } catch (e) {
    els.calib.hidden = true;
    state.calibTarget = null;
    if (e.name === 'AbortError') {
      if (state.model) setPhase('play');
      else return useMouse();
    } else {
      console.warn('[gaze] calibration failed', e);
      toast(e.message || 'Calibration failed.', 4500);
      if (state.model) {
        setPhase('play');
      } else {
        setPhase('camcheck');
        showPane('camcheck');
      }
    }
  }
}

function reportQuality(cv) {
  const rel = cv.rms / device.screenRect().width;
  console.info(`[gaze] calibration cross-validated error ≈ ${Math.round(cv.rms)}px (${(rel * 100).toFixed(1)}% of screen width), worst ${Math.round(cv.max)}px, ${tracker.delegate} @ ${tracker.fps.toFixed(0)}fps, ${tracker.inferMs.toFixed(1)}ms/frame`);
  if (rel <= 0.06) toast(`Calibrated — tracking looks sharp (≈ ±${Math.round(cv.rms)} px). Draw away!`, 3800);
  else if (rel <= 0.11) toast(`Calibrated (≈ ±${Math.round(cv.rms)} px). Steady light and a still head make it sharper.`, 4400);
  else toast(`Calibrated, but tracking is rough (≈ ±${Math.round(cv.rms)} px). Better light helps — press C to redo it.`, 5500);
}

async function doRecenter() {
  if (state.phase !== 'play' || state.mode !== 'eye' || !state.model?.ready) return;
  setPhase('calibrating');
  openCalibOverlay('Look at the dot', 'Fixing drift · ');
  state.abort = new AbortController();
  try {
    await calibrator.recenter(state.model, state.abort.signal);
    filter.reset();
    state.gazeScreen = null;
    toast('Re-centerd ✓', 1500);
  } catch (e) {
    if (e.name !== 'AbortError') toast(e.message || 'Couldn’t re-center.', 3500);
  } finally {
    els.calib.hidden = true;
    state.calibTarget = null;
    setPhase('play');
  }
}

/* ───────────────────────── tracker frames ───────────────────────── */
tracker.subscribe((frame) => {
  if (frame.error) {
    showError(new TrackerError('model', 'The eye tracker stopped working.', frame.error));
    return;
  }
  if (frame.ended) {
    toast('The camera stopped. Switching to mouse mode.', 4000);
    useMouse();
    return;
  }
  if (state.cameraOn && state.phase !== 'camcheck') eyeStrip.update(frame, els.video);
  if (state.phase === 'camcheck') {
    eyeStrip.update(frame, els.video);
    checkCamera(frame);
    return;
  }

  const now = performance.now();
  if (!frame.face) {
    if (state.phase === 'play' && now - state.lastFace > 500 && !state.faceLost) {
      state.faceLost = true;
      refreshChrome();
    }
    return;
  }
  if (state.faceLost) {
    state.faceLost = false;
    if (now - state.lastFace > 2500) filter.reset();
    refreshChrome();
  }
  state.lastFace = now;

  if (state.phase !== 'play' || state.mode !== 'eye' || !state.model?.ready || frame.blink) return;
  state.recent.push(frame.f);
  if (state.recent.length > 10) state.recent.shift();
  const p = state.model.predict(frame.f);
  state.rawScreen = p;
  state.gazeScreen = filter.filter(p.x, p.y, frame.t);
  const rc = screenToClient(p.x, p.y);
  state.rawOutside = isOutside(rc.x, rc.y, device.screenRect()) ? state.rawOutside + 1 : 0;
});

/* ───────────────────────── input listeners ───────────────────────── */
window.addEventListener(
  'pointermove',
  (e) => {
    state.pointer = { x: e.clientX, y: e.clientY };
  },
  { passive: true },
);

// Every click on the screen while you look at it teaches the tracker (WebGazer-style).
els.screen.addEventListener('pointerdown', (e) => {
  if (state.phase !== 'play' || state.mode !== 'eye' || !state.model?.ready) return;
  if (e.pointerType !== 'mouse' || e.button !== 0 || state.recent.length < 4) return;
  const s = clientToScreen(e.clientX, e.clientY);
  const g = state.gazeScreen;
  if (g && Math.hypot(g.x - s.x, g.y - s.y) > device.screenRect().width * 0.5) {
    toast('That click was far from where I think you’re looking, so I ignored it.', 2600);
    return;
  }
  if (state.model.addClickSample(state.recent.slice(-8), s.x, s.y)) toast('Thanks — the tracker learned from that click ✓', 1600);
});

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (btn && !btn.hasAttribute('data-dwell-only')) act(btn.dataset.action);
});

$('#startEye').addEventListener('click', startEye);
$('#startMouse').addEventListener('click', useMouse);
$('#camContinue').addEventListener('click', finishCamcheck);
$('#camCancel').addEventListener('click', useMouse);
$('#errRetry').addEventListener('click', startEye);
$('#errMouse').addEventListener('click', useMouse);
$('#calibCancel').addEventListener('click', () => state.abort?.abort());

window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select')) return;
  if (document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') return void state.abort?.abort();
  if (state.phase === 'intro' || state.phase === 'loading' || state.phase === 'camcheck') return;
  const map = { e: 'shake', r: 'recenter', c: 'calibrate', m: 'mode', s: 'save', f: 'fullscreen', '?': 'help', h: 'help' };
  if (map[k]) {
    e.preventDefault();
    act(map[k]);
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) tracker.stop();
  else if (state.cameraOn) tracker.start();
});

/* ───────────────────────── settings dialog ───────────────────────── */
function applySmoothing() {
  filter.minCutoff = lerp(2.0, 0.6, prefs.smooth);
  filter.beta = lerp(0.003, 0.0008, prefs.smooth);
  $('#smoothVal').textContent = prefs.smooth < 0.34 ? 'Snappy' : prefs.smooth < 0.67 ? 'Balanced' : 'Steady';
}
function applyWeight() {
  ink.setWeight(prefs.weight);
  $('#weightVal').textContent = prefs.weight < 0.34 ? 'Fine' : prefs.weight < 0.67 ? 'Medium' : 'Bold';
}

$('#smooth').value = Math.round(prefs.smooth * 100);
$('#weight').value = Math.round(prefs.weight * 100);
$('#showGaze').checked = prefs.showGaze;
$('#showEyes').checked = prefs.showEyes;
$('#smooth').addEventListener('input', (e) => ((prefs.smooth = e.target.value / 100), applySmoothing(), savePrefs()));
$('#weight').addEventListener('input', (e) => ((prefs.weight = e.target.value / 100), applyWeight(), savePrefs()));
$('#showGaze').addEventListener('change', (e) => ((prefs.showGaze = e.target.checked), savePrefs()));
$('#showEyes').addEventListener('change', (e) => ((prefs.showEyes = e.target.checked), eyeStrip.setVisible(prefs.showEyes), savePrefs()));
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => e.target === d && d.close()); // click the backdrop to dismiss
}

/* ───────────────────────── boot ───────────────────────── */
applySmoothing();
applyWeight();
eyeStrip.setVisible(prefs.showEyes);
ink.resize();
setMode('attract');
setPhase('intro');
showPane('intro');
if (!navigator.mediaDevices?.getUserMedia || !window.isSecureContext) {
  const note = document.createElement('p');
  note.className = 'lede small';
  note.textContent = !window.isSecureContext ? 'Eye tracking needs a secure (https) page — you can still try the mouse.' : 'This browser can’t access a camera — you can still try the mouse.';
  $('[data-pane="intro"] .actions').after(note);
  $('#startEye').disabled = true;
}
requestAnimationFrame(frame);

/** Handle for debugging & the automated browser tests. */
export const app = { state, device, ink, tracker, filter, eyeStrip, calibUI, sound, prefs, startEye, useMouse, runCalibration, doShake, targetUV };
window.gazeASketch = app;
