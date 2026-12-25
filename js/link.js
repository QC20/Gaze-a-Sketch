/**
 * A drawing inside a link: `…/#d=<payload>`. The part after # is never sent to a server, so the link
 * *is* the drawing and nothing gets uploaded anywhere.
 *
 * Payload = "1" + base64url( deflate( binary strokes ) ). Lines are simplified first and replayed with
 * their original timing. Anyone can hand-craft a link, so decoding trusts nothing: sizes are capped,
 * colors and widths come from single bytes, and anything odd makes the whole link count as invalid.
 */
const VERSION = '1';
const GRID = 4095; // coordinates are stored as 0..GRID of the screen
const LIMITS = { chars: 16000, bytes: 400_000, strokes: 6000, points: 20_000, ticks: 150_000 };

/* ───────── colors ───────── */
const hslHue = (c) => {
  const m = /^hsl\(\s*(\d+(?:\.\d+)?)/.exec(c);
  return m ? Math.round(Number(m[1]) / 6) % 60 : null;
};
const hueColor = (step) => `hsl(${step * 6} 78% 48%)`; // the rainbow pen's colors (see ink.js)
const hexColor = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/* ───────── simplify (Ramer-Douglas-Peucker), in screen shape so it is even in x and y ───────── */
function simplify(pts, tolerance) {
  const n = pts.length / 2;
  if (n < 3) return pts.slice();
  const at = (i) => [pts[i * 2] * 16, pts[i * 2 + 1] * 9];
  const tol = tolerance * 16;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const todo = [[0, n - 1]];
  while (todo.length) {
    const [a, b] = todo.pop();
    const [ax, ay] = at(a);
    const [bx, by] = at(b);
    const dx = bx - ax;
    const dy = by - ay;
    const L2 = dx * dx + dy * dy;
    let worst = 0;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = at(i);
      const t = L2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)) : 0;
      const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
      if (d > worst) {
        worst = d;
        index = i;
      }
    }
    if (worst > tol) {
      keep[index] = 1;
      todo.push([a, index], [index, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i * 2], pts[i * 2 + 1]);
  return out;
}

/* ───────── bytes ───────── */
function writer() {
  const out = [];
  const uint = (v) => {
    for (; v > 127; v = Math.floor(v / 128)) out.push((v % 128) | 128);
    out.push(v);
  };
  return { out, uint, int: (v) => uint(v < 0 ? -v * 2 - 1 : v * 2) };
}

function reader(bytes) {
  let i = 0;
  const byte = () => {
    if (i >= bytes.length) throw new Error('short');
    return bytes[i++];
  };
  const uint = () => {
    let v = 0;
    for (let shift = 1; shift < 2 ** 35; shift *= 128) {
      const b = byte();
      v += (b & 127) * shift;
      if (b < 128) return v;
    }
    throw new Error('long');
  };
  const int = () => {
    const v = uint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  return { byte, uint, int, get done() { return i === bytes.length; } };
}

async function pipe(bytes, stream, cap) {
  const chunks = [];
  let size = 0;
  const source = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  for (;;) {
    const { done, value } = await source.read();
    if (done) break;
    size += value.length;
    if (size > cap) {
      await source.cancel();
      throw new Error('too big');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
const fromBase64 = (text) => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));

/* ───────── encode ───────── */
function pack(strokes, tolerance) {
  const w = writer();
  const q = (v) => Math.round(Math.max(0, Math.min(1, v)) * GRID);
  w.out.push(strokes.every((s) => s.src === 'eye') ? 1 : 0);
  w.uint(strokes.length);
  let t = 0;
  let px = null;
  let py = null;
  for (const s of strokes) {
    const pts = simplify(s.pts, tolerance);
    const hue = hslHue(s.c);
    const joined = px !== null && q(pts[0]) === px && q(pts[1]) === py; // carries on where the last one ended
    w.out.push((hue === null ? 0 : 1) | (joined ? 2 : 0));
    if (hue === null) w.out.push(...[1, 3, 5].map((i) => parseInt(s.c.slice(i, i + 2), 16) || 0));
    else w.out.push(hue);
    w.out.push(Math.max(1, Math.min(255, Math.round(s.w * 20000))));
    w.int(s.t - t);
    t = s.t;
    w.uint(s.pts.length / 2 - 1); // how long it took to draw, in ticks
    w.uint(pts.length / 2);
    if (!joined) {
      px = q(pts[0]);
      py = q(pts[1]);
      w.uint(px);
      w.uint(py);
    }
    for (let i = 2; i < pts.length; i += 2) {
      const x = q(pts[i]);
      const y = q(pts[i + 1]);
      w.int(x - px);
      w.int(y - py);
      px = x;
      py = y;
    }
  }
  return Uint8Array.from(w.out);
}

/**
 * @returns {Promise<string|null>} the payload, or null if there is nothing to send, the drawing is too
 * detailed to fit in a link of `maxChars`, or this browser can't compress.
 */
export async function encodeDrawing(strokes, { maxChars = 7000 } = {}) {
  if (!strokes.length || strokes.length > LIMITS.strokes || typeof CompressionStream !== 'function') return null;
  for (let tolerance = 0.0012; tolerance < 0.02; tolerance *= 1.8) {
    const packed = await pipe(pack(strokes, tolerance), new CompressionStream('deflate'), LIMITS.bytes);
    const payload = VERSION + toBase64(packed);
    if (payload.length <= Math.min(maxChars, LIMITS.chars)) return payload;
  }
  return null;
}

/* ───────── decode ───────── */
/** Spread `count` points evenly along a polyline, so the replay moves at a steady pace. */
function spread(line, count) {
  const lengths = [0];
  for (let i = 2; i < line.length; i += 2) lengths.push(lengths.at(-1) + Math.hypot((line[i] - line[i - 2]) * 16, (line[i + 1] - line[i - 1]) * 9));
  const total = lengths.at(-1);
  const n = Math.max(count, line.length > 2 ? 2 : 1);
  const out = [];
  let seg = 0;
  for (let k = 0; k < n; k++) {
    const d = n > 1 ? (total * k) / (n - 1) : 0;
    while (seg < lengths.length - 2 && lengths[seg + 1] < d) seg++;
    const span = lengths[seg + 1] - lengths[seg] || 1;
    const f = lengths.length > 1 ? Math.max(0, Math.min(1, (d - lengths[seg]) / span)) : 0;
    const a = seg * 2;
    const b = Math.min(line.length - 2, a + 2);
    out.push(line[a] + (line[b] - line[a]) * f, line[a + 1] + (line[b + 1] - line[a + 1]) * f);
  }
  return out;
}

/** @returns {Promise<{strokes: {c:string,w:number,t:number,src:string,pts:number[]}[], eyes: boolean}|null>} */
export async function decodeDrawing(payload) {
  try {
    if (typeof payload !== 'string' || payload.length > LIMITS.chars || payload[0] !== VERSION || !/^[\w-]+$/.test(payload)) return null;
    const r = reader(await pipe(fromBase64(payload.slice(1)), new DecompressionStream('deflate'), LIMITS.bytes));
    const eyes = r.byte() === 1;
    const count = r.uint();
    if (!count || count > LIMITS.strokes) return null;
    const strokes = [];
    let t = 0;
    let x = null;
    let y = null;
    let points = 0;
    let ticks = 0;
    const coord = (v) => {
      if (!(v >= 0 && v <= GRID)) throw new Error('outside');
      return v;
    };
    for (let k = 0; k < count; k++) {
      const flags = r.byte();
      let c;
      if (flags & 1) {
        const step = r.byte();
        if (step > 59) return null;
        c = hueColor(step);
      } else c = hexColor(r.byte(), r.byte(), r.byte());
      const w = r.byte() / 20000;
      t += r.int();
      const dur = r.uint();
      const n = r.uint();
      points += n;
      ticks += dur + 1;
      if (!w || t < 0 || t > LIMITS.ticks || !n || points > LIMITS.points || ticks > LIMITS.ticks) return null;
      if (!(flags & 2)) {
        x = coord(r.uint());
        y = coord(r.uint());
      } else if (x === null) return null;
      const line = [x / GRID, y / GRID];
      for (let i = 1; i < n; i++) {
        x = coord(x + r.int());
        y = coord(y + r.int());
        line.push(x / GRID, y / GRID);
      }
      strokes.push({ c, w, t, src: 'demo', pts: spread(line, dur + 1) });
    }
    return r.done ? { strokes, eyes } : null;
  } catch {
    return null;
  }
}
