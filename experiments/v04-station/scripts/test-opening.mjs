// Tests the opening in the ground without a browser, with the game's own terrain builder and driving physics.
//   1. the cut: nothing is left inside, exactly the ring area is gone, the ground outside keeps its shape, at every detail step
//   2. driving: cars go at each opening from all sides; none may get in. The same runs without the colliders must fail.
//   3. placing: the game's search for a free spot must never answer with a place inside an opening
// Usage: node experiments/v04-station/scripts/test-opening.mjs   (about 20 seconds)
import fs from 'node:fs';
import { buildTerrainGeometry } from '../../../src/world3d/terrain.ts';
import { decodeHeightsPack } from '../../../src/world3d/loader.ts';
import { createCollisionWorld, discOffsets, findClearPose, isPoseClear } from '../../../src/physics/index.ts';
import { createInitialVehicleState, stepVehicle } from '../../../src/sim/vehicle.ts';
import { createHeights } from '../lib/heights.mjs';
import { COLLIDERS, FOOTPRINTS, OPENINGS } from '../lib/layout.mjs';
import { cutOpenings } from '../lib/opening.mjs';

const base = new URL('../../../assets/world/campus/', import.meta.url), heightAt = createHeights(base);
const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', base))), size = manifest.chunkSize;
const pack = fs.readFileSync(new URL(manifest.chunks[0].terrain.file, base));
const decoded = decodeHeightsPack(pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength), manifest.heightsPack, manifest.chunks);
let failed = 0; const check = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };

// ---------- 1. the cut ----------
const area = r => Math.abs(r.reduce((s, [x, z], i) => { const [u, w] = r[(i + 1) % r.length]; return s + x * w - u * z; }, 0)) / 2;
const clip = (poly, ring) => { const s = ring.reduce((t, [x, z], i) => { const [u, w] = ring[(i + 1) % ring.length]; return t + x * w - u * z; }, 0) < 0 ? [...ring].reverse() : ring; let p = poly; for (let e = 0; e < s.length && p.length; e++) { const [a, b] = [s[e], s[(e + 1) % s.length]], f = v => (b[0] - a[0]) * (v[1] - a[1]) - (b[1] - a[1]) * (v[0] - a[0]), out = []; p.forEach((v, i) => { const w = p[(i + 1) % p.length], g = f(v), h = f(w); if (g >= 0) out.push(v); if (g * h < 0) out.push(v.map((c, j) => c + (w[j] - c) * g / (g - h))); }); p = out; } return p; };
const overlap = OPENINGS.flatMap((a, i) => OPENINGS.slice(i + 1).map(b => { const p = clip(a.ring, b.ring); return p.length > 2 ? area(p) : 0; })).reduce((s, v) => s + v, 0);
const wanted = OPENINGS.reduce((s, o) => s + area(o.ring), 0) - overlap;
const inside = (ring, x, z, margin = 0) => { const s = Math.sign(ring.reduce((t, [a, b], i) => { const [u, w] = ring[(i + 1) % ring.length]; return t + a * w - u * b; }, 0)); return ring.every(([a, b], i) => { const [u, w] = ring[(i + 1) % ring.length]; return s * ((u - a) * (z - b) - (w - b) * (x - a)) / Math.hypot(u - a, w - b) > margin; }); };
const tiles = manifest.chunks.filter(c => OPENINGS.some(o => o.ring.some(([x, z]) => x >= c.worldPosition[0] && x <= c.worldPosition[0] + size && z >= c.worldPosition[2] && z <= c.worldPosition[2] + size)));
console.log(`Openings: ${OPENINGS.map(o => `${o.id} ${area(o.ring).toFixed(1)} m2`).join(', ')}; tiles touched: ${tiles.map(t => t.id).join(', ')}`);
for (const stride of [1, 4]) {
  let removed = 0, leftInside = 0, worst = 0, ms = 0, before = 0, after = 0;
  for (const { id, terrain: t, worldPosition: [ox, , oz] } of tiles) {
    const h = decoded.get(id);
    const g = buildTerrainGeometry(h, t.width, t.height, t.spacing, stride), rings = OPENINGS.map(o => o.ring.map(([x, z]) => [x - ox, z - oz]));
    const start = performance.now(), cut = cutOpenings({ attributes: g.attributes, index: g.index.array }, rings); ms += performance.now() - start;
    const flat = (P, I, f) => { let s = 0; for (let i = 0; i < I.length; i += 3) { const p = [0, 1, 2].map(j => [P[I[i + j] * 3], P[I[i + j] * 3 + 2]]); s += area(p); f?.(p); } return s; };
    removed += flat(g.attributes.position.array, g.index.array) - flat(cut.attributes.position.array, cut.index, p => { const c = [0, 1].map(j => (p[0][j] + p[1][j] + p[2][j]) / 3); if (rings.some(r => inside(r, ...c, 0.001))) leftInside++; });
    before += g.index.count / 3; after += cut.index.length / 3;
    // New points must lie on the old surface: compare with the triangle of the uncut mesh above the same spot.
    const P = g.attributes.position.array, I = g.index.array, Q = cut.attributes.position.array, step = t.spacing * stride, n = Math.floor((t.width - 1) / stride);
    for (let v = P.length; v < Q.length; v += 3) {
      const [x, y, z] = [Q[v], Q[v + 1], Q[v + 2]]; if (x < 1e-3 || z < 1e-3 || x > size - 1e-3 || z > size - 1e-3) continue; // border points may belong to the skirt
      const cell = (Math.min(n - 1, Math.floor(z / step)) * n + Math.min(n - 1, Math.floor(x / step))) * 6; let best = Infinity;
      for (const k of [cell, cell + 3]) { const [a, b, c] = [0, 1, 2].map(j => I[k + j] * 3), d = (P[b] - P[a]) * (P[c + 2] - P[a + 2]) - (P[c] - P[a]) * (P[b + 2] - P[a + 2]), u = ((x - P[a]) * (P[c + 2] - P[a + 2]) - (P[c] - P[a]) * (z - P[a + 2])) / d, w = ((P[b] - P[a]) * (z - P[a + 2]) - (x - P[a]) * (P[b + 2] - P[a + 2])) / d; if (u > -1e-3 && w > -1e-3 && u + w < 1.001) best = Math.min(best, Math.abs(P[a + 1] + u * (P[b + 1] - P[a + 1]) + w * (P[c + 1] - P[a + 1]) - y)); }
      if (best < Infinity) worst = Math.max(worst, best);
    }
  }
  check(leftInside === 0, `detail step ${stride}: no ground triangle left inside an opening (${before} -> ${after} triangles, ${ms.toFixed(1)} ms for ${tiles.length} tiles)`);
  check(Math.abs(removed - wanted) < 0.05, `detail step ${stride}: ${removed.toFixed(2)} m2 removed, rings cover ${wanted.toFixed(2)} m2`);
  check(worst < 0.001, `detail step ${stride}: new edge points lie on the old ground (largest difference ${(worst * 1000).toFixed(3)} mm)`);
}

// The plaza's cut is a full circle, but its northern part is covered by the solid deck of the model. What counts is the pit.
const PITS = FOOTPRINTS.map(f => ({ id: f.id, points: f.rings[0].reduce((l, v, i, a) => i % 2 ? l : [...l, [v, a[i + 1]]], []) }));
const inPit = ({ points: r }, x, z) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if (r[i][1] > z !== r[j][1] > z && x < r[i][0] + (r[j][0] - r[i][0]) * (z - r[i][1]) / (r[j][1] - r[i][1])) c = !c; return c; };
const toEdge = ({ points: r }, x, z) => Math.min(...r.map(([a, b], i) => { const [u, w] = r[(i + 1) % r.length], t = Math.max(0, Math.min(1, ((x - a) * (u - a) + (z - b) * (w - b)) / ((u - a) ** 2 + (w - b) ** 2))); return Math.hypot(x - a - t * (u - a), z - b - t * (w - b)); }));
// ---------- 2. driving ----------
const heights = { heightAt, contains: (x, z, m = 0) => [[-m, -m], [m, -m], [m, m], [-m, m]].every(([a, b]) => heightAt(x + a, z + b) !== null),
  sample: (x, z) => { const y = heightAt(x, z), slope = (a, b) => { const p = heightAt(x + a, z + b), q = heightAt(x - a, z - b); return p === null || q === null ? 0 : (p - q) / 2; }; return y === null ? null : { terrainY: y, grade: Math.hypot(slope(1, 0), slope(0, 1)) }; } };
const roads = { isOnRoad: () => true, describe: () => ({ roadName: '', nearestLandmark: null }) }; // road grip everywhere: the fastest case
const withWalls = createCollisionWorld(heights); withWalls.add(COLLIDERS); withWalls.addFootprints(FOOTPRINTS);
const bare = createCollisionWorld(heights);
let seed = 7; const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const keys = { throttle: false, brake: false, steerLeft: false, steerRight: false, handbrake: false };
const centre = ring => [0, 1].map(j => ring.reduce((s, p) => s + p[j], 0) / ring.length);
function run(world, count) {
  const result = { runs: 0, entered: {}, hits: 0, closest: Infinity };
  for (const o of OPENINGS) for (let i = 0; i < count; i++) {
    const [cx, cz] = centre(o.ring), radius = Math.max(...o.ring.map(([x, z]) => Math.hypot(x - cx, z - cz))), a = 2 * Math.PI * i / count, distance = radius + 6 + random() * 22;
    const x = cx + Math.sin(a) * distance, z = cz + Math.cos(a) * distance, aim = [cx + (random() - 0.5) * radius * 1.6, cz + (random() - 0.5) * radius * 1.6], half = i % 3 ? 2.15 : 2.29;
    const reverse = i % 5 === 0, heading = Math.atan2(aim[0] - x, aim[1] - z) + (reverse ? Math.PI : 0), env = { world, roads };
    if (!isPoseClear(withWalls, { x, z, heading }, half)) continue;
    const car = createInitialVehicleState({ x, z, heading }); car.vLong = reverse ? 0 : 15.27 * (0.4 + 0.6 * random()); result.runs++;
    let steer = 0, hand = false, inside1 = false, hit = false;
    for (let t = 0; t < 60 * 7; t++) {
      if (t % 30 === 0 && t > 40) { steer = Math.floor(random() * 3) - 1; hand = random() < 0.2; }
      stepVehicle(car, { ...keys, throttle: !reverse, brake: reverse, steerLeft: steer < 0, steerRight: steer > 0, handbrake: hand }, 1 / 60, env, undefined, { forwardAccel: 7, halfLength: half, parkedHit: () => null });
      hit ||= car.colliding;
      for (const d of discOffsets(half)) { const p = [car.x + Math.sin(car.heading) * d, car.z + Math.cos(car.heading) * d]; for (const q of PITS) if (inPit(q, ...p)) inside1 = q.id; else if (hit && t % 6 === 0) result.closest = Math.min(result.closest, toEdge(q, ...p)); }
      if (inside1) break;
    }
    if (hit) result.hits++; if (inside1) result.entered[inside1] = (result.entered[inside1] ?? 0) + 1;
  }
  return result;
}
const good = run(withWalls, 240), none = run(bare, 60), sum = o => Object.values(o).reduce((s, v) => s + v, 0);
check(good.runs > 700 && sum(good.entered) === 0, `with colliders: ${good.runs} runs of 7 s at up to 55 km/h, forwards, backwards and sliding, ${good.hits} touched a barrier, ${sum(good.entered)} got in ${JSON.stringify(good.entered)}; the middle line of the car stays at least ${good.closest.toFixed(2)} m from every edge`);
check(sum(none.entered) > none.runs * 0.5, `control without colliders: ${sum(none.entered)} of ${none.runs} got in, so the test can fail (and the cars drive over the hole at ground height, they do not fall)`);

// ---------- 3. placing a car ----------
const linesOnly = createCollisionWorld(heights); linesOnly.add(COLLIDERS);
let badPlace = 0, tried = 0, badWithout = 0;
for (const o of OPENINGS) for (let i = 0; i < 40; i++) {
  const [cx, cz] = centre(o.ring), k = random(), p = o.ring[i % o.ring.length], pose = { x: cx + (p[0] - cx) * k, z: cz + (p[1] - cz) * k, heading: random() * 6.28 };
  const bad = w => { const f = findClearPose(w, pose, 2.15, 40); return !f || discOffsets(2.15).some(d => { const p = [f.x + Math.sin(f.heading) * d, f.z + Math.cos(f.heading) * d]; return PITS.some(q => inPit(q, ...p) || toEdge(q, ...p) < 0.9); }); };
  tried++; if (bad(withWalls)) badPlace++; if (bad(linesOnly)) badWithout++;
}
check(badPlace === 0, `free-spot search started ${tried} times inside an opening: ${badPlace} answers inside or missing`);
check(badWithout > 0, `control with lines but without ground shapes: ${badWithout} answers inside, so both are needed`);
console.log(failed ? `${failed} checks FAILED` : 'all opening checks passed'); process.exit(failed ? 1 : 0);
