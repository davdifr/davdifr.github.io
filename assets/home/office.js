// The office of the current job, in the Experience section: the hero's town the
// other way round. As its entry comes into view the two lines beside the text
// bend in towards it and become the streets at its sides, the ground by it leans
// back, and the building comes up on the right. Scrolling on it goes flat, and the
// streets run on below it and open out into the page's lines again.
//
// office.json holds it in metres around the building, whose long side runs up
// the y axis: blocks (kind, bottom, top, outline, triangles), glass, ribs, loose
// lines, the sign's rays, flags, roads, trees and cars. Outlines © OpenStreetMap
// contributors, the rest measured on pictures from above, and all of it squared up
// on the building's axes. Only what is red there is in the accent colour: the sign,
// the flags, a pipe.

import { COMMON, DISTANCE, DOT_FRAG, SOLID_FRAG, SOLID_VERT, along, contains, ease, facing, kerbs, rows, treeDots, treeSolid } from './city.js';

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = matchMedia('(max-width: 720px)');

const ELEVATION = 0.62;
const TURN = -0.52;
// The kinds of block: others, this building, the plant on its roof.
const [OTHER, MAIN, PLANT] = [0, 1, 2];
// The streets the two lines beside the text turn into, metres from the middle.
const KERBS = [-26.4, 21];
// Metres from the building, across and up the screen, that the place shows for.
const ROOM = [66, 45];
// A line follows its street for this many metres either way, then takes this share
// of the window's height to get to its column, in one wide curve.
const STRAIGHT = 22;
const BEND = 0.72;
// How far around the building the ground leans back, in metres.
const LEAN = 88;

const DOT_VERT = `
attribute vec4 aPos;
attribute float aLight; // negative: in the accent colour
attribute vec3 aPart;   // 0 plan, 1 upright, 2 ground; for the ground, its light on
                        // the page, and 1 in the two columns the lines leave
uniform vec2 uMouse;
uniform float uMouseOn;
uniform float uDot;
uniform float uGridDot;
uniform float uSlide;   // keeps the ground with the page's grid, CSS pixels
uniform float uAway;    // how far up and down the lines are out of their columns
uniform float uSway;    // 0 the lines in their columns, 1 bent in to the streets
uniform float uShow;    // 0 only the page's grid, 1 all of this
uniform vec2 uRadii;    // how far around the building the place shows, CSS pixels
varying float vAlpha;
varying float vSize;
varying float vAccent;
${COMMON}
void main() {
  float upright = step(0.5, aPart.x) * step(aPart.x, 1.5);
  float ground = step(1.5, aPart.x);
  vec3 p = aPos.xyz - vec3(0.0, ground * uSlide / uZoom, 0.0);
  vec2 page = vec2(p.x, -p.y) * uZoom;

  // What is out of sight itself doesn't hide the ground behind it.
  float clear = smoothstep(0.7, 0.95, length(page / uRadii));
  vec4 at = project(p, 0.0, 0.8 + 60.0 * ground * clear);

  // The ground leans back by the building only, and eases into the page's grid,
  // dimmer on the way, where its rows close up or open.
  float lean = mix(1.0, exp(-dot(page, page) / (uZoom * uZoom * ${(LEAN * LEAN).toFixed(1)})), ground);
  float mid = 4.0 * lean * (1.0 - lean) * (1.0 - uFlat);
  at.xy = mix(uCentre + page, at.xy, lean);
  // Its depth goes with it, or the far dots would end up past the far plane.
  float w = mix(1.0, at.w, lean);
  at.zw *= w / at.w;
  float flat_ = 1.0 - lean * (1.0 - uFlat);
  gl_Position = clip(at);

  float near = uMouseOn * exp(-length(at.xy - uMouse) / 110.0);
  float around = 1.0 - smoothstep(0.55, 1.0, length((at.xy - uCentre) / uRadii));
  float town = min(1.0, abs(aLight) * (1.0 + 0.7 * near)) * around;
  town *= 1.0 - upright * smoothstep(0.35, 0.95, uFlat);

  // Leaning back the grid gets dimmer with the distance, as its rows close up.
  float lying = 0.2 * mix(1.0, aLight, around) * clamp(1.5 / (at.w * at.w) - 0.35, 0.3, 1.3) + 0.2 * near;
  float alpha = mix(town, mix(lying, aPart.y, flat_ * flat_) * (1.0 - 0.45 * mid), ground);
  // A column's own dots, only where its line is away.
  float away = uSway * (1.0 - smoothstep(uAway * 0.75, uAway, abs(page.y)));
  alpha *= mix(1.0, away, ground * aPart.z);
  vAccent = step(aLight, -0.001);
  vSize = mix(uDot * (0.8 + 0.35 * abs(aLight) + 0.3 * near), uGridDot, ground) / at.w;
  gl_PointSize = vSize;
  vAlpha = alpha * uShow;
}
`;

// The lines, worked out anew for each frame (see `trace`).
const LINE_VERT = `
attribute vec4 aPos; // x, y in CSS pixels, depth, light
uniform vec2 uView;
uniform float uGridDot;
varying float vAlpha;
varying float vSize;
varying float vAccent;
void main() {
  gl_Position = vec4(aPos.x / uView.x * 2.0 - 1.0, 1.0 - aPos.y / uView.y * 2.0, aPos.z, 1.0);
  vAccent = 0.0;
  vSize = uGridDot * 1.5;
  gl_PointSize = vSize;
  vAlpha = aPos.w;
}
`;

const pairs = (p) => Array.from({ length: p.length / 2 }, (_, i) => [p[i * 2], p[i * 2 + 1]]);

const carBox = ([x, y, across]) => {
  const [l, w] = across ? [2.1, 0.9] : [0.9, 2.1];
  return [[x - l, y - w], [x + l, y - w], [x + l, y + w], [x - l, y + w]];
};

function solids({ blocks, skylight, trees, cars }) {
  const out = [];
  const v = ([x, y], z) => out.push(x, y, z, 0);
  const prism = (p, z0, z1, tris) => {
    p.forEach((b, i) => {
      const a = p[(i || p.length) - 1];
      v(a, z0); v(b, z0); v(b, z1);
      v(a, z0); v(b, z1); v(a, z1);
    });
    for (const t of tris) v(p[t], z1);
  };
  for (const [, z0, z1, p, tris] of blocks) prism(pairs(p), z0, z1, tris);
  for (const car of cars) prism(carBox(car), 0, 1.3, [0, 1, 2, 0, 2, 3]);
  const [z, rise, ...p] = skylight;
  const glass = ridge(pairs(p));
  for (const [a, b, c] of glass.faces) for (const q of [a, b, c]) v(q, glass.top.includes(q) ? z + rise : z);
  treeSolid(trees, () => v);
  return new Float32Array(out);
}

// The hipped skylight over its four corners, long sides 1-2 and 3-0.
function ridge([a, b, c, d]) {
  const w = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2, l = Math.hypot(c[0] - b[0], c[1] - b[1]);
  const mix = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const r0 = mix(mix(a, b, 0.5), mix(d, c, 0.5), w / l), r1 = mix(mix(a, b, 0.5), mix(d, c, 0.5), 1 - w / l);
  return { top: [r0, r1], faces: [[a, b, r0], [b, c, r1], [b, r1, r0], [c, d, r1], [d, a, r0], [d, r0, r1]] };
}

function dots({ blocks, skylight, glass, ribs, lines, logo, flags, roads, trees, cars }) {
  const out = [];
  const put = (x, y, z, light, part = 0) => out.push(x, y, z, 0, light, part, 0, 0);
  const seen = (nx, ny) => Math.sin(TURN) * nx + Math.cos(TURN) * ny < -0.1;

  const [wall, ...rays] = logo;
  const xs = rays.filter((_, i) => i % 2 === 0), zs = rays.filter((_, i) => i % 2);
  const sign = { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2, r: (Math.max(...zs) - Math.min(...zs)) / 2 + 0.5 };
  const onSign = (x, y, z) => Math.abs(y - wall) < 0.5 && Math.hypot(x - sign.x, z - sign.z) < sign.r;

  for (const [kind, z0, z1, flat] of blocks) {
    const p = pairs(flat);
    const bright = kind === MAIN ? 1 : kind === PLANT ? 0.8 : 0.6;
    const fine = kind === OTHER ? 0.85 : 0.55;
    const wallStep = kind === MAIN ? 0.95 : 1.4;
    p.forEach((b, i) => {
      const a = p[(i || p.length) - 1];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      const nx = dy / len, ny = -dx / len;
      along(...a, ...b, fine, (x, y) => put(x, y, z1, bright));
      if (!seen(nx, ny)) return;
      // A corner only where the wall turns, not along a curve.
      const before = p[(i + p.length - 2) % p.length];
      const turn = Math.abs(((a[0] - before[0]) * dy - (a[1] - before[1]) * dx) / len / Math.hypot(a[0] - before[0], a[1] - before[1]));
      if (turn > 0.6) along(z0, 0, z1, 0, fine, (z) => put(...a, z, 0.55 * bright, 1));
      const after = p[(i + 1) % p.length];
      const next = Math.abs(((after[0] - b[0]) * dy - (after[1] - b[1]) * dx) / len / Math.hypot(after[0] - b[0], after[1] - b[1]));
      if (next > 0.6) along(z0, 0, z1, 0, fine, (z) => put(...b, z, 0.55 * bright, 1));
      if (kind === PLANT) return;
      const wall = (0.2 + 0.25 * Math.max(0, facing(nx, ny))) * (kind === MAIN ? (z0 > 0 ? 1.9 : 1.35) : 0.8);
      const n = Math.max(1, Math.round(len / wallStep));
      for (let c = 0; c < n; c++) {
        const x = a[0] + (dx * (c + 0.5)) / n, y = a[1] + (dy * (c + 0.5)) / n;
        if (kind === MAIN && glass.some(([x0, y0, x1, y1]) => Math.hypot(x1 - x0, y1 - y0) > 4 && inFront(x, y, x0, y0, x1, y1) && z0 === 0)) continue;
        for (let z = z0 + 0.5; z < z1 - 0.3; z += wallStep) if (!onSign(x, y, z)) put(x, y, z, wall, 1);
      }
    });
    if (kind === PLANT) continue;
    // The roof, left out where something stands on it.
    const on = blocks.filter((b) => b[2] > z1 && b[1] <= z1 && b[3] !== flat).map((b) => b[3]);
    const step = kind === MAIN ? 1.1 : 1.7;
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    const up = rows(Math.min(...ys), Math.max(...ys), step);
    for (const x of rows(Math.min(...xs), Math.max(...xs), step)) {
      for (const y of up) {
        if (contains(flat, x, y) && !on.some((o) => contains(o, x, y))) put(x, y, z1, (kind === MAIN ? 0.3 : 0.2));
      }
    }
  }

  // The skylight: its edges, then its panes.
  const [z, rise, ...corners] = skylight;
  const p = pairs(corners), { top } = ridge(p);
  const edge = (a, za, b, zb, step, light) => {
    const n = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1], zb - za) / step);
    for (let i = 0; i <= n; i++) put(a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n, za + ((zb - za) * i) / n, light);
  };
  p.forEach((a, i) => {
    edge(a, z, p[(i + 1) % 4], z, 0.45, 0.9);
    edge(a, z, top[i < 2 ? 0 : 1], z + rise, 0.45, 0.9);
  });
  edge(top[0], z + rise, top[1], z + rise, 0.45, 1);
  for (let k = 1; k < 11; k++) {
    const y = p[0][1] + ((p[3][1] - p[0][1]) * k) / 11;
    // Straight up to the ridge, or near the ends to where the glass turns.
    const up = Math.min(1, Math.min(p[0][1] - y, y - p[3][1]) / (p[0][1] - top[0][1]));
    for (const side of [p[0][0], p[1][0]]) edge([side, y], z, [side + (top[0][0] - side) * up, y], z + rise * up, 0.6, 0.5);
  }

  // Glass: the mullions of each pane, a little in front of the wall.
  for (const [x0, y0, x1, y1, z0, z1, cols, rows] of glass) {
    const l = Math.hypot(x1 - x0, y1 - y0), nx = ((y1 - y0) / l) * 0.15, ny = (-(x1 - x0) / l) * 0.15;
    const at = (t) => [x0 + (x1 - x0) * t + nx, y0 + (y1 - y0) * t + ny];
    for (let c = 0; c <= cols; c++) along(z0, 0, z1, 0, 0.5, (h) => put(...at(c / cols), h, 0.62, 1));
    for (let r = 0; r <= rows; r++) along(0, 0, 1, 0, 0.5 / l, (t) => put(...at(t), z0 + ((z1 - z0) * r) / rows, 0.62, 1));
  }
  for (const [x, y, z0, z1] of ribs) for (const o of [-0.35, 0.35]) along(z0, 0, z1, 0, 0.4, (h) => put(x, y + o, h, 0.6, 1));

  // The sign: each ray filled in from its point. The dots add up, so none of the
  // wall's are behind it (above), and its own keep low, or it would turn white.
  for (let i = 0; i < rays.length; i += 6) {
    const [ax, az, bx, bz, cx, cz] = rays.slice(i, i + 6);
    for (const s of [0, 0.5, 1]) along(ax, az, bx + (cx - bx) * s, bz + (cz - bz) * s, 0.36, (x, h) => put(x, wall, h, -0.62, 1));
  }
  for (const [x, y] of flags) {
    along(0, 0, 8.4, 0, 0.45, (h) => put(x, y, h, 0.45, 1));
    for (const s of [0, 0.5, 1]) along(0.1, 7.6, 0.2 + 1.1 * s, 3.4 + 0.5 * s, 0.5, (o, h) => put(x + o, y, h, -0.6, 1));
  }

  for (const [h, light, ...line] of lines) {
    pairs(line).reduce((a, b) => (along(...a, ...b, 0.6, (x, y) => put(x, y, h, light)), b));
  }
  for (const car of cars) {
    const box = carBox(car);
    box.forEach((b, i) => {
      along(...box[(i + 3) % 4], ...b, 0.6, (x, y) => (put(x, y, 1.3, 0.7), put(x, y, 0.5, 0.35, 1)));
    });
  }
  treeDots(trees, (x, y, h, light) => put(x, y, h, light * 0.9));
  // One kerb of the street on the left is a line of the page's.
  const onRoad = kerbs(roads, 0.8, (x, y, light) => (x < -31 || x > -25 || y < -59) && put(x, y, 0, light * 0.7 * (1 - ease((Math.abs(y) - 8) / 34))));

  const taken = (x, y) => onRoad(x, y) || blocks.some((b) => b[1] === 0 && contains(b[3], x, y));
  return { points: new Float32Array(out), taken };
}

const inFront = (x, y, x0, y0, x1, y1) => {
  const l = Math.hypot(x1 - x0, y1 - y0), dx = (x1 - x0) / l, dy = (y1 - y0) / l;
  const t = (x - x0) * dx + (y - y0) * dy;
  return t > 0 && t < l && Math.abs((x - x0) * dy - (y - y0) * dx) < 0.5;
};

// The page's grid, put on the ground under the plan: all of the window, and what
// comes into it as the ground leans back. `x` and `columns` are in CSS pixels from
// the middle of the building; `columns` are the lit ones, outer ones last.
function layGround(taken, { reach, zoom, x, step, columns }) {
  const out = [];
  const rows = Math.ceil(reach / step);
  for (let i = Math.floor((-reach - x) / step); x + i * step < reach; i++) {
    const px = x + i * step;
    const own = columns.findIndex((c) => Math.abs(c - px) < step / 2);
    if (own > 1) continue;
    for (let j = -rows; j <= rows; j++) {
      const py = j * step;
      if (Math.hypot(px, py) < reach) out.push(px / zoom, -py / zoom, 0, 0, taken(px / zoom, -py / zoom) ? 0 : 1, 2, 0.148, own < 0 ? 0 : 1);
    }
  }
  return new Float32Array(out);
}

// From a to b, leaving along da and arriving along db: points close together.
function curve(a, da, b, db) {
  const pull = 1.1 * Math.hypot(b[0] - a[0], b[1] - a[1]);
  return Array.from({ length: 65 }, (_, i) => {
    const t = i / 64, t2 = t * t, t3 = t2 * t;
    return [0, 1].map((k) => (2 * t3 - 3 * t2 + 1) * a[k] + (t3 - 2 * t2 + t) * pull * da[k] + (3 * t2 - 2 * t3) * b[k] + (t3 - t2) * pull * db[k]);
  });
}

// `spot` is the room left for it on the page: the building stands in its middle.
// `gridOf` tells where the page's grid is, in CSS pixels. Returns how much of
// that this draws instead.
export async function startOffice(canvas, spot, makeProgram, gridOf) {
  const res = await fetch(new URL('office.json', import.meta.url));
  if (!res.ok) throw new Error(`office.json: ${res.status}`);
  const data = await res.json();
  // preserveDrawingBuffer: see home.js.
  const gl = canvas.getContext('webgl', { antialias: false, alpha: true, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL unavailable');

  const shared = ['uView', 'uCentre', 'uZoom', 'uTurn', 'uTilt', 'uFlat', 'uPan', 'uPlace', 'uGrow'];
  const solid = makeProgram(gl, SOLID_VERT, SOLID_FRAG, shared);
  const point = makeProgram(gl, DOT_VERT, DOT_FRAG, [...shared, 'uMouse', 'uMouseOn', 'uDot', 'uGridDot', 'uSlide', 'uAway', 'uSway', 'uShow', 'uRadii']);
  const thread = makeProgram(gl, LINE_VERT, DOT_FRAG, ['uView', 'uGridDot']);
  const upload = (array, buffer = gl.createBuffer()) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, array, gl.STATIC_DRAW);
    return buffer;
  };
  const volumes = solids(data);
  const { points, taken } = dots(data);
  const volumeBuffer = upload(volumes), pointBuffer = upload(points), groundBuffer = gl.createBuffer(), lineBuffer = gl.createBuffer();

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.clearColor(0, 0, 0, 0);

  const pointer = { x: 0, y: 0, on: 0, targetOn: 0, turn: 0, targetTurn: 0 };
  let w = 0, h = 0, dpr = 1, zoom = 1, step = 18, groundCount = 0;
  let up = 0; // 0 a flat plan, 1 the building standing
  let columns = []; // the page's lines, from the middle of the building: the two beside the text first
  let sway = 0; // 0 the lines in their columns, 1 bent in to the streets
  let show = 0; // 0 the page's own grid, 1 the one here
  let last = 0, queued = false, blank = true;
  // How far the canvas goes past the window, at the top and at the bottom. All is
  // worked out from the window's corner, and moved down by this to be drawn.
  const over = -parseFloat(getComputedStyle(canvas).top);

  // True if there was anything to do: it empties the canvas.
  function resize() {
    const nw = canvas.clientWidth, nh = canvas.clientHeight - 2 * over, nd = Math.min(window.devicePixelRatio || 1, 2);
    if (nw === w && nh === h && nd === dpr) return false;
    [w, h, dpr] = [nw, nh, nd];
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round((h + 2 * over) * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
    if (!w || !h) return true;
    zoom = narrow.matches ? 3.5 : 5 * Math.min(1.25, Math.max(0.9, h / 900));
    const grid = gridOf(), x = place().x;
    step = grid.step;
    // On the grid's columns, as the page draws them.
    const lit = grid.edges.map((e) => grid.x - x + Math.round((e - grid.x) / step) * step);
    columns = lit.length > 2 ? [lit[1], lit[2], lit[0], lit[3]] : lit;
    const ground = layGround(taken, { reach: Math.max(1.35 * Math.hypot(w, h), 2 * h), zoom, step, x: grid.x - x, columns });
    groundCount = ground.length / 8;
    upload(ground, groundBuffer);
    return true;
  }

  // The middle of the building on the canvas, when the ground is flat.
  function place() {
    const box = spot.getBoundingClientRect(), own = canvas.getBoundingClientRect();
    return { x: box.left + box.width / 2 - own.left, y: box.top + box.height / 2 };
  }

  // Where the building is down the window: 0 at the top, 1 at the bottom. It
  // stands in between, and is flat before it leaves. Against the canvas's height:
  // a phone's toolbar changes the window's during the scroll.
  const IN = [1.05, 0.56], OUT = [0.36, -0.08];
  // The ground here takes over from the page's grid once the hero's town is done,
  // and gives it back when the streets have left over the top.
  const LAST = -0.88;
  const first = () => Math.min(1.3, (place().y + window.scrollY) / h - 1);
  const ramp = (c, from, to) => Math.min(1, Math.max(0, (c - from) / (to - from)));
  const upAt = (c) => Math.min(ramp(c, ...IN), ramp(c, OUT[1], OUT[0]));
  const showAt = (c) => Math.min(ramp(c, first(), first() - 0.05), ramp(c, LAST, LAST + 0.05));
  const swayAt = (c) => ramp(c, first() - 0.05, 0.8);
  const flatness = (m) => 1 - ease(m);

  // The browser scrolls the text by itself, some frames ahead of what is drawn
  // here: on a phone the building would trail behind its title. So the canvas goes
  // with the page too, but for either end, where the ground is the page's grid and
  // stands still: it changes over halfway through the slide (see `slideAt`).
  function attach(c) {
    const on = reduceMotion || (c < first() - SLIDE / 2 && c > LAST + SLIDE / 2);
    canvas.style.position = on ? 'absolute' : '';
    canvas.style.transform = on ? `translateY(${window.scrollY}px)` : '';
  }

  // The page's grid doesn't scroll, the ground does: at either end it slides from
  // one to the other, and as far as it takes to end up dot on dot.
  const SLIDE = 0.28;
  function slideAt(y, H) {
    const c = y / H;
    const from = c > 0.3 ? first() : LAST, to = c > 0.3 ? from - SLIDE : from + SLIDE;
    // Pixels the page moves while the ground is still held back.
    const area = (a) => {
      const t = Math.min(1, Math.max(0, (to - a) / (to - from)));
      return (to - from) * (t ** 3 - t ** 4 / 2 + Math.max(0, (to - a) / (to - from) - 1)) * H;
    };
    const natural = area(from), off = rowsOff(from * H);
    return (area(c) * (off + Math.round((natural - off) / step) * step)) / natural;
  }
  // From the ground's row through the building's middle to the next of the grid's.
  const rowsOff = (y) => ((((gridOf().y - y) % step) + step) % step);

  // The lines as dots, always a step of the grid apart along the line, whichever
  // way it goes. The outer two stay where they are. `on` is a place on the ground
  // as the shader would put it: x, y and depth.
  function trace(at, flat, slide, on) {
    const out = [], bent = reduceMotion ? 1 : ease(sway);
    const far = STRAIGHT * zoom + BEND * h, last = Math.round(far / step);
    const row = (j) => at.y + slide + j * step;
    const dot = (x, y, z, light) => y > -20 && y < h + 2 * over + 20 && out.push(x, y, z, light);
    const from = Math.floor((-20 - at.y - slide) / step), to = Math.ceil((h + 2 * over + 20 - at.y - slide) / step);
    const [left, right] = [at.x + columns[0], at.x + columns[1]];
    columns.forEach((column, i) => {
      const x = at.x + column;
      for (let j = from; j <= to; j++) if (i > 1 || Math.abs(j) >= last) dot(x, row(j), -0.99, 0.4625);
      if (i > 1) return;
      for (const side of [1, -1]) {
        // Along the street from beside the building, then over to the column.
        const street = [];
        for (let m = 0; m <= STRAIGHT; m += 2) street.push(on(KERBS[i], -side * m));
        const a = street[street.length - 1], b = street[street.length - 2], l = Math.hypot(a[0] - b[0], a[1] - b[1]);
        const way = curve(a, [(a[0] - b[0]) / l, (a[1] - b[1]) / l], [x, row(side * last)], [0, side]);
        const path = [...street, ...way.slice(1).map((q) => [...q, -0.99])].map(([px, py, z]) => [x + (px - x) * bent, py, z]).reverse();
        const length = path.reduce((sum, q, k) => sum + (k ? Math.hypot(q[0] - path[k - 1][0], q[1] - path[k - 1][1]) : 0), 0);
        // From the column, where a dot of the grid already is, towards the building.
        let next = step, gone = 0;
        for (let k = 1; k < path.length; k++) {
          const [p, q] = [path[k - 1], path[k]], d = Math.hypot(q[0] - p[0], q[1] - p[1]);
          for (; next <= gone + d; next += step) {
            const t = (next - gone) / d, px = p[0] + (q[0] - p[0]) * t, py = p[1] + (q[1] - p[1]) * t;
            const by = 1 - ease((Math.hypot((px - at.x) / ROOM[0], (py - at.y) / ROOM[1]) / zoom - 0.5) / 0.5);
            // Low on the way, and lower behind the text. A small window has little
            // room for the curves, so there they keep more light.
            const off = ease(Math.abs(px - x) / 70);
            const behind = ease((px - left) / 60) * ease((right - px) / 60);
            let light = 0.4625 + ((narrow.matches ? 0.34 : 0.3) - 0.11 * behind - 0.4625) * off;
            // Above the standing building a street runs away to the back: there the
            // line fades out instead of turning round to meet it.
            if (side < 0) light *= 1 - (1 - flat) * ease((next / length) / 0.4);
            // Near the building it can be behind it; further out nothing is in front.
            dot(px, py, by > 0 ? Math.max(q[2], a[2]) : -0.99, light + (0.45 - light) * by);
          }
          gone += d;
        }
      }
    });
    return new Float32Array(out);
  }

  function draw() {
    const { x, y } = place(), at = { x, y: y + over };
    const flat = reduceMotion ? 0 : flatness(up);
    const slide = reduceMotion ? 0 : slideAt(y, h);
    const tilt = ELEVATION + (Math.PI / 2 - ELEVATION) * flat;
    const use = ({ program, u }) => {
      gl.useProgram(program);
      gl.uniform2f(u.uView, w, h + 2 * over);
      gl.uniform2f(u.uCentre, at.x, at.y + 5 * zoom * (1 - flat));
      gl.uniform1f(u.uZoom, zoom);
      gl.uniform1f(u.uTurn, (TURN + pointer.turn) * (1 - flat));
      gl.uniform2f(u.uTilt, Math.cos(tilt), Math.sin(tilt));
      gl.uniform1f(u.uFlat, flat);
      gl.uniform1f(u.uPan, 0);
      gl.uniform1f(u.uGrow, reduceMotion ? 1 : 0.5 * ease((up - 0.15) / 0.85));
      gl.uniform4f(u.uPlace, 0, 0, 1, 0);
    };
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    blank = show <= 0;
    if (blank) return;

    use(solid);
    gl.enableVertexAttribArray(solid.a.aPos);
    gl.bindBuffer(gl.ARRAY_BUFFER, volumeBuffer);
    gl.vertexAttribPointer(solid.a.aPos, 4, gl.FLOAT, false, 0, 0);
    gl.colorMask(false, false, false, false);
    gl.drawArrays(gl.TRIANGLES, 0, volumes.length / 4);
    gl.colorMask(true, true, true, true);
    gl.depthMask(false);
    gl.disableVertexAttribArray(solid.a.aPos);

    use(point);
    const { u, a } = point;
    gl.uniform2f(u.uMouse, pointer.x, pointer.y + over);
    gl.uniform1f(u.uMouseOn, pointer.on);
    gl.uniform1f(u.uDot, (narrow.matches ? 1.5 : 1.9) * dpr);
    gl.uniform1f(u.uGridDot, (narrow.matches ? 2.2 : 2.4) * dpr);
    gl.uniform1f(u.uSlide, slide);
    gl.uniform1f(u.uAway, STRAIGHT * zoom + BEND * h);
    gl.uniform1f(u.uSway, ease(sway));
    gl.uniform1f(u.uShow, show);
    gl.uniform2f(u.uRadii, ROOM[0] * zoom, ROOM[1] * zoom);
    for (const name of ['aPos', 'aLight', 'aPart']) gl.enableVertexAttribArray(a[name]);
    for (const [buffer, count] of [[pointBuffer, points.length / 8], [groundBuffer, groundCount]]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(a.aPos, 4, gl.FLOAT, false, 32, 0);
      gl.vertexAttribPointer(a.aLight, 1, gl.FLOAT, false, 32, 16);
      gl.vertexAttribPointer(a.aPart, 3, gl.FLOAT, false, 32, 20);
      gl.drawArrays(gl.POINTS, 0, count);
    }
    for (const name of ['aPos', 'aLight', 'aPart']) gl.disableVertexAttribArray(a[name]);

    // The same projection as in the shader, for the ground.
    const turn = (TURN + pointer.turn) * (1 - flat), ct = Math.cos(turn), st = Math.sin(turn);
    const on = (gx, gy) => {
      const qy = st * gx + ct * gy, ahead = (qy * Math.cos(tilt)) / DISTANCE, w1 = 1 + ahead * (1 - flat);
      const z = (1.142857 * (1 + ahead) - 0.428571) * (1 - flat) + 0.8 * ahead * flat;
      return [at.x + ((ct * gx - st * gy) * zoom) / w1, at.y + 5 * zoom * (1 - flat) - (qy * Math.sin(tilt) * zoom) / w1, z / w1 - 0.004];
    };
    const line = trace(at, flat, slide, on);
    for (let i = 3; i < line.length; i += 4) line[i] *= show;
    gl.useProgram(thread.program);
    gl.uniform2f(thread.u.uView, w, h + 2 * over);
    gl.uniform1f(thread.u.uGridDot, (narrow.matches ? 2.2 : 2.4) * dpr);
    gl.bindBuffer(gl.ARRAY_BUFFER, lineBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, line, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(thread.a.aPos);
    gl.vertexAttribPointer(thread.a.aPos, 4, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.POINTS, 0, line.length / 4);
    gl.disableVertexAttribArray(thread.a.aPos);
  }
  const where = () => place().y / h;
  function frame(now) {
    queued = false;
    const c = where(), follow = reduceMotion ? 1 : 1 - Math.exp(-Math.min(50, now - last) / 110);
    const towards = (value, target) => (Math.abs(target - value) < 0.0015 ? target : value + (target - value) * follow);
    const targets = reduceMotion ? [1, 1, ease(upAt(c))] : [upAt(c), swayAt(c), showAt(c)];
    const before = [up, sway, show];
    last = now;
    [up, sway, show] = before.map((value, i) => towards(value, targets[i]));
    pointer.on += (pointer.targetOn - pointer.on) * 0.1;
    pointer.turn += (pointer.targetTurn - pointer.turn) * 0.06;
    canvas.style.visibility = show > 0 ? 'visible' : 'hidden';
    attach(c);
    if (show > 0 || !blank) draw();
    const moving = Math.abs(pointer.targetOn - pointer.on) > 0.004 || Math.abs(pointer.targetTurn - pointer.turn) > 0.0002;
    if ([up, sway, show].some((value, i) => value !== targets[i]) || (moving && show > 0)) queue();
  }
  function queue() {
    if (queued) return;
    queued = true;
    if (performance.now() - last > 100) last = performance.now() - 8;
    requestAnimationFrame(frame);
  }

  if (!reduceMotion) {
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || show === 0) return;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.targetOn = 1;
      pointer.targetTurn = ((e.clientX / window.innerWidth) * 2 - 1) * 0.08;
      queue();
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => {
      pointer.targetOn = 0;
      pointer.targetTurn = 0;
      queue();
    });
  }
  window.addEventListener('scroll', queue, { passive: true });
  window.addEventListener('resize', queue);
  new ResizeObserver(() => {
    if (!resize()) return;
    draw();
    queue();
  }).observe(canvas);

  // With reduced motion the grid is only drawn on scroll, maybe before this is:
  // so from where the page is, not from the last frame here.
  return { handover: () => (reduceMotion ? ease(upAt(where())) : show) };
}
