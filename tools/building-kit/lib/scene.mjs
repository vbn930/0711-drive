// Game-scene checks that need the shared terrain, road/route network and runtime colliders.
// Plain Node only: no browser. Model-only checks (night glow, near/far colour) live in verify.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { REPO, loadConfig } from './config.mjs';
import { readGlb } from './glb.mjs';
import { triangles } from './geometry.mjs';
import { terrainAt, lod2Surfaces } from './lod2.mjs';
import { turn } from './views.js';
import { mergeBuildingColliders, parseBuildingsData } from '../../../src/buildings3d/data.ts';
import { VEHICLE_BOX } from '../../../src/contracts/drive.ts';

export const WALL_LOW_M = 0.3;
export const WALL_HIGH_M = 1.5;
/** Reachable car-height surfaces must have a collider within this distance, and every reachable
 * collider must have visible near geometry within it. Derived by measuring the nine approved game
 * buildings (dense 0.5-0.6 m surface samples, flood-filled reachable space): the largest forward
 * surface-to-collider gap is 1.08 m on IWZ I (projecting concrete facade bay) and the largest
 * reverse collider-to-model gap is 0.90 m on ETI (facade projection collider). 1.15 m is that
 * observed maximum with the same tolerance already used by the building collider acceptance grid. */
export const WALL_TOLERANCE_M = 1.15;
export const GROUND_DEPTH_M = 0.12;

const clean = (v) => (Math.round(v * 100) / 100).toFixed(2);
const pt = (p) => `${clean(p[0])}, ${clean(p[1])}, ${clean(p[2])}`;

// ---------- scene data ----------
const buildSegments = (roads, route) => {
  const out = [];
  for (const road of roads) {
    const pts = road.points;
    if (!pts || pts.length < 2) continue;
    const count = road.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
      out.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], label: `${road.name || 'road'} (${road.surface || 'road'})` });
    }
  }
  const addLine = (points, label, xz) => {
    for (let i = 1; i < points.length; i++) {
      const a = xz ? points[i - 1] : [points[i - 1][0], points[i - 1][2]];
      const b = xz ? points[i] : [points[i][0], points[i][2]];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1e-6) continue;
      out.push({ ax: a[0], az: a[1], bx: b[0], bz: b[1], label });
    }
  };
  if (route?.loop) addLine(route.loop, 'route loop');
  if (route?.spur) addLine(route.spur, 'route spur');
  for (const p of route?.passThrough ?? []) addLine(p.centerline ?? [], `route passage ${p.buildingId}`, true);
  return out;
};

let cachedScene = null;
export function loadGameScene() {
  if (cachedScene) return cachedScene;
  const buildingsRaw = JSON.parse(fs.readFileSync(path.join(REPO, 'assets/world/buildings/buildings.json'), 'utf8'));
  const buildings = parseBuildingsData(buildingsRaw);
  const roads = JSON.parse(fs.readFileSync(path.join(REPO, 'assets/world/roads.json'), 'utf8')).roads ?? [];
  const route = JSON.parse(fs.readFileSync(path.join(REPO, 'assets/world/campus/route.json'), 'utf8'));
  cachedScene = { buildings, segments: buildSegments(roads, route) };
  return cachedScene;
}

/** Replaced footprint polygons in world xz. */
export function footprintsOf(config, surfaces = lod2Surfaces) {
  const out = [];
  for (const s of surfaces(config.lod2)) {
    if (s.kind !== 'ground') continue;
    const ring = (r) => r.map((p) => [p[0], p[2]]);
    const outer = ring(s.rings[0]);
    if (outer.length >= 3) out.push({ outer, holes: s.rings.slice(1).map(ring).filter((r) => r.length >= 3) });
  }
  return out;
}

const inRing = (ring, x, z) => {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > z) !== (zj > z) && x < xi + ((xj - xi) * (z - zi)) / (zj - zi)) inside = !inside;
  }
  return inside;
};
export function inFootprint(polys, x, z) {
  for (const p of polys) {
    if (!inRing(p.outer, x, z)) continue;
    if (!p.holes.some((h) => inRing(h, x, z))) return true;
  }
  return false;
}
function footprintBBox(polys) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of polys) for (const [x, z] of p.outer) {
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
  }
  return { minX, maxX, minZ, maxZ };
}

// ---------- world geometry / colliders ----------
export function toWorld(p, entry) {
  const [x, , z] = turn(p, (entry.rotationYRad * 180) / Math.PI);
  return [x + entry.worldPosition[0], p[1] + entry.worldPosition[1], z + entry.worldPosition[2]];
}
export function worldTriangles(model, entry) {
  return triangles(model).list.map((t) => ({
    ...t,
    w: t.v.map((p) => toWorld(p, entry)),
  }));
}
export function buildingColliders(entry) {
  const merged = mergeBuildingColliders({ colliders: [], footprints: [] }, [entry]);
  const out = [...merged.colliders];
  for (const v of entry.colliders.volumes ?? []) {
    const outline = v.outline.map(([x, z]) => {
      const [wx, , wz] = turn([x, 0, z], (entry.rotationYRad * 180) / Math.PI);
      return [wx + entry.worldPosition[0], wz + entry.worldPosition[2]];
    });
    out.push({ shape: 'volume', kind: 'building', sourceId: entry.id, outline, minY: v.minY + entry.worldPosition[1], maxY: v.maxY + entry.worldPosition[1] });
  }
  return out;
}

// ---------- small geometry helpers ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const ptSeg2 = (px, pz, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az, l = dx * dx + dz * dz;
  const t = l > 1e-12 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l)) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
};
function insidePoly(poly, x, z) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > z) !== (b[1] > z) && x < a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1])) inside = !inside;
  }
  return inside;
}
function polyDist(poly, x, z) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) best = Math.min(best, ptSeg2(x, z, poly[j][0], poly[j][1], poly[i][0], poly[i][1]));
  return insidePoly(poly, x, z) ? 0 : best;
}
function ptTri2(px, pz, a, b, c) {
  // distance in xz to the triangle's plan projection, 0 inside
  const pts = [a, b, c];
  let sides = 0, best = Infinity;
  for (let i = 0; i < 3; i++) {
    const p = pts[i], q = pts[(i + 1) % 3];
    const dx = q[0] - p[0], dz = q[2] - p[2], l = dx * dx + dz * dz;
    const t = l > 1e-12 ? Math.max(0, Math.min(1, ((px - p[0]) * dx + (pz - p[2]) * dz) / l)) : 0;
    best = Math.min(best, Math.hypot(px - p[0] - dx * t, pz - p[2] - dz * t));
    sides += Math.sign(dx * (pz - p[2]) - dz * (px - p[0]));
  }
  return Math.abs(sides) === 3 ? 0 : best;
}
function ptTri3(p, a, b, c) {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a);
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return Math.hypot(...ap);
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return Math.hypot(...bp);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3); return Math.hypot(...sub(p, a.map((v0, i) => v0 + v * ab[i]))); }
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return Math.hypot(...cp);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6); return Math.hypot(...sub(p, a.map((v0, i) => v0 + w * ac[i]))); }
  const va = d3 * d6 - d4 * d5;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / ((d4 - d3) + (d5 - d6)); return Math.hypot(...sub(p, b.map((v0, i) => v0 + w * (c[i] - b[i])))); }
  const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
  return Math.hypot(...sub(p, a.map((v0, i) => v0 + ab[i] * v + ac[i] * w)));
}

// ---------- check 1: passage sweep ----------
function clipPoly(poly, axis, value, sign) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dp = sign * (p[axis] - value), dq = sign * (q[axis] - value);
    if (dp >= -1e-9) out.push(p);
    if (dp * dq < 0) {
      const t = dp / (dp - dq);
      out.push(p.map((v, k) => v + (q[k] - v) * t));
    }
  }
  return out;
}
function triHitsBox(tri, box) {
  // tri = 3 vertices in (s,t,y); box = {s0,s1,t0,t1,y0,y1}
  let poly = tri;
  for (const [axis, value, sign] of [[0, box.s0, 1], [0, box.s1, -1], [1, box.t0, 1], [1, box.t1, -1], [2, box.y0, 1], [2, box.y1, -1]]) {
    poly = clipPoly(poly, axis, value, sign);
    if (poly.length < 3) return false;
  }
  let area = 0;
  for (let i = 1; i + 1 < poly.length; i++) area += Math.hypot(...cross(sub(poly[i], poly[0]), sub(poly[i + 1], poly[0]))) / 2;
  return area > 1e-6;
}
function segmentHitsRect(ax, az, bx, bz, x0, x1, z0, z1) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dz = bz - az;
  for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dz, az - z0], [dz, z1 - az]]) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return true;
}
function circleHitsRect(cx, cz, radius, x0, x1, z0, z1) {
  const dx = Math.max(x0 - cx, 0, cx - x1), dz = Math.max(z0 - cz, 0, cz - z1);
  return Math.hypot(dx, dz) <= radius;
}
function segSeg2(ax, az, bx, bz, cx, cz, dx, dz) {
  const s = (px, pz, qx, qz, rx, rz) => Math.sign((qx - px) * (rz - pz) - (qz - pz) * (rx - px));
  const o1 = s(ax, az, bx, bz, cx, cz), o2 = s(ax, az, bx, bz, dx, dz);
  const o3 = s(cx, cz, dx, dz, ax, az), o4 = s(cx, cz, dx, dz, bx, bz);
  return o1 * o2 < 0 && o3 * o4 < 0;
}
function polygonHitsRect(poly, x0, x1, z0, z1) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const [x, z] of poly) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  if (maxX < x0 || minX > x1 || maxZ < z0 || minZ > z1) return false;
  for (const [x, z] of poly) if (x >= x0 && x <= x1 && z >= z0 && z <= z1) return true;
  for (const [x, z] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]) if (insidePoly(poly, x, z)) return true;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    for (const [c, d] of [[[x0, z0], [x1, z0]], [[x1, z0], [x1, z1]], [[x1, z1], [x0, z1]], [[x0, z1], [x0, z0]]]) {
      if (segSeg2(a[0], a[1], b[0], b[1], c[0], c[1], d[0], d[1])) return true;
    }
  }
  return false;
}

function sweepCorridor(a, dir, perp, s0, s1, terrain, car) {
  const len = s1 - s0;
  if (len <= 1e-6) return [];
  const n = Math.max(1, Math.ceil(len / 0.5));
  const halfAlong = len / (2 * n) + 0.02, halfW = car.widthM / 2;
  const boxes = [];
  for (let i = 0; i < n; i++) {
    const s = s0 + (i + 0.5) * len / n;
    const cx = a[0] + dir[0] * s, cz = a[1] + dir[1] * s;
    let lo = Infinity, hi = -Infinity;
    for (const ds of [-halfAlong, halfAlong]) for (const dt of [-halfW, halfW]) {
      const x = a[0] + dir[0] * (s + ds) + perp[0] * dt, z = a[1] + dir[1] * (s + ds) + perp[1] * dt;
      const h = terrain(x, z);
      if (Number.isFinite(h)) { lo = Math.min(lo, h); hi = Math.max(hi, h); }
    }
    if (!Number.isFinite(lo)) { lo = terrain(cx, cz); hi = lo; }
    if (!Number.isFinite(lo)) continue;
    boxes.push({ s0: s - halfAlong, s1: s + halfAlong, t0: -halfW, t1: halfW, y0: lo, y1: hi + car.heightM, centerS: s });
  }
  return boxes;
}
function buildProjectedGrid(worldTris, project, cell = 4) {
  const grid = new Map();
  for (const t of worldTris) {
    const p = t.w.map(project);
    const minS = Math.min(...p.map((v) => v[0])), maxS = Math.max(...p.map((v) => v[0]));
    const minT = Math.min(...p.map((v) => v[1])), maxT = Math.max(...p.map((v) => v[1]));
    for (let ix = Math.floor(minS / cell); ix <= Math.floor(maxS / cell); ix++) for (let iz = Math.floor(minT / cell); iz <= Math.floor(maxT / cell); iz++) {
      const k = ix + ',' + iz;
      let list = grid.get(k);
      if (!list) grid.set(k, list = []);
      list.push({ ...t, proj: p, minS, maxS, minT, maxT, minY: Math.min(...p.map((v) => v[2])), maxY: Math.max(...p.map((v) => v[2])) });
    }
  }
  return grid;
}
function findTriangleInBoxes(grid, boxes, cell = 4) {
  for (const box of boxes) {
    for (let ix = Math.floor(box.s0 / cell); ix <= Math.floor(box.s1 / cell); ix++) for (let iz = Math.floor(box.t0 / cell); iz <= Math.floor(box.t1 / cell); iz++) {
      for (const t of grid.get(ix + ',' + iz) ?? []) {
        if (t.maxS < box.s0 || t.minS > box.s1 || t.maxT < box.t0 || t.minT > box.t1 || t.maxY < box.y0 || t.minY > box.y1) continue;
        if (triHitsBox(t.proj, box)) return { tri: t, box };
      }
    }
  }
  return null;
}
function corridorBoxesForSegment(seg, bbox, terrain, car) {
  const dx = seg.bx - seg.ax, dz = seg.bz - seg.az, len = Math.hypot(dx, dz);
  if (len < 1e-6) return null;
  const dir = [dx / len, dz / len], perp = [-dir[1], dir[0]];
  const pad = car?.pad ?? 2.5;
  const x0 = bbox.minX - pad, x1 = bbox.maxX + pad, z0 = bbox.minZ - pad, z1 = bbox.maxZ + pad;
  // Liang-Barsky clip 0..len to expanded bbox
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, seg.ax - x0], [dx, x1 - seg.ax], [-dz, seg.az - z0], [dz, z1 - seg.az]]) {
    if (Math.abs(p) < 1e-12) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  const s0 = t0 * len, s1 = t1 * len;
  return { dir, perp, s0, s1, length: len };
}

/** Check 1: car box swept along every road/route segment crossing the replaced footprint. */
export function passageCheck({ config, entry, near, far, segments, footprints, terrain, car }) {
  const vehicle = car ?? VEHICLE_BOX;
  const bbox = footprintBBox(footprints);
  const crossing = [];
  const pad = vehicle.widthM / 2 + 2;
  for (const seg of segments) {
    const sx0 = Math.min(seg.ax, seg.bx), sx1 = Math.max(seg.ax, seg.bx), sz0 = Math.min(seg.az, seg.bz), sz1 = Math.max(seg.az, seg.bz);
    if (sx1 < bbox.minX - pad || sx0 > bbox.maxX + pad || sz1 < bbox.minZ - pad || sz0 > bbox.maxZ + pad) continue;
    const len = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
    if (len < 1e-6) continue;
    const steps = Math.max(1, Math.ceil(len / 0.2));
    let hits = false;
    for (let i = 0; i <= steps && !hits; i++) {
      const t = i / steps;
      if (inFootprint(footprints, seg.ax + (seg.bx - seg.ax) * t, seg.az + (seg.bz - seg.az) * t)) hits = true;
    }
    if (hits) crossing.push(seg);
  }
  if (!crossing.length) return { name: 'passage', result: 'pass', detail: `no road or route segment crosses the footprint (${segments.length} segments checked)` };
  const colliders = buildingColliders(entry);
  const nearWorld = worldTriangles(near, entry), farWorld = worldTriangles(far, entry);
  const failures = [];
  for (const seg of crossing) {
    const load = corridorBoxesForSegment(seg, bbox, terrain, vehicle);
    if (!load) continue;
    const { dir, perp, s0, s1 } = load;
    const a = [seg.ax, seg.az];
    const boxes = sweepCorridor(a, dir, perp, s0, s1, terrain, vehicle);
    if (!boxes.length) continue;
    const project = (p) => {
      const dx = p[0] - a[0], dz = p[2] - a[1];
      return [dx * dir[0] + dz * dir[1], dx * perp[0] + dz * perp[1], p[1]];
    };
    for (const [lod, world] of [['near', nearWorld], ['far', farWorld]]) {
      const grid = buildProjectedGrid(world, project);
      const hit = findTriangleInBoxes(grid, boxes);
      if (hit) {
        const at = toWorld(hit.tri.v[0], entry);
        failures.push({ kind: `${lod} GLB triangle`, material: hit.tri.material, at, label: seg.label });
      }
    }
    // colliders inside the swept corridor
    for (const c of colliders) {
      if (c.shape === 'segment') {
        const pa = project([c.ax, 0, c.az]), pb = project([c.bx, 0, c.bz]);
        const hw = vehicle.widthM / 2;
        if (segmentHitsRect(pa[0], pa[1], pb[0], pb[1], s0, s1, -hw, hw)) {
          failures.push({ kind: 'collider segment', at: [c.ax, terrain(c.ax, c.az), c.az], label: seg.label });
        }
      } else if (c.shape === 'circle') {
        const pc = project([c.x, 0, c.z]);
        if (circleHitsRect(pc[0], pc[1], c.radius, s0, s1, -vehicle.widthM / 2, vehicle.widthM / 2)) {
          failures.push({ kind: 'collider circle', at: [c.x, terrain(c.x, c.z), c.z], label: seg.label });
        }
      } else if (c.shape === 'surface') {
        const tri = c.vertices.map(project);
        let hitBox = null;
        for (const box of boxes) {
          if (Math.max(...tri.map((p) => p[0])) < box.s0 || Math.min(...tri.map((p) => p[0])) > box.s1 ||
              Math.max(...tri.map((p) => p[1])) < box.t0 || Math.min(...tri.map((p) => p[1])) > box.t1 ||
              Math.max(...tri.map((p) => p[2])) < box.y0 || Math.min(...tri.map((p) => p[2])) > box.y1) continue;
          if (triHitsBox(tri, box)) { hitBox = box; break; }
        }
        if (hitBox) failures.push({ kind: 'collider surface', at: c.vertices[0], label: seg.label });
      } else if (c.shape === 'volume') {
        const poly = c.outline.map(([x, z]) => project([x, 0, z]));
        for (const box of boxes) {
          const yActive = c.maxY >= box.y0 && c.minY <= box.y1;
          if (yActive && polygonHitsRect(poly, box.s0, box.s1, box.t0, box.t1)) {
            failures.push({ kind: 'collider volume', at: [c.outline[0][0], c.minY, c.outline[0][1]], label: seg.label });
            break;
          }
        }
      }
    }
  }
  if (!failures.length) {
    return { name: 'passage', result: 'pass', detail: `${crossing.length} crossing segment(s) clear; car box ${clean(vehicle.widthM)} m wide x ${clean(vehicle.heightM)} m high; no near/far GLB triangle or collider inside` };
  }
  const first = failures[0];
  const kinds = [...new Set(failures.map((f) => f.kind))];
  return {
    name: 'passage',
    result: 'fail',
    detail: `${failures.length} obstruction(s) in ${crossing.length} crossing segment(s): ${kinds.join(', ')}; first ${first.kind}${first.material ? ' ' + first.material : ''} at ${pt(first.at)} on ${first.label}`,
  };
}

// ---------- reachability ----------
export function createReachGrid(entry, colliders, terrain, margin = 6, cell = 0.5) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  const include = (x, z) => { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); };
  for (const c of colliders) {
    if (c.shape === 'segment') { include(c.ax, c.az); include(c.bx, c.bz); }
    else if (c.shape === 'circle') { include(c.x - c.radius, c.z - c.radius); include(c.x + c.radius, c.z + c.radius); }
    else if (c.shape === 'surface') for (const v of c.vertices) include(v[0], v[2]);
    else if (c.shape === 'volume') for (const [x, z] of c.outline) include(x, z);
  }
  if (!Number.isFinite(minX)) return null;
  const gx0 = minX - margin, gz0 = minZ - margin;
  const nx = Math.max(3, Math.ceil((maxX - minX + 2 * margin) / cell));
  const nz = Math.max(3, Math.ceil((maxZ - minZ + 2 * margin) / cell));
  const state = new Uint8Array(nx * nz); // 0 open, 1 blocked, 2 reached
  const heights = new Float32Array(nx * nz);
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const x = gx0 + (ix + 0.5) * cell, z = gz0 + (iz + 0.5) * cell;
    const h = terrain(x, z);
    heights[iz * nx + ix] = h;
    if (!Number.isFinite(h)) state[iz * nx + ix] = 1;
  }
  const tol = cell * 0.74; // blocks every cell a zero-width wall crosses (cell diagonal / 2 plus margin)
  const forBox = (x0, x1, z0, z1, fn) => {
    const ix0 = Math.max(0, Math.floor((x0 - gx0 - tol) / cell)), ix1 = Math.min(nx - 1, Math.floor((x1 - gx0 + tol) / cell));
    const iz0 = Math.max(0, Math.floor((z0 - gz0 - tol) / cell)), iz1 = Math.min(nz - 1, Math.floor((z1 - gz0 + tol) / cell));
    for (let iz = iz0; iz <= iz1; iz++) for (let ix = ix0; ix <= ix1; ix++) {
      const i = iz * nx + ix;
      if (state[i] !== 0) continue;
      const x = gx0 + (ix + 0.5) * cell, z = gz0 + (iz + 0.5) * cell;
      if (fn(x, z, heights[i])) state[i] = 1;
    }
  };
  for (const c of colliders) {
    if (c.shape === 'segment') {
      const x0 = Math.min(c.ax, c.bx), x1 = Math.max(c.ax, c.bx), z0 = Math.min(c.az, c.bz), z1 = Math.max(c.az, c.bz);
      forBox(x0, x1, z0, z1, (x, z) => ptSeg2(x, z, c.ax, c.az, c.bx, c.bz) <= tol);
    } else if (c.shape === 'circle') {
      forBox(c.x - c.radius, c.x + c.radius, c.z - c.radius, c.z + c.radius, (x, z) => Math.hypot(x - c.x, z - c.z) <= c.radius + tol);
    } else if (c.shape === 'surface') {
      const [a, b, d] = c.vertices;
      const x0 = Math.min(a[0], b[0], d[0]), x1 = Math.max(a[0], b[0], d[0]), z0 = Math.min(a[2], b[2], d[2]), z1 = Math.max(a[2], b[2], d[2]);
      const yMin = Math.min(a[1], b[1], d[1]), yMax = Math.max(a[1], b[1], d[1]);
      forBox(x0, x1, z0, z1, (x, z, h) => h + WALL_LOW_M <= yMax && h + WALL_HIGH_M >= yMin && ptTri2(x, z, a, b, d) <= tol);
    } else if (c.shape === 'volume') {
      const xs = c.outline.map((p) => p[0]), zs = c.outline.map((p) => p[1]);
      forBox(Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs), (x, z, h) =>
        h + WALL_LOW_M <= c.maxY && h + WALL_HIGH_M >= c.minY && polyDist(c.outline, x, z) <= tol);
    }
  }
  // flood fill from the open border
  const queue = [];
  const push = (ix, iz) => { const i = iz * nx + ix; if (state[i] === 0) { state[i] = 2; queue.push(i); } };
  for (let ix = 0; ix < nx; ix++) { push(ix, 0); push(ix, nz - 1); }
  for (let iz = 0; iz < nz; iz++) { push(0, iz); push(nx - 1, iz); }
  for (let head = 0; head < queue.length; head++) {
    const i = queue[head], ix = i % nx, iz = (i / nx) | 0;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const jx = ix + dx, jz = iz + dz;
      if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
      const j = jz * nx + jx;
      if (state[j] === 0) { state[j] = 2; queue.push(j); }
    }
  }
  return {
    gx0, gz0, nx, nz, cell, state, heights,
    nearReached(x, z, radius = 0.9) {
      const ix0 = Math.floor((x - gx0) / cell), iz0 = Math.floor((z - gz0) / cell), span = Math.ceil((radius + cell) / cell) + 1;
      for (let dx = -span; dx <= span; dx++) for (let dz = -span; dz <= span; dz++) {
        const ix = ix0 + dx, iz = iz0 + dz;
        if (ix < 0 || iz < 0 || ix >= nx || iz >= nz) continue;
        if (state[iz * nx + ix] !== 2) continue;
        const cx = gx0 + (ix + 0.5) * cell, cz = gz0 + (iz + 0.5) * cell;
        if (Math.hypot(cx - x, cz - z) <= radius) return true;
      }
      return false;
    },
  };
}

export function nearestColliderIndex(colliders, cell = 4) {
  const grid = new Map();
  const insert = (obj, x0, x1, z0, z1) => {
    for (let ix = Math.floor(x0 / cell); ix <= Math.floor(x1 / cell); ix++) for (let iz = Math.floor(z0 / cell); iz <= Math.floor(z1 / cell); iz++) {
      const k = ix + ',' + iz;
      let list = grid.get(k);
      if (!list) grid.set(k, list = []);
      list.push(obj);
    }
  };
  const distance = (c, p) => {
    if (c.shape === 'segment') return ptSeg2(p[0], p[2], c.ax, c.az, c.bx, c.bz);
    if (c.shape === 'circle') return Math.max(0, Math.hypot(p[0] - c.x, p[2] - c.z) - c.radius);
    if (c.shape === 'surface') return ptTri3(p, c.vertices[0], c.vertices[1], c.vertices[2]);
    const dh = polyDist(c.outline, p[0], p[2]);
    const dy = Math.max(0, c.minY - p[1], p[1] - c.maxY);
    return Math.hypot(dh, dy);
  };
  for (const c of colliders) {
    if (c.shape === 'segment') insert(c, Math.min(c.ax, c.bx), Math.max(c.ax, c.bx), Math.min(c.az, c.bz), Math.max(c.az, c.bz));
    else if (c.shape === 'circle') insert(c, c.x - c.radius, c.x + c.radius, c.z - c.radius, c.z + c.radius);
    else if (c.shape === 'surface') {
      const [a, b, d] = c.vertices;
      insert(c, Math.min(a[0], b[0], d[0]), Math.max(a[0], b[0], d[0]), Math.min(a[2], b[2], d[2]), Math.max(a[2], b[2], d[2]));
    } else if (c.shape === 'volume') {
      const xs = c.outline.map((p) => p[0]), zs = c.outline.map((p) => p[1]);
      insert(c, Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs));
    }
  }
  return (p) => {
    let best = { d: Infinity, kind: '' };
    const ix0 = Math.floor(p[0] / cell), iz0 = Math.floor(p[2] / cell);
    const seen = new Set();
    for (let ix = ix0 - 1; ix <= ix0 + 1; ix++) for (let iz = iz0 - 1; iz <= iz0 + 1; iz++) {
      for (const c of grid.get(ix + ',' + iz) ?? []) {
        if (seen.has(c)) continue;
        seen.add(c);
        const d = distance(c, p);
        if (d < best.d) best = { d, kind: c.shape };
      }
    }
    if (!Number.isFinite(best.d)) {
      for (const c of colliders) {
        const d = distance(c, p);
        if (d < best.d) best = { d, kind: c.shape };
      }
    }
    return best;
  };
}
export function nearestModelIndex(worldTris, cell = 4) {
  const grid = new Map();
  for (const t of worldTris) {
    const xs = t.w.map((p) => p[0]), zs = t.w.map((p) => p[2]);
    for (let ix = Math.floor(Math.min(...xs) / cell); ix <= Math.floor(Math.max(...xs) / cell); ix++) for (let iz = Math.floor(Math.min(...zs) / cell); iz <= Math.floor(Math.max(...zs) / cell); iz++) {
      const k = ix + ',' + iz;
      let list = grid.get(k);
      if (!list) grid.set(k, list = []);
      list.push(t);
    }
  }
  const clipY = (poly, low, high) => {
    let p = poly;
    for (const [y, sign] of [[low, 1], [high, -1]]) {
      const out = [];
      for (let i = 0; i < p.length; i++) {
        const a = p[i], b = p[(i + 1) % p.length], da = (a[1] - y) * sign, db = (b[1] - y) * sign;
        if (da >= 0) out.push(a);
        if (da * db < 0) { const t = da / (da - db); out.push([a[0] + (b[0] - a[0]) * t, y, a[2] + (b[2] - a[2]) * t]); }
      }
      p = out;
      if (!p.length) return [];
    }
    return p;
  };
  return {
    dist2D(x, z, low, high) {
      let best = Infinity;
      const ix0 = Math.floor(x / cell), iz0 = Math.floor(z / cell);
      const seen = new Set();
      for (let ix = ix0 - 1; ix <= ix0 + 1; ix++) for (let iz = iz0 - 1; iz <= iz0 + 1; iz++) {
        for (const t of grid.get(ix + ',' + iz) ?? []) {
          if (seen.has(t)) continue;
          seen.add(t);
          const ymin = Math.min(t.w[0][1], t.w[1][1], t.w[2][1]), ymax = Math.max(t.w[0][1], t.w[1][1], t.w[2][1]);
          if (ymax < low || ymin > high) continue;
          const poly = clipY(t.w, low, high);
          if (poly.length < 2) continue;
          let sides = 0;
          for (let i = 0; i < poly.length; i++) {
            const q = poly[i], r = poly[(i + 1) % poly.length];
            const dx = r[0] - q[0], dz = r[2] - q[2], l = dx * dx + dz * dz;
            const u = l > 1e-12 ? Math.max(0, Math.min(1, ((x - q[0]) * dx + (z - q[2]) * dz) / l)) : 0;
            best = Math.min(best, Math.hypot(x - q[0] - dx * u, z - q[2] - dz * u));
            sides += Math.sign(dx * (z - q[2]) - dz * (x - q[0]));
          }
          if (poly.length > 2 && Math.abs(sides) === poly.length) best = 0;
        }
      }
      return best;
    },
    dist3D(p) {
      let best = Infinity;
      const ix0 = Math.floor(p[0] / cell), iz0 = Math.floor(p[2] / cell);
      const seen = new Set();
      for (let ix = ix0 - 1; ix <= ix0 + 1; ix++) for (let iz = iz0 - 1; iz <= iz0 + 1; iz++) {
        for (const t of grid.get(ix + ',' + iz) ?? []) {
          if (seen.has(t)) continue;
          seen.add(t);
          best = Math.min(best, ptTri3(p, t.w[0], t.w[1], t.w[2]));
        }
      }
      return best;
    },
  };
}
const GROUND = new Set(['asphalt', 'paving', 'grass']);
export function surfaceSamples(worldTris, reach, terrain) {
  const out = [], seen = new Set();
  for (const t of worldTris) {
    if (GROUND.has(t.material)) continue;
    const x0 = Math.min(...t.w.map((p) => p[0])), x1 = Math.max(...t.w.map((p) => p[0]));
    const z0 = Math.min(...t.w.map((p) => p[2])), z1 = Math.max(...t.w.map((p) => p[2]));
    const y0 = Math.min(...t.w.map((p) => p[1])), y1 = Math.max(...t.w.map((p) => p[1]));
    const hs = [];
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) { const h = terrain(x, z); if (Number.isFinite(h)) hs.push(h); }
    if (!hs.length) continue;
    if (y1 < Math.min(...hs) + WALL_LOW_M - 0.3 || y0 > Math.max(...hs) + WALL_HIGH_M + 0.3) continue;
    if (t.area <= 1e-5) continue;
    const edges = [Math.hypot(...sub(t.w[1], t.w[0])), Math.hypot(...sub(t.w[2], t.w[1])), Math.hypot(...sub(t.w[0], t.w[2]))];
    const n = Math.max(1, Math.min(64, Math.ceil(Math.max(Math.sqrt(t.area) / 0.6, Math.max(...edges) / 2))));
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n - i; j++) {
      const a = i / n, b = j / n, c = 1 - a - b;
      const p = [0, 1, 2].map((k) => t.w[0][k] * c + t.w[1][k] * a + t.w[2][k] * b);
      const h = terrain(p[0], p[2]);
      if (!Number.isFinite(h)) continue;
      const rel = p[1] - h;
      if (rel < WALL_LOW_M || rel > WALL_HIGH_M) continue;
      if (!reach.nearReached(p[0], p[2])) continue;
      const key = Math.round(p[0] * 20) + ',' + Math.round(p[1] * 20) + ',' + Math.round(p[2] * 20);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ p, t, rel });
    }
  }
  return out;
}

/** Check 2: near-model walls at car height agree with the runtime colliders in reachable space. */
export function wallColliderCheck({ entry, near, terrain, tolerance = WALL_TOLERANCE_M }) {
  const world = worldTriangles(near, entry);
  const colliders = buildingColliders(entry);
  const reach = createReachGrid(entry, colliders, terrain);
  const samples = surfaceSamples(world, reach, terrain);
  const nearest = nearestColliderIndex(colliders);
  let worst = { d: 0, p: null, t: null, kind: '' }, failures = 0;
  for (const s of samples) {
    const { d, kind } = nearest(s.p);
    if (d > tolerance) { failures++; if (d > worst.d) worst = { d, p: s.p, t: s.t, kind }; }
  }
  // reverse: reachable collider geometry must have visible near-model surfaces at car height
  const modelIndex = nearestModelIndex(world);
  const hits = [];
  const testPoint = (x, y, z, source, mode, low, high) => {
    if (!Number.isFinite(terrain(x, z))) return;
    if (!reach.nearReached(x, z)) return;
    const d = mode === '3d' ? modelIndex.dist3D([x, y, z]) : modelIndex.dist2D(x, z, low, high);
    if (d > tolerance) hits.push({ d, x, y, z, source });
  };
  for (const c of colliders) {
    if (c.shape === 'segment') {
      const len = Math.hypot(c.bx - c.ax, c.bz - c.az);
      const n = Math.max(1, Math.ceil(len / 0.5));
      for (let i = 0; i <= n; i++) {
        const t = i / n, x = c.ax + (c.bx - c.ax) * t, z = c.az + (c.bz - c.az) * t, h = terrain(x, z);
        if (!Number.isFinite(h)) continue;
        testPoint(x, h + (WALL_LOW_M + WALL_HIGH_M) / 2, z, 'segment', '2d', h + WALL_LOW_M, h + WALL_HIGH_M);
      }
    } else if (c.shape === 'circle') {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2, x = c.x + c.radius * Math.cos(a), z = c.z + c.radius * Math.sin(a), h = terrain(x, z);
        if (!Number.isFinite(h)) continue;
        testPoint(x, h + (WALL_LOW_M + WALL_HIGH_M) / 2, z, 'circle', '2d', h + WALL_LOW_M, h + WALL_HIGH_M);
      }
    } else if (c.shape === 'surface') {
      const [a, b, d] = c.vertices;
      const pts = [a, b, d, [0, 1, 2].map((k) => (a[k] + b[k] + d[k]) / 3), [0, 1, 2].map((k) => (a[k] + b[k]) / 2), [0, 1, 2].map((k) => (b[k] + d[k]) / 2), [0, 1, 2].map((k) => (d[k] + a[k]) / 2)];
      for (const p of pts) {
        const h = terrain(p[0], p[2]);
        if (!Number.isFinite(h) || p[1] < h + WALL_LOW_M || p[1] > h + WALL_HIGH_M) continue;
        testPoint(p[0], p[1], p[2], 'surface', '3d');
      }
    } else if (c.shape === 'volume') {
      for (let i = 0, j = c.outline.length - 1; i < c.outline.length; j = i++) {
        const a = c.outline[j], b = c.outline[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const n = Math.max(1, Math.ceil(len / 0.8));
        for (let k = 0; k < n; k++) {
          const t = k / n, x = a[0] + (b[0] - a[0]) * t, z = a[1] + (b[1] - a[1]) * t, h = terrain(x, z);
          if (!Number.isFinite(h)) continue;
          if (h + WALL_HIGH_M < c.minY || h + WALL_LOW_M > c.maxY) continue;
          testPoint(x, h + (WALL_LOW_M + WALL_HIGH_M) / 2, z, 'volume', '2d', h + WALL_LOW_M, h + WALL_HIGH_M);
        }
      }
    }
  }
  let worstReverse = { d: 0, x: 0, y: 0, z: 0, source: '' };
  for (const h of hits) if (h.d > worstReverse.d) worstReverse = h;
  const ok = failures === 0 && hits.length === 0;
  const forwardText = `${failures} of ${samples.length} reachable car-height near surfaces > ${clean(tolerance)} m from a collider` +
    (failures ? ` (worst ${clean(worst.d)} m ${worst.kind} at ${pt(worst.p)})${worst.t ? ' on ' + worst.t.material : ''}` : '');
  const reverseText = `${hits.length} reachable collider samples > ${clean(tolerance)} m from near geometry` +
    (hits.length ? ` (worst ${clean(worstReverse.d)} m ${worstReverse.source} at ${pt([worstReverse.x, worstReverse.y, worstReverse.z])})` : '');
  return { name: 'walls and colliders', result: ok ? 'pass' : 'fail', detail: `${forwardText}; ${reverseText}` };
}

/** Check 3: ground contact along the configured foundation outline, near and far.
 * The kit's existing `foundation in the ground` check already defines the documented outline and
 * the 0.12 m minimum foundation depth; this repeats its outline sample against the actual near and
 * far GLB vertices, so moving either model up by 0.5 m fails too. Buildings without a configured
 * ground outline stay "not checked", exactly as in the kit. */
export function groundContactCheck({ config, entry, near, far, terrain, depth = GROUND_DEPTH_M }) {
  if (!config.ground) {
    return { name: 'ground contact', result: 'not checked', detail: 'the config has no "ground" outline (the kit foundation check does not cover this model)' };
  }
  const configPlacement = {
    worldPosition: config.position,
    rotationYRad: ((config.rotationDeg ?? 0) * Math.PI) / 180,
  };
  const placements = [configPlacement];
  if (entry) {
    const entryPlacement = { worldPosition: entry.worldPosition, rotationYRad: entry.rotationYRad };
    if (entry.worldPosition.some((v, k) => Math.abs(v - config.position[k]) > 1e-9) || Math.abs(entry.rotationYRad - configPlacement.rotationYRad) > 1e-9) placements.push(entryPlacement);
  }
  const outline = [];
  const pts = config.ground.points;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.5));
    for (let k = 0; k < n; k++) {
      const u = a[0] + ((b[0] - a[0]) * k) / n, v = a[1] + ((b[1] - a[1]) * k) / n;
      const [x, , z] = turn([u, 0, v], config.axesDeg ?? config.rotationDeg ?? 0);
      outline.push([x + config.position[0], z + config.position[2]]);
    }
  }
  const result = { near: { used: 0, worst: { gap: -Infinity } }, far: { used: 0, worst: { gap: -Infinity } } };
  for (const placement of placements) for (const [lod, model] of [['near', near], ['far', far]]) {
    const world = worldTriangles(model, placement);
    const grid = new Map(), cell = 4;
    for (const t of world) {
      const xs = t.w.map((p) => p[0]), zs = t.w.map((p) => p[2]);
      for (let ix = Math.floor(Math.min(...xs) / cell); ix <= Math.floor(Math.max(...xs) / cell); ix++) for (let iz = Math.floor(Math.min(...zs) / cell); iz <= Math.floor(Math.max(...zs) / cell); iz++) {
        const k = ix + ',' + iz;
        let list = grid.get(k);
        if (!list) grid.set(k, list = []);
        list.push({ t, minY: Math.min(t.w[0][1], t.w[1][1], t.w[2][1]) });
      }
    }
    const r = result[lod];
    for (const [x, z] of outline) {
      const h = terrain(x, z);
      if (!Number.isFinite(h)) continue;
      const ix0 = Math.floor(x / cell), iz0 = Math.floor(z / cell);
      let minY = Infinity;
      for (let ix = ix0 - 1; ix <= ix0 + 1; ix++) for (let iz = iz0 - 1; iz <= iz0 + 1; iz++) {
        for (const { t, minY: my } of grid.get(ix + ',' + iz) ?? []) {
          if (my > h + 5) continue;
          if (ptTri2(x, z, t.w[0], t.w[1], t.w[2]) <= 0.75) minY = Math.min(minY, my);
        }
      }
      if (!Number.isFinite(minY)) continue;
      r.used++;
      const gap = minY - h; // positive = daylight under the model
      if (gap > r.worst.gap) r.worst = { gap, at: [x, h, z], minY, h };
    }
  }
  const missing = ['near', 'far'].filter((l) => result[l].used === 0);
  if (missing.length === 2) return { name: 'ground contact', result: 'not checked', detail: 'no configured outline sample meets near or far model geometry' };
  const badSide = ['near', 'far'].find((l) => result[l].used > 0 && result[l].worst.gap > -depth);
  if (!badSide) {
    const worst = ['near', 'far'].reduce((a, l) => (!a || result[l].worst.gap > a.gap) ? { gap: result[l].worst.gap, lod: l, at: result[l].worst.at } : a, null);
    return { name: 'ground contact', result: 'pass', detail: `no gap along outline (${result.near.used} near, ${result.far.used} far samples); shallowest foundation ${clean(-worst.gap)} m below terrain (${worst.lod} near ${pt(worst.at)}), limit ${clean(depth)} m` };
  }
  const w = result[badSide].worst;
  return {
    name: 'ground contact',
    result: 'fail',
    gapM: w.gap,
    detail: `gap ${clean(Math.max(0, w.gap))} m / depth ${clean(-w.gap)} m between ${badSide} model bottom (${clean(w.minY)}) and terrain (${clean(w.h)}) at ${pt(w.at)}; limit ${clean(depth)} m depth`,
  };
}

// ---------- building runner ----------
export function checkSceneBuilding(id, options = {}) {
  const config = options.config ?? loadConfig(id);
  const userEntry = options.entry;
  const scene = options.scene ?? loadGameScene();
  const entry = userEntry ?? scene.buildings.buildings.find((b) => b.id === id);
  if (!entry) {
    return { id, checks: [{ name: 'registration', result: 'fail', detail: `${id} is not registered in assets/world/buildings/buildings.json` }] };
  }
  const nearFile = options.files?.near ?? config.files?.near;
  const farFile = options.files?.far ?? config.files?.far;
  const missing = [];
  if (!options.nearModel && (!nearFile || !fs.existsSync(nearFile))) missing.push('near');
  if (!options.farModel && (!farFile || !fs.existsSync(farFile))) missing.push('far');
  if (missing.length) return { id, checks: [{ name: 'model files', result: 'not checked', detail: `missing ${missing.join(', ')} GLB` }] };
  const near = options.nearModel ?? readGlb(nearFile), far = options.farModel ?? readGlb(farFile);
  const terrain = options.terrain ?? terrainAt;
  const segments = options.segments ?? scene.segments;
  const footprints = options.footprints ?? footprintsOf(config, options.lod2Surfaces ?? lod2Surfaces);
  const car = options.car ?? VEHICLE_BOX;
  const checks = [];
  try { checks.push(passageCheck({ config, entry, near, far, segments, footprints, terrain, car })); }
  catch (e) { checks.push({ name: 'passage', result: 'fail', detail: e.message }); }
  try { checks.push(wallColliderCheck({ entry, near, terrain, tolerance: options.tolerance ?? WALL_TOLERANCE_M })); }
  catch (e) { checks.push({ name: 'walls and colliders', result: 'fail', detail: e.message }); }
  try { checks.push(groundContactCheck({ config, entry, near, far, terrain })); }
  catch (e) { checks.push({ name: 'ground contact', result: 'fail', detail: e.message }); }
  return { id, checks };
}
export function sceneBuildingIds(scene = loadGameScene()) {
  return scene.buildings.buildings.map((b) => b.id).filter((id) => { try { loadConfig(id); return true; } catch { return false; } });
}

/** Known pre-existing failures are reported as known, not passed; any worsening (larger gap)
 * fails again. Zero waivers are allowed for newly found failures. */
export function applyKnownScene(id, checks, known = {}) {
  return checks.map((c) => {
    const k = known?.[id]?.[c.name];
    if (c.result !== 'fail' || !k) return c;
    if (c.name === 'ground contact' && typeof k.gapM === 'number' && typeof c.gapM === 'number' && c.gapM <= k.gapM + 1e-4) {
      return { ...c, result: 'not checked', detail: `known, not passed (frozen gap ${k.gapM} m): ${c.detail}` };
    }
    return { ...c, detail: `frozen known failure exceeded (frozen ${JSON.stringify(k)}): ${c.detail}` };
  });
}
