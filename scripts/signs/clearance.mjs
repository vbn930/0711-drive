/**
 * Plan-view footprints of campus street furniture (profiles from the authored
 * meshes in src/streetFurniture/objects.ts and trafficSigns.ts) and the four
 * runtime campus sculptures (src/sculptures/), plus rectangle/polygon plan
 * distance helpers shared by sign placement and the sign tests.
 */
const r = (v) => Math.round(v * 10000) / 10000;

/** Convex plan hulls in local metres, using the same transform as the game:
 * +X along the long axis; world x = x + lx*cos + lz*sin, z = z - lx*sin + lz*cos. */
export const FURNITURE_HULLS = {
  roadLamp: [[-0.07, 0], [-0.035, -0.0606], [1.275, -0.1], [1.725, -0.1], [1.725, 0.1], [1.275, 0.1], [-0.035, 0.0606]],
  pedestrianLamp: [[-0.375, 0], [-0.2652, -0.2652], [0, -0.375], [0.2652, -0.2652], [0.375, 0], [0.2652, 0.2652], [0, 0.375], [-0.2652, 0.2652]],
  sphereBollard: [[-0.22, 0], [-0.178, -0.1293], [-0.068, -0.2092], [0.068, -0.2092], [0.178, -0.1293], [0.22, 0], [0.178, 0.1293], [0.068, 0.2092], [-0.068, 0.2092], [-0.178, 0.1293]],
  postBollard: [[-0.038, 0], [-0.0307, -0.0223], [-0.0117, -0.0361], [0.0117, -0.0361], [0.0307, -0.0223], [0.038, 0], [0.0307, 0.0223], [0.0117, 0.0361], [-0.0117, 0.0361], [-0.0307, 0.0223]],
  cycleRack: [[-0.45, 0], [-0.426, -0.024], [0.426, -0.024], [0.45, 0], [0.426, 0.024], [-0.426, 0.024]],
  bench: [[-1, -0.2], [1, -0.2], [1, 0.2], [-1, 0.2]],
  bin: [[-0.025, -0.025], [0.0748, -0.1202], [0.195, -0.17], [0.3152, -0.1202], [0.365, 0], [0.3152, 0.1202], [0.195, 0.17], [0.0748, 0.1202], [-0.025, 0.025]],
  concreteBlock: [[-0.475, -0.205], [-0.455, -0.225], [0.455, -0.225], [0.475, -0.205], [0.475, 0.205], [0.455, 0.225], [-0.455, 0.225], [-0.475, 0.205]],
  '205': [[-0.45, 0.04], [0, -0.03], [0.45, 0.04], [0.45, 0.05], [-0.45, 0.05]],
  '206': [[-0.45, 0.04], [0, -0.03], [0.45, 0.04], [0.45, 0.05], [0.2924, 0.062], [-0.3285, 0.062], [-0.45, 0.05]],
  '239': [[-0.21, 0.04], [0, -0.03], [0.21, 0.04], [0.21, 0.05], [0.1067, 0.062], [-0.1093, 0.062], [-0.21, 0.05]],
  '240': [[-0.3, 0.04], [0, -0.03], [0.3, 0.04], [0.3, 0.05], [0.18, 0.062], [-0.18, 0.062], [-0.3, 0.05]],
  '250': [[-0.3, 0.04], [0, -0.03], [0.3, 0.04], [0.3, 0.05], [-0.3, 0.05]],
  '260': [[-0.3, 0.04], [0, -0.03], [0.3, 0.04], [0.3, 0.05], [0.132, 0.062], [-0.132, 0.062], [-0.3, 0.05]],
  '301': [[-0.45, 0.04], [0, -0.03], [0.45, 0.04], [0.45, 0.05], [0.162, 0.062], [-0.162, 0.062], [-0.45, 0.05]],
  '314': [[-0.21, 0.04], [0, -0.03], [0.21, 0.04], [0.21, 0.05], [0.0882, 0.062], [-0.0798, 0.062], [-0.21, 0.05]],
  '274.1': [[-0.42, 0.04], [0, -0.03], [0.42, 0.04], [0.42, 0.05], [0.3528, 0.062], [0.1376, 0.074], [-0.1764, 0.074], [-0.3528, 0.062], [-0.42, 0.05]],
  sculptureSpire: Array.from({ length: 16 }, (_, i) => [r(Math.cos(i * Math.PI / 8)), r(Math.sin(i * Math.PI / 8))]),
  sculptureSeats: [[-1.9, -1.2], [1.9, -1.2], [1.9, 1.2], [-1.9, 1.2]],
  sculptureHouse: [[-2.4, -1.6], [2.4, -1.6], [2.4, 1.6], [-2.4, 1.6]],
  sculptureStage: [[-5, -2.5], [5, -2.5], [5, 2.5], [-5, 2.5]],
  sculptureBalance: [[-2, -1.6], [2, -1.6], [2, 1.6], [-2, 1.6]],
};

/** The four runtime sculpture rows from src/sculptures/placements.ts. */
export const SCULPTURE_PLACEMENTS = [
  { id: 'sculpture:sculptureSpire:5259969082', kind: 'sculptureSpire', x: -247.6572454534471, z: -673.983705018647, heading: 60 * Math.PI / 180 },
  { id: 'sculpture:sculptureSeats:5911627802', kind: 'sculptureSeats', x: -241.76750564499525, z: -253.3714066669345, heading: 135 * Math.PI / 180 },
  { id: 'sculpture:sculptureHouse:5911627801', kind: 'sculptureHouse', x: -264.623388909793, z: -243.11303517315537, heading: 105 * Math.PI / 180 },
  { id: 'sculpture:sculptureStage:14121059530', kind: 'sculptureStage', x: -382.7247006185935, z: -222.7200064091012, heading: 165 * Math.PI / 180 },
];

function bounds(poly) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of poly) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

function neighborBounds(a, b, pad) {
  return !(a.maxX + pad < b.minX || b.maxX + pad < a.minX || a.maxZ + pad < b.minZ || b.maxZ + pad < a.minZ);
}

export function placedHull(kind, x, z, heading) {
  const local = FURNITURE_HULLS[kind];
  if (!local) throw new Error(`Missing street furniture plan hull for ${kind}`);
  const c = Math.cos(heading), s = Math.sin(heading);
  return local.map(([lx, lz]) => [x + lx * c + lz * s, z - lx * s + lz * c]);
}

function obstacle(id, kind, poly) {
  return { id, kind, poly, bounds: bounds(poly) };
}

/** Same rows and appended sculptures the game loads at run time. */
export function furnitureObstacles(asset, sculptures = SCULPTURE_PLACEMENTS) {
  const out = [];
  for (const rows of Object.values(asset?.zones ?? {})) {
    for (const row of rows) {
      if (!Number.isFinite(row.x) || !Number.isFinite(row.z) || !Number.isFinite(row.heading)) continue;
      out.push(obstacle(row.id ?? `${row.osmNodeId ?? row.kind}@${row.x},${row.z}`, row.kind, placedHull(row.kind, row.x, row.z, row.heading)));
    }
  }
  for (const row of sculptures) {
    out.push(obstacle(row.id ?? `sculpture:${row.kind}:${row.x}:${row.z}`, row.kind, placedHull(row.kind, row.x, row.z, row.heading)));
  }
  return out;
}

export function panelRectangle({ x, z, yaw, width, panelShift = 0, depth = 0.04 }) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const rx = c, rz = -s, nx = s, nz = c;
  const hw = width / 2, hd = depth / 2;
  return [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([lx, lz]) => [
    x + rx * (panelShift + lx) + nx * lz,
    z + rz * (panelShift + lx) + nz * lz,
  ]);
}

function segmentPointDistance(a, b, p) {
  const dx = b[0] - a[0], dz = b[1] - a[1];
  const l = dx * dx + dz * dz;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / l)) : 0;
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dz * t);
}

function segmentCross(a, b, c, d) {
  const o = (p, q, r0) => (q[0] - p[0]) * (r0[1] - p[1]) - (q[1] - p[1]) * (r0[0] - p[0]);
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

function insidePoint(p, poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) hit = !hit;
  }
  return hit;
}

export function polygonDistance(a, b) {
  if (a.some((p) => insidePoint(p, b)) || b.some((p) => insidePoint(p, a))) return 0;
  let best = Infinity;
  for (let i = 0; i < a.length; i++) {
    const a0 = a[i], a1 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j++) {
      const b0 = b[j], b1 = b[(j + 1) % b.length];
      if (segmentCross(a0, a1, b0, b1)) return 0;
      best = Math.min(best, segmentPointDistance(a0, a1, b0), segmentPointDistance(a0, a1, b1),
        segmentPointDistance(b0, b1, a0), segmentPointDistance(b0, b1, a1));
    }
  }
  return best;
}

/** Closest furniture/sculpture to a panel rectangle in plan, or null when outside `maxMargin`. */
export function nearestFurniture(rect, obstacles, maxMargin = Infinity) {
  const rb = bounds(rect);
  let best = { distance: Infinity, id: null, kind: null, x: null, z: null };
  for (const obstacle of obstacles) {
    if (!neighborBounds(rb, obstacle.bounds, maxMargin)) continue;
    const distance = polygonDistance(rect, obstacle.poly);
    if (distance < best.distance) best = { distance, id: obstacle.id, kind: obstacle.kind };
  }
  return best.distance === Infinity ? null : best;
}
