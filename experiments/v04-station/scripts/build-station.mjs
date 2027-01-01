// Builds every model of the S-Bahn station pilot. No photo, no download: all shapes are written below.
// Usage: node experiments/v04-station/scripts/build-station.mjs [--check]
// [O] OpenStreetMap  [D] LGL orthophoto / DGM1  [P] measured in or read off photos  [A] assumed. Full list in README.md.
import fs from 'node:fs';
import * as THREE from 'three';
import { Font } from 'three/addons/loaders/FontLoader.js';
import { createHash } from 'node:crypto';
import { Mesh } from '../lib/mesh.mjs';
import { ab, AXIS_A, AXIS_B, BARRIER_ORIGIN, BARRIERS, EXITS, GRATING, LOOP_WALL, LOOP_WALL_ORIGIN, GRID_B0, PAVEMENTS, PLAZA, polar, SERVICE, shrink, TOWERS, TRENCH } from '../lib/layout.mjs';
import { createHeights } from '../lib/heights.mjs';

const here = new URL('../', import.meta.url), check = process.argv.includes('--check');
const library = JSON.parse(fs.readFileSync(new URL('../v04-buildings/materials/library.json', here))).materials;
const font = new Font(JSON.parse(fs.readFileSync(new URL('../../node_modules/three/examples/fonts/helvetiker_bold.typeface.json', here))));
const heightAt = createHeights(new URL('../../assets/world/campus/', here));

// ---------- finishes ----------
const paints = m => ({
  steel: m.paint('metal_panel', '#8b8e8f'), dark: m.paint('window_frame', '#4b4a49'), pipe: m.paint('metal_panel', '#8d847b'), rail: m.paint('metal_panel', '#a0a4a6'),
  concrete: m.paint('concrete', '#9a958c'), light: m.paint('concrete', '#a8a39a'), white: m.paint('concrete_precast', '#d9d5cc'), step: m.paint('concrete', '#8f8a82'), floor: m.paint('paving', '#8d8881'), deck: m.paint('concrete', '#7d7a76'),
  side: m.paint('metal_panel', '#74797b'), grey: m.paint('window_frame', '#77787a'),
  brown: m.paint('window_frame', '#6d4535'), hedge: m.paint('grass', '#35452a'), hedgeTop: m.paint('grass', '#4a5a35'), plant: m.paint('grass', '#46573a'),
  yellow: m.paint('window_frame', '#d9b422'), green: m.paint('window_frame', '#1b7046'), pure: m.paint('window_frame', '#e6e8e8'), black: m.paint('window_frame', '#17181a'),
  panel: m.paint('render', '#cbc6b8'), tower: m.paint('glass', null), roofGlass: m.paint('glass_roof', '#808d89'), lamp: m.paint('glass', '#808d89', 1), window: m.paint('glass', '#5f6b68', 0.8), night: m.paint('window_frame', '#0b0c0d'),
});

// ---------- letters and the drawn S ----------
/** Flat letters centred on the origin of a plane: at = position, right and up = unit vectors. Returns the triangles spent. */
function letters(m, paint, text, height, at, right, up, stretch = 1, segments = 3) {
  // The font has no umlauts: draw the plain letter and set two dots on it.
  const plain = text.replaceAll('ä', 'a'), shapes = font.generateShapes(plain, 1), wide = t => [...t].reduce((n, ch) => n + font.data.glyphs[ch].ha / font.data.resolution, 0);
  for (let i = 0; i < text.length; i++) if (text[i] === 'ä') { const x = wide(plain.slice(0, i)), w = wide('a'); for (const f of [0.28, 0.66]) { const q = [[x + w * f - 0.075, 0.84], [x + w * f + 0.075, 0.84], [x + w * f + 0.075, 0.99], [x + w * f - 0.075, 0.99]]; shapes.push(new THREE.Shape(q.map(p => new THREE.Vector2(...p)))); } }
  const box = new THREE.Box2();
  for (const s of shapes) for (const p of s.getPoints(segments)) box.expandByPoint(p);
  const c = box.getCenter(new THREE.Vector2()), k = height / (box.max.y - box.min.y), g = new THREE.ShapeGeometry(shapes, segments), P = g.attributes.position, I = g.index;
  const to = i => { const u = (P.getX(i) - c.x) * k * stretch, v = (P.getY(i) - c.y) * k; return at.map((a, j) => a + right[j] * u + up[j] * v); };
  for (let i = 0; i < I.count; i += 3) m.tri(paint, to(I.getX(i)), to(I.getX(i + 1)), to(I.getX(i + 2)));
  return I.count / 3;
}
const plane = (at, right, up, u, v, out = 0) => { const n = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]]; return at.map((a, j) => a + right[j] * u + up[j] * v + n[j] * out); };
function disc(m, paint, r, at, right, up, out, n = 20) { m.polygon(paint, Array.from({ length: n }, (_, k) => plane(at, right, up, r * Math.cos(k / n * 2 * Math.PI), r * Math.sin(k / n * 2 * Math.PI), out))); }
/** A simple drawn green S sign: green disc, white ring, white S. Not copied from any logo file. */
function sSign(m, c, r, at, right, up, n = 20, out = 0.012, glow = 0.85) {
  c = { green: { ...c.green, light: glow }, pure: { ...c.pure, light: glow } };
  disc(m, c.green, r, at, right, up, out, n); disc(m, c.pure, r * 0.83, at, right, up, out * 2, n); disc(m, c.green, r * 0.82 * 0.94, at, right, up, out * 3, n);
  letters(m, c.pure, 'S', r * 1.28, plane(at, right, up, 0, 0, out * 4), right, up, 1.12, 4);
}
function hSign(m, c, r, at, right, up, out) {
  disc(m, c.green, r, at, right, up, out, 18); disc(m, c.yellow, r * 0.82, at, right, up, out * 2, 18);
  letters(m, c.green, 'H', r * 0.86, plane(at, right, up, 0, 0, out * 3), right, up);
}

// ---------- railings, stairs, escalators ----------
/** Tube railing with vertical bars along a line of [x, y, z] ground points. */
function railing(m, c, line, height = 1.05, gap = 0.14, paint = c.rail) {
  m.pipe(paint, line.map(([x, y, z]) => [x, y + height, z]), 0.028, 6, false);
  m.pipe(paint, line.map(([x, y, z]) => [x, y + 0.1, z]), 0.018, 4, false);
  for (let i = 1; i < line.length; i++) {
    const p = line[i - 1], q = line[i], n = Math.max(1, Math.round(Math.hypot(q[0] - p[0], q[2] - p[2]) / gap));
    for (let k = 0; k < n; k++) {
      const [x, y, z] = p.map((v, j) => v + (q[j] - v) * (k + 0.5) / n), r = 0.012, t = [0, 1, 2].map(j => [x + r * Math.sin(j * 2.094), z + r * Math.cos(j * 2.094)]);
      for (let j = 0; j < 3; j++) { const [a, b] = [t[j], t[(j + 1) % 3]]; m.quad(paint, [a[0], y + 0.1, a[1]], [b[0], y + 0.1, b[1]], [b[0], y + height, b[1]], [a[0], y + height, a[1]]); }
    }
  }
}
/** Steps from (p) in direction d (unit, x/z); side = half width. rows: numbers of risers between landings. Negative rise goes down. Returns the end point and height. */
function stairs(m, c, p, d, half, y, rows, rise, tread, landing, paint = c.step) {
  const s = [-d[1], d[0]], at = (u, v, h) => [p[0] + d[0] * u + s[0] * v, h, p[1] + d[1] * u + s[1] * v]; let u = 0, h = y;
  const flat = (u0, u1, mark) => { m.quad(paint, at(u0, half, h), at(u1, half, h), at(u1, -half, h), at(u0, -half, h)); if (mark) { const e = rise > 0 ? u0 : u1 - 0.07; m.quad(c.yellow, at(e, half, h + 0.008), at(e + 0.07, half, h + 0.008), at(e + 0.07, -half, h + 0.008), at(e, -half, h + 0.008)); } };
  rows.forEach((n, i) => {
    if (i) { flat(u, u + landing); u += landing; }
    for (let k = 0; k < n; k++) {
      const next = h + rise;
      if (rise > 0) m.quad(paint, at(u, -half, h), at(u, half, h), at(u, half, next), at(u, -half, next)); else m.quad(paint, at(u, half, next), at(u, -half, next), at(u, -half, h), at(u, half, h));
      h = next; if (!(k === n - 1)) { flat(u, u + tread, k === 0 && rise > 0); u += tread; }
    }
  });
  return { u, h, at };
}
/** Escalator between two (u, y) points on a line, seen as moving steps between two balustrades. */
function escalator(m, c, at, v0, v1, [u0, y0], [u1, y1], flat = 1.6, flat1 = flat) {
  const lo = Math.min(v0, v1), hi = Math.max(v0, v1), sgn = Math.sign(u1 - u0), a = u0 + sgn * flat, b = u1 - sgn * flat1, w = 0.22;
  const floor = [[u0, y0], [a, y0], [b, y1], [u1, y1]];
  const n = 22; for (let k = 0; k < n; k++) {
    const p = a + (b - a) * k / n, q = a + (b - a) * (k + 1) / n, h = y0 + (y1 - y0) * (k + (y1 > y0 ? 1 : 0)) / n, g = y0 + (y1 - y0) * (k + (y1 > y0 ? 0 : 1)) / n;
    tread(p, q, h, k % 2 ? c.dark : c.grey); const e = y1 > y0 ? p : q; m.sheet(c.black, at(e, lo + w, g), at(e, hi - w, g), at(e, hi - w, h), at(e, lo + w, h));
  }
  tread(u0, a, y0 + 0.01); tread(b, u1, y1 + 0.01);
  function tread(p, q, h, paint = c.dark) { const f = [at(p, lo + w, h), at(p, hi - w, h), at(q, hi - w, h), at(q, lo + w, h)]; m.sheet(paint, ...f); }
  for (const [p, q] of [[lo, lo + w], [hi - w, hi]]) {
    const line = floor.map(([u, y]) => [u, y]);
    for (let i = 1; i < 4; i++) {
      const [ua, ya] = line[i - 1], [ub, yb] = line[i], A = [at(ua, p, ya - 0.2), at(ua, q, ya - 0.2), at(ua, q, ya + 0.95), at(ua, p, ya + 0.95)], B = [at(ub, p, yb - 0.2), at(ub, q, yb - 0.2), at(ub, q, yb + 0.95), at(ub, p, yb + 0.95)];
      m.sheet(c.side, A[1], B[1], B[2], A[2]); m.sheet(c.side, A[0], B[0], B[3], A[3]);
    }
    for (const i of [0, 3]) { const [u, y] = line[i], f = [at(u, p, y - 0.2), at(u, q, y - 0.2), at(u, q, y + 0.95), at(u, p, y + 0.95)]; m.sheet(c.side, ...f); } // closed ends
    m.pipe(c.black, line.map(([u, y]) => at(u, (p + q) / 2, y + 0.97)), 0.07, 6);
  }
}

// ---------- north plaza, near ----------
const G = PLAZA.ground, F = PLAZA.floor, R = PLAZA.rim;
const Y3 = (p, y) => [p[0], y, p[1]];
const COLUMN0 = 4.4;                      // [D] azimuth of the first of 16 roof spokes; the columns stand on their lines [P]
const ROOF = { ring: 12.95, crest: 11.9, hub: 0.5, ringY: G + 4.35, crestY: G + 5.5, hubY: G + 3.7, rings: [[10.2, G + 4.55], [7.65, G + 4.44], [5.15, G + 4.2], [2.85, G + 3.96]] }; // [O/D] radius; [P] heights and inner rings, the same from the south-west and the east
const inCircle = (a, r) => GRID_B0 + Math.sqrt(Math.max(0, r * r - a * a));

function plazaRoof(m, c, far = false) {
  c = { ...c, steel: { ...c.steel, light: 0.05 }, dark: { ...c.dark, light: 0.12 }, roofGlass: { ...c.roofGlass, light: 0.14 } }; // the lamps below light it at night [A]
  const plain = paints(m).steel;
  // Matching tessellation is essential at the glass crest and metal rim.
  const n = far ? 20 : 32, start = COLUMN0, top = G + 7.05;
  for (let k = 0; k < 16; k++) {
    const az = COLUMN0 + 22.5 * k, foot = polar(az, 14.2);
    if (far) { for (let j = 0; j < 4; j++) { const [p, q] = [j, j + 1].map(i => [foot[0] + 0.14 * Math.cos(-i * Math.PI / 2), foot[1] + 0.14 * Math.sin(-i * Math.PI / 2)]); m.quad(c.steel, Y3(p, G), Y3(q, G), Y3(q, top), Y3(p, top)); } }
    else m.pipe(far ? c.steel : plain, [Y3(foot, G - 0.3), Y3(foot, top)], 0.145, 10);
    m.bar(c.steel, Y3(polar(az, 14.15), G + 6.72), Y3(polar(az, 0.35), G + 6.72), 0.2, 0.42);
    m.bar(c.steel, Y3(polar(az, 12.2), G + 6.78), Y3(polar(az + 22.5, 12.2), G + 6.78), 0.16, 0.26);
    if (!far) for (const h of [0, 11.25]) m.bar(c.steel, Y3(polar(az + h, ROOF.ring), ROOF.ringY + 0.1), Y3(polar(az + h, ROOF.ring - (h ? 0.95 : 0.4)), G + 6.65), 0.07, 0.07);
  }
  m.pipe(c.steel, [[0, G + 6.45, 0], [0, G + 7.0, 0]], 0.42, far ? 8 : 12);
  const ring = (r, y, w, h, seg = n) => m.sweep(c.steel, [[r, y - h / 2], [r + w, y - h / 2], [r + w, y + h / 2], [r, y + h / 2], [r, y - h / 2]], start, start + 360, seg);
  ring(ROOF.ring - 0.1, ROOF.ringY, 0.2, far ? 0.4 : 0.32);
  // glass: outer band up to the crest, then the funnel down to the hub
  m.sweep(c.roofGlass, [[ROOF.ring, ROOF.ringY + 0.18], [ROOF.crest, ROOF.crestY]], start, start + 360, n);
  m.sweep(c.roofGlass, far ? [[ROOF.crest, ROOF.crestY], ROOF.rings[0], [ROOF.hub, ROOF.hubY]] : [[ROOF.crest, ROOF.crestY], ...ROOF.rings, [ROOF.hub, ROOF.hubY]], start, start + 360, n);
  if (far) { ring(7.65, ROOF.rings[1][1] - 0.3, 0.2, 0.44, 12); m.pipe(c.dark, [[0, F, 0], [0, ROOF.hubY, 0]], 0.25, 6, false); return; }
  ring(ROOF.crest - 0.04, ROOF.crestY + 0.02, 0.08, 0.08);
  for (const [r, y] of ROOF.rings) ring(r - 0.06, y - 0.33, 0.12, 0.44, r > 4 ? n : 16);
  const rafters = (r0, y0, r1, y1, count) => { for (let k = 0; k < count; k++) m.bar(c.dark, Y3(polar(start + k * 360 / count, r0), y0), Y3(polar(start + k * 360 / count, r1), y1), 0.06, 0.12); };
  const levels = [[ROOF.crest, ROOF.crestY], ...ROOF.rings, [0.3, ROOF.hubY]];
  rafters(ROOF.ring, ROOF.ringY + 0.08, ROOF.crest, ROOF.crestY - 0.08, 32);
  [32, 64, 32, 32, 16].forEach((count, i) => rafters(levels[i][0], levels[i][1] - 0.08, levels[i + 1][0], levels[i + 1][1] - 0.08, count));
  // ties under the glass: every second bay, a straight rod from the outer ring to the hub [P]
  for (let k = 0; k < 8; k++) m.bar(c.dark, Y3(polar(start + 45 * k + 11.25, 10.2), ROOF.rings[0][1] - 0.6), Y3(polar(start + 45 * k + 11.25, 0.4), ROOF.hubY - 0.2), 0.05, 0.05);
  m.pipe(c.dark, [[0, F - 3, 0], [0, ROOF.hubY - 0.35, 0]], 0.23, 12, false); // central column, also the rain pipe
  m.sweep(c.steel, [[0.24, ROOF.hubY - 0.75], [0.55, ROOF.hubY - 0.2], [0.55, ROOF.hubY + 0.05], [0, ROOF.hubY + 0.05]], 0, 360, 12);
}

function lift(m, c, { x, z }, i, far = false) { // cylinder of silver glass panels [P], radius and place [D]
  const n = far ? 10 : 24, top = G + 7.4, r = 2.35;
  m.sweep(far ? c.liftFar : c.tower, [[r, G - 0.2], [r, top]], 0, 360, n, [x, z]);
  m.sweep(c.pure, [[r - 0.05, top], [r + 0.12, top], [r + 0.12, top + 0.28], [r - 0.35, top + 0.28], [r - 0.35, top + 0.05]], 0, 360, n, [x, z]);
  m.sweep(c.dark, [[r - 0.3, top + 0.06], [0, top + 0.06]], 0, 360, n, [x, z]);
  if (far) return;
  for (let k = 0; k < n; k++) { const p = polar(k * 15, r + 0.015); m.bar(c.steel, [x + p[0], G, z + p[1]], [x + p[0], top, z + p[1]], 0.07, 0.05); }
  for (const h of [2.55, 5.0]) m.sweep(c.steel, [[r + 0.01, G + h], [r + 0.05, G + h], [r + 0.05, G + h + 0.08], [r + 0.01, G + h + 0.08]], 0, 360, n, [x, z]);
  // thin glass canopy round the side away from the roof [D: ring seen north-west of both towers], doors below it [A]
  m.sweep(c.roofGlass, [[4.5, G + 2.72], [r, G + 2.95]], 235, 420, 14, [x, z]);
  m.sweep(c.steel, [[4.46, G + 2.66], [4.54, G + 2.66], [4.54, G + 2.76], [4.46, G + 2.76], [4.46, G + 2.66]], 235, 420, 14, [x, z]);
  for (let k = 0; k <= 7; k++) { const a = 235 + k * 185 / 7, p = polar(a, r), q = polar(a, 4.5); m.bar(c.steel, [x + p[0], G + 2.9, z + p[1]], [x + q[0], G + 2.68, z + q[1]], 0.05, 0.08); }
  const door = polar(328, r + 0.03), t = [Math.cos(328 * Math.PI / 180), Math.sin(328 * Math.PI / 180)];
  m.quad(c.dark, [door[0] + x + t[0] * 0.65, G, door[1] + z + t[1] * 0.65], [door[0] + x - t[0] * 0.65, G, door[1] + z - t[1] * 0.65], [door[0] + x - t[0] * 0.65, G + 2.2, door[1] + z - t[1] * 0.65], [door[0] + x + t[0] * 0.65, G + 2.2, door[1] + z + t[1] * 0.65]);
  if (i === 1) for (const az of [100, 280]) { const f = polar(az, 0.12), e = az * Math.PI / 180, right = [-Math.cos(e), 0, -Math.sin(e)], at = [x + f[0], top + 1.15, z + f[1]]; m.sheet({ ...c.pure, light: 0.75 }, plane(at, right, [0, 1, 0], -0.72, -0.72), plane(at, right, [0, 1, 0], 0.72, -0.72), plane(at, right, [0, 1, 0], 0.72, 0.72), plane(at, right, [0, 1, 0], -0.72, 0.72)); sSign(m, c, 0.62, at, right, [0, 1, 0]); }
}

const strips = (a0, a1, b0, r, y, fn) => { const n = Math.max(1, Math.ceil((a1 - a0) / 1.3)); for (let i = 0; i < n; i++) { const p = a0 + (a1 - a0) * i / n, q = a0 + (a1 - a0) * (i + 1) / n; fn(p, q, b0, Math.max(b0, inCircle(p, r)), Math.max(b0, inCircle(q, r))); } };
const P = (a, b, y) => Y3(ab(a, b), y);
const WELL = { west: [-10.2, -5.35], east: [5.5, 10.2], wall: 8.7, top: 10.5 }, WALL_LOW = G - 2.75; // [P] west stairs with escalator, east stairs, wall with the S
const KIOSK = [[-1.85, 8.7], [2.94, 8.7], [5.72, 13.5], [3.2, 14.5], [0.55, 14.8], [-2.0, 14.5], [-4.65, 13.5]]; // [P] corners measured on the east side, mirrored to the west [A]

function plazaGround(m, c, far = false) {
  const deckY = G + 0.02, deck = far ? c.deckFar : c.deck, wall = far ? c.concreteFar : c.concrete;
  const top = (a0, a1, b0) => strips(a0, a1, b0, R + (far ? 0.25 : 0.05), deckY, (p, q, b, bp, bq) => m.polygon(deck, [P(p, b, deckY), P(q, b, deckY), P(q, bq, deckY), P(p, bp, deckY)]));
  top(-R, WELL.west[0], 0); top(...WELL.west, WELL.top); top(WELL.west[1], WELL.east[0], WELL.wall); top(...WELL.east, WELL.top); top(WELL.east[1], far ? 12.5 : 12.24, WELL.top);
  const face = (paint, p, q, y0, y1) => m.quad(paint, P(...p, y0), P(...q, y0), P(...q, y1), P(...p, y1)); // seen from the right-hand side of p -> q
  face(wall, [-R, 0], [WELL.west[0], 0], F, deckY); face(wall, [WELL.west[0], 0], [WELL.west[0], WELL.top], F, deckY); face(wall, [WELL.west[0], WELL.top], [WELL.west[1], WELL.top], F, deckY);
  face(wall, [WELL.east[0], WELL.top], [12.45, WELL.top], F, deckY);
  // floor: from the low wall up to the foot of the stairs; planted strip beside the eastern stairs
  const rim0 = 36.4, rim1 = 232, low0 = 87, low1 = 226, step = far ? 3.2 : 1.6, foot = a => GRID_B0 - Math.sqrt(Math.max(0, 10.3 ** 2 - a * a)), beside = a => Math.min(WELL.top, inCircle(a, far ? 14.05 : 13.9));
  for (let a = -9.7; a < 10.2; a += step) { const e = Math.min(10.25, a + step); m.quad(far ? c.floorFar : c.floor, P(a, foot(a), F), P(e, foot(e), F), P(e, 0.35, F), P(a, 0.35, F)); }
  for (let a = WELL.east[1]; a < 13.7; a += far ? 1.8 : 0.9) { const e = Math.min(13.75, a + (far ? 1.8 : 0.9)); m.quad(far ? c.concreteFar : c.concrete, P(a, -0.1, F + 1.7), P(e, -0.1, F + 1.7), P(e, beside(e), F + 1.7), P(a, beside(a), F + 1.7)); }
  // the corner between that strip and the start of the round low wall
  m.sheet(far ? c.concreteFar : c.concrete, P(WELL.east[1] - 0.05, -0.05, F + 1.69), Y3(polar(low0 + 0.3, 10.25), F + 1.0), Y3(polar(low0 + 0.3, 13.8), F + 1.7), P(13.9, -0.05, F + 1.7));
  // far: closed under the western stairs and at the deck's edge beside both stair heads
  if (far) { m.sheet(wall, P(WELL.east[1], -0.1, F), P(WELL.east[1], WELL.top, F), P(WELL.east[1], WELL.top, G + 0.02), P(WELL.east[1], -0.1, F + 1.72)); for (const [x, q] of [[WELL.west[1], [[0, F - 0.1], [WELL.top, F - 0.1], [WELL.top, G]]], ...[WELL.west[1], WELL.east[0]].map(x => [x, [[WELL.wall, G - 0.9], [WELL.top, G - 0.05], [WELL.wall, G + 0.02]]])]) for (const t of [q, [...q].reverse()]) m.tri(wall, ...t.map(([b, y]) => P(x, b, y))); m.sweep(c.floorFar, [[14, F], [9.9, F]], 210, 232, 3); m.sweep(wall, [[9.98, F + 1.0], [9.98, F]], low0, low1, 10); m.sweep(c.plantFar, [[13.9, F + 1.7], [9.98, F + 1.0]], low0, low1, 10); m.sweep(wall, [[R + 0.25, G + 0.1], [13.75, G + 0.1], [13.75, F + 1.6]], rim0, rim1, 14); return; }
  m.quad(c.light, P(WELL.east[1], 0, F), P(WELL.east[1], 0, F + 1.75), P(WELL.east[1], 5, F + 1.75), P(WELL.east[1], WELL.top, G)); m.sheet(c.light, P(WELL.east[1], 0, F - 0.3), P(WELL.east[1], WELL.top, F - 0.3), P(WELL.east[1], WELL.top, G), P(WELL.east[1], 0, F + 0.05)); m.sheet(c.light, P(WELL.east[1], 0, F), P(13.8, 0, F), P(13.8, 0, F + 1.7), P(WELL.east[1], 0, F + 1.75));
  // a floor below everything, so that no sky shows through a joint
  for (const [a0, a1, b0, b1] of [[-14, WELL.west[1], -10.4, 11], [5.4, 14, -10.4, 11], [WELL.west[1], 5.4, -10.4, 0.4]]) m.quad(c.concrete, P(a0, b0, F - 0.65), P(a1, b0, F - 0.65), P(a1, b1, F - 0.65), P(a0, b1, F - 0.65));
  // openings in the low wall: the south-west passage and the foot of the south-east stair
  for (const [p, q] of [[low0, 99], [136, 207], [222, low1]]) { const n = Math.ceil((q - p) / 6); m.sweep(c.light, [[10.55, F + 0.9], [10.55, F + 1.0], [10.25, F + 1.0], [10.25, F]], p, q, n); m.sweep(c.plant, [[13.75, F + 1.75], [12.6, F + 1.65], [11.4, F + 1.15], [10.55, F + 0.9]], p, q, n); const end = az => [[10.25, F], [13.75, F], [13.75, F + 1.75], [12.6, F + 1.65], [11.4, F + 1.15], [10.55, F + 1], [10.25, F + 1]].map(([r, y]) => Y3(polar(az, r), y)); for (const e of [p, q]) { m.polygon(c.light, end(e)); m.polygon(c.light, end(e).reverse()); } }
  m.sweep(c.floor, [[14, F - 0.01], [10.2, F - 0.01]], 205, 232, 4); m.sweep(c.floor, [[14, F - 0.01], [12.2, F - 0.01]], 98, 110, 2);
  // round the foot of the south-east stair: floor in front of the steps, wall and planted top behind them
  m.sweep(c.floor, [[12.3, F], [10.2, F]], 99, 136, 8); m.sweep(c.light, [[12.3, F + 2.3], [12.3, F]], 109, 136, 5); m.sweep(c.plant, [[13.75, F + 2.3], [12.3, F + 2.3]], 109, 136, 5);
  m.sheet(c.light, ...[[12.3, F], [13.75, F], [13.75, F + 2.3], [12.3, F + 2.3]].map(([r, y]) => Y3(polar(136, r), y))); m.sweep(c.concrete, [[R + 0.12, G - 0.5], [R + 0.05, deckY], [R - 0.4, deckY - 0.01]], rim1, rim0 + 360, 36);
  for (const [p, q] of [[rim0, 207], [222, rim1]]) m.sweep(c.concrete, [[R + 0.05, G - 0.5], [R + 0.05, G + 0.12], [13.75, G + 0.12], [13.75, F]], p, q, Math.ceil((q - p) / 5));
  m.sweep(c.concrete, [[R + 0.05, G - 0.1], [R + 0.05, G + 0.12], [13.75, G + 0.12], [13.75, F + 2.45], [16.2, F + 2.45]], 207, 222, 3); // over the passage
  // stairs up on both sides [O: 22 risers; P: three flights, foot and head measured]
  const rise = (G - F) / 22, flight = [7, 7, 8];
  stairs(m, c, ab(-8.72, 0.36), AXIS_B, 1.5, F, flight, rise, 0.36, 1.65); stairs(m, c, ab(7.85, 0.36), AXIS_B, 2.37, F, flight, rise, 0.36, 1.65);
  for (const [a0, a1] of [WELL.west, WELL.east]) m.sheet(c.concrete, P(a0 - 0.02, 0, F - 0.6), P(a1 + 0.02, 0, F - 0.6), P(a1 + 0.02, WELL.top, G - 0.6), P(a0 - 0.02, WELL.top, G - 0.6)); // closes the narrow gaps beside the steps
  const hand = (a, y) => [[0.3, F + y], [3.0, F + y + 1.1], [4.6, F + y + 1.1], [7.2, F + y + 2.3], [8.8, F + y + 2.3], [10.9, G + y]].map(([b, h]) => P(a, b, h)); m.pipe(c.rail, hand(5.76, 0.85), 0.025, 5); m.pipe(c.rail, hand(-10.05, 0.85), 0.025, 5); m.pipe(c.rail, hand(10.05, 0.85), 0.025, 5);
  // escalator up beside the western stairs; escalator and stairs down under the wall with the S
  const at = (u, v, y) => P(v, u, y), low = F - 3.1, K = c.night, back = 11.5;
  escalator(m, c, at, -7.1, -5.42, [-0.6, F], [WELL.top + 0.2, G], 2.1, 1.7); m.quad(c.side, P(WELL.west[1], 0.35, F), P(WELL.west[1], WELL.top, F), P(WELL.west[1], WELL.top, G), P(WELL.west[1], 0.35, F));
  m.quad(c.side, P(-5.38, 0.35, F - 0.2), P(-5.38, WELL.wall, F - 0.2), P(-5.38, WELL.wall, G + 0.2), P(-5.38, 1.6, F + 0.2));
  escalator(m, c, at, -5.2, -3.62, [-0.5, F], [8.5, F - 3], 1.5, 0.4); stairs(m, c, ab(0.93, 0.3), AXIS_B, 4.4, F, [9, 9], -0.17, 0.3, 0.8);
  // the lower level is only seen as a dark opening
  face(K, [WELL.west[1], 0.3], [WELL.west[1], back], low, F); face(K, [5.4, 0.36], [WELL.west[1], 0.36], low, F - 0.02); m.sheet(K, P(-3.6, 0.35, low), P(-3.6, WELL.wall, low), P(-3.6, WELL.wall, F - 3), P(-3.6, 0.35, F)); face(K, [WELL.west[1], back], [5.4, back], low, G - 2.6); face(K, [5.4, back], [5.4, WELL.wall], low, G - 2.6); m.sheet(c.brown, P(5.35, 0.3, low), P(5.35, WELL.wall + 0.1, low), P(5.35, WELL.wall + 0.1, WALL_LOW + 0.1), P(5.35, 0.3, F)); m.quad(K, P(WELL.west[1], WELL.wall, WALL_LOW), P(WELL.west[1], back, WALL_LOW), P(5.4, back, WALL_LOW), P(5.4, WELL.wall, WALL_LOW));
  m.quad(K, P(WELL.west[1], 0.4, low), P(5.4, 0.4, low), P(5.4, back, low), P(WELL.west[1], back, low));
  // parapet between the down stairs and the eastern stairs: red panels towards the pit, concrete towards the stairs, broad coping [P]
  const A0 = 5.33, A1 = 5.57, line = [[0.1, F + 1.05], [7.9, G + 1.05], [12.4, G + 0.98]], base = b => b < 8 ? low : F;
  for (let i = 1; i < 3; i++) { const [[b0, y0], [b1, y1]] = [line[i - 1], line[i]];
    m.quad(i === 1 ? c.brown : c.concrete, P(A0, b1, i === 1 ? low : F), P(A0, b0, i === 1 ? low : F), P(A0, b0, y0), P(A0, b1, y1)); m.quad(c.concrete, P(A1, b0, F - 0.6), P(A1, b1, F - 0.6), P(A1, b1, y1), P(A1, b0, y0)); m.bar(c.pipe, P(5.45, b0, y0), P(5.45, b1, y1), 0.34, 0.2, true); }
  void base; m.quad(c.brown, P(A0, WELL.wall, low), P(A0, 7.9, low), P(A0, 7.9, G + 1), P(A0, WELL.wall, G + 1)); for (let b = 1.6; b < 8.6; b += 1.2) m.bar(c.dark, P(A0 - 0.005, b, low), P(A0 - 0.005, b, Math.min(G + 1, F + 1 + (b - 0.1) * 0.45)), 0.02, 0.02);
  m.sheet(c.pipe, P(A0 - 0.05, 0.05, F - 0.1), P(A1 + 0.05, 0.05, F - 0.1), P(A1 + 0.05, 0.05, F + 1.1), P(A0 - 0.05, 0.05, F + 1.1)); m.sheet(c.concrete, P(A0, 12.4, G), P(A1, 12.4, G), P(A1, 12.4, G + 1), P(A0, 12.4, G + 1));
}

function plazaKiosk(m, c, far = false) {
  // Shop and travel centre on the deck, widening to the north; its south end stands on the wall with the S [P]. Adverts are left out.
  const panel = far ? c.panelFar : c.panel, wb = WELL.wall, high = G + 3.05, over = [[-1.85, wb], [2.94, wb], [5.72, 13.5], [3.12, 14.22], [0.55, 14.5], [-1.92, 14.22], [-4.65, 13.5]]; // north faces lean inwards
  m.polygon(far ? c.steel : c.dark, over.map(p => P(...p, high)));
  KIOSK.forEach((p, i) => { const j = (i + 1) % KIOSK.length; m.quad(i && i < 1 ? c.panel : panel, P(...p, G), P(...KIOSK[j], G), P(...over[j], high), P(...over[i], high)); });
  // wall with the S: full width, its top a step lower on both sides of the shop
  m.quad(panel, P(WELL.west[1], wb - 0.02, WALL_LOW), P(WELL.east[0], wb - 0.02, WALL_LOW), P(WELL.east[0], wb - 0.02, G + 1.15), P(WELL.west[1], wb - 0.02, G + 1.15));
  if (far) { disc(m, c.green, 1.45, P(0.4, wb - 0.05, G - 0.83), [AXIS_A[0], 0, AXIS_A[1]], [0, 1, 0], 0.02, 10); return; }
  for (const [a0, a1] of [[WELL.west[1], -1.85], [2.94, WELL.east[0]]]) { m.quad(panel, P(a1, wb + 0.2, G), P(a0, wb + 0.2, G), P(a0, wb + 0.2, G + 1.15), P(a1, wb + 0.2, G + 1.15)); m.bar(c.pipe, P(a0, wb + 0.09, G + 1.17), P(a1, wb + 0.09, G + 1.17), 0.26, 0.08, true); }
  m.bar(c.pipe, P(WELL.west[1], wb - 0.04, WALL_LOW + 0.05), P(WELL.east[0], wb - 0.04, WALL_LOW + 0.05), 0.16, 0.2);
  // a point on side i of the shop: t along the side in metres, h above the deck; the sides lean with the roof line
  const on = (i, t, h, off = 0.03) => { const j = (i + 1) % KIOSK.length, k = h / 3.05, mix = q => [0, 1].map(d => KIOSK[q][d] + (over[q][d] - KIOSK[q][d]) * k), p = mix(i), q = mix(j), l = Math.hypot(q[0] - p[0], q[1] - p[1]), d = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; return P(p[0] + d[0] * t + d[1] * off, p[1] + d[1] * t - d[0] * off, G + h); };
  const len = i => { const p = KIOSK[i], q = KIOSK[(i + 1) % KIOSK.length]; return Math.hypot(q[0] - p[0], q[1] - p[1]); };
  const pane = (i, t0, t1, h0, h1, paint, off) => m.quad(paint, on(i, t0, h0, off), on(i, t1, h0, off), on(i, t1, h1, off), on(i, t0, h1, off));
  const post = (i, t, w = 0.09) => pane(i, t - w / 2, t + w / 2, 0, 3.05, c.steel, 0.05), rail = (i, t0, t1, h, w = 0.09) => pane(i, t0, t1, h - w / 2, h + w / 2, c.steel, 0.05);
  for (const i of [1, 6]) { const l = len(i); for (let k = 0; k <= 4; k++) post(i, Math.min(l - 0.05, Math.max(0.05, l * k / 4)), 0.07); rail(i, 0, l, 0.08); rail(i, 0, l, 3.0); const t = i === 1 ? l * 0.25 : l * 0.5; pane(i, t + 0.15, t + l * 0.25 - 0.15, 0.1, 2.15, c.pure, 0.035); }
  for (const i of [2, 3, 4, 5]) { const l = len(i); pane(i, 0.1, l - 0.1, 0.12, 2.1, c.window); pane(i, 0.1, l - 0.1, 2.25, 2.95, c.window); for (const t of [0.06, l / 2, l - 0.06]) post(i, t, 0.12); for (const h of [0.08, 2.17, 3.0]) rail(i, 0, l, h, 0.13); }
  for (const a of [-3.6, -1.85, 0.55, 2.94]) m.quad(c.concrete, P(a - 0.01, wb - 0.03, WALL_LOW), P(a + 0.01, wb - 0.03, WALL_LOW), P(a + 0.01, wb - 0.03, G + 1.1), P(a - 0.01, wb - 0.03, G + 1.1));
  sSign(m, c, 1.45, P(0.4, wb - 0.05, G - 0.83), [AXIS_A[0], 0, AXIS_A[1]], [0, 1, 0], 32, 0.01, 0.6);
}

function buildPlaza() {
  const m = new Mesh(library), c = paints(m);
  plazaRoof(m, c); TOWERS.forEach((t, i) => lift(m, c, t, i)); plazaGround(m, c); plazaKiosk(m, c);
  // thick brown steel tubes with light strips: from the lift, along the stairs, round the lower opening [P]
  const tube = (points, lit) => { const path = points.map(([a, b, y]) => P(a, b, y)); m.pipe(c.pipe, path, 0.21, 10); for (const i of lit) { const [p, q] = [path[i], path[i + 1]].map(v => [v[0], v[1] - 0.215, v[2]]), mid = t => p.map((v, j) => v + (q[j] - v) * t); m.bar(m.paint('glass', '#808a60', 1), mid(0.12), mid(0.88), 0.1, 0.05); } };
  const inTower = i => { const t = TOWERS[i], l = Math.hypot(t.x, t.z), k = (l - 2.3) / l; return [t.x * k * AXIS_A[0] + t.z * k * AXIS_A[1], t.x * k * AXIS_B[0] + t.z * k * AXIS_B[1] + GRID_B0]; };
  // [P: bends measured from two to four photos each]
  tube([[...inTower(0), G + 3.1], [-7.4, 9.6, G + 3.1], [-7.45, -0.7, G - 0.5], [-3.4, -1.0, G - 0.42], [-3.15, 4.5, G - 0.27], [-2.65, 8.6, G - 2.1]], [0, 1, 2, 4]);
  tube([[...inTower(1), G + 3.0], [7.35, 7.7, G + 3.0], [6.8, 0.9, G - 0.55], [6.65, -1.95, G - 0.6], [2.4, -1.8, G - 0.3], [3.0, 3.75, G - 0.22], [2.1, 6.6, G - 1.6]], [0, 1, 3, 5]);
  // hedge outside the columns in the west [P], measured in the orthophoto
  const h0 = 221, h1 = 272; m.sweep(c.hedge, [[14.95, G - 0.05], [15.0, G + 1.15]], h0, h1, 14); m.sweep(c.hedge, [[13.55, G + 1.2], [13.5, G]], h0, h1, 14); m.sweep(c.hedgeTop, [[15.0, G + 1.15], [14.7, G + 1.27], [13.9, G + 1.25], [13.55, G + 1.2]], h0, h1, 14);
  for (const [az, s] of [[h0, 1], [h1, -1]]) { const q = [[13.5, G], [15, G], [15, G + 1.15], [14.7, G + 1.27], [13.9, G + 1.25], [13.55, G + 1.2]].map(([r, y]) => Y3(polar(az, r), y)); m.polygon(c.hedge, s > 0 ? q : q.reverse()); }
  // railings: rim from the eastern stairs round the south to the hedge, stairs, trench
  const arc = (p, q, r = 14.1) => { const n = Math.ceil((q - p) / 6); return Array.from({ length: n + 1 }, (_, i) => Y3(polar(p + (q - p) * i / n, r), G + 0.1)); };
  railing(m, c, [P(10.35, 10.6, G), P(11.6, 10.45, G), ...arc(40, 100)]); railing(m, c, arc(111, 221)); railing(m, c, [P(-10.35, 0.4, G), P(-10.35, 10.4, G)], 1.05, 0.14, c.dark);
  railing(m, c, [...arc(272, 283)]);
  // south-east stair: along the rim wall, then out through the railing [O: 22 risers in two flights]
  const rise = (G - F) / 22, foot = 134, arcSteps = 13;
  for (let k = 0; k < arcSteps; k++) { const p = foot - k * 2, q = p - 2, y = F + rise * (k + 1); m.sweep(c.step, [[12.3, y], [10.9, y]], q, p, 1); const [a, b] = [polar(p, 10.9), polar(p, 12.3)]; m.quad(c.step, Y3(b, y - rise), Y3(a, y - rise), Y3(a, y), Y3(b, y)); m.sweep(c.light, [[10.9, y], [10.9, F]], q, p, 1); m.sweep(c.light, [[12.3, F], [12.3, y]], q, p, 1); }
  { const y = F + rise * arcSteps; m.sweep(c.step, [[12.3, y], [10.9, y]], 100, 108, 1); m.sweep(c.light, [[10.9, y], [10.9, F]], 100, 108, 1); const d = polar(104, 1), p0 = polar(104, 12.1); stairs(m, c, p0, d, 0.95, y, [9], rise, 0.25, 0); for (const s of [-1, 1]) { const o = [-d[1] * 0.95 * s, d[0] * 0.95 * s], q = r => [d[0] * r + o[0], d[1] * r + o[1]]; m.sheet(c.light, Y3(q(12.1), F + 0.9), Y3(q(14.3), F + 0.9), Y3(q(14.3), G + 0.1), Y3(q(12.1), y + 0.1)); } }
  m.pipe(c.rail, [134, 126, 118, 108].map((az, i) => Y3(polar(az, 11.0), F + 0.95 + rise * arcSteps * i / 3)), 0.025, 6);
  // south-west passage under the path and the trench with the stairs up to the west [O: 22 risers; P: trench]
  const [t0, t1, t2, t3] = TRENCH, wall = (p, q, y0 = F, y1 = G + 0.12) => m.quad(c.concrete, Y3(p, y0), Y3(q, y0), Y3(q, y1), Y3(p, y1));
  const pa = polar(207, 10.25), pb = polar(222, 10.25); m.sheet(c.floor, Y3(pb, F), Y3(t3, F), Y3(t0, F), Y3(pa, F)); m.quad(c.night, Y3(pb, F + 2.45), Y3(pa, F + 2.45), Y3(t0, F + 2.45), Y3(t3, F + 2.45));
  m.sheet(c.concrete, Y3(pa, F), Y3(t0, F), Y3(t0, F + 2.45), Y3(polar(207, 13.8), F + 2.45)); m.sheet(c.concrete, Y3(t3, F), Y3(pb, F), Y3(polar(222, 13.8), F + 2.45), Y3(t3, F + 2.45));
  wall(t0, t1); wall(t1, t2); wall(t2, t3); wall(t3, t0, F + 2.45); m.sheet(c.floor, Y3(t0, F), Y3(t3, F), Y3(t2, F), Y3(t1, F));
  { const p = [(t0[0] + t3[0]) / 2, (t0[1] + t3[1]) / 2], q = [(t1[0] + t2[0]) / 2, (t1[1] + t2[1]) / 2], l = Math.hypot(q[0] - p[0], q[1] - p[1]), d = [(q[0] - p[0]) / l, (q[1] - p[1]) / l]; stairs(m, c, [p[0] + d[0] * 0.6, p[1] + d[1] * 0.6], d, 1.05, F, [11, 11], rise, 0.29, 0.9); }
  const kerb = (p, q) => m.bar(c.light, Y3(p, G + 0.08), Y3(q, G + 0.08), 0.24, 0.2, true); kerb(t0, t1); kerb(t2, t3); kerb(t3, t0);
  railing(m, c, [Y3(t2, G + 0.12), Y3(t3, G + 0.12), Y3(t0, G + 0.12), Y3(t1, G + 0.12)]);
  // service stair in its own well and the ventilation grating next to it [D: outline; P 2025: railing, open head; A: depth]
  { const inner = shrink(SERVICE, 0.3), [s0, s1, s2, s3] = inner, low = G - 2.95, side = (p, q) => m.sheet(c.concrete, Y3(p, low), Y3(q, low), Y3(q, G + 0.1), Y3(p, G + 0.1));
    side(s0, s3); side(s3, s2); side(s2, s1); side(s1, s0); m.sheet(c.night, Y3(s3, low), Y3(s2, low), Y3(s1, low), Y3(s0, low));
    const head = [0, 1].map(j => (s1[j] + s2[j]) / 2), end = [0, 1].map(j => (s0[j] + s3[j]) / 2), l = Math.hypot(end[0] - head[0], end[1] - head[1]), d = [(end[0] - head[0]) / l, (end[1] - head[1]) / l];
    stairs(m, c, head, d, Math.hypot(s1[0] - s2[0], s1[1] - s2[1]) / 2 - 0.02, G + 0.05, [15], -0.19, 0.25, 0);
    const kerb = shrink(SERVICE, 0.15); for (let i = 0; i < 4; i++) m.bar(c.light, Y3(kerb[i], G - 0.02), Y3(kerb[(i + 1) % 4], G - 0.02), 0.26, i === 1 ? 0.18 : 0.26, true);
    railing(m, c, [kerb[1], kerb[0], kerb[3], kerb[2]].map(p => Y3(p, G + 0.11)));
    const y = G + 0.09, [g0, g1, g2, g3] = GRATING, mix = (p, q, t) => p.map((v, j) => v + (q[j] - v) * t); m.quad(c.dark, Y3(g0, y), Y3(g3, y), Y3(g2, y), Y3(g1, y));
    for (const [p, q] of [[g0, g1], [g1, g2], [g2, g3], [g3, g0]]) m.bar(c.light, Y3(p, G + 0.03), Y3(q, G + 0.03), 0.22, 0.2, true);
    for (let k = 1; k < 12; k++) m.bar(c.rail, Y3(mix(g0, g1, k / 12), y + 0.004), Y3(mix(g3, g2, k / 12), y + 0.004), 0.05, 0.02); m.bar(c.rail, Y3(mix(g0, g3, 0.5), y + 0.004), Y3(mix(g1, g2, 0.5), y + 0.004), 0.05, 0.02); }
  // concrete landing with its pillar and two flights, beside the trench [P: shape, A: exact size]
  const L = G + 2.75, [px, pz] = [-13.9, 14.1]; m.box(c.concrete, [px - 0.5, G - 0.1, pz - 0.35], [px + 0.5, G + 4.0, pz + 0.35]);
  const slab = [[-13.2, 14.6], [-12.2, 16.2], [-13.4, 19.2], [-17.0, 19.0], [-18.0, 16.4], [-16.6, 14.6]].map(([x, z]) => [x, z]), cw = [...slab].reverse(), low = cw.map(p => Y3([px - 1 + (p[0] - px + 1) * 0.72, 16.6 + (p[1] - 16.6) * 0.72], L - 0.55)), mid = cw.map(p => Y3(p, L - 0.25)), up = cw.map(p => Y3(p, L));
  const ccw = a => { let s = 0; a.forEach((p, i) => { const q = a[(i + 1) % a.length]; s += p[0] * q[2] - q[0] * p[2]; }); return s < 0 ? a : [...a].reverse(); };
  m.hexa(c.concrete, ccw(low), ccw(mid), 't'); m.hexa(c.concrete, ccw(mid), ccw(up), 'b');
  const flight = (x, z, d, half, n) => { const e = stairs(m, c, [x, z], d, half, G, [n], (L - G) / n, 0.3, 0); const w = [-d[1] * half, d[0] * half]; for (const s of [-1, 1]) m.sheet(c.concrete, [x + w[0] * s, G, z + w[1] * s], [x + d[0] * e.u + w[0] * s, L - 0.55, z + d[1] * e.u + w[1] * s], [x + d[0] * e.u + w[0] * s, L, z + d[1] * e.u + w[1] * s], [x + w[0] * s, G + 0.17, z + w[1] * s]); m.sheet(c.concrete, [x + w[0], G, z + w[1]], [x - w[0], G, z - w[1]], [x + d[0] * e.u - w[0], L - 0.55, z + d[1] * e.u - w[1]], [x + d[0] * e.u + w[0], L - 0.55, z + d[1] * e.u + w[1]]); };
  flight(-20.6, 13.4, [0.75, 0.66], 0.9, 16); flight(-10.9, 22.6, [-0.62, -0.785], 0.9, 16);
  const open = (pts, hh = 1.05) => { for (const h of [hh, hh * 0.52]) m.pipe(c.dark, pts.map(([x, y, z]) => [x, y + h, z]), 0.025, 5, false); for (const [x, y, z] of pts) m.bar(c.dark, [x, y, z], [x, y + hh, z], 0.04, 0.04); };
  open([[-16.6, L, 14.65], [-13.3, L, 14.65], [-12.3, L, 16.2], [-13.0, L, 18.0]]); open([[-15.0, L, 19.05], [-17.0, L, 18.95], [-17.95, L, 16.5]]);
  // flue, pit lamps with their silver shades
  { const p = polar(92.8, 14.75); m.pipe(c.steel, [Y3(p, G), Y3(p, G + 9.4)], 0.32, 14); m.pipe(c.dark, [Y3(p, G + 8.4), Y3(p, G + 8.48)], 0.34, 14, false); }
  for (const [az, r, y, h] of [[78, 11.6, F + 1.2, 3.7], [96, 13.2, F + 1.7, 3.0], [146, 11.4, F + 1.1, 3.4], [164, 12.4, F + 1.6, 2.4], [182, 11.2, F + 1.0, 3.3], [200, 12.2, F + 1.5, 2.6], [226, 11.6, F + 1.2, 2.8]]) {
    const p = polar(az, r), i = polar(az, r - 0.75); m.pipe(c.rail, [Y3(p, y), Y3(p, y + h)], 0.05, 6); m.bar(c.rail, Y3(p, y + h), Y3(i, y + h + 0.06), 0.16, 0.1, true); m.bar(c.lamp, Y3(polar(az, r - 0.2), y + h - 0.05), Y3(i, y + h), 0.2, 0.04, true);
  }
  return m;
}

function buildPlazaFar() { // everything solid in one painted material, the glass in the other
  const m = new Mesh(library), w = hex => m.paint('window_frame', hex);
  const c = { ...paints(m), steel: w('#8b8e8f'), dark: w('#4b4a49'), pure: w('#e6e8e8'), green: w('#1b7046'), liftFar: w('#8fa3aa'), deckFar: w('#787776'), concreteFar: w('#8c877e'), floorFar: w('#807b74'), plantFar: w('#46573a'), panelFar: w('#cbc6b8') };
  plazaRoof(m, c, true); TOWERS.forEach((t, i) => lift(m, c, t, i, true)); plazaGround(m, c, true); plazaKiosk(m, c, true);
  const step = w('#8f8a82'); for (const [a0, a1] of [WELL.west, WELL.east]) m.quad(step, P(a0, 0, F), P(a1, 0, F), P(a1, WELL.top, G), P(a0, WELL.top, G));
  m.quad(w('#141414'), P(WELL.west[1], 6.5, F - 1), P(WELL.east[0], 6.5, F - 1), P(WELL.east[0], 6.5, WALL_LOW + 0.05), P(WELL.west[1], 6.5, WALL_LOW + 0.05)); for (const [paint, flip] of [[w('#6d4535'), 1], [w('#8c877e'), 0]]) { const q = [P(5.45, 0, F), P(5.45, 8.7, F), P(5.45, 8.7, G + 1.1), P(5.45, 0, F + 1)]; m.quad(paint, ...(flip ? q.reverse() : q)); }
  m.quad(w('#141414'), P(-13.9, -10.3, F - 0.1), P(13.9, -10.3, F - 0.1), P(13.9, 11, F - 0.1), P(-13.9, 11, F - 0.1)); { const [a, b, d, e] = SERVICE.map(q => Y3(q, G + 0.03)); m.quad(w('#4a4744'), a, e, d, b); }
  for (const [i, pts] of [[0, [[-7.4, 9.6, G + 3.1], [-7.45, -0.7, G - 0.5], [-3.4, -1, G - 0.42]]], [1, [[7.35, 7.7, G + 3], [6.65, -1.95, G - 0.6], [2.4, -1.8, G - 0.3]]]]) { const pipe = w('#8d847b'), line = [[TOWERS[i].x, G + 3.1, TOWERS[i].z], ...pts.map(p => P(...p))]; for (let k = 1; k < line.length; k++) m.bar(pipe, line[k - 1], line[k], 0.4, 0.4); }
  const hedge = w('#35452a'); m.sweep(hedge, [[15, G], [14.9, G + 1.2], [13.6, G + 1.2], [13.5, G]], 221, 272, 6); m.sweep(w('#9da1a3'), [[14.1, G + 1.0], [14.1, G + 1.15]], 24, 221, 20, [0, 0], true);
  m.box(w('#8c877e'), [-14.4, G - 0.1, 13.75], [-13.4, G + 4, 14.45], 'b'); m.box(w('#8c877e'), [-17.8, G + 2.3, 14.7], [-12.4, G + 2.75, 19]);
  const p = polar(92.8, 14.75); m.pipe(w('#b5b8ba'), [Y3(p, G), Y3(p, G + 9.4)], 0.32, 6);
  m.quad(w('#807b74'), ...[TRENCH[0], TRENCH[3], TRENCH[2], TRENCH[1]].map((q, i) => Y3(q, i < 2 ? F : G)));
  for (let i = 0; i < 4; i++) m.quad(w('#8c877e'), Y3(TRENCH[i], F), Y3(TRENCH[(i + 1) % 4], F), Y3(TRENCH[(i + 1) % 4], G + 0.1), Y3(TRENCH[i], G + 0.1));
  return m;
}

// ---------- south exits: origin = middle of the top step at ground level, +x down the stairs, +z to the right ----------
function buildExit({ escalator: moving, width, length: len }) {
  const m = new Mesh(library), c = paints(m), w = width / 2, t = 0.3, top = 1.06, head = -1.1, wall = c.white, rows = moving ? [14, 13] : [13, 14], rise = 0.13, deep = 3 + len;
  const low = -rise * (rows[0] + rows[1]) - 0.05;
  // walls with a flat top; the well stays open, behind the back wall the passage goes on dark
  for (const s of [-1, 1]) { const [a, b] = [s * w, s * (w - t)], z0 = Math.min(a, b), z1 = Math.max(a, b); m.box(wall, [-0.05, -0.3, z0], [len, top, z1], 'b'); m.quad(wall, ...(s < 0 ? [[0, low, z1], [deep, low, z1], [deep, -0.3, z1], [0, -0.3, z1]] : [[deep, low, z0], [0, low, z0], [0, -0.3, z0], [deep, -0.3, z0]])); }
  m.box(wall, [len - t, head, -w + t], [len, top, w - t], '1');
  const zi = w - t; m.quad(c.night, [len, head, zi], [len, head, -zi], [deep, head, -zi], [deep, head, zi]); m.quad(c.night, [deep, low, -zi], [deep, low, zi], [deep, head, zi], [deep, head, -zi]);
  const z0 = moving ? -zi + 1.6 : -zi, mid = (z0 + zi) / 2; const e = stairs(m, c, [0.4, mid], [1, 0], (zi - z0) / 2, 0.02, rows, -rise, 0.33, 1.3);
  m.quad(c.step, [e.u + 0.4, e.h, zi], [deep, e.h, zi], [deep, e.h, -zi], [e.u + 0.4, e.h, -zi]);
  // paving in front of the top step: level in the middle, its edges run down into the ground on all open sides
  { const y = 0.02, d = -0.16, x0 = -1.15, x1 = -1.95, z1 = zi + 0.8, q = (...f) => m.quad(c.floor, ...f); q([x0, y, zi], [0.42, y, zi], [0.42, y, -zi], [x0, y, -zi]); q([x1, d, z1], [x0, y, zi], [x0, y, -zi], [x1, d, -z1]); q([x1, d, z1], [-0.05, d, z1], [-0.05, y, zi], [x0, y, zi]); q([x0, y, -zi], [-0.05, y, -zi], [-0.05, d, -z1], [x1, d, -z1]); }
  m.quad(c.dark, [-1.05, 0.026, zi - 0.1], [-0.35, 0.026, zi - 0.1], [-0.35, 0.026, -zi + 0.1], [-1.05, 0.026, -zi + 0.1]); m.box(c.yellow, [0.3, 0, z0], [0.41, 0.033, zi], 'b');
  if (moving) {
    const at = (u, v, y) => [u, y, v]; escalator(m, c, at, -zi + 0.05, -zi + 1.65, [-0.2, 0.03], [9.4, e.h], 0.95, 0.6);
    // closed underneath: a slope below the moving steps, then the floor up to the foot of the stairs
    m.quad(c.dark, [-0.3, -0.12, -zi], [-0.3, -0.12, z0 + 0.1], [8.6, e.h - 0.25, z0 + 0.1], [8.6, e.h - 0.25, -zi]); m.quad(c.step, [8.4, e.h - 0.01, z0 + 0.1], [e.u + 0.5, e.h - 0.01, z0 + 0.1], [e.u + 0.5, e.h - 0.01, -zi], [8.4, e.h - 0.01, -zi]);
    m.box(c.steel, [-0.55, 0, -zi + 1.72], [-0.38, 1.75, -zi + 1.9], 'b'); m.box(m.paint('window_frame', '#b8322a'), [-0.57, 1.5, -zi + 1.71], [-0.36, 1.68, -zi + 1.91], 'b');
  }
  const hand = s => { const z = s * (zi - 0.09), y = 0.92; m.pipe(c.rail, [[0.35, y, z], [0.9, y, z], [0.9 + rows[0] * 0.33, y - rows[0] * rise, z], [2.1 + rows[0] * 0.33, y - rows[0] * rise, z], [8.9, y - 25 * rise, z]], 0.025, 6); };
  hand(1); if (!moving) hand(-1);
  m.box(c.lamp, [len * 0.55, 0.45, moving ? zi - 0.14 : zi - 0.14], [len * 0.55 + 0.9, 0.6, zi]); // lamp on the wall [P]
  // green S box on its post beside the entrance [P]
  const x = -0.35, z = w + 0.75, cy = 2.75, h = 0.42; m.box(c.dark, [x - 0.07, -0.2, z - 0.07], [x + 0.07, cy - h, z + 0.07], 'b'); m.box({ ...c.pure, light: 0.75 }, [x - h, cy - h * 0.9, z - h], [x + h, cy + h * 0.9, z + h]);
  for (const [n, r] of [[[-1, 0], [0, 0, 1]], [[1, 0], [0, 0, -1]], [[0, 1], [1, 0, 0]], [[0, -1], [-1, 0, 0]]]) sSign(m, c, 0.34, [x + n[0] * h, cy, z + n[1] * h], r, [0, 1, 0], 14, 0.004);
  // hedge: exit A along the northern wall [P]; exit B has bushes on both sides [P], drawn as one low hedge in the south
  const hz = moving ? [w + 1.2, w + 2.3] : [-w - 1.35, -w - 0.1]; m.box(c.hedge, [moving ? 1.2 : 0.3, -0.2, hz[0]], [len - 0.2, 1.22, hz[1]], 'bt'); m.quad(c.hedgeTop, [moving ? 1.2 : 0.3, 1.22, hz[1]], [len - 0.2, 1.22, hz[1]], [len - 0.2, 1.22, hz[0]], [moving ? 1.2 : 0.3, 1.22, hz[0]]);
  return m;
}

// ---------- bus stops: origin on the ground, +x along the kerb ----------
function buildShelter() { // glass shelter under a flat roof with a deep fascia; front = +z [P 2012, 2023], size [A]
  const m = new Mesh(library), c = paints(m), L = 2.25, D = 0.75, fascia = m.paint('window_frame', '#8a827a');
  m.box(fascia, [-L - 0.25, 2.42, -D - 0.1], [L + 0.25, 2.72, D + 0.55]);
  for (const x of [-L, 0, L]) for (const z of x ? [-D, D] : [-D]) m.box(c.dark, [x - 0.04, 0, z - 0.04], [x + 0.04, 2.42, z + 0.04], 'bt');
  const pane = (p, q, y0, y1) => m.sheet(c.roofGlass, [p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], [p[0], y1, p[1]]);
  pane([-L, -D], [0, -D], 0.25, 2.35); pane([0, -D], [L, -D], 0.25, 2.35); pane([L, -D], [L, D], 0.25, 2.35);
  for (const y of [0.2, 1.15, 2.32]) m.box(c.dark, [-L, y, -D - 0.025], [L, y + 0.06, -D + 0.025], '');
  m.box(c.dark, [-L - 0.07, 0.35, -D + 0.05], [-L + 0.09, 2.25, D], ''); for (const s of [-1, 1]) { const x = s < 0 ? -L - 0.075 : -L + 0.095, f = [[x, 0.5, -D + 0.15], [x, 0.5, D - 0.1], [x, 2.1, D - 0.1], [x, 2.1, -D + 0.15]]; m.quad(m.paint('glass', '#808d89', 0.55), ...(s < 0 ? f : [f[1], f[0], f[3], f[2]])); } // poster case, left without a poster
  m.box(c.dark, [-1.5, 0.44, -D + 0.12], [1.5, 0.5, -D + 0.5]); for (const x of [-1.2, 1.2]) m.box(c.dark, [x - 0.03, 0, -D + 0.28], [x + 0.03, 0.44, -D + 0.34], 'bt');
  letters(m, c.pure, 'Universität', 0.19, [0.9, 2.57, D + 0.556], [1, 0, 0], [0, 1, 0]); letters(m, c.pure, 'Universität', 0.17, [L + 0.256, 2.57, 0.2], [0, 0, -1], [0, 1, 0]);
  return m;
}
function buildShelterWest() { // dark posts, three sloping light glass roofs [P 2023: roof only; D: size]; panes and bench [A]
  const m = new Mesh(library), c = paints(m), L = 2.3, W = 1.15;
  for (let k = 0; k < 3; k++) {
    const x0 = -L + k * L * 2 / 3, x1 = x0 + L * 2 / 3 - 0.06; m.sheet(m.paint('glass_roof', '#808d89'), [x0, 2.45, W], [x1, 2.45, W], [x1, 2.85, -W], [x0, 2.85, -W]); m.sheet(m.paint('window_frame', '#b9c6cc'), [x0, 2.5, W * 0.95], [x1, 2.5, W * 0.95], [x1, 2.88, -W * 0.95], [x0, 2.88, -W * 0.95]);
    for (const x of [x0 + 0.03, x1 - 0.03]) m.bar(c.dark, [x, 2.42, W], [x, 2.82, -W], 0.06, 0.08, true); m.box(c.dark, [(x0 + x1) / 2 - 0.07, 0, -0.85], [(x0 + x1) / 2 + 0.07, 2.7, -0.71], 'bt'); m.bar(c.dark, [(x0 + x1) / 2, 2.0, -0.75], [(x0 + x1) / 2, 2.5, 0.5], 0.07, 0.07, true);
  }
  m.sheet(c.roofGlass, [-L, 0.25, -0.86], [L, 0.25, -0.86], [L, 2.3, -0.86], [-L, 2.3, -0.86]); m.box(c.dark, [-L, 0.2, -0.88], [L, 0.26, -0.82]); m.box(c.dark, [-1.4, 0.44, -0.6], [1.4, 0.5, -0.2]); for (const x of [-1.2, 1.2]) m.box(c.dark, [x - 0.03, 0, -0.42], [x + 0.03, 0.44, -0.36], 'bt');
  return m;
}
function buildStopPost() { // H sign and timetable case on one post, read from both directions [P 2021]
  const m = new Mesh(library), c = paints(m); m.pipe(c.rail, [[0, -0.2, 0], [0, 4.0, 0]], 0.05, 8);
  m.box(c.pure, [-0.025, 2.35, 0.08], [0.025, 3.35, 0.78]); for (const [x, r] of [[0.025, [0, 0, -1]], [-0.025, [0, 0, 1]]]) { const s = Math.sign(x); hSign(m, c, 0.24, [x, 3.02, 0.43], r, [0, 1, 0], 0.005); const q = plane([x, 2.52, 0.43], r, [0, 1, 0], 0, 0, 0.005), f = (u, v) => plane(q, r, [0, 1, 0], u, v); m.quad(c.yellow, f(-0.32, -0.05), f(0.32, -0.05), f(0.32, 0.05), f(-0.32, 0.05)); void s; }
  m.box(c.rail, [-0.04, 1.05, 0.06], [0.04, 1.95, 0.7]); for (const [x, r] of [[0.045, [0, 0, -1]], [-0.045, [0, 0, 1]]]) { const f = (u, v) => plane([x, 1.5, 0.38], r, [0, 1, 0], u, v); m.quad(c.pure, f(-0.27, -0.4), f(0.27, -0.4), f(0.27, 0.4), f(-0.27, 0.4)); }
  return m;
}
function buildDisplay() { // departure display on an arm; the screen stays empty, no text is invented [P 2023]
  const m = new Mesh(library), c = paints(m); m.pipe(c.rail, [[0, -0.2, 0], [0, 4.1, 0]], 0.09, 8); m.box(c.rail, [-0.05, 3.72, 0], [0.05, 3.82, 1.75]);
  m.box(c.black, [-0.13, 3.05, 0.35], [0.13, 3.62, 1.75]); for (const s of [-1, 1]) { const x = s * 0.135, f = [[x, 3.13, 0.43], [x, 3.13, 1.67], [x, 3.54, 1.67], [x, 3.54, 0.43]]; m.quad(m.paint('glass', '#2c2a26', 0.12), ...(s < 0 ? f : [f[1], f[0], f[3], f[2]])); }
  return m;
}
function buildVitrine() { // free-standing notice case beside the western shelter [P 2023], left empty
  const m = new Mesh(library), c = paints(m); m.box(c.rail, [-0.95, 0.75, -0.06], [0.95, 2.15, 0.06]); for (const x of [-0.95, 0.95]) m.box(c.rail, [x - 0.05, 0, -0.05], [x + 0.05, 2.3, 0.05], 'b');
  for (const s of [-1, 1]) for (const u of [-0.45, 0.45]) { const z = s * 0.066, f = [[u - 0.38, 0.85, z], [u + 0.38, 0.85, z], [u + 0.38, 2.05, z], [u - 0.38, 2.05, z]]; m.quad(c.pure, ...(s > 0 ? f : [f[1], f[0], f[3], f[2]])); }
  return m;
}
function buildBusMarking() { // BUS on the road, stretched along the lane; +x is the direction of travel
  const m = new Mesh(library), c = paints(m); letters(m, c.pure, 'BUS', 3.4, [0, 0.085, 0], [0, 0, 1], [1, 0, 0], 0.27, 3); return m;
}
// ---------- standing on the terrain: world coordinates, moved to their own origin ----------
function buildBarrier() { // ribbed brown noise barrier with pink posts [O: line, 4 m; P: colours, panels]
  const m = new Mesh(library), c = paints(m), rust = m.paint('metal_corrugated', '#6f4a3c'), pink = m.paint('window_frame', '#c0607a');
  for (const { points } of BARRIERS) for (let i = 1; i < points.length; i++) {
    const [p, q] = [points[i - 1], points[i]], l = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(l / 4));
    const at = k => { const x = p[0] + (q[0] - p[0]) * k / n, z = p[1] + (q[1] - p[1]) * k / n; return [x - BARRIER_ORIGIN[0], heightAt(x, z), z - BARRIER_ORIGIN[1]]; };
    for (let k = 0; k < n; k++) { const a = at(k), b = at(k + 1), lift = (v, h) => [v[0], v[1] + h, v[2]]; m.bar(rust, lift(a, 2.2), lift(b, 2.2), 0.12, 3.6, true); m.bar(c.light, lift(a, 0.1), lift(b, 0.1), 0.2, 0.7, true); m.bar(pink, lift(a, 0), lift(a, 4.05), 0.16, 0.22, true); }
    const e = at(n); m.bar(pink, e, [e[0], e[1] + 4.05, e[2]], 0.16, 0.22, true);
  }
  return m;
}
function buildPavement() { // paving under the two stops, laid on the terrain up to the kerb [D/P 2023: paved; A: outline]
  const m = new Mesh(library), c = paints(m), roads = JSON.parse(fs.readFileSync(new URL('../../assets/world/roads.json', here))).roads.filter(r => r.surface !== 'gravel');
  const beyond = (x, z) => Math.min(...roads.flatMap(r => r.points.slice(1).map((q, i) => { const p = r.points[i], dx = q[0] - p[0], dz = q[1] - p[1], t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(x - p[0] - dx * t, z - p[1] - dz * t) - r.halfWidth; }))); // metres outside the asphalt
  const steps = (a, b) => { const n = Math.ceil((b - a - 0.24) / 0.85); return [a, ...Array.from({ length: n + 1 }, (_, i) => a + 0.12 + (b - a - 0.24) * i / n), b]; }; // narrow outer strips, so that the edge is straight where it meets the ground
  for (const { at, from, to } of PAVEMENTS) {
    const S = steps(from[0], to[0]), columns = S.map((s, i) => {
      let front = from[1] + 2; while (front < to[1] + 3 && beyond(...at(s, front)) > 0.3) front += 0.02; // ends below the kerb stone, which is 0.65 m wide
      const T = steps(from[1], to[1]).map(v => from[1] + (v - from[1]) * (front - from[1]) / (to[1] - from[1]));
      return T.map((off, j) => { const p = at(s, off), side = !i || !j || i === S.length - 1; return [p[0] - BARRIER_ORIGIN[0], heightAt(...p) + (side ? -0.05 : beyond(...p) < 0.75 ? 0.03 : 0.045), p[1] - BARRIER_ORIGIN[1]]; });
    });
    for (let i = 1; i < columns.length; i++) for (let j = 1; j < columns[0].length; j++) { const q = [columns[i - 1][j - 1], columns[i][j - 1], columns[i][j], columns[i - 1][j]], up = (q[1][0] - q[0][0]) * (q[3][2] - q[0][2]) - (q[1][2] - q[0][2]) * (q[3][0] - q[0][0]) < 0; m.quad(c.floor, ...(up ? q : q.reverse())); }
  }
  return m;
}
function buildLoopWall() { // low concrete wall with a light strip behind positions 1 and 2 [D: line; P: strip]
  const m = new Mesh(library), c = paints(m);
  for (let i = 1; i < LOOP_WALL.length; i++) { const [p, q] = [LOOP_WALL[i - 1], LOOP_WALL[i]].map(([x, z]) => [x - LOOP_WALL_ORIGIN[0], heightAt(x, z), z - LOOP_WALL_ORIGIN[1]]), n = 6; for (let k = 0; k < n; k++) { const [a, b] = [k, k + 1].map(j => p.map((v, d) => v + (q[d] - v) * j / n)), up = (v, h, dz = 0) => [v[0], v[1] + h, v[2] + dz]; m.bar(c.concrete, up(a, 0.3), up(b, 0.3), 0.3, 0.95, true); const s = t => a.map((v, d) => v + (b[d] - v) * t); m.bar(m.paint('glass', '#808d89', 1), up(s(0.08), 0.42, -0.16), up(s(0.92), 0.42, -0.16), 0.03, 0.09, true); } }
  return m;
}

const jobs = { plaza: [buildPlaza, 30000, 8], 'plaza-far': [buildPlazaFar, 1500, 2], 'exit-a': [() => buildExit(EXITS.a), 3000, 8], 'exit-b': [() => buildExit(EXITS.b), 3000, 8], shelter: [buildShelter, 3000, 8], 'shelter-west': [buildShelterWest, 3000, 8], 'stop-post': [buildStopPost, 3000, 8], display: [buildDisplay, 3000, 8], vitrine: [buildVitrine, 3000, 8], 'bus-marking': [buildBusMarking, 3000, 8], barrier: [buildBarrier, 3000, 8], pavement: [buildPavement, 3000, 8], 'loop-wall': [buildLoopWall, 3000, 8] };
let same = true, over = false;
for (const [name, [build, triangles, draws]] of Object.entries(jobs)) {
  const mesh = build(), data = mesh.glb(name), target = new URL(`glb/${name}.glb`, here), bad = mesh.triangles() > triangles || mesh.parts.size > draws || data.length > 2e6; over ||= bad;
  if (!check) fs.writeFileSync(target, data); else if (!fs.existsSync(target) || !fs.readFileSync(target).equals(data)) { same = false; console.log(`${name}: DIFFERS from the committed file`); }
  console.log(`${name}.glb ${data.length} bytes, ${mesh.triangles()} triangles, ${mesh.parts.size} draw calls, sha256 ${createHash('sha256').update(data).digest('hex').slice(0, 16)}${bad ? '  OVER BUDGET' : ''}`);
}
if (check) console.log(same ? 'station: identical to the committed files' : 'station: NOT identical');
process.exit(same && !over ? 0 : 1);
