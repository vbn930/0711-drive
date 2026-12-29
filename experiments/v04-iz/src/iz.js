import { MeshCollector } from '../../v04-generator/src/mesh-builder.js';
import { beam, box, makeFrame, paint, plate, sideFrame, toXZ } from '../../v04-mensa/src/frame.js';
import { columnRow, outsideStair, railing, ribbonWindow, slabEdge, zigzagTruss } from '../../v04-mensa/src/parts/index.js';
import { foldedVolume, solidPaint } from './folded-volume.js';

export const LIMITS = { nearTriangles: 20000, nearDrawCalls: 8, farTriangles: 1000, farDrawCalls: 2 };
const inset = (x, y, d0, d1, lo, hi) => [
  [x, d0, lo], [y, d1, lo], [y, d1, hi], [x, d0, hi],
];
const footprint = (f, u, d) => [[u[0], d[0]], [u[1], d[0]], [u[1], d[1]], [u[0], d[1]]]
  .map(([along, across]) => toXZ(f, along, across));

export function sampleFold(fold, u, column) {
  const next = fold.findIndex(([end]) => end > u);
  const index = next === -1 ? fold.length - 2 : Math.max(0, next - 1);
  const [a, b] = [fold[index], fold[index + 1]];
  return a[column] + (b[column] - a[column]) * (u - a[0]) / (b[0] - a[0]);
}

/** The south wall lies in the end plane of the band, the skewed LoD2 edge from (58.22, 0) to (53.57, 22.47). */
const southWall = (d) => 58.22 - (58.22 - 53.57) * d / 22.47;
/** Upper storey: its east edge turns away from the band below. */
const upperEast = (v, u) => v.upper.eastSlope * u;
const baseOutline = ({ base: { u, d } }) => [[u[0], d[0]], [u[1], d[0]], [u[1] - 0.207 * (d[1] - d[0]), d[1]], [u[0], d[1]]];
const southBlock = [[47.45, 14.95], [54.7, 14.95], [53.2, 22.42], [47.45, 21.15]];

function levels(mesh, f, v, p) {
  const { bandTop, roof } = v.levels, { roofUnder, bandUnder } = v.slabs, { upper, lanes, ribbon: r, sign } = v;
  const west = (u) => [sampleFold(lanes, u, 1), sampleFold(lanes, u, 3)];
  // Two level concrete slabs. The band covers the whole plan, the roof above it is turned in plan.
  foldedVolume(mesh, f, lanes.map(([u]) => inset(u, west(u)[0], 0, west(u)[1], bandUnder, bandTop)), solidPaint(p.wall));
  const roofWest = (u) => (u === upper.south ? [u, upper.westEnd] : west(u));
  foldedVolume(mesh, f, [0, 27, 32, 46.9, upper.south].map((u) => inset(u, roofWest(u)[0], upperEast(v, u), roofWest(u)[1], roofUnder, roof)), solidPaint(p.wall));
  // North cap between the slabs.
  foldedVolume(mesh, f, [inset(0, -4.71, 0, 20.35, bandTop, roofUnder), inset(0.5, -4.2, 0.012, 20.47, bandTop, roofUnder)], solidPaint(p.wall));
  const back = upper.glassSetback, inner = (u, w, d1) => inset(u, w, upperEast(v, Math.max(0, u)) + back, d1, bandTop - 0.06, roofUnder + 0.04);
  foldedVolume(mesh, f, [inner(0, -4, 19.1), inner(27, 27, 26.3), inner(32, 32, 16.27), inner(46.9, 46.9, 14.23), inner(upper.glassSouth, upper.glassSouth, 14.2)],
    { ...solidPaint(p.wall), east: p.glass });
  // Glazed storey on its slab, closed by the skewed south wall.
  foldedVolume(mesh, f, [inset(r.north, r.north, r.east, r.west, r.sill - 0.02, bandUnder + 0.05), inset(r.south, southWall(r.west) - 0.45, r.east, r.west, r.sill - 0.02, bandUnder + 0.05)],
    { ...solidPaint(p.wall), north: p.glass, east: p.glass });
  plate(mesh, f, p.wall, [[r.slabNorth, 0.025], [r.south + 0.03, 0.025], [southWall(15.35) - 0.4, 15.35], [r.slabNorth, 15.35]], r.slabUnder, r.sill);
  // It ends exactly under the band; its west part reaches into the ground.
  for (const [d0, d1, foot] of [[0, 14.9, r.slabUnder + 0.01], [14.9, 22.47, 6.25]]) plate(mesh, f, p.wall, [[southWall(d0) - 0.6, d0], [southWall(d0), d0], [southWall(d1), d1], [southWall(d1) - 0.6, d1]], foot, bandUnder);
  plate(mesh, f, p.wall, southBlock, 6.3, bandUnder + 0.04);
  // Garden storey, and the dark sign wall west of the entrance court.
  plate(mesh, f, p.base, baseOutline(v), v.base.bottom, v.base.top);
  box(mesh, f, p.base, [sign.u[1] - 0.3, v.base.u[0] + 0.2], [13.2, 14.7], [v.base.bottom + 0.01, v.base.top - 0.01]);
}

function site(mesh, f, v, p) {
  const s = v.stair, [u, d] = s.start;
  const [x, z] = toXZ(f, u, d);
  const stairFrame = makeFrame(x, z, Math.atan2(f.nz, f.nx));
  outsideStair(mesh, stairFrame, {
    u0: 0, u1: s.endD - d, y0: s.low, y1: s.high, d0: -s.width / 2, d1: s.width / 2,
    riser: s.riser, kind: 'concrete', sideWall: -0.09, paint: p.wall,
  });
  slabEdge(mesh, stairFrame, {
    u0: s.endD - d - 0.025, u1: s.endD - d + 2.8, d0: -s.width / 2 + 0.01,
    d1: s.width / 2 - 0.01, top: s.high + 0.007, thickness: 0.29, paint: p.wall,
  });
  const b = v.bridge, [startU, startD] = b.start, [endU, endD] = b.end;
  const [bx, bz] = toXZ(f, startU, startD), [ex, ez] = toXZ(f, endU, endD);
  const span = Math.hypot(ex - bx, ez - bz), bridgeFrame = makeFrame(bx, bz, Math.atan2(ez - bz, ex - bx));
  slabEdge(mesh, bridgeFrame, { u0: 0, u1: span, d0: -b.width / 2, d1: b.width / 2, top: b.top, thickness: 0.20, paint: p.wall });
  for (const [at, ground] of [[0, b.ground[0]], [span, b.ground[1]]]) {
    const low = Math.min(ground - 0.2, b.top - 0.45);
    box(mesh, bridgeFrame, p.wall, [at - 0.45, at + 0.45], [-b.width * 0.56, b.width * 0.56], [low, b.top - 0.11]);
  }
  return { stairFrame, bridgeFrame, span };
}

export function buildIz(card, { grey = false } = {}) {
  const v = Object.fromEntries(Object.entries(card.values).map(([k, x]) => [k, x.value]));
  const f = makeFrame(0, 0, v.angleDeg * Math.PI / 180);
  const wall = paint('concrete_precast', '#c4c3b9');
  const glass = paint('glass', '#52636a', 0.35);
  const p = {
    wall, glass, base: paint('concrete_precast', '#5b5c53'), rail: paint('window_frame', '#5c6162'),
    frame: paint('window_frame', '#292e2d'), shutter: paint('window_frame', '#777c78'),
    panel: paint('window_frame', '#252a29'), letters: paint('window_frame', '#b0b747'),
  };
  if (grey) for (const name of Object.keys(p)) p[name] = wall;
  const near = new MeshCollector(), far = new MeshCollector();
  levels(near, f, v, p);
  const { stairFrame, bridgeFrame, span } = site(near, f, v, p);
  levels(far, f, v, p);
  site(far, f, v, p);
  if (!grey) {
    facadeDetails(near, f, v, p);
    siteDetails(near, v, p, stairFrame, bridgeFrame, span);
    entrancePanel(far, f, v, {
      panel: paint('concrete_precast', '#494c47'), letters: paint('concrete_precast', '#b0b747'),
    });
  }

  const n = near.finalize(), d = far.finalize();
  const stats = { nearTriangles: n.triangles, nearDrawCalls: n.drawCalls, farTriangles: d.triangles, farDrawCalls: d.drawCalls };
  const prism = (id, frame, u, depth, minY, maxY) => ({ kind: 'prism', volumeId: id, footprint: footprint(frame, u, depth), minY, maxY });
  const s = v.stair, b = v.bridge;
  return {
    id: card.id, worldPosition: card.worldPosition, near: n, far: d,
    stats: { ...stats, withinBudget: Object.keys(LIMITS).every((key) => stats[key] <= LIMITS[key]) },
    colliders: { parts: [
      { kind: 'prism', volumeId: 'lower-storey', footprint: baseOutline(v).map(([u, d]) => toXZ(f, u, d)), minY: v.base.bottom, maxY: v.base.top },
      prism('sign-wall', f, v.sign.u, v.sign.d, 3.3, v.slabs.bandUnder),
      { kind: 'prism', volumeId: 'south-block', footprint: southBlock.map(([u, d]) => toXZ(f, u, d)), minY: 6.3, maxY: v.slabs.bandUnder },
      prism('glazed-storey', f, [v.ribbon.north, v.ribbon.south], [0, v.ribbon.west], v.ribbon.slabUnder, v.slabs.bandUnder),
      {
        kind: 'prism', volumeId: 'cantilever',
        footprint: [[0,0], [58.22,0], [53.57,22.47], [46.9,15.51], [32,17.55], [27,27.59], [-4.71,20.35]]
          .map(([u, depth]) => toXZ(f, u, depth)),
        minY: v.slabs.bandUnder, maxY: v.datum[1],
      },
      prism('pedestrian-bridge', bridgeFrame, [0, span], [-b.width/2,b.width/2], b.top - 0.2, b.top),
      { kind: 'ramp', volumeId: 'stair', footprint: footprint(stairFrame, [0, s.endD - s.start[1]], [-s.width/2,s.width/2]), minY: s.low, maxY: s.high },
    ] },
  };
}

function entrancePanel(mesh, f, v, p) {
  // North-facing dark wall under the cap, with block letters drawn as filled geometry.
  const { u, d, letters: { i, z, bottom, top } } = v.sign;
  box(mesh, f, p.panel, u, d, [3.3, v.slabs.bandUnder + 0.03]);
  const sign = sideFrame(f, 'W', u[0], d[0]), stroke = 0.42;
  box(mesh, sign, p.letters, [i - d[0], i - d[0] + stroke], [0.002, 0.031], [bottom, top]);
  const left = z[0] - d[0], right = z[1] - d[0];
  for (const y of [bottom, top - stroke]) box(mesh, sign, p.letters, [left, right], [0.002, 0.031], [y, y + stroke]);
  beam(mesh, sign, p.letters, [left + 0.25, 0.016, bottom + stroke / 2], [right - 0.25, 0.016, top - stroke / 2], 0.035, stroke);
}

function facadeDetails(mesh, f, v, p) {
  const { ribbon: r, base: ground } = v;
  const { bandTop } = v.levels, { roofUnder, bandUnder } = v.slabs, { glassSetback, glassSouth } = v.upper;
  const glazing = { module: r.module, glass: p.glass, frame: p.frame, panel: p.shutter, mullion: 0.057 };
  const upper = (u) => [u, upperEast(v, u) + glassSetback - 0.09];

  ribbonWindow(mesh, f, { ...glazing, line: [[r.south - 0.15, r.east - 0.045], [r.north + 0.035, r.east - 0.045]], sill: r.sill,
    head: bandUnder - 0.005, closed: (i) => i >= 13 && i <= 23, seed: 'iz-east' });
  ribbonWindow(mesh, f, { ...glazing, line: [upper(glassSouth), upper(0.2)], sill: bandTop + 0.004, head: roofUnder - 0.005, seed: 'iz-upper' });
  ribbonWindow(mesh, f, { ...glazing, line: [[r.north - 0.04, r.east], [r.north - 0.04, 13.03]],
    sill: r.sill, head: bandUnder - 0.005, seed: 'iz-north' });
  ribbonWindow(mesh, f, { ...glazing, line: [[ground.glassSouth, ground.d[0] - 0.05], [ground.u[0], ground.d[0] - 0.05]],
    sill: 3.72, head: ground.top - 0.018, closed: (i) => i === 9 || i === 24, seed: 'iz-garden' });
  ribbonWindow(mesh, f, { ...glazing, line: [[ground.u[0] - 0.048, ground.d[0]], [ground.u[0] - 0.048, 12.98]],
    sill: 3.77, head: ground.top - 0.02, seed: 'iz-entry' });
  const door = sideFrame(f, 'W', ground.u[0] - 0.13, 9.02);
  // Raised glass door and frame overlap the glazing by a deliberate depth offset.
  box(mesh, door, p.frame, [0, 2.32], [-0.03, 0.03], [3.77, 6.77]);
  ribbonWindow(mesh, door, { ...glazing, line: [[0.10, 0.048], [2.22, 0.048]], module: 1.07,
    sill: 3.83, head: 6.57, seed: 'iz-door' });
  for (const x of [0.95, 1.38]) box(mesh, door, p.rail, [x, x + 0.035], [0.066, 0.12], [4.57, 5.04]);

  // One free column carries the slab corner.
  columnRow(mesh, f, { at: [v.column[0]], d: v.column[1], size: 0.24,
    y0: 3.46, y1: r.slabUnder + 0.02, section: 'round', sides: 12, paint: p.wall });
  entrancePanel(mesh, f, v, p);

  // Thin blind slats on the solid-looking portion of the eastern ribbon.
  for (let y = 7.92; y < 10.5; y += 0.11) {
    const from = [25.0, r.east - 0.101, y], to = [38.1, r.east - 0.101, y];
    beam(mesh, f, p.rail, from, to, 0.041, 0.027);
  }
}

function siteDetails(mesh, v, p, stair, bridge, span) {
  const s = v.stair, b = v.bridge;
  railing(mesh, stair, {
    u0: 0.20, u1: s.endD - s.start[1] - 0.20, y0: s.low + 0.08, y1: s.high,
    d: -s.width / 2 + 0.26, height: 0.9, posts: 2.45, rails: 1, bar: 0.035, paint: p.rail,
  });
  for (const d of [-b.width / 2 + 0.06, b.width / 2 - 0.06]) {
    railing(mesh, bridge, { u0: 0.10, u1: span - 0.10, d, y0: b.top, height: 1.05,
      posts: 2.3, rails: 2, bar: 0.045, paint: p.rail });
    zigzagTruss(mesh, bridge, { u0: 0.12, u1: span - 0.12, d, y0: b.top - b.trussDepth,
      y1: b.top - 0.13, bays: b.bays, chord: 0.10, web: 0.043, width: 0.102, paint: p.rail });
  }
}
