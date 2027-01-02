/** Resolves a placement rule to a clear spot and facing, using open map data only. */
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { latLonToWorld } from '../build-roads.mjs';
import { FAST_TRAVEL_SEEDS, PARKED_CARS, gameToWorld } from './obstacles.mjs';
import { nearestFurniture, panelRectangle } from './clearance.mjs';

const grid = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../../data/world-bounds.json', import.meta.url)), 'utf8'));
const [E0, N0] = grid.regionOriginUtm;
export const WORLD_BOUNDS = {
  minX: grid.chunkIxMin * grid.chunkSize - E0,
  maxX: (grid.chunkIxMax + 1) * grid.chunkSize - E0,
  minZ: N0 - (grid.chunkIyMax + 1) * grid.chunkSize,
  maxZ: N0 - grid.chunkIyMin * grid.chunkSize,
};

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (v) => Math.hypot(v[0], v[1]);
const unit = (v) => { const l = len(v) || 1; return [v[0] / l, v[1] / l]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const mean = (pts) => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
/** rotation.y that turns a +Z facing panel towards n. */
const yawOf = (n) => Math.atan2(n[0], n[1]);

export function closestOnSegment(p, a, b) {
  const ab = sub(b, a);
  const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
  const q = [a[0] + ab[0] * t, a[1] + ab[1] * t];
  return { q, d: len(sub(p, q)), t: unit(ab) };
}

export function ringPoints(flat) {
  const pts = [];
  for (let i = 0; i + 1 < flat.length; i += 2) pts.push([flat[i], flat[i + 1]]);
  return pts;
}

export function insideRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[j];
    if (az > p[1] !== bz > p[1] && p[0] < ((bx - ax) * (p[1] - az)) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

export function ringDistance(p, ring) {
  if (insideRing(p, ring)) return 0;
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) best = Math.min(best, closestOnSegment(p, ring[j], ring[i]).d);
  return best;
}

export function createPlacer({ osm, roads, colliders, vegetation, map, heightAt, furniture = [] }) {
  // Each entry is [id, rings, corridor?]; the first ring is the outline, further rings are courtyards.
  const footprints = colliders.footprints.map(([, rings]) => {
    const ring = ringPoints(rings[0]);
    const xs = ring.map((p) => p[0]);
    const zs = ring.map((p) => p[1]);
    return { ring, box: [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)] };
  });
  const near = (p, box, r) => p[0] > box[0] - r && p[0] < box[1] + r && p[1] > box[2] - r && p[1] < box[3] + r;
  const parking = roads.parkingAreas.map(ringPoints);
  const trees = Object.values(vegetation.chunks).flat().map(([x, z, radiusCm]) => [x, z, radiusCm / 100]);
  const keepOut = [
    ...FAST_TRAVEL_SEEDS.map((p) => [...p, 9]),
    ...PARKED_CARS(map).map((p) => [...p, 5]),
    ...[...map.signs, ...map.busStops, ...map.subwayEntrances].map((s) => [...gameToWorld(s.position), 3.5]),
  ];
  const taken = [];

  /** Why `p` cannot hold a sign of half width `r`, or null. */
  function blocked(p, r, { offRoad = true } = {}) {
    if (p[0] < WORLD_BOUNDS.minX + 2 || p[0] > WORLD_BOUNDS.maxX - 2 || p[1] < WORLD_BOUNDS.minZ + 2 || p[1] > WORLD_BOUNDS.maxZ - 2) return 'bounds';
    for (const f of footprints) if (near(p, f.box, r + 0.4) && ringDistance(p, f.ring) < r + 0.3) return 'building';
    if (offRoad) {
      for (const road of roads.roads) {
        for (let i = 1; i < road.points.length; i++) {
          if (closestOnSegment(p, road.points[i - 1], road.points[i]).d < road.halfWidth + r + 0.4) return 'road';
        }
      }
      for (const ring of parking) if (ringDistance(p, ring) < r) return 'parking';
    }
    for (const [x, z, radius] of trees) if (Math.hypot(p[0] - x, p[1] - z) < radius + r + 0.3) return 'tree';
    for (const [x, z, clear] of keepOut) if (Math.hypot(p[0] - x, p[1] - z) < clear) return 'reserved';
    // Not on a bank: a board there is half hidden from the path below or above it.
    const ground = heightAt(p[0], p[1]);
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (Math.abs(heightAt(p[0] + dx * r, p[1] + dz * r) - ground) > 0.5) return 'slope';
      if (Math.abs(heightAt(p[0] + dx * 4, p[1] + dz * 4) - ground) > 1) return 'slope';
    }
    for (const other of taken) if (Math.hypot(p[0] - other.x, p[1] - other.z) < r + other.r + 3) return 'sign';
    return null;
  }

  /** Nearest clear point to `want`, never crossing the road named by `side`. */
  function clear(want, r, side) {
    for (let radius = 0; radius <= 24; radius += 0.75) {
      const steps = radius === 0 ? 1 : Math.ceil((2 * Math.PI * radius) / 0.75);
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * 2 * Math.PI;
        const p = [want[0] + Math.cos(a) * radius, want[1] + Math.sin(a) * radius];
        if (side && dot(sub(p, side.q), side.out) < 0) continue;
        if (!blocked(p, r)) return p;
      }
    }
    return null;
  }

  const segmentsOf = (name) => {
    const out = [];
    for (const road of roads.roads) if (road.name === name) for (let i = 1; i < road.points.length; i++) out.push([road.points[i - 1], road.points[i], road.halfWidth]);
    if (!out.length) throw new Error(`No road named ${name}`);
    return out;
  };

  function onRoad(name, p) {
    let best = null;
    for (const [a, b, halfWidth] of segmentsOf(name)) {
      const hit = closestOnSegment(p, a, b);
      if (!best || hit.d < best.d) best = { ...hit, halfWidth };
    }
    return best;
  }

  function addresses(numbers) {
    const points = [];
    const rings = [];
    for (const address of numbers) {
      const split = address.lastIndexOf(' ', address.endsWith(' A') || address.endsWith(' B') ? address.length - 3 : address.length);
      const street = address.slice(0, split);
      const number = address.slice(split + 1).replace(' ', '').toUpperCase();
      const match = (tags) => tags['addr:street'] === street && (tags['addr:housenumber'] ?? '').replace(' ', '').toUpperCase() === number;
      for (const way of osm.ways) {
        if (way.tags.building && match(way.tags)) {
          const ring = way.pts.map((n) => [n.x, n.z]);
          points.push(mean(ring.slice(1)));
          rings.push(ring);
        }
      }
      for (const node of osm.nodes.values()) if (match(node.tags) && !node.tags.entrance) points.push([node.x, node.z]);
    }
    return { points, rings };
  }

  function resolvePoints(list) {
    const out = [];
    for (const item of list) {
      if (Array.isArray(item)) out.push(item);
      else out.push(...addresses([item]).points);
    }
    if (!out.length) throw new Error(`No OSM address among ${list.join(', ')}`);
    return out;
  }

  function crossing([a, b, hx, hz]) {
    const idsOf = (name) => new Set(osm.ways.filter((w) => w.tags.highway && w.tags.name === name).flatMap((w) => w.pts.map((p) => p.id)));
    const other = idsOf(b);
    const shared = [...idsOf(a)].filter((id) => other.has(id)).map((id) => [osm.nodes.get(id).x, osm.nodes.get(id).z]);
    if (!shared.length) throw new Error(`${a} does not meet ${b}`);
    return shared.sort((p, q) => len(sub(p, [hx, hz])) - len(sub(q, [hx, hz])))[0];
  }

  /** Walks `back` metres along `name` from a crossing, on the leg towards `from`. */
  function walk(name, start, from, back) {
    let p = onRoad(name, start).q;
    let travelled = 0;
    for (let guard = 0; guard < 2000 && travelled < back; guard++) {
      const step = Math.min(1, back - travelled);
      const here = onRoad(name, p);
      const goal = unit(sub(from, start));
      const tangent = dot(here.t, travelled === 0 ? goal : unit(sub(p, start))) >= 0 ? here.t : [-here.t[0], -here.t[1]];
      p = onRoad(name, [p[0] + tangent[0] * step, p[1] + tangent[1] * step]).q;
      travelled += step;
    }
    return p;
  }

  /** Direction from the arrow's sign position to what it points at. */
  function goalDirection(arrow, at, tangent) {
    if (arrow.along) {
      const start = crossing(arrow.at);
      return unit(sub(walk(arrow.along, start, arrow.toward, 25), start));
    }
    const target = mean(resolvePoints(arrow.to));
    const d = dot(sub(target, at), tangent) >= 0 ? tangent : [-tangent[0], -tangent[1]];
    return d;
  }

  /** Facing normal for which the reader's `dir` is direction u. */
  const facingFor = (u, dir) => (dir === 'left' ? [u[1], -u[0]] : [-u[1], u[0]]);

  function beside(rule, roadName, point, extra, r) {
    const hit = onRoad(roadName, point);
    const t = hit.t;
    const normals = [[-t[1], t[0]], [t[1], -t[0]]];
    let out = dot(sub(extra.toward ?? point, hit.q), normals[0]) >= 0 ? normals[0] : normals[1];
    let n;
    if (rule.arrow && !rule.arrow.along && !rule.oncoming && rule.arrow.dir) {
      // The panel faces the road; stand on the side from which the arrow is true.
      const u = goalDirection(rule.arrow, hit.q, t);
      n = facingFor(u, rule.arrow.dir);
      const across = dot(n, normals[0]) >= 0 ? normals[0] : normals[1];
      out = [-across[0], -across[1]];
      n = [-out[0], -out[1]];
    }
    const offset = hit.halfWidth + r + 1;
    const want = [hit.q[0] + out[0] * offset, hit.q[1] + out[1] * offset];
    let p;
    if (rule.slideAlongRoad) {
      // Slide the pole along the road at the same kerb offset, facing and
      // junction; the whole panel envelope must clear all street furniture.
      const yaw = yawOf(n), width = r * 2, shifts = rule.clearShifts ?? [rule.panelShift ?? 0];
      const clearPanel = (x, z) => shifts.every((shift) => {
        const rect = panelRectangle({ x, z, yaw, width, panelShift: shift, depth: 0.04 });
        const hitFurniture = nearestFurniture(rect, furniture, 0.305);
        return !hitFurniture || hitFurniture.distance >= 0.305;
      });
      p = null;
      const step = 0.02;
      for (let i = 0; i <= 600 && !p; i++) {
        for (const sign of i === 0 ? [1] : [1, -1]) {
          const s = i * step * sign;
          const candidate = [want[0] + t[0] * s, want[1] + t[1] * s];
          if (blocked(candidate, r) || !clearPanel(candidate[0], candidate[1])) continue;
          p = candidate;
          break;
        }
      }
    } else {
      p = clear(want, r, { q: hit.q, out });
    }
    if (!p) return null;
    return { p, n, out, t, hit };
  }

  function facade(rule, size) {
    const { rings, points } = addresses(rule.numbers);
    if (!points.length) return null;
    const anchor = rule.at ?? mean(points);
    const street = onRoad(rule.road, anchor).q;
    let best = null;
    for (const f of footprints) {
      if (!near(anchor, f.box, 45)) continue;
      // Only walls of the addressed building: its LoD2 ring overlaps the OSM outline.
      if (rings.length && !rule.at && !f.ring.some((p) => rings.some((ring) => ringDistance(p, ring) < 4))) continue;
      for (let i = 0, j = f.ring.length - 1; i < f.ring.length; j = i++) {
        const a = f.ring[j];
        const b = f.ring[i];
        const edge = sub(b, a);
        const length = len(edge);
        if (length < Math.min(size.width, 4) * 0.8) continue;
        const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        let n = unit([edge[1], -edge[0]]);
        if (insideRing([mid[0] + n[0] * 0.3, mid[1] + n[1] * 0.3], f.ring)) n = [-n[0], -n[1]];
        const toStreet = unit(sub(street, mid));
        const facing = dot(n, toStreet);
        if (facing < 0.5) continue;
        const p = [mid[0] + n[0] * 0.15, mid[1] + n[1] * 0.15];
        if (footprints.some((o) => o !== f && near(p, o.box, 1) && insideRing([p[0] + n[0], p[1] + n[1]], o.ring))) continue;
        const score = len(sub(mid, street)) + len(sub(mid, anchor)) - Math.min(length, 20) - facing * 10;
        if (!best || score < best.score) best = { score, p, n, width: Math.min(size.width, length - 0.3) };
      }
    }
    return best;
  }

  const roadFacing = (name, spot) => {
    const hit = onRoad(name, [spot.x, spot.z]);
    // A name plate runs along its street, so it faces across it.
    return yawOf(unit([-hit.t[1], hit.t[0]]));
  };

  const place = (rule, size, type) => {
    const r = type === 'street_name_plate' ? 0.45 : Math.min(size.width, 2.6) / 2;
    let p;
    let n;
    let method;
    let mount = 'posts';
    let width;
    let elevation;
    if (rule.kind === 'facade') {
      const wall = facade(rule, size);
      if (!wall) return null;
      ({ p, n, width } = wall);
      mount = 'facade';
      elevation = rule.elevation;
      method = 'LGL LoD2 wall of the OSM-addressed building, facing its street';
    } else if (rule.kind === 'overpass') {
      p = rule.at;
      const hit = onRoad(rule.road, p);
      // Faces drivers approaching from the south.
      n = hit.t[1] >= 0 ? hit.t : [-hit.t[0], -hit.t[1]];
      mount = 'overpass';
      elevation = rule.elevation;
      method = 'OSM colonnade of the Pfaffenwaldring, south opening';
    } else if (rule.kind === 'road' || rule.kind === 'junction') {
      let roadName = rule.road;
      let point;
      let toward;
      if (rule.kind === 'road') {
        const target = mean(resolvePoints(rule.near));
        point = target;
        toward = target;
        method = `beside ${roadName}, nearest the OSM addresses it serves`;
      } else {
        const start = crossing(rule.junction);
        point = walk(roadName, start, rule.from, rule.back);
        method = `OSM crossing of ${rule.junction[0]} and ${rule.junction[1]}, ${rule.back} m along ${roadName}`;
      }
      if (rule.oncoming) {
        // Traffic drives on the right; the board stands there and faces it.
        const hit = onRoad(roadName, point);
        let travel = hit.t;
        if (rule.kind === 'junction') travel = unit(sub(crossing(rule.junction), hit.q));
        else {
          const goal = mean(resolvePoints(rule.arrow.to));
          const rightOf = [-travel[1], travel[0]];
          if (dot(sub(goal, hit.q), rightOf) < 0) travel = [-travel[0], -travel[1]];
          point = [hit.q[0] - travel[0] * 25, hit.q[1] - travel[1] * 25];
        }
        const right = [-travel[1], travel[0]];
        const spot = beside({ ...rule, arrow: undefined }, roadName, point, { toward: [point[0] + right[0] * 30, point[1] + right[1] * 30] }, r);
        if (!spot) return null;
        p = spot.p;
        n = unit([-travel[0] * 0.94 - right[0] * 0.34, -travel[1] * 0.94 - right[1] * 0.34]);
      } else {
        const spot = beside(rule, roadName, point, { toward }, r);
        if (!spot) return null;
        p = spot.p;
        n = spot.n ?? [-spot.out[0], -spot.out[1]];
        if (rule.arrow?.along) n = facingFor(goalDirection(rule.arrow, p, spot.t), rule.arrow.dir);
      }
    } else {
      let anchor;
      if (rule.kind === 'stop') {
        anchor = rule.at;
        method = `OSM stop "${rule.name}"`;
      } else if (rule.kind === 'entrance') {
        const doors = [...osm.nodes.values()].filter((node) => node.tags.entrance
          && rule.numbers.includes(`${node.tags['addr:street']} ${node.tags['addr:housenumber']}`)).map((node) => [node.x, node.z]);
        if (doors.length) {
          if (rule.pick === 'south') doors.sort((a, b) => b[1] - a[1]);
          else if (rule.pick?.startsWith('near:')) {
            const q = rule.pick.slice(5).split(',').map(Number);
            doors.sort((a, b) => len(sub(a, q)) - len(sub(b, q)));
          } else doors.sort((a, b) => onRoad(rule.road, a).d - onRoad(rule.road, b).d);
          anchor = doors[0];
          method = 'in front of the OSM entrance';
        }
      }
      if (!anchor) {
        const { points, rings } = addresses(rule.numbers);
        if (!points.length) return null;
        // The corner of the outline that is closest to the street, where a path usually enters.
        const centre = mean(points);
        const corners = rings.flat();
        anchor = (corners.length ? corners : points).slice().sort((a, b) => onRoad(rule.road, a).d + len(sub(a, centre)) * 0.3 - onRoad(rule.road, b).d - len(sub(b, centre)) * 0.3)[0];
        method = 'in front of the OSM-addressed building, street side';
      }
      const hit = onRoad(rule.road, anchor);
      const toStreet = unit(sub(hit.q, anchor));
      const want = [anchor[0] + toStreet[0] * (r + 1.5), anchor[1] + toStreet[1] * (r + 1.5)];
      let out = unit(sub(anchor, hit.q));
      p = clear(want, r, { q: hit.q, out });
      if (!p) return null;
      n = unit(sub(onRoad(rule.road, p).q, p));
    }
    if (mount === 'posts') taken.push({ x: p[0], z: p[1], r });
    return { x: p[0], z: p[1], yaw: yawOf(n), mount, method, width, elevation };
  };
  place.roadFacing = roadFacing;
  place.blocked = blocked;
  return place;
}

export { latLonToWorld };
