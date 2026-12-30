// Mensa Vaihingen, assembled by hand from the reusable parts. Pure JavaScript: runs in Node and in the browser.
import { MeshCollector } from '../../v04-generator/src/mesh-builder.js';
import { beam, box, face, makeFrame, paint, plate, prismAlongD, prismAlongU, sideFrame, toXZ } from './frame.js';
import {
  along, bandWall, blockScreen, chimney, columnRow, finRow, glassGrid, outsideStair, railing, recess, roadBridge, rooflightField, sawtoothRoof, slabEdge, zigzagTruss,
} from './parts/index.js';

export const LIMITS = { nearTriangles: 30000, nearDrawCalls: 8, farTriangles: 1500, farDrawCalls: 2 };
const GROUND = -3; // Everything that stands on the ground runs down to here, at least 0.5 m into the terrain.

export function buildMensa(data) {
  const v = Object.fromEntries(Object.entries(data.values).map(([k, x]) => [k, x.value]));
  const c = data.colours;
  const P = {
    plaster: paint('concrete_precast', c.plaster), painted: paint('render', c.painted), frame: paint('concrete_precast', c.frame),
    soffit: paint('concrete', c.soffit), raw: paint('concrete', c.raw), block: paint('concrete', c.block), truss: paint('concrete', c.trussGrey), dark: paint('concrete', c.dark), shingle: paint('concrete', c.shingle),
    rail: paint('window_frame', c.rail), steel: paint('window_frame', c.steel), alu: paint('window_frame', c.aluminium), sheet: paint('window_frame', c.sheet),
    blue: paint('window_frame', c.blue), orange: paint('window_frame', c.orange),
    glass: paint('glass', c.glass), roof: paint('roof_gravel', c.roof), roofLight: paint('roof_gravel', c.roofLight),
  };
  const ctx = { v, P, F: makeFrame(0, 0, (v.angleDeg * Math.PI) / 180), colliders: [], opening: null };
  const near = new MeshCollector(), far = new MeshCollector();
  kitchen(near, ctx);
  tower(near, ctx);
  hall(near, ctx);
  southSide(near, ctx);
  cafeteria(near, ctx);
  roadSpan(near, ctx);
  farModel(far, ctx);
  const n = near.finalize(), f = far.finalize();
  const all = n.parts.flatMap((p) => Array.from(p.position)), axis = (i) => all.filter((_, k) => k % 3 === i);
  const range = [0, 1, 2].map((i) => axis(i).reduce(([a, b], x) => [Math.min(a, x), Math.max(b, x)], [Infinity, -Infinity]));
  return {
    id: data.id, worldPosition: data.worldPosition, near: n, far: f,
    colliders: { aabb: { min: range.map((r) => r[0]), max: range.map((r) => r[1]) }, minY: range[1][0], maxY: range[1][1], parts: ctx.colliders, opening: ctx.opening },
    stats: {
      nearTriangles: n.triangles, nearDrawCalls: n.drawCalls, farTriangles: f.triangles, farDrawCalls: f.drawCalls,
      withinBudget: n.triangles <= LIMITS.nearTriangles && n.drawCalls <= LIMITS.nearDrawCalls && f.triangles <= LIMITS.farTriangles && f.drawCalls <= LIMITS.farDrawCalls,
    },
  };
}

const solid = (ctx, id, [u0, u1], [d0, d1], minY, maxY) => ctx.colliders.push({
  kind: 'prism', volumeId: id, footprint: [[u0, d0], [u1, d0], [u1, d1], [u0, d1]].map(([u, d]) => toXZ(ctx.F, u, d)), minY, maxY,
});
/** Flat roof surface a little below the wall tops around it. */
const roofFace = (mesh, F, p, [u0, u1], [d0, d1], y) => face(mesh, F, p, [[u0, d1, y], [u1, d1, y], [u1, d0, y], [u0, d0, y]]);

function kitchen(mesh, ctx) {
  const { v, P, F } = ctx, { u: [u0, u1], v: [v0, v1], top } = v.kitchen, soffit = v.kitchenSoffit, b = v.kitchenBands;
  const rim = top - 0.35, inner = -17, wallU = -9.4, wallV = -39.7;
  // Ground floor: recessed behind columns on the north and west, solid towards the hall.
  box(mesh, F, P.soffit, [wallU, u1], [wallV, inner], [GROUND, soffit - 0.3]);
  box(mesh, F, P.plaster, [u0, u1], [v0, inner], [soffit - 0.3, soffit]);
  box(mesh, F, P.plaster, [u0, u1], [inner, v1], [GROUND, soffit]);
  const cols = [...columnRow(mesh, F, { at: along(u0 + 0.25, b.bay, 7).slice(0, 6).concat(u1 - 0.25), d: v0 + 0.25, size: 0.4, y0: GROUND, y1: soffit - 0.3, paint: P.plaster }),
    ...columnRow(mesh, sideFrame(F, 'W', u0, v0), { at: along(b.bay + 0.25, b.bay, 3), d: -0.25, size: 0.4, y0: GROUND, y1: soffit - 0.3, paint: P.plaster })];
  ctx.colliders.push(...cols);
  solid(ctx, 'kitchen-ground', [wallU, u1], [wallV, inner], GROUND, soffit);
  solid(ctx, 'kitchen-ground-south', [u0, u1], [inner, v1], GROUND, soffit);
  solid(ctx, 'kitchen', [u0, u1], [v0, v1], soffit - 0.3, top);
  const row = ([y0, y1], from, count) => Array.from({ length: count }, (_, k) => ({ u0: from + k * b.bay, u1: from + k * b.bay + b.width, y0, y1, panes: b.panes }));
  const common = { y0: soffit, y1: rim, wall: P.plaster, glass: P.glass, frame: P.alu };
  bandWall(mesh, sideFrame(F, 'W', u0, v0), { ...common, length: v1 - v0, openings: [...row(b.top, 0.35, 4), ...row(b.middle, 0.35, 3), ...row(b.low, 0.35, 2)], seed: 'kitchen-w' });
  bandWall(mesh, sideFrame(F, 'N', u1, v0), { ...common, length: u1 - u0, openings: [...row(b.top, 0.4, 6), ...row(b.middle, 0.4, 6)], seed: 'kitchen-n' });
  bandWall(mesh, sideFrame(F, 'E', u1, v1), { ...common, length: v1 - v0 });
  bandWall(mesh, sideFrame(F, 'S', u0, v1), { ...common, length: u1 - u0, y0: 13.5 });
  // Rim around the roof.
  box(mesh, F, P.plaster, [u0, u1], [v0, v0 + 0.3], [rim, top]);
  box(mesh, F, P.plaster, [u0, u1], [v1 - 0.3, v1], [rim, top]);
  box(mesh, F, P.plaster, [u0, u0 + 0.3], [v0 + 0.3, v1 - 0.3], [rim, top]);
  box(mesh, F, P.plaster, [u1 - 0.3, u1], [v0 + 0.3, v1 - 0.3], [rim, top]);
  roofFace(mesh, F, P.roofLight, [u0 + 0.2, u1 - 0.2], [v0 + 0.2, v1 - 0.2], top - 0.15);
  const rail = { d: -0.15, y0: top, height: 0.9, posts: 3.2, rails: 1, bar: 0.06, paint: P.rail };
  railing(mesh, sideFrame(F, 'W', u0, v0), { ...rail, u0: 0.15, u1: 19 });
  railing(mesh, sideFrame(F, 'N', u1, v0), { ...rail, u0: 0.3, u1: u1 - u0 - 0.4 });
  // Raised wall on the west edge with its shingled slope, and the metal duct behind it.
  prismAlongU(mesh, F, P.plaster, v.gable, u0, -11.6);
  const [a, g] = v.gable;
  face(mesh, F, P.shingle, [[u0 + 0.35, a[0] + 0.12, a[1] + 0.22], [-11.7, a[0] + 0.12, a[1] + 0.22], [-11.7, g[0] - 0.02, g[1]], [u0 + 0.35, g[0] - 0.02, g[1]]].reverse());
  const { u: du, v: dv, top: dt } = v.duct, dy = top - 0.16;
  prismAlongU(mesh, F, P.sheet, [[dv[0], dy], [dv[0], dt - 0.8], [dv[0] + 0.8, dt], [dv[1] - 0.8, dt], [dv[1], dt - 0.8], [dv[1], dy]], ...du);
  const arc = Array.from({ length: 9 }, (_, i) => { const t = (Math.PI * i) / 8; return [-13.4 + 1.6 * Math.cos(t), -3.6 + 1.6 * Math.sin(t)]; });
  plate(mesh, F, P.alu, [...arc, [-14.97, -16.9], [-11.8, -16.9]], 14.1, 19.0);
  box(mesh, F, P.plaster, [-2.9, 7.4], [-42, -36.4], [dy, 17.8]);
  // Small north-facing roof lights in rows (DOP20).
  const sheds = (x0, x1, first, count) => sawtoothRoof(mesh, sideFrame(F, 'E', x1, first + count * 3.225), {
    pitch: 3.225, teeth: Array(count).fill(1), depth: x1 - x0, y: dy, rise: 1.85, up: 1.0, flat: 0.12, down: 1.5, panes: 2, border: 0.15, gable: P.sheet, sheet: P.sheet, frame: P.rail, glass: P.glass,
  });
  sheds(-11.6, -5.8, -37, 5); sheds(1.2, 7, -36.35, 4); sheds(14, 19.8, -36.6, 2);
  for (const x of [-11.5, -5.1, 1.3, 7.7]) sheds(x, x + 5.7, -17.3, 1);
  sheds(-11.5, -5.8, -14, 1); sheds(1.3, 7, -14, 1);
  // Precast sun fins in front of the west wall.
  const west = sideFrame(F, 'W', u0, v0), fin = { pitch: 1.6, width: 1.3, turn: 0.55, paint: P.raw };
  finRow(mesh, west, { ...fin, u0: 26.4, count: 7, y0: 10.75, y1: 13.2 });
  for (const [y0, y1] of [[4.35, 7.35], [7.55, 10.55]]) {
    finRow(mesh, west, { ...fin, u0: 21.4, count: 3, y0, y1 });
    finRow(mesh, west, { ...fin, u0: 13.6, count: 2, y0, y1: y1 - 0.6 });
  }
}

function tower(mesh, ctx) {
  const { v, P, F } = ctx, { pier, chimney: ch } = v;
  // The adjoining link base supplies the east face below the soffit.
  box(mesh, F, P.painted, pier.u, pier.v, [GROUND, pier.top], 59);
  const pierEast = sideFrame(F, 'E', pier.u[1], pier.v[1]), pierLength = pier.v[1]-pier.v[0];
  face(mesh, pierEast, P.painted, [[0,0,v.spanSoffit],[pierLength,0,v.spanSoffit],[pierLength,0,pier.top],[0,0,pier.top]]);
  solid(ctx, 'pier', pier.u, pier.v, GROUND, pier.top);
  ctx.colliders.push(chimney(mesh, F, { u: ch.u, d: ch.v, size: ch.size, y0: GROUND, y1: ch.top, paint: P.painted, mouthPaint: P.dark }));
}

function hall(mesh, ctx) {
  const { v, P, F } = ctx, { u: [u0, u1], v: [v0, v1], bays: [nu, nv] } = v.hall, [L1, L2, L3, L4, top] = v.levels;
  const pu = (u1 - u0) / nu, pv = (v1 - v0) / nv, levels = [GROUND, L1, L2, L3, L4, top];
  const grid = { levels, column: v.column, beamHeight: v.hallBeam, topBeam: 0.5, glass: P.glass, frame: P.frame, wall: P.painted, mullion: P.alu };
  // Storeys: 0 below ground, 1 ground floor, 2 Lernstrasse, 3 intermediate, 4 dining halls.
  glassGrid(mesh, sideFrame(F, 'S', u0, v1), { ...grid, length: u1 - u0, bays: nu, seed: 'hall-s',
    fill: (b, l) => (l === 0 ? 'wall' : l <= 2 && b >= 10 && b <= 13 ? 'none' : l === 3 && b <= 2 ? 'open' : 'glass') });
  glassGrid(mesh, sideFrame(F, 'E', u1, v1), { ...grid, length: v1 - v0, bays: nv, ends: [false, true], seed: 'hall-e',
    fill: (b, l) => (l <= 1 ? 'wall' : l < 4 && b >= 9 ? 'open' : l === 2 ? 'wall' : 'glass') });
  glassGrid(mesh, sideFrame(F, 'W', u0, v0), { ...grid, length: v1 - v0, bays: nv, ends: [true, false], seed: 'hall-w',
    fill: (b, l) => (l === 3 && b >= 9 ? 'open' : b < 2 || l <= 1 ? 'wall' : l === 2 && b < 10 ? 'wall' : 'glass') });
  glassGrid(mesh, sideFrame(F, 'N', u1, v0), { ...grid, length: 5 * pu - 0.16, bays: 5, ends: [false, true], seed: 'hall-n', fill: (b, l) => (l === 4 ? 'glass' : 'wall') });
  // Open corners: south-west loggia, and the two-storey passage beside the cafeteria.
  const dim = { ...P.glass, color: [...P.glass.color.slice(0, 3).map((x) => x * 0.6), 0.5] };
  recess(mesh, F, { u0: u0 + 0.1, u1: u0 + 3 * pu, d0: v1 - 3 * pv, d1: v1 - 0.1, y0: L3 - 0.01, y1: L4 - 0.39, closed: 'NE', back: dim, floor: P.soffit, ceiling: P.soffit });
  const e0 = u1 - 4 * pu, eS = v1 - 9 * pv;
  recess(mesh, F, { u0: e0, u1: u1 - 0.1, d0: v0 + 0.21, d1: eS, y0: L2 - 0.01, y1: L4 - 0.39, closed: 'NSW', back: { N: P.painted, S: dim, W: dim }, floor: P.soffit, ceiling: P.soffit });
  box(mesh, F, P.frame, [e0 + 0.01, u1 - 0.19], [v0 + 0.22, eS - 0.02], [L3 - v.slab - 0.2, L3 - 0.02]);
  for (const d of [v0 + pv, v0 + 2 * pv]) columnRow(mesh, F, { at: along(e0 + pu, pu, 3), d, size: 0.2, y0: L2, y1: L4 - 0.4, paint: P.frame });
  columnRow(mesh, F, { at: along(u0 + pu, pu, 2), d: v1 - 1.5 * pv, size: 0.2, y0: L3, y1: L4 - 0.4, paint: P.frame });
  railing(mesh, sideFrame(F, 'E', u1, eS), { u0: 0.15, u1: 3 * pv - 0.2, d: -0.32, y0: L3, posts: 1.6, rails: 3, paint: P.rail });
  railing(mesh, sideFrame(F, 'S', u0, v1), { u0: 0.2, u1: 3 * pu, d: -0.32, y0: L3, posts: 1.6, rails: 3, paint: P.rail });
  columnRow(mesh, F, { at: [u1 - 0.55], d: v0 + 2.05 * pv, size: 0.24, y0: L2, y1: L4 - 0.4, paint: P.orange });
  // Roof with the stepped roof lights, and the sunshade rail on brackets around three sides.
  roofFace(mesh, F, P.roof, [u0 + 0.1, u1 - 0.1], [v0 + 0.1, v1 - 0.1], top - 0.08);
  rooflightField(mesh, F, { u0: u0 + 0.36, d0: v0 + 0.36, cell: [(u1 - u0 - 0.72) / nu, (v1 - v0 - 0.72) / nv], steps: v.rooflights, base: top - 0.02, step: v.rooflightStep, glass: P.glass, frame: P.frame, roof: P.roof });
  for (const [side, x, y, len, n] of [['S', u0, v1, u1 - u0, nu], ['E', u1, v1, v1 - v0, nv], ['W', u0, v0, v1 - v0, nv]]) {
    const s = sideFrame(F, side, x, y), from = side === 'W' ? 2.3 * pv : -0.4;
    // The south beam stops at the inner faces of the east and west beams, so their top and bottom planes never overlap.
    const a = side === 'S' ? -0.375 : from, e = side === 'S' ? len + 0.375 : len + 0.4;
    beam(mesh, s, P.rail, [a, 0.42, top + 0.02], [e, 0.42, top + 0.02], 0.09);
    for (let k = side === 'W' ? 3 : 0; k <= n; k++) {
      const at = Math.min(len - 0.1, Math.max(0.1, k * (len / n)));
      box(mesh, s, P.rail, [at - 0.03, at + 0.03], [-0.02, 0.4], [top - 0.14, top - 0.08]);
      box(mesh, s, P.rail, [at - 0.025, at + 0.025], [0.38, 0.43], [top - 0.1, top + 0.01]);
    }
  }
  solid(ctx, 'hall', [u0, e0], [v0, v1], GROUND, top);
  solid(ctx, 'hall-east', [e0, u1], [eS, v1], GROUND, top);
  solid(ctx, 'hall-passage-floor', [e0, u1], [v0, eS], GROUND, L2);
  solid(ctx, 'hall-over-passage', [e0, u1], [v0, eS], L4 - 0.4, top);
}

function southSide(mesh, ctx) {
  const { v, P, F } = ctx, [L1, L2, L3, L4] = v.levels, { southBox: s, terraceSouth: t } = v;
  const grid = { levels: [GROUND, L1, L2, L3], column: v.column, beamHeight: v.hallBeam, glass: P.glass, frame: P.frame, wall: P.painted, mullion: P.alu, fill: (_, l) => (l === 0 ? 'wall' : 'glass') };
  const w = s.u[1] - s.u[0], d = s.v[1] - s.v[0];
  glassGrid(mesh, sideFrame(F, 'S', s.u[0], s.v[1]), { ...grid, length: w, bays: 4, seed: 'box-s' });
  glassGrid(mesh, sideFrame(F, 'E', s.u[1], s.v[1]), { ...grid, length: d, bays: 2, ends: [false, true], seed: 'box-e' });
  glassGrid(mesh, sideFrame(F, 'W', s.u[0], s.v[0]), { ...grid, length: d, bays: 2, ends: [true, false], seed: 'box-w' });
  roofFace(mesh, F, P.roof, [s.u[0] + 0.1, s.u[1] - 0.1], [s.v[0], s.v[1] - 0.1], L3 - 0.08);
  solid(ctx, 'south-box', s.u, s.v, GROUND, L3);
  // Terrace on columns over a solid base wall; deck edge and parapet are one tall beam.
  const [u0, u1] = t.u, [v0, v1] = t.v, inner = 0.2;
  box(mesh, F, P.soffit, [u0 + inner, u1 - inner], [v0 + 0.05, v1 - inner], [L2 - 0.5, L2]);
  for (const [side, x, y, len] of [['W', u0, v0 + 0.03, v1 - v0 - 0.03], ['S', u0 + inner, v1, u1 - u0 - 2 * inner], ['E', u1, v1, v1 - v0 - 0.03]]) {
    box(mesh, sideFrame(F, side, x, y), P.painted, [0, len], [-inner, 0], [t.beamBottom, t.parapetTop]);
  }
  const post = { size: 0.4, y0: GROUND, y1: t.beamBottom, paint: P.painted, renderFootOffset: -.004 };
  ctx.colliders.push(...columnRow(mesh, F, { ...post, at: [u0 + 0.21, ...along(u0 + 5.4, 5.2, 5), u1 - 0.21], d: v1 - 0.21 }));
  ctx.colliders.push(...columnRow(mesh, sideFrame(F, 'W', u0, v0), { ...post, at: [0.3, 5.0], d: -0.21 }));
  ctx.colliders.push(...columnRow(mesh, sideFrame(F, 'E', u1, v1), { ...post, at: [5.0, 9.5], d: -0.21 }));
  box(mesh, F, P.painted, [u0 + 0.08, u0 + 0.33], [v0 + 0.05, v1 - 0.33], [GROUND, t.wallTop]);
  box(mesh, F, P.painted, [u0 + 0.08, -4], [v1 - 0.33, v1 - 0.08], [GROUND-.008, t.wallTop]);
  solid(ctx, 'terrace-wall-west', [u0 + 0.08, u0 + 0.33], [v0, v1], GROUND, t.wallTop);
  solid(ctx, 'terrace-wall-south', [u0 + 0.08, -4], [v1 - 0.33, v1 - 0.08], GROUND, t.wallTop);
  solid(ctx, 'terrace-deck', t.u, t.v, t.beamBottom, t.parapetTop);
  // Light steel pergola with arched bars.
  const xs = along(u0 + 0.9, 4.95, 7), zs = [v0 + 2.2, v0 + 5.7, v1 - 0.7], y = 6.5;
  for (const x of xs) for (const z of zs) box(mesh, F, P.rail, [x - 0.03, x + 0.03], [z - 0.03, z + 0.03], [L2, y]);
  const arch = (a, b) => { for (let i = 0; i < 4; i++) { const p = (k) => [a[0] + ((b[0] - a[0]) * k) / 4, a[1] + ((b[1] - a[1]) * k) / 4, y + 0.62 * Math.sin((Math.PI * k) / 4)]; beam(mesh, F, P.rail, p(i), p(i + 1), 0.05); } };
  for (const z of zs) for (let i = 0; i + 1 < xs.length; i++) arch([xs[i], z], [xs[i + 1], z]);
  for (const x of xs) for (let i = 0; i + 1 < zs.length; i++) arch([x, zs[i]], [x, zs[i + 1]]);
  // Stairs from the dining halls: south pair, west pair, long east flight.
  const south = sideFrame(F, 'S', 0, v.hall.v[1]), west = sideFrame(F, 'W', v.hall.u[0], 0), east = sideFrame(F, 'E', v.hall.u[1], 0);
  const steel = { d0: 0.12, d1: 1.3, paint: P.rail };
  const landing = (f, a, b) => {
    box(mesh, f, P.rail, [a, b], [0.03, 1.36], [L4 - 0.12, L4]);
    railing(mesh, f, { u0: a, u1: b, d: 1.3, y0: L4, posts: 1.5, paint: P.rail });
  };
  landing(south, 12.5, 15.5);
  outsideStair(mesh, south, { ...steel, u0: 12.48, y0: L4, u1: 3.6, y1: L2 });
  outsideStair(mesh, south, { ...steel, u0: 15.52, y0: L4, u1: 20.0, y1: L3 });
  landing(west, 20.6, 23.4);
  outsideStair(mesh, west, { ...steel, u0: 20.58, y0: L4, u1: 16.2, y1: L3 });
  outsideStair(mesh, west, { ...steel, u0: 23.42, y0: L4, u1: 27.8, y1: L3 });
  landing(east, -5.7, -3.4);
  outsideStair(mesh, east, { ...steel, u0: -3.38, y0: L4, u1: 5.6, y1: L2 });
}

function cafeteria(mesh, ctx) {
  const { v, P, F } = ctx, { cafeteria: k, sawtooth: s, terraceEast: t, slab } = v, [u0, u1] = k.u, [v0, v1] = k.v;
  // Zigzag basement, terrace deck, facade with heavy piers, then the teeth.
  plate(mesh, F, P.raw, v.basement, GROUND, k.deck - 0.4);
  ctx.colliders.push({ kind: 'prism', volumeId: 'basement', footprint: v.basement.map(([u, d]) => toXZ(F, u, d)), minY: GROUND, maxY: k.deck - 0.4 });
  slabEdge(mesh, F, { u0: t.u[0], u1: t.u[1], d0: t.v[0], d1: t.v[1], top: k.deck, thickness: 0.4, paint: P.painted });
  solid(ctx, 'terrace-east', t.u, t.v, k.deck - 0.4, k.deck);
  const east = sideFrame(F, 'E', t.u[1], t.v[1]), len = t.v[1] - t.v[0];
  box(mesh, east, P.painted, [4, len - 9.6], [-0.2, 0.02], [k.deck - 0.6, k.deck + 1]);
  railing(mesh, sideFrame(F, 'S', t.u[0], t.v[1]), { u0: 0.3, u1: t.u[1] - t.u[0] - 0.2, d: -0.12, y0: k.deck, paint: P.rail });
  ctx.colliders.push(...columnRow(mesh, east, { at: along(0.4, 6.4, 7), d: -0.35, size: 0.3, y0: GROUND, y1: k.deck - 0.4, paint: P.painted }));
  terraceLinks(mesh, ctx);
  // Tall narrow basement windows on the south-east faces (seen in a 1970s night photo).
  for (const i of [3, 5, 7, 9, 11]) {
    const [a, b] = [v.basement[i], v.basement[i + 1]], w = Math.hypot(b[0] - a[0], b[1] - a[1]), [x, z] = toXZ(F, a[0], a[1]);
    const tx = (F.tx * (b[0] - a[0]) + F.nx * (b[1] - a[1])) / w, tz = (F.tz * (b[0] - a[0]) + F.nz * (b[1] - a[1])) / w;
    box(mesh, { ox: x, oz: z, tx, tz, nx: -tz, nz: tx }, { ...P.glass, color: [...P.glass.color.slice(0, 3).map((q) => q * 0.6), 0.25] }, [w - 1.7, w - 0.8], [-0.02, 0.02], [0.3, 3.4]);
  }
  const wall = { levels: [k.deck, k.eave], column: 0.45, depth: 0.45, topBeam: k.eave - k.glassHead, glass: P.glass, frame: P.painted, mullion: P.alu, mullionWidth: 0.07, glow: [0.5, 0.9] };
  glassGrid(mesh, sideFrame(F, 'E', u1, v1), { ...wall, length: v1 - v0, bays: 5, panes: 6, seed: 'caf-e' });
  glassGrid(mesh, sideFrame(F, 'N', u1, v0), { ...wall, length: u1 - u0 - 0.05, bays: 2, panes: 6, ends: [false, true], seed: 'caf-n' });
  glassGrid(mesh, sideFrame(F, 'S', u0 + 0.05, v1), { ...wall, length: u1 - u0 - 0.05, bays: 2, panes: 6, ends: [true, false], seed: 'caf-s' });
  // Double door in the north side: the entrance on the terrace photo.
  const north = sideFrame(F, 'N', u1, v0);
  for (const x of [3.15, 4.2, 5.25]) box(mesh, north, P.alu, [x - 0.06, x + 0.06], [-0.24, -0.04], [k.deck, 6.45]);
  for (const y of [k.deck + 0.02, 6.3]) box(mesh, north, P.alu, [3.1, 5.3], [-0.23, -0.05], [y, y + 0.12]);
  for (const x of [4.05, 4.35]) box(mesh, north, P.rail, [x - 0.02, x + 0.02], [-0.05, 0.03], [k.deck + 0.8, k.deck + 1.5]);
  roofFace(mesh, F, P.roofLight, [u0, u1 - 0.1], [v0 + 0.1, v1 - 0.1], k.eave - 0.05);
  sawtoothRoof(mesh, sideFrame(F, 'E', u1 - 0.025, v1), {
    pitch: (v1 - v0) / 10, teeth: s.teethSouthToNorth, depth: u1 - u0 - 0.1, y: k.eave - 0.06, rise: s.rise + 0.06, up: s.up, flat: s.flat, down: s.down, panes: 4, gable: P.painted, sheet: P.sheet, frame: P.rail, glass: P.glass,
  });
  solid(ctx, 'cafeteria', k.u, k.v, k.deck, k.eave + s.rise);
  // Openwork block wall beside the passage.
  const { u: [bu0, bu1], v: [bv0, bv1], top: bt } = v.blockWall;
  blockScreen(mesh, sideFrame(F, 'E', bu1, bv1), { u0: 0, u1: bv1 - bv0, y0: k.deck, y1: bt, module: 0.22, bar: 0.11, paint: P.block });
  blockScreen(mesh, sideFrame(F, 'N', bu1 - 0.25, bv0), { u0: 0, u1: bu1 - 0.25 - bu0, y0: k.deck, y1: bt - 0.3, module: 0.44, bar: 0.22, paint: P.block });
  solid(ctx, 'block-wall-east', [bu1 - 0.24, bu1], [bv0, bv1], k.deck, bt);
  solid(ctx, 'block-wall-north', [bu0, bu1 - 0.24], [bv0, bv0 + 0.24], k.deck, bt - 0.3);
  // Landing under the foot of the east stair, which ends behind the block wall.
  box(mesh, F, P.painted, [t.u[0] + 0.02, 38.2], [-6.7, t.v[0]], [k.deck - 0.38, k.deck - 0.01]);
  ctx.colliders.push(...columnRow(mesh, F, { at: [37.95], d: -6.45, size: 0.3, y0: GROUND, y1: k.deck - 0.38, paint: P.painted }));
  solid(ctx, 'east-stair-landing', [t.u[0], 38.2], [-6.7, t.v[0]], k.deck - 0.38, k.deck);
}

/** How the east terrace goes on: a footbridge to the plaza and a deck to the neighbouring pavilion. */
function terraceLinks(mesh, ctx) {
  const { v, P, F } = ctx, { terraceEast: t, terraceBridge: b, terraceBank: bank, terraceLink: link, terraceDetails: s } = v;
  const deck = v.cafeteria.deck, under = deck - 0.4, rail = { d: -0.12, y0: deck, paint: P.rail };
  const prism = (id, plan, minY, maxY) => ctx.colliders.push({ kind: 'prism', volumeId: id, footprint: plan.map(([u, d]) => toXZ(F, u, d)), minY, maxY });
  /** Frame of the edge from a to e, seen from outside with a on the left. */
  const edge = (a, e) => {
    const l = Math.hypot(e[0] - a[0], e[1] - a[1]), [ox, oz] = toXZ(F, ...a), c = (e[0] - a[0]) / l, q = (e[1] - a[1]) / l;
    const tx = F.tx * c + F.nx * q, tz = F.tz * c + F.nz * q;
    return { l, f: { ox, oz, tx, tz, nx: -tz, nz: tx } };
  };
  // Footbridge, then a solid bank whose far end lies just below the terrain of the plaza.
  box(mesh, F, P.painted, [b.u[0], b.u[1] + 0.02], b.v, [under, deck]);
  solid(ctx, 'terrace-bridge', b.u, b.v, under, deck);
  plate(mesh, F, P.raw, bank, GROUND, deck - 0.004);
  prism('terrace-bank', bank, GROUND, deck);
  const [nw, ne, se, sw] = bank;
  for (const [a, e] of [[[b.u[0], b.v[1]], [b.u[1], b.v[1]]], [sw, se], [ne, nw], [[b.u[1], b.v[0]], [b.u[0], b.v[0]]]]) {
    const { l, f } = edge(a, e);
    railing(mesh, f, { ...rail, u0: 0.1, u1: l - 0.1 });
  }
  const end = edge(se, ne);
  ctx.colliders.push(...columnRow(mesh, end.f, { at: Array.from({ length: s.bollards }, (_, i) => 0.5 + (i * (end.l - 1)) / (s.bollards - 1)), d: -0.3, size: 0.16, y0: deck - 0.3, y1: deck + 0.95, paint: P.steel }));
  // Deck to the pavilion, with the concrete parapet that the photo shows on its south side.
  plate(mesh, F, P.painted, link, under + 0.004, deck - 0.002);
  prism('terrace-link', link, under, deck);
  const south = sideFrame(F, 'S', t.u[1] + 0.03, link[2][1]), length = link[2][0] - t.u[1] - 0.06;
  box(mesh, south, P.raw, [0, length], [-0.2, 0.01], [under - 0.1, deck + s.parapet]);
  // Posts that carry the two edges that had none, like the ones along the east side.
  const post = { size: 0.3, y0: GROUND, y1: under, paint: P.painted };
  ctx.colliders.push(...columnRow(mesh, south, { ...post, at: [length / 2], d: -0.35 }));
  const north = sideFrame(F, 'N', t.u[1], t.v[0]), across = t.u[1] - t.u[0];
  ctx.colliders.push(...columnRow(mesh, north, { ...post, at: along(0.4, s.columnPitch, 3), d: -0.35 }));
  railing(mesh, north, { ...rail, u0: 0.1, u1: across - 1.9 });
}

function roadSpan(mesh, ctx) {
  const { v, P, F } = ctx, { span: s, spanWest: w, truss: t, footbridge: b, roofBox: r } = v, [, L2, L3] = v.levels, soffit = v.spanSoffit;
  const [u0, u1] = s.u, [v0, v1] = s.v, link = [u1, v.hall.u[0]];
  const bridge = roadBridge(mesh, F, { u0, u1, d0: v0, d1: v1, soffit, top: L2, road: v.road.u, roadY: v.road.y, pitch: t.pitch, columnInset: 0, size: v.spanColumn, footY: GROUND, paint: P.truss });
  ctx.colliders.push(...bridge.colliders);
  const grid = { levels: [L2, L3], column: 0.24, depth: 0.24, beamHeight: 0.4, glass: P.glass, frame: P.truss, wall: P.painted, mullion: P.alu, glow: [0.25, 0.8] };
  const wide = 22.8; // The part from v = 2.6 to 18.5 also reaches 3.2 m further west. 10 cm overlap, so no light shows at the joint.
  glassGrid(mesh, sideFrame(F, 'N', u1, v0), { ...grid, length: u1 - u0, bays: 4, seed: 'span-n' });
  glassGrid(mesh, sideFrame(F, 'W', u0, v0), { ...grid, length: wide, bays: 7, ends: [false, true], seed: 'span-w' });
  glassGrid(mesh, sideFrame(F, 'W', u1, v1), { ...grid, length: 3.2, bays: 1, ends: [false, true], seed: 'link-w1' });
  glassGrid(mesh, sideFrame(F, 'E', u1, -16.6), { ...grid, length: 3.5, bays: 1, ends: [false, false], seed: 'span-e' });
  box(mesh, F, P.truss, [w.u[0], w.u[1]], w.v, [soffit + 0.01, L2 - 0.01]);
  glassGrid(mesh, sideFrame(F, 'N', w.u[1], w.v[0]), { ...grid, length: 3.2, bays: 1, ends: [true, true], seed: 'west-n' });
  glassGrid(mesh, sideFrame(F, 'W', w.u[0], w.v[0]), { ...grid, length: w.v[1] - w.v[0], bays: 5, ends: [false, true], seed: 'west-w' });
  glassGrid(mesh, sideFrame(F, 'S', w.u[0], w.v[1]), { ...grid, length: u1 - w.u[0], bays: 5, ends: [false, true], seed: 'span-s' });
  ctx.colliders.push(...columnRow(mesh, F, { at: [w.u[0] + 0.3], d: w.v[0] + 0.4, size: 0.3, y0: GROUND, y1: soffit + 0.01, paint: P.truss }), ...columnRow(mesh, F, { at: [w.u[0] + 0.3], d: w.v[1] - 0.4, size: 0.3, y0: GROUND, y1: soffit + 0.01, paint: P.truss }));
  // Link between the span and the hall: solid base wall set back from the columns, glazed storey above.
  const base = [-24.9, link[1]], n0 = -16.6, mid = -21.8;
  box(mesh, F, P.painted, [base[0], link[1]], [n0 + 0.02, 21.6], [GROUND - 0.1, soffit]);
  box(mesh, F, P.painted, [mid, link[1]], [21.6, 28.1], [GROUND, soffit]);
  box(mesh, F, P.truss, [link[0], link[1] - 0.01], [n0, 21.7], [soffit + 0.01, L2 - 0.01]);
  box(mesh, F, P.truss, [mid, link[1] - 0.01], [21.7, 28.18], [soffit + 0.01, L2 - 0.01]);
  solid(ctx, 'link-base', [base[0], link[1]], [n0, 21.6], GROUND, soffit);
  solid(ctx, 'link-base-south', [mid, link[1]], [21.6, 28.1], GROUND, soffit);
  solid(ctx, 'span-storey', [w.u[0], link[1]], [v0, 28.1], L2, L3);
  glassGrid(mesh, sideFrame(F, 'N', -18.35, n0), { ...grid, length: -18.35 - u1, bays: 3, ends: [true, false], seed: 'link-n' });
  glassGrid(mesh, sideFrame(F, 'S', u1, 21.7), { ...grid, length: mid - u1, bays: 2, ends: [false, true], seed: 'link-s1' });
  glassGrid(mesh, sideFrame(F, 'W', mid, 21.7), { ...grid, length: 6.5, bays: 2, ends: [false, false], seed: 'link-w' });
  glassGrid(mesh, sideFrame(F, 'S', mid, 28.2), { ...grid, length: link[1] - mid - 0.02, bays: 2, seed: 'link-s2' });
  const y = L3 - 0.07;
  roofFace(mesh, F, P.roof, [u0 + 0.1, u1], [v0 + 0.1, v1 - 0.1], y);
  roofFace(mesh, F, P.roof, [w.u[0] + 0.1, u0 + 0.1], [w.v[0] + 0.1, w.v[1] - 0.1], y);
  roofFace(mesh, F, P.roof, [u1, link[1]], [n0 + 0.1, 21.6], y);
  roofFace(mesh, F, P.roof, [mid + 0.1, link[1]], [21.6, 28.1], y);
  for (let i = 0; i < t.count; i++) {
    const wideOne = i >= t.wideFrom, d = t.first + i * t.pitch, west = wideOne ? w.u[0] : u0;
    // The truss ends sit 1 cm inside the glazing frames so their end faces do not share a plane with the wall frames.
    zigzagTruss(mesh, F, { u0: west + 0.01, u1: u1 - 0.04, bays: wideOne ? 5 : 4, d, y0: t.y[0], y1: t.y[1], paint: P.truss });
    // The last two stand free in front of the glass, on the same columns.
    if (d > v1) ctx.colliders.push(...columnRow(mesh, F, { at: [w.u[0] + 0.2, u0 + 0.15, u1 - 0.2], d, size: 0.3, y0: GROUND, y1: t.y[0] + 0.05, paint: P.truss }));
  }
  // Small plastered box on the roof, two dark windows to the north.
  const rl = r.u[1] - r.u[0], rd = r.v[1] - r.v[0], roomWall = { y0: y - 0.02, y1: r.top, wall: P.painted, glass: { ...P.glass, color: P.glass.color.map((x, i) => (i < 3 ? x * 0.6 : x)) }, frame: P.rail };
  bandWall(mesh, sideFrame(F, 'N', r.u[1], r.v[0]), { ...roomWall, length: rl, openings: [{ u0: 0.3, u1: 1.85, y0: 8.1, y1: 9.85 }, { u0: 4.6, u1: 6.15, y0: 8.1, y1: 9.85 }], seed: 'roof-box' });
  bandWall(mesh, sideFrame(F, 'W', r.u[0], r.v[0]), { ...roomWall, length: rd });
  bandWall(mesh, sideFrame(F, 'E', r.u[1], r.v[1]), { ...roomWall, length: rd });
  bandWall(mesh, sideFrame(F, 'S', r.u[0], r.v[1]), { ...roomWall, length: rl });
  roofFace(mesh, F, P.roof, r.u, r.v, r.top);
  // Footbridge in front of the south end, with solid white parapets and its own row of columns.
  const [f0, f1] = b.u, [g0, g1] = b.v, edge = { kind: 'upstand', height: b.parapetTop - b.deck, drop: b.deck - b.soffit, thick: 0.2, paint: P.painted };
  slabEdge(mesh, F, { u0: f0, u1: f1 - 0.02, d0: g0 + 0.2, d1: g1 - 0.2, top: b.deck, thickness: b.deck - b.soffit - 0.02, edge, paint: P.painted });
  for (const [a, e] of [[-50.1, -28.2], [f0, -53.4]]) box(mesh, F, P.painted, [a, e], [g0, g0 + 0.2], [b.soffit, b.parapetTop]);
  box(mesh, F, P.painted, [f0 - 0.2, f0], [g0, g1], [b.soffit, b.parapetTop]);
  const legs = { size: 0.3, y0: GROUND, paint: P.painted };
  ctx.colliders.push(...columnRow(mesh, F, { ...legs, at: [f0 + 0.2, -47.2, u0 + 0.15, u1 - 0.15, -21.7], d: g1 - 0.2, y1: b.soffit }));
  ctx.colliders.push(...columnRow(mesh, F, { ...legs, at: [f0 + 0.2, -47.2, u0 + 0.15, u1 - 0.15], d: g0 + 0.18, y1: b.soffit }));
  solid(ctx, 'footbridge', [f0, f1], [g0, g1], b.soffit, b.parapetTop);
  const ws = v.westStair, wf = sideFrame(F, 'W', ws.u[0], ws.v[1]);
  outsideStair(mesh, wf, { u0: 0, y0: L2, u1: ws.v[0] - ws.v[1], y1: ws.foot, d0: ws.u[0] - ws.u[1] + 0.1, d1: 0, kind: 'concrete', sideWall: 0.9, paint: P.painted, treadPaint: P.raw });
  // Solid only where the flight hangs less than 1.8 m above the ground.
  solid(ctx, 'west-stair-low', ws.u, [ws.v[0], 16.1], GROUND, 1.2);
  solid(ctx, 'west-stair-high', ws.u, [16.1, ws.v[1]], -0.4, L2);
  // Steel stair in two flights beside the north part of the span.
  const ss = v.spanStair, sf = sideFrame(F, 'W', u0, 0), [d0, d1] = ss.out, ends = { d0, d1, paint: P.steel };
  outsideStair(mesh, sf, { ...ends, u0: ss.foot[0], y0: ss.foot[1], u1: ss.middle[0], y1: ss.middle[2] });
  outsideStair(mesh, sf, { ...ends, u0: ss.middle[1], y0: ss.middle[2], u1: ss.head, y1: L2 });
  box(mesh, sf, P.steel, [ss.middle[0] + 0.03, ss.middle[1] - 0.03], [d0, d1], [ss.middle[2] - 0.12, ss.middle[2]]);
  box(mesh, sf, P.steel, [ss.head + 0.03, ss.head + 1.5], [0.03, d1], [L2 - 0.12, L2]);
  railing(mesh, sf, { u0: ss.head + 0.05, u1: ss.head + 1.48, d: d1 - 0.05, y0: L2, posts: 1.4, paint: P.steel });
  for (const at of ss.middle.slice(0, 2)) ctx.colliders.push(...columnRow(mesh, sf, { at: [at + (at === ss.middle[0] ? 0.2 : -0.2)], d: (d0 + d1) / 2, size: 0.12, y0: GROUND, y1: ss.middle[2] - 0.1, paint: P.steel }));
  solid(ctx, 'span-stair-low', [u0 - d1, u0 - d0], [ss.foot[0] + 0.4, ss.middle[0]], GROUND, ss.middle[2]);
  solid(ctx, 'span-stair-high', [u0 - d1, u0 - d0], [ss.middle[0], ss.head], ss.middle[2] - 0.35, L2);
  northSign(mesh, sideFrame(F, 'N', u1, v0), P);
  ctx.opening = {
    ...bridge.opening, roadU: v.road.u, v: [v0, g1], clearHeightPosted: +(Math.min(soffit, b.soffit) - Math.max(...v.road.y)).toFixed(2),
    corners: [[bridge.opening.u[0], v0], [bridge.opening.u[1], v0], [bridge.opening.u[1], g1], [bridge.opening.u[0], g1]].map(([a, d]) => toXZ(F, a, d)),
  };
}

/** Letters and fork disc on the third and fourth pane of the north face: own simple strokes, sizes from the photo. */
function northSign(mesh, f, P) {
  let layer = 0; // Every stroke lies 2.5 mm in front of the last one, so overlaps never share a plane.
  const stroke = (p, [x0, y0], [x1, y1], w, lift = 0) => {
    const l = Math.hypot(x1 - x0, y1 - y0), a = (-(y1 - y0) / l) * (w / 2), b = ((x1 - x0) / l) * (w / 2), d = -0.09 + lift + 0.0025 * layer++;
    face(mesh, f, p, [[x0 - a, d, y0 - b], [x1 - a, d, y1 - b], [x1 + a, d, y1 + b], [x0 + a, d, y0 + b]]);
  };
  // Points are 0..1 of the letter's box; w is the stroke width in metres.
  const letter = (x, y, width, height, w, lines) => lines.forEach((line) => line.slice(1).forEach((q, i) => {
    const at = ([a, b]) => [x + w / 2 + a * (width - w), y + w / 2 + b * (height - w)];
    const [a, b] = [at(line[i]), at(q)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), e = w / 2 / l;
    stroke(P.blue, [a[0] - (b[0] - a[0]) * e, a[1] - (b[1] - a[1]) * e], [b[0] + (b[0] - a[0]) * e, b[1] + (b[1] - a[1]) * e], w);
  }));
  letter(6.75, 5.32, 1.05, 1.18, 0.2, [[[0, 0], [0, 1]], [[0.05, 1], [0.5, 0.25], [0.95, 1]], [[1, 1], [1, 0]]]);
  letter(7.85, 4.68, 0.62, 1.15, 0.14, [[[0, 0], [0, 1]], [[0, 1], [1, 1]], [[0, 0.5], [0.9, 0.5]], [[0, 0], [1, 0]]]);
  letter(8.62, 5.2, 0.75, 1.13, 0.1, [[[0, 0], [0, 1]], [[0, 1], [1, 0]], [[1, 0], [1, 1]]]);
  letter(10.05, 5.45, 0.72, 1.2, 0.16, [[[1, 0.82], [0.8, 0.97], [0.5, 1], [0.2, 0.95], [0.02, 0.78], [0.15, 0.6], [0.5, 0.5], [0.85, 0.4], [0.98, 0.22], [0.8, 0.05], [0.5, 0], [0.2, 0.03], [0, 0.18]]]);
  letter(10.72, 4.95, 0.85, 1.08, 0.15, [[[0, 0], [0.5, 1], [1, 0]], [[0.2, 0.32], [0.8, 0.32]]]);
  const [cx, cy, R, stop] = [12.55, 5.68, 1.08, 12.64], n = 14, half = Math.acos((stop - cx) / R), d = -0.09 + 0.0025 * layer++;
  const rim = (k) => { const a = half + ((2 * Math.PI - 2 * half) * k) / n; return [cx + R * Math.cos(a), d, cy + R * Math.sin(a)]; };
  for (let k = 0; k < n; k++) face(mesh, f, P.blue, [[cx, d, cy], rim(k), rim(k + 1)]);
  for (const x of [12.1, 12.24, 12.38]) stroke(P.alu, [x, 5.9], [x, 6.4], 0.06, 0.02);
  stroke(P.alu, [12.07, 5.88], [12.41, 5.88], 0.12, 0.02);
  stroke(P.alu, [12.24, 4.95], [12.24, 5.84], 0.12, 0.02);
}

/** Distant model: big shapes only, two materials. Window rhythm comes from the shared far_windows picture. */
function farModel(mesh, ctx) {
  const { v, F } = ctx, [, L2, L3, L4, top] = v.levels;
  const wall = paint('render', '#c9c5ba'), white = paint('render', '#d9d8d3'), grey = paint('render', '#8f887e'), dark = paint('render', '#57534e'), sheet = paint('render', '#e2ded4');
  const windows = (side, x, y, len, bays, row, y0, y1) => {
    const f = sideFrame(F, side, x, y), a = f.ox, b = f.oz, e = [a + f.tx * len, b + f.tz * len], t = (k) => (row * 128 + 2 + (1 - k) * 124) / 512;
    mesh.addQuad('far_windows', [a, y0, b], [e[0], y0, e[1]], [e[0], y1, e[1]], [a, y1, b], [f.nx, 0, f.nz], [[0, t(0)], [bays / 4, t(0)], [bays / 4, t(1)], [0, t(1)]], [1, 1, 1, 1]);
  };
  const noBottom = 31;
  // Vertical outer walls of a ground-reaching plate: enough to meet the terrain without hidden caps.
  const groundWalls = (outline, p, y0, y1) => {
    const area = outline.reduce((sum, a, i) => { const b = outline[(i + 1) % outline.length]; return sum + a[0] * b[1] - b[0] * a[1]; }, 0);
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length];
      const corners = [[a[0], a[1], y1], [b[0], b[1], y1], [b[0], b[1], y0], [a[0], a[1], y0]];
      face(mesh, F, p, area > 0 ? corners : corners.reverse());
    }
  };
  const { hall: h, kitchen: k, pier, chimney: c, cafeteria: q, span: s, spanWest: w, footbridge: b, southBox: sb, terraceSouth: ts, terraceEast: te, roofBox: r, duct } = v;
  // Kitchen and its roof.
  box(mesh, F, wall, k.u, k.v, [v.kitchenSoffit, k.top], 1 | 2 | 4 | 8 | 32);
  roofFace(mesh, F, paint('render', '#a59c90'), k.u, k.v, k.top);
  box(mesh, F, dark, [-9.4, k.u[1]], [-39.7, k.v[1]], [GROUND, v.kitchenSoffit], 15);
  box(mesh, F, dark, [k.u[0], -9.4], [-17, k.v[1]], [GROUND, v.kitchenSoffit], 2 | 8 | 32);
  for (const [y0, y1] of [v.kitchenBands.top, v.kitchenBands.middle]) {
    const strip = (side, x, y, a, e) => { const f = sideFrame(F, side, x, y); face(mesh, f, dark, [[a, 0.04, y0], [e, 0.04, y0], [e, 0.04, y1], [a, 0.04, y1]]); };
    for (let i = 0; i < 6; i++) strip('N', k.u[1], k.v[0], 0.4 + i * 6.45, 6.4 + i * 6.45);
    for (let i = 0; i < 4; i++) strip('W', k.u[0], k.v[0], 0.35 + i * 6.45, 6.35 + i * 6.45);
  }
  prismAlongU(mesh, F, wall, v.gable, k.u[0], -11.6);
  box(mesh, F, sheet, duct.u, duct.v, [k.top, duct.top], noBottom);
  box(mesh, F, wall, [-2.9, 7.4], [-42, -36.4], [k.top, 17.8], noBottom);
  for (const [x0, x1, first, n] of [[-11.6, -5.8, -37, 5], [1.2, 7, -36.35, 4], [14, 19.8, -36.6, 2], [-11.5, 13.4, -17.3, 1]]) {
    for (let i = 0; i < n; i++) prismAlongU(mesh, F, sheet, [[first + i * 3.225 + 0.3, k.top], [first + i * 3.225 + 1.4, 16.65], [first + i * 3.225 + 2.9, k.top]], x0, x1);
  }
  box(mesh, F, white, pier.u, pier.v, [GROUND, pier.top], noBottom & ~4);
  const pierEast = sideFrame(F, 'E', pier.u[1], pier.v[1]), pierLength = pier.v[1]-pier.v[0];
  face(mesh, pierEast, white, [[0,0,v.spanSoffit],[pierLength,0,v.spanSoffit],[pierLength,0,pier.top],[0,0,pier.top]]);
  box(mesh, F, white, [c.u - c.size[0] / 2, c.u + c.size[0] / 2], [c.v - c.size[1] / 2, c.v + c.size[1] / 2], [GROUND, c.top], noBottom);
  // Dining halls: three glazed storeys, roof and merged roof-light blocks.
  const [hu, hv] = [h.u, h.v];
  for (const [y0, y1] of [[L4, top], [L3, L4], [L2, L3]]) {
    windows('S', hu[0], hv[1], hu[1] - hu[0], 16, 2, y0, y1);
    windows('E', hu[1], hv[1], hv[1] - hv[0], 12, 2, y0, y1);
    windows('W', hu[0], hv[0], hv[1] - hv[0], 12, 2, y0, y1);
  }
  for (const [side, x, y, len] of [['S', hu[0], hv[1], hu[1] - hu[0]], ['E', hu[1], hv[1], hv[1] - hv[0]], ['W', hu[0], hv[0], hv[1] - hv[0]]]) {
    for (const y1 of [L3, L4, top]) face(mesh, sideFrame(F, side, x, y), wall, [[0, 0.05, y1 - 0.4], [len, 0.05, y1 - 0.4], [len, 0.05, y1], [0, 0.05, y1]]);
  }
  box(mesh, F, wall, hu, hv, [GROUND, L2], 15);
  face(mesh, sideFrame(F, 'N', hu[1], hv[0]), wall, [[0, 0, L2], [16, 0, L2], [16, 0, L4], [0, 0, L4]]);
  windows('N', hu[1], hv[0], 16, 5, 2, L4, top);
  roofFace(mesh, F, grey, hu, hv, top);
  const cu = (hu[1] - hu[0]) / 16, cv = (hv[1] - hv[0]) / 12, used = v.rooflights.map((row) => row.map(() => false));
  v.rooflights.forEach((row, i) => row.forEach((n, j) => {
    if (!n || used[i][j]) return;
    let a = 1, d = 1;
    while (j + a < 16 && row[j + a] === n && !used[i][j + a]) a++;
    while (i + d < 12 && v.rooflights[i + d].slice(j, j + a).every((x, m) => x === n && !used[i + d][j + m])) d++;
    for (let x = i; x < i + d; x++) for (let z = j; z < j + a; z++) used[x][z] = true;
    if (n * a * d === 1) return; // single low boxes do not read from 150 m
    const bu = [hu[0] + j * cu + 0.02, hu[0] + (j + a) * cu - 0.02], bv = [hv[0] + i * cv + 0.02, hv[0] + (i + d) * cv - 0.02], by = top + n * v.rooflightStep;
    box(mesh, F, paint('render', '#87918f'), bu, bv, [top, by], 15);
    roofFace(mesh, F, grey, bu, bv, by);
  }));
  // South box, terraces, cafeteria with its teeth.
  for (const [side, x, y, len, n] of [['S', sb.u[0], sb.v[1], 12.9, 4], ['E', sb.u[1], sb.v[1], 6.5, 2], ['W', sb.u[0], sb.v[0], 6.5, 2]]) windows(side, x, y, len, n, 2, 0.9, L3);
  box(mesh, F, white, sb.u, sb.v, [GROUND, 0.9], 1 | 4 | 8 | 32);
  roofFace(mesh, F, grey, sb.u, sb.v, L3);
  box(mesh, F, white, ts.u, ts.v, [ts.beamBottom, ts.parapetTop], 63);
  box(mesh, F, white, [ts.u[0] + 0.1, -4], [ts.v[0], ts.v[1] - 0.1], [GROUND, ts.wallTop], noBottom);
  box(mesh, F, white, te.u, te.v, [L2 - 0.4, L2], 63);
  const { terraceBridge: tb, terraceBank: bank, terraceLink: link } = v;
  box(mesh, F, white, [tb.u[0], tb.u[1] + 0.02], tb.v, [L2 - 0.4, L2], 63);
  plate(mesh, F, grey, bank, GROUND, L2 - 0.004);
  plate(mesh, F, white, link, L2 - 0.396, L2 - 0.002);
  groundWalls(v.basement, wall, GROUND, L2 - 0.4);
  windows('E', q.u[1], q.v[1], q.v[1] - q.v[0], 12, 2, L2, q.glassHead);
  windows('N', q.u[1], q.v[0], q.u[1] - q.u[0], 5, 2, L2, q.glassHead);
  windows('S', q.u[0], q.v[1], q.u[1] - q.u[0], 5, 2, L2, q.glassHead);
  box(mesh, F, white, q.u, q.v, [q.glassHead, q.eave], noBottom);
  const e = sideFrame(F, 'E', q.u[1], q.v[1]), pitch = (q.v[1] - q.v[0]) / 10, z = v.sawtooth;
  z.teethSouthToNorth.forEach((on, i) => {
    if (on) prismAlongD(mesh, e, sheet, [[i * pitch + 0.3, q.eave], [i * pitch + 0.3 + z.down, q.eave + z.rise], [i * pitch + 0.5 + z.down, q.eave + z.rise], [i * pitch + 0.5 + z.down + z.up, q.eave]], -(q.u[1] - q.u[0]), 0, white);
  });
  // Road span: open below, two column rows as thin walls of posts, trusses as single girders.
  box(mesh, F, wall, s.u, s.v, [v.spanSoffit, L2], 63);
  box(mesh, F, wall, w.u, w.v, [v.spanSoffit, L2], 63);
  windows('N', s.u[1], s.v[0], s.u[1] - s.u[0], 4, 2, L2, L3);
  windows('W', s.u[0], s.v[0], w.v[0] - s.v[0], 7, 2, L2, L3);
  windows('W', w.u[0], w.v[0], w.v[1] - w.v[0], 5, 2, L2, L3);
  windows('W', s.u[1], s.v[1], 3.2, 1, 2, L2, L3);
  windows('W', -21.8, 21.7, 6.5, 2, 2, L2, L3);
  windows('N', w.u[1], w.v[0], 3.2, 1, 2, L2, L3);
  windows('S', w.u[0], s.v[1], s.u[1] - w.u[0], 5, 2, L2, L3);
  windows('N', -18.35, -16.6, 9.75, 3, 2, L2, L3);
  windows('S', s.u[1], 21.7, 6.3, 2, 2, L2, L3);
  windows('S', -21.8, 28.2, 6.8, 2, 2, L2, L3);
  roofFace(mesh, F, grey, s.u, s.v, L3); roofFace(mesh, F, grey, w.u, w.v, L3);
  roofFace(mesh, F, grey, [s.u[1], hu[0]], [-16.6, 21.7], L3); roofFace(mesh, F, grey, [-21.8, hu[0]], [21.7, 28.2], L3);
  box(mesh, F, white, [-24.9, hu[0]], [-16.6, 21.6], [GROUND, v.spanSoffit], noBottom);
  box(mesh, F, white, [-21.8, hu[0]], [21.6, 28.1], [GROUND, v.spanSoffit], noBottom & ~2);
  box(mesh, F, wall, [s.u[1], hu[0] - 0.02], [-16.6, 21.7], [v.spanSoffit, L2], 63);
  for (let i = 0; i < 4; i++) for (const u of [s.u[0] + 0.2, s.u[1] - 0.2]) box(mesh, F, wall, [u - 0.2, u + 0.2], [s.v[0] + i * 12, s.v[0] + i * 12 + 0.4], [GROUND, v.spanSoffit], 15);
  box(mesh, F, white, r.u, r.v, [L3, r.top], 15);
  roofFace(mesh, F, grey, r.u, r.v, r.top);
  for (const i of [0, 4, 9, 14]) {
    const west = i >= v.truss.wideFrom ? w.u[0] : s.u[0], d = v.truss.first + i * v.truss.pitch;
    zigzagTruss(mesh, F, { u0: west, u1: s.u[1], bays: 2, d, y0: v.truss.y[0], y1: v.truss.y[1], bottomChord: false, paint: wall });
  }
  box(mesh, F, white, [b.u[0], b.u[1] - 0.05], b.v, [b.soffit, b.parapetTop], 63);
  for (const u of [b.u[0] + 0.2, -47.2]) box(mesh, F, white, [u - 0.2, u + 0.2], [b.v[1] - 0.5, b.v[1] - 0.1], [GROUND, b.soffit], 15);
  beam(mesh, F, white, [-51.7, b.v[0], L2 + 0.2], [-51.7, v.westStair.v[0], v.westStair.foot + 0.2], 3, 1.2);
  // Blue sign, so the north face still reads from afar.
  face(mesh, sideFrame(F, 'N', s.u[1], s.v[0]), paint('render', '#2b93bd'), [[6.8, 0.05, 5.1], [12.6, 0.05, 5.1], [12.6, 0.05, 6.4], [6.8, 0.05, 6.4]]);
}
