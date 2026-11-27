/**
 * Gaze-a-Sketch - app orchestration.
 *
 * Phases:  intro -> loading -> camcheck -> calibrating -> play
 * Modes:   eye | mouse   (the landing page "demo" is just the gallery replaying itself)
 *
 * Input sources all produce a target point on the drawing screen (0..1). One render loop moves the
 * stylus toward it (js/stylus.js: lazy brush + smoothing + a speed cap, like knobs you can only turn
 * so fast), draws the line, spins the knobs, runs the shake physics and erases when the toy is shaken.
 * Gallery drawings are replayed through the same stylus/ink/knob path, so they look like the real thing.
 */
import { Device } from './device.js';
import { Ink, DEFAULT_COLOR } from './ink.js';
import { Guide } from './guide.js';
import { Sound } from './audio.js';
import { EyeStrip, FacePreview } from './eyestrip.js';
import { GazeTracker, TrackerError } from './gaze/tracker.js';
import { Calibrator } from './gaze/calibration.js';
import { OneEuro2D, approach, clamp } from './gaze/filters.js';
import { clientToScreen, screenToClient } from './gaze/coords.js';
import { HeadShakeDetector, WinkDetector } from './gaze/gestures.js';
import { followStep, penConfig, lazyRadius, DEFAULT_SPEED, speedToSlider, sliderToSpeed } from './stylus.js';
import { PALETTE, WEIGHTS } from './palette.js';
import { EXAMPLES, FPS as EX_FPS } from './examples/data.js';
import { guideFor } from './examples/paths.js';

const $ = (sel, root = document) => root.querySelector(sel);
const lerp = (a, b, t) => a + (b - a) * t;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/* ───────────────────────── preferences ───────────────────────── */
const PREF_KEY = 'gaze-a-sketch:v1';
const prefs = {
  sound: false,
  smooth: 0.78, // gaze smoothing 0 (snappy) .. 1 (steady)
  weight: 0.45,
  color: DEFAULT_COLOR,
  rainbow: false,
  speed: { ...DEFAULT_SPEED }, // pen-speed multiplier per input mode
  symmetry: 'off',
  assist: 0.6, // trace-magnet strength
  calib: 'standard',
  hd: false,
  gestures: true,
  showGaze: false,
  showEyes: true,
};
try {
  const saved = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
  Object.assign(prefs, saved);
  prefs.speed = { ...DEFAULT_SPEED, ...(saved.speed ?? {}) };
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
  chips: $('#chips'),
  toast: $('#toast'),
  toastText: $('#toastText'),
  toastAction: $('#toastAction'),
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
  penPop: $('#penPop'),
  penBtn: $('[data-action="pen"]'),
};

const device = new Device({
  fit: $('#fit'),
  frame: $('#deviceFrame'),
  root: $('#device'),
  knobL: $('.knob-left'),
  knobR: $('.knob-right'),
});
const ink = new Ink($('#ink'), els.screen);
const guide = new Guide($('#guide'), els.screen);
const sound = new Sound();
const tracker = new GazeTracker(els.video);
const eyeStrip = new EyeStrip($('#eyeStrip'), $('#eyeWindow'), $('#eyeCaption'));
const facePreview = new FacePreview(els.camCanvas);
const filter = new OneEuro2D();
const headShake = new HeadShakeDetector();
const wink = new WinkDetector();

// A tap (press + release without moving) on the knobs: the device's drag handler captures the pointer, so
// the browser's own click event never reaches the knob.
device.onTap = (target) => {
  const a = target.closest?.('[data-action]');
  if (a) act(a.dataset.action);
};

device.onLayout(() => {
  ink.resize();
  guide.resize();
  if (state.calibTarget) calibUI.dot(...state.calibTarget);
  if (!els.penPop.hidden) positionPenPop();
});

/* ───────────────────────── state ───────────────────────── */
const state = {
  phase: 'intro',
  mode: 'eye',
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
  kick: { l: 0, r: 0, tl: 0, tr: 0 }, // extra knob spin when you change color / weight
  away: false,
  rawOutside: 0, // consecutive frames whose raw gaze fell outside the screen
  fadeAcc: 0,
  dissolving: false,
  lastShakeMove: 0,
  // pen
  penToggle: false, // lifted by a wink
  spaceHeld: false,
  winking: false,
  undo: null, // strokes before the last shake
  jumpNext: false, // after a replay: hop to the live input with the pen up (no connecting line)
  // hints
  playSince: 0,
  tipIdx: 0,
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
let toastActionFn = null;
function hideToast() {
  els.toast.classList.remove('show', 'has-action');
  clearTimeout(toastTimer);
}
/** @param {{label:string, fn:()=>void}} [action] optional button, e.g. Undo */
function toast(msg, ms = 3200, action = null) {
  els.toastText.textContent = msg;
  toastActionFn = action?.fn ?? null;
  els.toastAction.hidden = !action;
  if (action) els.toastAction.textContent = action.label;
  els.toast.classList.toggle('has-action', !!action);
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, ms);
}
els.toastAction.addEventListener('click', () => {
  const fn = toastActionFn;
  hideToast();
  fn?.();
});

function showPane(name) {
  els.flow.dataset.active = name;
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
  const was = state.phase;
  state.phase = phase;
  els.app.dataset.phase = phase;
  if (phase === 'play' && was !== 'play') state.playSince = performance.now();
  if (phase === 'intro') startAttract();
  else stopAttract();
  refreshChrome();
}

function setMode(mode) {
  state.mode = mode;
  els.app.dataset.mode = mode;
  const btn = $('[data-action="mode"]');
  btn.querySelector('[data-mode-label]').textContent = mode === 'mouse' ? 'Mouse' : 'Eyes';
  btn.querySelector('use').setAttribute('href', mode === 'mouse' ? '#i-mouse' : '#i-eye');
  refreshChrome();
  syncSpeedUI();
}

const lifted = () => state.penToggle || state.spaceHeld;

/** Tips that rotate under the toy while you play. The first is the mode's main hint. */
function tips() {
  const eye = state.mode === 'eye';
  const list = [
    eye
      ? 'Look around the screen — the stylus follows your gaze, slowly on purpose. Hold your gaze on <b>Shake</b> (or press <kbd>E</kbd>) to erase.'
      : 'Move your mouse over the screen to draw. <b>Drag the red frame</b> to shake it clean.',
  ];
  if (eye) list.push('Stare at the <b>left knob</b> for a moment to change color — the <b>right knob</b> changes line weight.');
  list.push('Pen too jumpy or too slow? Open <b>Pen</b> and set the speed (<kbd>[</kbd> <kbd>]</kbd> nudge it).');
  list.push('Open the <b>Gallery</b> and press <b>Trace</b>: a dotted outline appears and the pen is gently pulled along it.');
  if (eye && prefs.gestures) {
    list.push(`<b>Shake your head</b> to wipe the screen — <kbd>${isMac ? '⌘' : 'Ctrl'}</kbd>+<kbd>Z</kbd> brings it back.`);
    list.push('<b>Wink</b> (or hold <kbd>Space</kbd>) to lift the pen and move without drawing.');
  } else {
    list.push('Hold <kbd>Space</kbd> to lift the pen. <b>Pen → Symmetry</b> mirrors everything you draw.');
  }
  return list;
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
    state.tipIdx = 0;
    setHint(tips()[0]);
  } else if (faceLost) {
    setStatus('warn', 'Can’t see you');
    setHint('<b>I can’t see your face</b> — move back into the camera’s view.');
  } else {
    setStatus('ok', 'Eye tracking');
    state.tipIdx = 0;
    setHint(tips()[0]);
  }
  if (phase === 'play' && mode === 'eye') eyeStrip.set(faceLost ? 'warn' : 'ok', faceLost ? 'no face' : 'tracking');
  else if (state.cameraOn) eyeStrip.set('busy', phase === 'calibrating' ? 'calibrating' : 'looking…');
  else eyeStrip.set('off', phase === 'loading' ? 'loading' : 'camera off');
  refreshChips();
}

function rotateTips(now) {
  if (state.phase !== 'play' || state.faceLost || replay.ex || !els.penPop.hidden) return;
  const list = tips();
  const idx = Math.floor((now - state.playSince) / 13000) % list.length;
  if (idx !== state.tipIdx) {
    state.tipIdx = idx;
    setHint(list[idx]);
  }
}

/* ───────────────────────── chips (tracing, pen up, replay) ───────────────────────── */
const chip = (cls, html, action, label) =>
  `<span class="chip ${cls}">${html}<button type="button" data-action="${action}" aria-label="${label}" title="${label}"><svg class="ico" aria-hidden="true"><use href="#i-close"/></svg></button></span>`;

function refreshChips() {
  const list = [];
  if (replay.ex && state.phase !== 'intro') list.push(chip('accent', `Watching <b>${replay.ex.title}</b> · <kbd>Esc</kbd> to stop`, 'stop-replay', 'Stop watching'));
  if (guide.active) list.push(chip('accent', `Tracing <b>${guide.title}</b>`, 'clear-guide', 'Remove the guide'));
  if (state.phase === 'play' && state.penToggle) list.push(chip('', 'Pen up — wink to put it down', 'pen-down', 'Put the pen down'));
  const html = list.join('');
  if (els.chips.innerHTML !== html) els.chips.innerHTML = html;
  els.app.dataset.penup = String(state.phase === 'play' && lifted());
  $('#assistField')?.classList.toggle('dim', !guide.active);
}

/* ───────────────────────── pen: color, weight, speed, symmetry ───────────────────────── */
const RAINBOW_CSS = 'conic-gradient(#ff3b30, #ff9500, #ffd60a, #34c759, #00c7be, #0a84ff, #bf5af2, #ff3b30)';
const swatchEls = [];

function buildSwatches() {
  const box = $('#swatches');
  box.innerHTML = '';
  const mk = (cls, title) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `sw ${cls}`;
    b.setAttribute('role', 'radio');
    b.title = title;
    b.setAttribute('aria-label', title);
    box.appendChild(b);
    swatchEls.push(b);
    return b;
  };
  PALETTE.forEach((c, i) => {
    const b = mk('', `${c.name} (${(i + 1) % 10})`);
    b.style.setProperty('--c', c.hex);
    b.dataset.color = c.hex;
  });
  mk('rainbow', 'Rainbow').dataset.color = 'rainbow';
  const custom = mk('custom', 'Pick any color');
  custom.dataset.color = 'custom';
  const input = document.createElement('input');
  input.type = 'color';
  input.value = '#e0509a';
  input.setAttribute('aria-label', 'Custom pen color');
  custom.appendChild(input);
  input.addEventListener('input', () => setPenColor(input.value));
  box.addEventListener('click', (e) => {
    const b = e.target.closest('.sw');
    if (!b || b.dataset.color === 'custom') return;
    if (b.dataset.color === 'rainbow') setRainbow();
    else setPenColor(b.dataset.color);
  });
}

function syncPenUI() {
  const rootStyle = document.documentElement.style;
  rootStyle.setProperty('--pen-swatch', prefs.rainbow ? RAINBOW_CSS : prefs.color);
  if (!prefs.rainbow) els.screen.style.setProperty('--pen', prefs.color);
  const inPalette = PALETTE.some((c) => c.hex === prefs.color);
  for (const b of swatchEls) {
    const c = b.dataset.color;
    const on = c === 'rainbow' ? prefs.rainbow : c === 'custom' ? !prefs.rainbow && !inPalette : !prefs.rainbow && c === prefs.color;
    b.setAttribute('aria-checked', String(on));
    if (c === 'custom' && !inPalette && !prefs.rainbow) b.style.background = prefs.color;
    else if (c === 'custom') b.style.background = '';
  }
}

function setPenColor(hex) {
  prefs.color = hex;
  prefs.rainbow = false;
  ink.setColor(hex);
  syncPenUI();
  savePrefs();
}

function setRainbow() {
  prefs.rainbow = true;
  ink.setRainbow(true);
  syncPenUI();
  savePrefs();
}

const colorName = () => (prefs.rainbow ? 'Rainbow' : (PALETTE.find((c) => c.hex === prefs.color)?.name ?? 'Custom'));

function nextColor() {
  const ids = [...PALETTE.map((c) => c.hex), 'rainbow'];
  const cur = prefs.rainbow ? ids.length - 1 : Math.max(0, ids.indexOf(prefs.color));
  const next = ids[(cur + 1) % ids.length];
  if (next === 'rainbow') setRainbow();
  else setPenColor(next);
  state.kick.tl += 120;
  toast(`Pen: ${colorName()}`, 1500);
}

const weightName = (v) => (v < 0.2 ? 'Fine' : v < 0.55 ? 'Medium' : v < 0.85 ? 'Bold' : 'Chunky');

function setWeight(v) {
  prefs.weight = v;
  ink.setWeight(v);
  $('#weight').value = Math.round(v * 100);
  $('#weightVal').textContent = weightName(v);
  savePrefs();
}

function nextWeight() {
  const i = WEIGHTS.findIndex((w) => w.value >= prefs.weight - 0.001);
  const next = WEIGHTS[((i < 0 ? WEIGHTS.length - 1 : i) + 1) % WEIGHTS.length];
  setWeight(next.value);
  state.kick.tr += 120;
  toast(`Line: ${next.name}`, 1500);
}

const speedMode = () => (state.mode === 'mouse' ? 'mouse' : 'eye');
const speedName = (m) => (m < 0.14 ? 'Crawl' : m < 0.45 ? 'Slow' : m < 0.75 ? 'Medium' : 'Quick');

function syncSpeedUI() {
  const m = prefs.speed[speedMode()];
  $('#speed').value = speedToSlider(m);
  $('#speedVal').textContent = `${speedName(m)} · ${m.toFixed(2)}× · ${speedMode() === 'mouse' ? 'mouse' : 'eyes'}`;
}

function setSpeed(m, announce = false) {
  prefs.speed[speedMode()] = clamp(m, 0.06, 1);
  syncSpeedUI();
  savePrefs();
  if (announce) toast(`Pen speed: ${speedName(prefs.speed[speedMode()])} (${prefs.speed[speedMode()].toFixed(2)}×)`, 1400);
}
const nudgeSpeed = (dir) => setSpeed(sliderToSpeed(speedToSlider(prefs.speed[speedMode()]) + dir * 7), true);

function setSymmetry(mode) {
  prefs.symmetry = mode;
  ink.setSymmetry(mode);
  els.screen.dataset.sym = mode;
  for (const b of document.querySelectorAll('#symSeg button')) b.setAttribute('aria-checked', String(b.dataset.sym === mode));
  savePrefs();
}

function setAssist(v) {
  prefs.assist = v;
  $('#assist').value = Math.round(v * 100);
  $('#assistVal').textContent = v < 0.05 ? 'Off' : v < 0.4 ? 'Light' : v < 0.75 ? 'Medium' : 'Strong';
  savePrefs();
}

function positionPenPop() {
  const pop = els.penPop;
  const r = els.penBtn.getBoundingClientRect();
  const w = pop.offsetWidth;
  const h = pop.offsetHeight;
  let left = r.right + 14;
  let top = clamp(r.top - 30, 10, innerHeight - h - 10);
  if (left + w > innerWidth - 10) {
    // narrow layout: the rails sit below the toy, so open upward
    left = clamp(r.left + r.width / 2 - w / 2, 10, innerWidth - w - 10);
    top = Math.max(10, r.top - h - 12);
  }
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function togglePenPop(force) {
  const open = force ?? els.penPop.hidden;
  els.penPop.hidden = !open;
  els.penBtn.setAttribute('aria-expanded', String(open));
  if (open) {
    syncSpeedUI();
    positionPenPop();
    (swatchEls.find((b) => b.getAttribute('aria-checked') === 'true') ?? swatchEls[0])?.focus({ preventScroll: true });
  }
}

/* ───────────────────────── trace guide ───────────────────────── */
function traceExample(id) {
  const ex = EXAMPLES.find((e) => e.id === id);
  if (!ex) return;
  stopReplay(false);
  guide.set(ex.id, ex.title, guideFor(ex.id));
  if (prefs.assist < 0.05) setAssist(0.6);
  refreshChips();
  toast(`Tracing the ${ex.title}: follow the dotted line from the green dot. The pen is gently pulled along it.`, 5200);
}

function clearGuide() {
  guide.clear();
  refreshChips();
}

/* ───────────────────────── replay (gallery + landing demo) ───────────────────────── */
const replay = { ex: null, t0: 0, speed: 1, resolve: null, saved: null, attract: false };

function playReplay(ex, { speed = 1, attract = false } = {}) {
  stopReplay(false);
  return new Promise((resolve) => {
    Object.assign(replay, { ex, t0: performance.now(), speed, resolve, attract });
    replay.saved = { color: prefs.color, rainbow: prefs.rainbow };
    ink.setColor(ex.color);
    ink.penUp();
    const p0 = replayPos(replay.t0 + 1) ?? [ex.frames[0] / 1000, ex.frames[1] / 1000];
    state.stylus.u = p0[0];
    state.stylus.v = p0[1];
    els.screen.style.setProperty('--pen', ex.color);
    refreshChips();
  });
}

function stopReplay(finished) {
  if (!replay.ex) return;
  const { saved, resolve } = replay;
  replay.ex = null;
  replay.resolve = null;
  ink.penUp();
  state.jumpNext = true;
  if (saved.rainbow) ink.setRainbow(true);
  else ink.setColor(saved.color);
  syncPenUI();
  refreshChips();
  resolve?.(finished);
}

let attractToken = 0;
function stopAttract() {
  attractToken++;
  if (replay.ex && replay.attract) stopReplay(false); // the landing-page demo ends when you start playing
}
async function startAttract() {
  const token = ++attractToken;
  const alive = () => token === attractToken && state.phase === 'intro';
  await sleep(700);
  let i = Math.floor(Math.random() * EXAMPLES.length);
  while (alive()) {
    const finished = await playReplay(EXAMPLES[i++ % EXAMPLES.length], { attract: true });
    if (!alive() || !finished) break;
    await sleep(2400);
    if (!alive()) break;
    await device.shake();
    await sleep(600);
  }
}

async function watchExample(id) {
  const ex = EXAMPLES.find((e) => e.id === id);
  if (!ex || state.phase !== 'play') return;
  if (!ink.isEmpty) await doShake(); // makes room (Undo brings your drawing back)
  await sleep(250);
  toast(`Watching the ${ex.title} — a simulated eye-drawing. Esc to stop.`, 2600);
  const finished = await playReplay(ex);
  if (finished && state.phase === 'play') toast(`Nice. Want to try it yourself?`, 6000, { label: `Trace the ${ex.title}`, fn: () => traceExample(id) });
}

/** Where the replay says the stylus is at time `now`, or null when finished. */
function replayPos(now) {
  const f = replay.ex.frames;
  const n = f.length / 2;
  const k = ((now - replay.t0) / 1000) * EX_FPS * replay.speed;
  if (k >= n - 1) return null;
  const i = Math.floor(k);
  const t = k - i;
  const u = lerp(f[i * 2], f[i * 2 + 2], t) / 1000;
  const v = lerp(f[i * 2 + 1], f[i * 2 + 3], t) / 1000;
  // On wide screens the intro card sits on the left, so the landing demo draws in the right-hand part of the toy.
  if (replay.attract && innerWidth >= 1180) return [0.67 + (u - 0.5) * 0.8, 0.5 + (v - 0.5) * 0.88];
  return [u, v];
}

/* ───────────────────────── gallery dialog ───────────────────────── */
let galleryBuilt = false;
function drawThumb(canvas, ex) {
  const g = canvas.getContext('2d');
  const W = canvas.width;
  const H = canvas.height;
  const bg = g.createRadialGradient(W * 0.42, H * 0.36, H * 0.1, W / 2, H / 2, W * 0.75);
  bg.addColorStop(0, '#d2d2ce');
  bg.addColorStop(1, '#b8b8b3');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.strokeStyle = ex.color;
  g.lineWidth = Math.max(2, W / 150);
  g.lineCap = g.lineJoin = 'round';
  g.beginPath();
  for (let i = 0; i < ex.frames.length; i += 2) {
    const x = (ex.frames[i] / 1000) * W;
    const y = (ex.frames[i + 1] / 1000) * H;
    i ? g.lineTo(x, y) : g.moveTo(x, y);
  }
  g.stroke();
}

function buildGallery() {
  if (galleryBuilt) return;
  galleryBuilt = true;
  const grid = $('#galGrid');
  for (const ex of EXAMPLES) {
    const card = document.createElement('article');
    card.className = 'gal-card';
    card.innerHTML = `<canvas width="480" height="270" role="img" aria-label="${ex.title}, drawn in one line"></canvas><h3>${ex.title}</h3>
      <div class="gal-actions"><button type="button" class="btn sm" data-watch="${ex.id}">Watch</button><button type="button" class="btn sm ghost" data-trace="${ex.id}">Trace</button></div>`;
    drawThumb(card.querySelector('canvas'), ex);
    grid.appendChild(card);
  }
  grid.addEventListener('click', (e) => {
    const w = e.target.closest('[data-watch]');
    const t = e.target.closest('[data-trace]');
    if (!w && !t) return;
    $('#gallery').close();
    if (w) watchExample(w.dataset.watch);
    else traceExample(t.dataset.trace);
  });
}

/* ───────────────────────── drawing loop ───────────────────────── */
const KNOB_TURNS = 2.2; // knob turns to cross the screen once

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
function targetUV(rect) {
  if (state.phase !== 'play' || replay.ex) return null;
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
  const need = parseFloat(el.dataset.dwellTime) || DWELL_SECONDS;
  el.style.setProperty('--dwell', Math.min(1, dwell.t / need));
  if (dwell.t >= need) {
    dwell.fired = true;
    el.style.setProperty('--dwell', 0);
    act(el.dataset.action);
  }
}

/** Apply a stylus movement: draw (unless the toy is being shaken / the pen is up) and spin the knobs. */
function applyMove(du, dv, W, H, canDraw) {
  const st = state.stylus;
  if (canDraw) {
    if (lifted()) ink.penUp();
    else ink.lineTo(st.u, st.v);
  }
  // knobs: left = horizontal, right = vertical; same px-per-turn on both
  const degPerPx = (360 * KNOB_TURNS) / W;
  st.angL += du * W * degPerPx;
  st.angR -= dv * H * degPerPx;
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
      if (!ink.isEmpty && state.phase !== 'intro') state.undo = ink.snapshot();
      ink.beginDissolve();
      if (state.phase !== 'intro') stopReplay(false);
    }
    const s = device.shaking ? 0.2 : 0.14;
    ink.fadeStep(s);
    state.fadeAcc += s;
    state.lastShakeMove = now;
  } else if (state.dissolving && now - state.lastShakeMove > 140) {
    state.dissolving = false;
    if (state.fadeAcc > 1) {
      ink.clear(); // shaken properly -> wipe the last specks
      if (state.undo && state.phase !== 'intro') toast('Screen cleared.', 7000, { label: 'Undo', fn: undoShake });
    } else if (state.undo) {
      ink.restore(state.undo); // just a flick: nothing was really erased, so bring the crisp lines back
      state.undo = null;
    }
  }

  /* stylus */
  const rect = device.screenRect();
  const W = ink.w;
  const H = ink.h;
  const st = state.stylus;
  const canDraw = !state.dissolving && !shaking;
  const mode = speedMode();
  const eyePlay = state.phase === 'play' && state.mode === 'eye';

  if (replay.ex) {
    const pos = replayPos(now);
    if (!pos) stopReplay(true);
    else {
      const du = pos[0] - st.u;
      const dv = pos[1] - st.v;
      st.u = pos[0];
      st.v = pos[1];
      st.speed += (Math.hypot(du * W, dv * H) / dt - st.speed) * 0.2;
      applyMove(du, dv, W, H, canDraw);
    }
  } else {
    let tgt = state.phase === 'calibrating' ? null : targetUV(rect);
    if (tgt && ((eyePlay && st.hold > 0.4) || state.jumpNext)) {
      // Back after looking away (or after a replay): jump to the new spot with the pen up, so no long connecting line.
      state.jumpNext = false;
      const degPerPx = (360 * KNOB_TURNS) / W;
      st.angL += (tgt[0] - st.u) * W * degPerPx;
      st.angR -= (tgt[1] - st.v) * H * degPerPx;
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
      if (guide.active) tgt = guide.magnet(tgt[0], tgt[1], prefs.assist);
      const cfg = { W, H, ...penConfig(mode, prefs.speed[mode]), lazy: lazyRadius(mode, prefs.smooth, W) };
      const { du, dv } = followStep(st, tgt, dt, cfg);
      applyMove(du, dv, W, H, canDraw);
    } else {
      st.speed *= 0.8;
    }
  }

  // knob "kick" (spins a notch when you change color / weight), eased
  const k = state.kick;
  k.l = approach(k.l, k.tl, 9, dt);
  k.r = approach(k.r, k.tr, 9, dt);
  device.setKnobs(st.angL + k.l, st.angR + k.r);

  els.stylus.style.transform = `translate(${(st.u * W).toFixed(2)}px, ${(st.v * H).toFixed(2)}px)`;
  if (prefs.rainbow) els.screen.style.setProperty('--pen', ink.currentColor);

  const isLifted = state.phase === 'play' && lifted();
  if (isLifted !== (els.app.dataset.penup === 'true')) refreshChips();

  if (prefs.showGaze && state.gazeScreen && state.mode === 'eye') {
    const c = screenToClient(state.rawScreen?.x ?? state.gazeScreen.x, state.rawScreen?.y ?? state.gazeScreen.y);
    els.gazeDot.hidden = false;
    els.gazeDot.style.transform = `translate(${c.x - rect.left}px, ${c.y - rect.top}px)`;
  } else if (!els.gazeDot.hidden) {
    els.gazeDot.hidden = true;
  }

  updateDwell(dt);
  sound.update(st.speed, device.speed);
  rotateTips(now);
}

/* ───────────────────────── actions ───────────────────────── */
function act(name) {
  switch (name) {
    case 'shake': return doShake();
    case 'pen': return togglePenPop();
    case 'gallery': return openGallery();
    case 'next-color': return nextColor();
    case 'next-weight': return nextWeight();
    case 'clear-guide': return clearGuide();
    case 'stop-replay': return stopReplay(false);
    case 'pen-down': return setPenToggle(false);
    case 'recenter': return doRecenter();
    case 'calibrate': return runCalibration();
    case 'mode': return toggleMode();
    case 'save': return doSave();
    case 'sound': return toggleSound();
    case 'fullscreen': return toggleFullscreen();
    case 'settings': return openSettings();
    case 'help': return $('#help').showModal();
    default: return undefined;
  }
}

function openGallery() {
  if (state.phase !== 'play') return;
  togglePenPop(false);
  buildGallery();
  $('#gallery').showModal();
}

function openSettings() {
  const t = tracker;
  $('#perfInfo').textContent = t.hasModel
    ? `Tracking: ${t.delegate ?? '—'} · ${t.fps ? t.fps.toFixed(0) : '—'} fps · ${t.inferMs ? t.inferMs.toFixed(0) : '—'} ms/frame${t.skipN > 1 ? ` · adaptive: every ${t.skipN}th frame (slow computer detected)` : ''}`
    : 'Tracking stats appear here once eye tracking is running. On slower computers it automatically skips frames to keep the page smooth.';
  $('#settings').showModal();
}

function setPenToggle(v) {
  state.penToggle = v;
  refreshChips();
}

function doShake() {
  if (state.phase === 'calibrating') return undefined;
  stopReplay(false);
  return device.shake();
}

function undoShake() {
  if (state.dissolving) return;
  if (!state.undo) return void toast('Nothing to undo.', 1400);
  ink.restore(state.undo);
  state.undo = null;
  toast('Brought your drawing back.', 1600);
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
  if (state.mode === 'eye' && state.cameraOn) return useMouse();
  if (state.mode === 'mouse') return startEye();
  return useMouse();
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
  if (wasIntro) device.shake(); // wipe the demo drawing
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
    await Promise.all([tracker.loadModel(setLoad), tracker.startCamera({ hd: prefs.hd })]);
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
  setMode('eye');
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
  togglePenPop(false);
  setPhase('calibrating');
  openCalibOverlay('Follow the dot with your eyes', 'Keep your head still · ');
  state.abort = new AbortController();
  try {
    const { model, cv } = await calibrator.run(state.abort.signal, { detail: prefs.calib });
    state.model = model;
    filter.reset();
    state.gazeScreen = null;
    state.recent = [];
    headShake.reset();
    wink.reset();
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
  const kind = state.model.config.quad ? 'curved model' : 'linear model';
  console.info(
    `[gaze] calibration (${prefs.calib}, ${kind}) cross-validated error ≈ ${Math.round(cv.rms)}px (${(rel * 100).toFixed(1)}% of screen width), worst ${Math.round(cv.max)}px, ${tracker.delegate} @ ${tracker.fps.toFixed(0)}fps, ${tracker.inferMs.toFixed(1)}ms/frame`,
  );
  const slow = ' The pen starts slow on purpose — change it in Pen.';
  if (rel <= 0.06) toast(`Calibrated — tracking looks sharp (≈ ±${Math.round(cv.rms)} px).${slow}`, 5200);
  else if (rel <= 0.11) toast(`Calibrated (≈ ±${Math.round(cv.rms)} px). Steady light and a still head make it sharper.${slow}`, 5600);
  else toast(`Calibrated, but tracking is rough (≈ ±${Math.round(cv.rms)} px). Try better light, the Precise calibration in Tune, or the Gallery's Trace magnet.`, 7000);
}

async function doRecenter() {
  if (state.phase !== 'play' || state.mode !== 'eye' || !state.model?.ready) return;
  togglePenPop(false);
  setPhase('calibrating');
  openCalibOverlay('Look at the dot', 'Fixing drift · ');
  state.abort = new AbortController();
  try {
    await calibrator.recenter(state.model, state.abort.signal);
    filter.reset();
    state.gazeScreen = null;
    toast('Re-centered ✓', 1500);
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

  if (state.phase !== 'play' || state.mode !== 'eye' || !state.model?.ready) return;

  // Face gestures: a head shake wipes the screen, a wink lifts / lowers the pen.
  if (prefs.gestures && !replay.ex) {
    if (headShake.push(frame.t, frame.f.hx)) doShake();
    const w = wink.push(frame.t, frame.blinkL ?? 0, frame.blinkR ?? 0);
    if (w) {
      setPenToggle(!state.penToggle);
      toast(state.penToggle ? 'Pen up — wink again to put it down.' : 'Pen down.', 1800);
    }
    state.winking = wink.winking;
  } else state.winking = false;

  if (frame.blink || state.winking) return; // one or both eyes shut: the gaze reading isn't trustworthy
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
  if (!btn) return;
  if (btn.closest('.knob')) return; // knob taps are reported by the device (see onTap below)
  if (btn.matches('.tool') && e.detail > 0) btn.blur(); // keep keyboard shortcuts (Space!) from re-pressing it
  act(btn.dataset.action);
});

// clicking elsewhere closes the pen popover
document.addEventListener('pointerdown', (e) => {
  if (!els.penPop.hidden && !e.target.closest('#penPop, [data-action="pen"]')) togglePenPop(false);
});
els.penPop.addEventListener('click', (e) => {
  if (e.target.closest('[data-pop-close]')) togglePenPop(false);
  const seg = e.target.closest('#symSeg button');
  if (seg) setSymmetry(seg.dataset.sym);
});

$('#startEye').addEventListener('click', startEye);
$('#startMouse').addEventListener('click', useMouse);
$('#camContinue').addEventListener('click', finishCamcheck);
$('#camCancel').addEventListener('click', useMouse);
$('#errRetry').addEventListener('click', startEye);
$('#errMouse').addEventListener('click', useMouse);
$('#calibCancel').addEventListener('click', () => state.abort?.abort());

window.addEventListener('keydown', (e) => {
  const inField = e.target.closest?.('input[type="text"], textarea, select');
  if (inField) return;
  const k = e.key.toLowerCase();
  if ((e.metaKey || e.ctrlKey) && k === 'z' && !e.shiftKey) {
    if (state.phase === 'play' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      undoShake();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (k === 'escape') {
    if (!els.penPop.hidden) return togglePenPop(false);
    if (replay.ex && state.phase !== 'intro') return stopReplay(false);
    return void state.abort?.abort();
  }
  if (state.phase !== 'play') return;
  if (e.code === 'Space') {
    if (!els.penPop.hidden) return; // let keyboard users operate the swatches
    e.preventDefault();
    if (!e.repeat) {
      state.spaceHeld = true;
      refreshChips();
    }
    return;
  }
  if (e.target.closest?.('input')) return; // sliders keep their arrow keys
  if (/^[0-9]$/.test(k)) {
    const c = PALETTE[(Number(k) + 9) % 10];
    if (c) {
      setPenColor(c.hex);
      toast(`Pen: ${c.name}`, 1100);
    }
    return;
  }
  if (k === '[' || k === ']') return void nudgeSpeed(k === ']' ? 1 : -1);
  const map = { e: 'shake', p: 'pen', g: 'gallery', r: 'recenter', c: 'calibrate', m: 'mode', s: 'save', f: 'fullscreen', '?': 'help', h: 'help' };
  if (map[k]) {
    e.preventDefault();
    act(map[k]);
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space' && state.spaceHeld) {
    e.preventDefault();
    state.spaceHeld = false;
    refreshChips();
  }
});
window.addEventListener('blur', () => {
  state.spaceHeld = false;
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) tracker.stop();
  else if (state.cameraOn) tracker.start();
});

/* ───────────────────────── settings (Tune) & pen controls wiring ───────────────────────── */
function applySmoothing() {
  filter.minCutoff = lerp(2.0, 0.6, prefs.smooth);
  filter.beta = lerp(0.003, 0.0008, prefs.smooth);
  $('#smoothVal').textContent = prefs.smooth < 0.34 ? 'Snappy' : prefs.smooth < 0.67 ? 'Balanced' : 'Steady';
}

function syncCalibSeg() {
  for (const b of document.querySelectorAll('#calibSeg button')) b.setAttribute('aria-checked', String(b.dataset.calib === prefs.calib));
}

$('#smooth').value = Math.round(prefs.smooth * 100);
$('#smooth').addEventListener('input', (e) => ((prefs.smooth = e.target.value / 100), applySmoothing(), savePrefs()));
$('#weight').addEventListener('input', (e) => setWeight(e.target.value / 100));
$('#speed').addEventListener('input', (e) => setSpeed(sliderToSpeed(Number(e.target.value))));
$('#assist').addEventListener('input', (e) => setAssist(e.target.value / 100));
$('#calibSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  prefs.calib = b.dataset.calib;
  syncCalibSeg();
  savePrefs();
  if (state.model) toast(`Calibration set to ${prefs.calib === 'precise' ? 'Precise (25 dots)' : 'Standard (13 dots)'} — press C to run it.`, 3200);
});
$('#showGaze').checked = prefs.showGaze;
$('#showEyes').checked = prefs.showEyes;
$('#gestures').checked = prefs.gestures;
$('#hd').checked = prefs.hd;
$('#showGaze').addEventListener('change', (e) => ((prefs.showGaze = e.target.checked), savePrefs()));
$('#showEyes').addEventListener('change', (e) => ((prefs.showEyes = e.target.checked), eyeStrip.setVisible(prefs.showEyes), savePrefs()));
$('#gestures').addEventListener('change', (e) => {
  prefs.gestures = e.target.checked;
  headShake.reset();
  wink.reset();
  if (!prefs.gestures) setPenToggle(false);
  savePrefs();
});
$('#hd').addEventListener('change', async (e) => {
  prefs.hd = e.target.checked;
  savePrefs();
  tracker.hd = prefs.hd;
  if (tracker.hasCamera) {
    try {
      await tracker.restartCamera({ hd: prefs.hd });
      toast(`Camera restarted${prefs.hd ? ' at 1080p' : ''}. Press C to recalibrate for best accuracy.`, 4200);
    } catch (err) {
      toast('Couldn’t switch the camera resolution.', 3000);
      console.warn(err);
    }
  }
});
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => e.target === d && d.close()); // click the backdrop to dismiss
}

/* ───────────────────────── boot ───────────────────────── */
buildSwatches();
ink.setWeight(prefs.weight);
ink.setSymmetry(prefs.symmetry);
els.screen.dataset.sym = prefs.symmetry;
if (prefs.rainbow) ink.setRainbow(true);
else ink.setColor(prefs.color);
setWeight(prefs.weight);
setAssist(prefs.assist);
setSymmetry(prefs.symmetry);
syncPenUI();
syncCalibSeg();
applySmoothing();
eyeStrip.setVisible(prefs.showEyes);
ink.resize();
guide.resize();
setMode('eye');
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
export const app = {
  state, prefs, device, ink, guide, tracker, filter, eyeStrip, calibUI, sound, headShake, wink, replay,
  startEye, useMouse, runCalibration, doShake, undoShake, nextColor, nextWeight, setPenColor, setSpeed, setSymmetry, playReplay, stopReplay, traceExample, targetUV,
};
window.gazeASketch = app;
