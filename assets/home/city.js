// The hero's neighbourhood, drawn in dots on a canvas of its own that scrolls
// away with the hero (home.js keeps the dot grid behind the rest of the page).
//
// city.json holds building outlines (height, outline, triangles, roofs, where
// the balconies are, how many bays), boxes on the roofs, trees, roads with a
// width, and rails, in metres around the first building, which is the one drawn
// in the accent colour. Map data © OpenStreetMap contributors.
//
// Dots alone would show every building through the ones in front, so each frame
// first draws the solid volumes into the depth buffer only, then the dots.

const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const narrow = matchMedia('(max-width: 720px)');

// The camera: how far it stands, in metres, and how high above the horizon.
const DISTANCE = 334;
const ELEVATION = 0.778;
const FLOOR = 3.1;
// Rise of the roofs per metre.
const PITCH = 0.38;
// Towards the sun, on the ground, and how long a shadow a metre of height casts.
const SUN = [-0.75, -0.66];
const SHADOW = 0.55;
// Metres from the middle: balconies and ground up to here, nothing past there.
const DETAILED = 135;
const BALCONIES = 85;
const REACH = 235;

const COMMON = `
uniform vec2 uView;     // canvas size, CSS pixels
uniform vec2 uCentre;   // where the first building stands, -1..1
uniform float uZoom;    // CSS pixels per metre
uniform float uTurn;
uniform vec4 uPlace;    // where the train's cars are: x, y, direction; else 0, 0, 1, 0
uniform float uGrow;    // 0..1, the buildings coming up, the first one first

vec2 placed(vec2 p) {
  return uPlace.xy + vec2(uPlace.z * p.x - uPlace.w * p.y, uPlace.w * p.x + uPlace.z * p.y);
}

// bias: metres towards the camera, for the depth test only.
vec4 project(vec3 p, float delay, float bias) {
  float z = p.z * smoothstep(0.0, 1.0, uGrow * 2.0 - delay);
  float ct = cos(uTurn), st = sin(uTurn);
  vec2 g = placed(p.xy);
  vec2 q = vec2(ct * g.x - st * g.y, st * g.x + ct * g.y);
  float ce = ${Math.cos(ELEVATION).toFixed(5)}, se = ${Math.sin(ELEVATION).toFixed(5)};
  float w = 1.0 + (q.y * ce - z * se) / ${DISTANCE.toFixed(1)};
  vec2 ndc = uCentre + vec2(q.x, q.y * se + z * ce) * uZoom * 2.0 / (w * uView);
  // Near plane at 0.2 times the distance, far plane at 3 times.
  return vec4(ndc * w, 1.142857 * (w - bias / ${DISTANCE.toFixed(1)}) - 0.428571, w);
}
`;

const SOLID_VERT = `
attribute vec4 aPos; // x, y, height, delay
${COMMON}
void main() { gl_Position = project(aPos.xyz, aPos.w, 0.0); }
`;

const SOLID_FRAG = `
precision mediump float;
void main() { gl_FragColor = vec4(0.0); }
`;

const DOT_VERT = `
attribute vec4 aPos;
attribute float aLight; // negative: in the accent colour
uniform vec2 uMouse;
uniform float uMouseOn;
uniform float uDot;
varying float vAlpha;
varying float vSize;
varying float vAccent;
${COMMON}
void main() {
  gl_Position = project(aPos.xyz, aPos.w, 0.8);
  vec2 d = (gl_Position.xy / gl_Position.w - uMouse) * uView * 0.5;
  float near = uMouseOn * exp(-length(d) / 110.0);
  // Dimmer with the distance from the middle, and gone before the data ends.
  float r = length(placed(aPos.xy));
  float fade = (1.0 - 0.6 * smoothstep(50.0, 150.0, r)) * (1.0 - smoothstep(150.0, 235.0, r));
  vAccent = step(aLight, 0.0);
  vSize = uDot * (0.8 + 0.35 * abs(aLight) + 0.3 * near) / gl_Position.w;
  gl_PointSize = vSize;
  vAlpha = min(1.0, abs(aLight) * (1.0 + 0.7 * near)) * fade * smoothstep(0.0, 0.4, uGrow);
}
`;

const DOT_FRAG = `
precision mediump float;
varying float vAlpha;
varying float vSize;
varying float vAccent;
void main() {
  float r = length(gl_PointCoord - 0.5);
  float aa = clamp(1.2 / vSize, 0.05, 0.5);
  float a = vAlpha * (1.0 - smoothstep(0.5 - aa, 0.5, r));
  if (a <= 0.0) discard;
  gl_FragColor = vec4(mix(vec3(0.95, 0.95, 0.93), vec3(1.0, 0.36, 0.34), vAccent) * a, a);
}
`;

const delayAt = (x, y) => Math.min(1, Math.hypot(x, y) / 240);

// Walks a line in even steps, both ends included.
function along(x0, y0, x1, y1, step, dot) {
  const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
  for (let i = 0; i <= n; i++) dot(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
}

function contains(p, x, y) {
  let inside = false;
  for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
    if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) inside = !inside;
  }
  return inside;
}

// One pitched roof: its ridge runs from a to b, half as wide as `w`, and each
// end is either hipped or a gable. A building can have several, crossing.
function roofShape([ax, ay, bx, by, w, hipA, hipB]) {
  const L = Math.hypot(bx - ax, by - ay);
  const ux = (bx - ax) / L, uy = (by - ay) / L;
  const at = (u, v) => [ax + ux * u - uy * v, ay + uy * u + ux * v];
  // Height above the eaves, or -1 outside.
  const local = (u, v) => {
    if (u < -0.2 || u > L + 0.2 || Math.abs(v) > w + 0.2) return -1;
    let d = w - Math.abs(v);
    if (hipA) d = Math.min(d, u);
    if (hipB) d = Math.min(d, L - u);
    return Math.max(0, d) * PITCH;
  };
  return {
    L, w, ux, uy, hipA, hipB, at, local,
    height: (x, y) => local((x - ax) * ux + (y - ay) * uy, (y - ay) * ux - (x - ax) * uy),
    r0: hipA ? Math.min(w, L / 2) : 0,
    r1: L - (hipB ? Math.min(w, L / 2) : 0),
  };
}

// How a surface facing (nx, ny) on the ground meets the sun, -1..1.
const facing = (nx, ny) => nx * SUN[0] + ny * SUN[1];

function solids({ buildings, boxes, trees }) {
  const out = [];
  const walls = (p, z0, z1, v) => {
    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const a = [p[j], p[j + 1]], b = [p[i], p[i + 1]];
      v(a, z0); v(b, z0); v(b, z1);
      v(a, z0); v(b, z1); v(a, z1);
    }
  };
  const vertex = (x, y) => {
    const delay = delayAt(x, y);
    return (q, z) => out.push(q[0], q[1], z, delay);
  };
  for (const [h, p, tris, roofs] of buildings) {
    const v = vertex(p[0], p[1]);
    for (const t of tris) v([p[t * 2], p[t * 2 + 1]], h);
    walls(p, 0, h, v);
    for (const part of roofs) {
      const f = roofShape(part);
      const top = h + f.local(f.r0, 0);
      const R0 = f.at(f.r0, 0), R1 = f.at(f.r1, 0);
      const A = f.at(0, -f.w), B = f.at(0, f.w), C = f.at(f.L, -f.w), D = f.at(f.L, f.w);
      for (const [c, d] of [[A, C], [B, D]]) {
        v(c, h); v(d, h); v(R1, top);
        v(c, h); v(R1, top); v(R0, top);
      }
      v(A, h); v(B, h); v(R0, top);
      v(C, h); v(D, h); v(R1, top);
    }
  }
  for (const [z0, z1, p] of boxes) {
    const v = vertex(p[0], p[1]);
    const c = (i) => [p[i * 2], p[i * 2 + 1]];
    walls(p, z0, z1, v);
    for (const i of [0, 1, 2, 0, 2, 3]) v(c(i), z1);
  }
  // Trees hide what is behind them too: a plain ball, inside their dots.
  for (const [x, y, rad, h] of trees) {
    const v = vertex(x, y);
    const ball = (i, j) => {
      const a = (i / 8) * Math.PI * 2, b = (j / 5) * Math.PI;
      v([x + Math.cos(a) * Math.sin(b) * rad * 0.82, y + Math.sin(a) * Math.sin(b) * rad * 0.82], h * (0.55 - 0.37 * Math.cos(b)));
    };
    for (let i = 0; i < 8; i++) {
      for (let j = 0; j < 5; j++) {
        ball(i, j); ball(i + 1, j); ball(i + 1, j + 1);
        ball(i, j); ball(i + 1, j + 1); ball(i, j + 1);
      }
    }
  }
  return new Float32Array(out);
}

function dots({ buildings, roads, rails, boxes, trees }) {
  const out = [];

  buildings.forEach(([h, p, , roofs, balconies, bays], index) => {
    const away = Math.hypot(p[0], p[1]);
    if (away > REACH) return;
    const delay = delayAt(p[0], p[1]);
    const sign = index === 0 ? -1 : 1;
    const dot = (x, y, z, light) => out.push(x, y, z, delay, Math.min(1, light * (index === 0 ? 1.7 : 1)) * sign);
    const close = away < DETAILED;
    const storeys = Math.max(1, Math.round(h / FLOOR));
    const floor = h / storeys;
    const shapes = roofs.map(roofShape);
    const top = (x, y) => h + Math.max(0, ...shapes.map((f) => f.height(x, y)));
    const fine = close ? 0.5 : 0.9;

    for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) {
      const dx = p[i] - p[j], dy = p[i + 1] - p[j + 1];
      const len = Math.hypot(dx, dy);
      const nx = dy / len, ny = -dx / len;
      // The edge of the roof, up and over on a gable.
      along(p[j], p[j + 1], p[i], p[i + 1], fine, (x, y) => dot(x, y, top(x - nx * 0.05, y - ny * 0.05), 0.85));
      // Only the walls that can face the camera.
      if (ny > 0.15) continue;
      for (const c of [j, i]) along(0, 0, h, 0, fine, (z) => dot(p[c], p[c + 1], z, 0.3 + (0.25 * z) / h));

      // The wall: plain, the sides of a block told apart by the light.
      const wall = 0.15 + 0.27 * Math.max(0, facing(nx, ny));
      const step = close ? 0.95 : 1.4;
      const cols = Math.max(1, Math.round(len / step));
      for (let c = 1; c < cols; c++) {
        const x = p[j] + (dx * c) / cols, y = p[j + 1] + (dy * c) / cols;
        const end = top(x - nx * 0.05, y - ny * 0.05);
        for (let z = 0; z < end - 0.3; z += step) dot(x, y, z, wall * (0.6 + (0.4 * z) / h));
      }

      // Balconies: a slab on each floor, standing out from the wall, with its
      // parapet, and the walls between one flat and the next.
      if (away > BALCONIES || len < 5 || !(balconies === 2 || (balconies === 1 && nx < 0))) continue;
      const out_ = 1.2, bright = 0.36 + 0.5 * Math.max(0, facing(nx, ny));
      const put = (t, o, z, light) => dot(p[j] + dx * t + nx * o, p[j + 1] + dy * t + ny * o, z, light);
      const n = Math.round(len / 0.5);
      const t0 = 0.4 / len;
      for (let k = 1; k < storeys; k++) {
        const z = k * floor;
        for (let c = 0; c <= n; c++) {
          const t = t0 + ((1 - 2 * t0) * c) / n;
          put(t, out_, z, bright);
          put(t, out_, z + 0.95, bright * 0.8);
          if (c % 2) put(t, out_, z + 0.48, bright * 0.45);
        }
        const split = len > 9 ? bays || 2 : 1;
        for (let c = 0; c <= split; c++) {
          const t = t0 + ((1 - 2 * t0) * c) / split;
          for (const o of [0.4, 0.8]) {
            put(t, o, z, bright * 0.7);
            put(t, o, z + 0.95, bright * 0.7);
          }
        }
      }
    }

    // The roof: rows of tiles along each slope, where that part is the highest.
    const step = close ? 0.85 : 1.4;
    shapes.forEach((f, self) => {
      const shown = (x, y, z) => shapes.every((g, i) => i === self || g.height(x, y) <= z + 0.02);
      const put = (u, v, light) => {
        const [x, y] = f.at(u, v), z = f.local(u, v);
        if (z >= 0 && shown(x, y, z)) dot(x, y, h + z, light);
      };
      for (let u = step / 2; u < f.L; u += step) {
        for (let v = -f.w + step / 2; v < f.w; v += step) {
          let nx = -f.uy * Math.sign(v), ny = f.ux * Math.sign(v);
          const side = f.w - Math.abs(v);
          if (f.hipA && u < side) [nx, ny] = [-f.ux, -f.uy];
          else if (f.hipB && f.L - u < side) [nx, ny] = [f.ux, f.uy];
          put(u, v, 0.3 + 0.22 * facing(nx, ny));
        }
      }
      along(f.r0, 0, f.r1, 0, fine, (u) => put(u, 0, 0.75));
      for (const side of [-1, 1]) {
        if (f.hipA) along(0, side * f.w, f.r0, 0, fine, (u, v) => put(u, v, 0.6));
        if (f.hipB) along(f.L, side * f.w, f.r1, 0, fine, (u, v) => put(u, v, 0.6));
      }
      // The valleys, where this roof runs into the first one.
      if (self > 0) {
        for (let v = -f.w; v <= f.w; v += fine * 0.7) {
          for (let u = 0.1; u < f.L; u += 0.1) {
            const [x, y] = f.at(u, v);
            if (shapes[0].height(x, y) >= f.local(u, v) && f.local(u, v) >= 0) {
              dot(x, y, h + f.local(u, v), 0.6);
              break;
            }
          }
        }
      }
    });
    if (!shapes.length) {
      const xs = p.filter((_, i) => i % 2 === 0), ys = p.filter((_, i) => i % 2);
      for (let x = Math.min(...xs); x < Math.max(...xs); x += step) {
        for (let y = Math.min(...ys); y < Math.max(...ys); y += step) if (contains(p, x, y)) dot(x, y, h, 0.3);
      }
    }
  });

  // The boxes on the roofs: stairs, tanks, dormers.
  boxes.forEach(([z0, z1, p], index) => {
    const delay = delayAt(p[0], p[1]);
    const sign = index === 0 ? -1 : 1;
    for (let i = 0, j = 6; i < 8; j = i, i += 2) {
      along(p[j], p[j + 1], p[i], p[i + 1], 0.45, (x, y) => out.push(x, y, z1, delay, 0.9 * sign));
      along(z0, 0, z1, 0, 0.5, (z) => out.push(p[i], p[i + 1], z, delay, 0.6 * sign));
    }
  });

  // Trees: dots spread evenly over a ball, the sunny side brighter.
  for (const [x, y, rad, h] of trees) {
    const delay = delayAt(x, y);
    const n = Math.round(60 * rad * Math.sqrt(h / 4));
    for (let i = 0; i < n; i++) {
      const up = 1 - (2 * (i + 0.5)) / n, a = i * 2.39996;
      const flat = Math.sqrt(1 - up * up);
      const cx = Math.cos(a) * flat, cy = Math.sin(a) * flat;
      // Lumpy rather than round, and the same on every visit.
      const lump = 1 + 0.12 * Math.sin(a * 3 + x) * Math.cos(up * 7 + y);
      const light = 0.26 + 0.2 * facing(cx, cy) + 0.14 * up;
      out.push(x + cx * rad * lump, y + cy * rad * lump, h * (0.55 + 0.45 * up * lump), delay, Math.max(0.08, light));
    }
  }

  // Roads by their two kerbs, open where another road joins.
  const segments = [];
  roads.forEach(([w, line], road) => {
    for (let i = 2; i < line.length; i += 2) {
      const [ax, ay, bx, by] = line.slice(i - 2, i + 2);
      const len = Math.hypot(bx - ax, by - ay);
      if (len > 0.01) segments.push({ road, w, ax, ay, bx, by, len, dx: (bx - ax) / len, dy: (by - ay) / len });
    }
  });
  const onRoad = (x, y, self) =>
    segments.some((s) => {
      if (s === self) return false;
      const t = Math.max(0, Math.min(s.len, (x - s.ax) * s.dx + (y - s.ay) * s.dy));
      return Math.hypot(x - s.ax - s.dx * t, y - s.ay - s.dy * t) < s.w / 2 - 0.25;
    });
  for (const s of segments) {
    const light = s.w < 3 ? 0.35 : 0.85;
    along(s.ax, s.ay, s.bx, s.by, 0.8, (x, y) => {
      for (const side of [-1, 1]) {
        const px = x - s.dy * side * (s.w / 2), py = y + s.dx * side * (s.w / 2);
        if (Math.hypot(px, py) < REACH && !onRoad(px, py, s)) out.push(px, py, 0, 0, light);
      }
    });
  }

  // The ground, faint, left out on the roads and in the buildings' shadows: it
  // sets the blocks down on something, and shows how tall they are.
  const casters = buildings
    .filter(([, p]) => Math.hypot(p[0], p[1]) < DETAILED + 30)
    .map(([h, p]) => {
      const xs = p.filter((_, i) => i % 2 === 0), ys = p.filter((_, i) => i % 2);
      const sx = -SUN[0] * h * SHADOW, sy = -SUN[1] * h * SHADOW;
      return {
        p, sx, sy, n: Math.ceil(Math.hypot(sx, sy) / 1.2),
        x0: Math.min(...xs) + Math.min(0, sx), x1: Math.max(...xs) + Math.max(0, sx),
        y0: Math.min(...ys) + Math.min(0, sy), y1: Math.max(...ys) + Math.max(0, sy),
      };
    });
  const shaded = (x, y) =>
    casters.some((c) => {
      if (x < c.x0 || x > c.x1 || y < c.y0 || y > c.y1) return false;
      for (let i = 0; i <= c.n; i++) if (contains(c.p, x - (c.sx * i) / c.n, y - (c.sy * i) / c.n)) return true;
      return false;
    });
  for (let x = -DETAILED; x < DETAILED; x += 1.5) {
    for (let y = -DETAILED; y < DETAILED; y += 1.5) {
      const away = Math.hypot(x, y);
      if (away > DETAILED || shaded(x, y) || onRoad(x, y)) continue;
      out.push(x, y, 0, 0, 0.27 * Math.min(1, (DETAILED - away) / 40));
    }
  }

  // Each track by its two rails and its sleepers.
  for (const [ax, ay, bx, by] of rails.flatMap((l) => l.slice(2).map((_, i) => l.slice(i, i + 4)).filter((q, i) => i % 2 === 0 && q.length === 4))) {
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const nx = -(by - ay) / len, ny = (bx - ax) / len;
    along(ax, ay, bx, by, 0.7, (x, y) => {
      if (Math.hypot(x, y) < REACH) for (const o of [-0.75, 0.75]) out.push(x + nx * o, y + ny * o, 0, 0, 0.42);
    });
    along(ax, ay, bx, by, 2.1, (x, y) => {
      if (Math.hypot(x, y) < DETAILED) for (const o of [-1.3, 0, 1.3]) out.push(x + nx * o, y + ny * o, 0, 0, 0.2);
    });
  }
  return new Float32Array(out);
}

/* The train: now and then one runs through, on the left as they do in Italy. */

const TRAIN = { cars: 4, length: 23.5, gap: 1, speed: 19, first: 3000, every: 32000 };
const CAR = { half: 1.45, low: 0.5, high: 4.1 };

// One car, along x from its middle.
function carSolid() {
  const { half, low, high } = CAR, l = TRAIN.length / 2;
  const out = [];
  const v = (x, y, z) => out.push(x, y, z, 0);
  const quad = (a, b, c, d) => [a, b, c, a, c, d].forEach((q) => v(...q));
  const ring = [[-l, -half], [l, -half], [l, half], [-l, half]];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % 4];
    quad([...a, low], [...b, low], [...b, high], [...a, high]);
  });
  quad(...ring.map((a) => [...a, high]));
  return new Float32Array(out);
}

function carDots() {
  const { half, low, high } = CAR, l = TRAIN.length / 2;
  const out = [];
  const dot = (x, y, z, light) => out.push(x, y, z, 0, light);
  for (const side of [-half, half]) {
    along(-l, 0, l, 0, 0.45, (x) => {
      dot(x, side, high, 1);
      dot(x, side, low, 0.6);
    });
    along(-l, 0, l, 0, 0.6, (x) => {
      for (const z of [1.1, 1.7, 2.9, 3.5]) dot(x, side, z, 0.38);
      dot(x, side, 2.3, 0.95);
    });
  }
  for (const end of [-l, l]) {
    along(-half, 0, half, 0, 0.45, (y) => {
      dot(end, y, high, 1);
      for (const z of [low, 1.4, 2.3, 3.2]) dot(end, y, z, 0.5);
    });
    for (const y of [-half, half]) along(low, 0, high, 0, 0.45, (z) => dot(end, y, z, 0.8));
  }
  along(-l, 0, l, 0, 0.9, (x) => {
    for (const y of [-0.7, 0, 0.7]) dot(x, y, high, 0.5);
  });
  return new Float32Array(out);
}

// A track as a function from metres along it to a place and a direction.
function follow(line) {
  const legs = [];
  let total = 0;
  for (let i = 2; i < line.length; i += 2) {
    const [ax, ay, bx, by] = line.slice(i - 2, i + 2);
    const len = Math.hypot(bx - ax, by - ay);
    legs.push({ ax, ay, dx: (bx - ax) / len, dy: (by - ay) / len, from: total, to: total + len });
    total += len;
  }
  const at = (d) => {
    const leg = legs.find((s) => d <= s.to) || legs[legs.length - 1];
    return [leg.ax + leg.dx * (d - leg.from), leg.ay + leg.dy * (d - leg.from)];
  };
  return {
    total,
    // From the car's two ends, so it turns smoothly through a bend.
    car(d) {
      const a = at(d - TRAIN.length / 2), b = at(d + TRAIN.length / 2);
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (b[0] - a[0]) / len, (b[1] - a[1]) / len];
    },
  };
}

// Resolves once the first frame is drawn.
export async function startCity(canvas, makeProgram) {
  const res = await fetch(new URL('city.json', import.meta.url));
  if (!res.ok) throw new Error(`city.json: ${res.status}`);
  const data = await res.json();

  // preserveDrawingBuffer: see home.js. It also lets a still picture stay up
  // without drawing it again.
  const gl = canvas.getContext('webgl', { antialias: false, alpha: true, preserveDrawingBuffer: true });
  if (!gl) throw new Error('WebGL unavailable');

  const shared = ['uView', 'uCentre', 'uZoom', 'uTurn', 'uPlace', 'uGrow'];
  const solid = makeProgram(gl, SOLID_VERT, SOLID_FRAG, shared);
  const point = makeProgram(gl, DOT_VERT, DOT_FRAG, [...shared, 'uMouse', 'uMouseOn', 'uDot']);

  const upload = (array) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, array, gl.STATIC_DRAW);
    return buffer;
  };
  const volumes = solids(data);
  const points = dots(data);
  const volumeBuffer = upload(volumes);
  const pointBuffer = upload(points);
  const carVolume = carSolid();
  const carPoints = carDots();
  const carVolumeBuffer = upload(carVolume);
  const carPointBuffer = upload(carPoints);
  const tracks = data.rails.map(follow);

  gl.enable(gl.DEPTH_TEST);
  gl.depthFunc(gl.LEQUAL);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.clearColor(0, 0, 0, 0);

  const pointer = { x: 0, y: 0, on: 0, targetOn: 0, turn: 0, targetTurn: 0 };
  let w = 1, h = 1, dpr = 1;
  let start = 0;
  let queued = false;
  let visible = true;
  let train = null; // { track, start }
  let trains = 0;

  // Where the cars are now; none once the last one has left the track.
  function cars(now) {
    if (!train) return [];
    const track = tracks[train.track];
    const head = ((now - train.start) / 1000) * TRAIN.speed;
    const unit = TRAIN.length + TRAIN.gap;
    if (head > track.total + unit * TRAIN.cars) {
      train = null;
      return [];
    }
    const out = [];
    for (let i = 0; i < TRAIN.cars; i++) {
      const d = head - unit * (i + 0.5);
      if (d < 0 || d > track.total) continue;
      // The near track runs left to right, the far one the other way.
      out.push(track.car(train.track === 0 ? d : track.total - d));
    }
    return out;
  }
  // The first one starts part of the way along, to be in sight sooner.
  function schedule(wait) {
    setTimeout(() => {
      if (visible && !document.hidden && !train) {
        train = { track: trains++ % 2, start: performance.now() - (trains === 1 ? 5000 : 0) };
        queue();
      }
      schedule(TRAIN.every);
    }, wait);
  }

  function resize() {
    const nw = canvas.clientWidth, nh = canvas.clientHeight, nd = Math.min(window.devicePixelRatio || 1, 2);
    if (nw === w && nh === h && nd === dpr) return;
    [w, h, dpr] = [nw, nh, nd];
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function draw(grow, places = []) {
    const small = narrow.matches;
    const zoom = small ? 4.4 : 6.2 * Math.min(1.5, Math.max(0.85, h / 854));
    const centre = small ? [0.04, 0.5] : [0.44, 0.02];
    const use = ({ program, u }) => {
      gl.useProgram(program);
      gl.uniform2f(u.uView, w, h);
      gl.uniform2f(u.uCentre, centre[0], centre[1]);
      gl.uniform1f(u.uZoom, zoom);
      gl.uniform1f(u.uTurn, pointer.turn);
      gl.uniform1f(u.uGrow, grow);
      gl.uniform4f(u.uPlace, 0, 0, 1, 0);
    };
    const solidsFrom = (buffer) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(solid.a.aPos, 4, gl.FLOAT, false, 0, 0);
    };
    const dotsFrom = (buffer) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.vertexAttribPointer(point.a.aPos, 4, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(point.a.aLight, 1, gl.FLOAT, false, 20, 16);
    };

    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    use(solid);
    gl.enableVertexAttribArray(solid.a.aPos);
    solidsFrom(volumeBuffer);
    gl.colorMask(false, false, false, false);
    gl.drawArrays(gl.TRIANGLES, 0, volumes.length / 4);
    if (places.length) solidsFrom(carVolumeBuffer);
    for (const place of places) {
      gl.uniform4f(solid.u.uPlace, ...place);
      gl.drawArrays(gl.TRIANGLES, 0, carVolume.length / 4);
    }
    gl.colorMask(true, true, true, true);
    gl.depthMask(false);
    gl.disableVertexAttribArray(solid.a.aPos);

    use(point);
    gl.uniform2f(point.u.uMouse, pointer.x, pointer.y);
    gl.uniform1f(point.u.uMouseOn, pointer.on);
    gl.uniform1f(point.u.uDot, (small ? 1.6 : 1.9) * dpr);
    gl.enableVertexAttribArray(point.a.aPos);
    gl.enableVertexAttribArray(point.a.aLight);
    dotsFrom(pointBuffer);
    gl.drawArrays(gl.POINTS, 0, points.length / 5);
    if (places.length) dotsFrom(carPointBuffer);
    for (const place of places) {
      gl.uniform4f(point.u.uPlace, ...place);
      gl.drawArrays(gl.POINTS, 0, carPoints.length / 5);
    }
    gl.disableVertexAttribArray(point.a.aPos);
    gl.disableVertexAttribArray(point.a.aLight);
  }

  // Draws only while something moves: the intro, the pointer, or a train.
  function frame(now) {
    queued = false;
    const grow = start ? Math.min(1, (now - start) / 2200) : 1;
    pointer.on += (pointer.targetOn - pointer.on) * 0.1;
    pointer.turn += (pointer.targetTurn - pointer.turn) * 0.06;
    draw(Math.max(0, grow), cars(now));
    const moving = Math.abs(pointer.targetOn - pointer.on) > 0.004 || Math.abs(pointer.targetTurn - pointer.turn) > 0.0002;
    if (visible && (grow < 1 || moving || train)) queue();
  }
  function queue() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(frame);
  }

  // Around the pointer the dots brighten, and the view turns a little with it.
  if (!reduceMotion) {
    window.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || !visible) return;
      const box = canvas.getBoundingClientRect();
      pointer.x = ((e.clientX - box.left) / w) * 2 - 1;
      pointer.y = 1 - ((e.clientY - box.top) / h) * 2;
      pointer.targetOn = 1;
      pointer.targetTurn = pointer.x * 0.05;
      queue();
    }, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => {
      pointer.targetOn = 0;
      pointer.targetTurn = 0;
      queue();
    });
  }

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (visible) queue();
  }).observe(canvas);
  new ResizeObserver(() => {
    resize();
    queue();
  }).observe(canvas);

  resize();
  // Coming back from the blog the town is simply there, like the name.
  if (!reduceMotion && !document.documentElement.classList.contains('skip-intro')) start = performance.now();
  draw(start ? 0 : 1);
  queue();
  if (!reduceMotion) schedule(TRAIN.first);
}
