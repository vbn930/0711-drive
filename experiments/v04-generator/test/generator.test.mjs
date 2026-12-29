// Unit tests for building card validator and pure-JS building generator.
// Run: node --test experiments/v04-generator/test/generator.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCard } from '../src/validator.js';
import {
  generateBuilding,
  NEAR_MAX_TRIANGLES,
  NEAR_MAX_DRAW_CALLS,
  FAR_MAX_TRIANGLES,
  FAR_MAX_DRAW_CALLS,
} from '../src/generator.js';
import { packToGlb } from '../src/glb-writer.js';
import { SHARED_MATERIALS, computeMaterialTint } from '../src/shared-palette.js';
import { PRESET_NAMES, resolveCard } from '../src/presets.js';
import { fitCameraFromCorrespondences, projectPoint } from '../src/camera-fit.js';
import { evaluateWindowLikeness, evaluateWallColourLikeness } from '../src/likeness.js';
import { execFileSync } from 'node:child_process';

const here = fileURLToPath(new URL('..', import.meta.url));
const lod2Inputs = JSON.parse(fs.readFileSync(path.join(here, 'glb/lod2-inputs.json'), 'utf8'));
const loadCard = (id) => JSON.parse(fs.readFileSync(path.join(here, `cards/${id}.json`), 'utf8'));

test('validator accepts all three real campus building cards', () => {
  for (const id of ['informatik', 'eti2', 'allmandring-26e']) {
    const res = validateCard(loadCard(id));
    assert.equal(res.valid, true, `${id} errors: ${res.errors.join('; ')}`);
    assert.ok(res.stats.confirmed > 0, `${id} should have confirmed fields`);
  }
});

test('validator rejects bad cards with clear error messages', () => {
  const base = loadCard('allmandring-26e');

  const mutate = (fn) => {
    const copy = structuredClone(base);
    fn(copy);
    return validateCard(copy);
  };

  // Wrong schema
  let r = mutate((c) => { c.schema = 'wrong/9.9'; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('schema')));

  // Unknown wall material
  r = mutate((c) => { c.wall.material.value = 'marble_unshared'; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('wall.material')));

  // Bad hex colour
  r = mutate((c) => { c.wall.colour.value = 'beige'; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('wall.colour')));

  // Too few features (< 3)
  r = mutate((c) => { c.features = c.features.slice(0, 2); });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('features')));

  // Too many features (> 5)
  r = mutate((c) => { c.features.push({ value: 'extra', status: 'estimated' }); });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('features')));

  // Missing provenance wrapper
  r = mutate((c) => { c.name = 'plain string'; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('name')));

  // Invalid status
  r = mutate((c) => { c.address.status = 'guessed'; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('address.status')));

  // Null value on confirmed field
  r = mutate((c) => { c.wall.colour = { value: null, status: 'confirmed' }; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('cannot be null')));

  // Head <= sill
  r = mutate((c) => { c.faces.north.pattern.head.value = 0.5; c.faces.north.pattern.sill.value = 1.0; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('head')));

  // Storeys count mismatch
  r = mutate((c) => { c.storeys.count.value = 3; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('storeys.heights')));

  // Invalid exception bay range
  r = mutate((c) => { c.faces.east.exceptions = [{ bays: [5, 2], status: 'estimated' }]; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('exceptions')));
});

test('generator is deterministic byte-for-byte', () => {
  const card = loadCard('informatik');
  const lod2 = lod2Inputs.informatik;
  const a = generateBuilding(card, lod2);
  const b = generateBuilding(card, lod2);

  assert.equal(a.stats.nearTriangles, b.stats.nearTriangles);
  assert.equal(a.stats.farTriangles, b.stats.farTriangles);
  const glbA = packToGlb('informatik', a.near);
  const glbB = packToGlb('informatik', b.near);
  assert.equal(glbA.byteLength, glbB.byteLength);
  assert.deepEqual(glbA, glbB);
});

test('all three campus buildings stay within triangle/draw-call budgets and use only shared materials', () => {
  for (const id of ['informatik', 'eti2', 'allmandring-26e']) {
    const res = generateBuilding(loadCard(id), lod2Inputs[id]);
    assert.ok(res.stats.nearTriangles > 0 && res.stats.nearTriangles <= NEAR_MAX_TRIANGLES, `${id} near tris: ${res.stats.nearTriangles}`);
    assert.ok(res.stats.nearDrawCalls > 0 && res.stats.nearDrawCalls <= NEAR_MAX_DRAW_CALLS, `${id} near dc: ${res.stats.nearDrawCalls}`);
    assert.ok(res.stats.farTriangles > 0 && res.stats.farTriangles <= FAR_MAX_TRIANGLES, `${id} far tris: ${res.stats.farTriangles}`);
    assert.ok(res.stats.farDrawCalls > 0 && res.stats.farDrawCalls <= FAR_MAX_DRAW_CALLS, `${id} far dc: ${res.stats.farDrawCalls}`);
    assert.equal(res.stats.withinBudget, true);

    for (const part of [...res.near.parts, ...res.far.parts]) {
      assert.ok(part.material in SHARED_MATERIALS, `Unshared material ${part.material}`);
      for (let i = 0; i < part.position.length; i++) {
        assert.ok(Number.isFinite(part.position[i]), `${id} non-finite vertex position`);
      }
      for (let i = 0; i < part.normal.length; i++) {
        assert.ok(Number.isFinite(part.normal[i]), `${id} non-finite normal`);
      }
    }
  }
});

test('all generated windows lie strictly inside their wall edges and vertical bounds', () => {
  for (const id of ['informatik', 'eti2', 'allmandring-26e']) {
    const res = generateBuilding(loadCard(id), lod2Inputs[id]);
    assert.ok(res._debug.windows.length > 0, `${id} should have windows`);
    for (const w of res._debug.windows) {
      assert.ok(w.u0 >= 0 && w.u1 <= w.edgeLen + 1e-4 && w.u1 > w.u0, `${id} window u out of wall: ${JSON.stringify(w)}`);
      assert.ok(w.y0 >= w.wallY0 && w.y1 <= w.wallY1 + 1e-4 && w.y1 > w.y0, `${id} window y out of wall: ${JSON.stringify(w)}`);
    }
  }
});

test('walls are closed vertically with no uncovered gaps and no degenerate triangles', () => {
  for (const id of ['informatik', 'eti2', 'allmandring-26e']) {
    const res = generateBuilding(loadCard(id), lod2Inputs[id]);
    // Every triangle must have positive area
    let zeroArea = 0;
    for (const part of res.near.parts) {
      const p = part.position;
      const idx = part.index;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2];
        const bx = p[i2] - p[i0], by = p[i2 + 1] - p[i0 + 1], bz = p[i2 + 2] - p[i0 + 2];
        const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
        if (Math.hypot(cx, cy, cz) < 1e-7) zeroArea++;
      }
    }
    assert.equal(zeroArea, 0, `${id} has ${zeroArea} degenerate triangles`);
    // Near geometry must reach from below lowest terrain to topY
    let minY = Infinity, maxY = -Infinity;
    for (const part of res.near.parts) {
      for (let i = 1; i < part.position.length; i += 3) {
        if (part.position[i] < minY) minY = part.position[i];
        if (part.position[i] > maxY) maxY = part.position[i];
      }
    }
    assert.ok(minY <= lod2Inputs[id].baseY - 0.5, `${id} plinth minY (${minY}) should extend below baseY (${lod2Inputs[id].baseY})`);
    assert.ok(maxY >= lod2Inputs[id].topY - 0.05, `${id} maxY (${maxY}) should reach topY (${lod2Inputs[id].topY})`);
  }
});

test('handles steeply sloping ground without placing underground windows', () => {
  const card = loadCard('allmandring-26e');
  // 20x12 m footprint with 6 m terrain slope from x=-10 (y=0) to x=+10 (y=6)
  const lod2 = {
    id: 'SYNTH_SLOPE',
    baseY: 0,
    topY: 13.5,
    worldPosition: [0, 0, 0],
    outerRing: [[-10, -6], [-10, 6], [10, 6], [10, -6]],
    holes: [],
    groundAt: (lx) => ((lx + 10) / 20) * 6,
  };
  const res = generateBuilding(card, lod2);
  assert.ok(res.colliders.minY <= -0.7, 'plinth must extend below lowest terrain');
  // Every window on the sloped south/north edges must stay above local terrain + plinthHeight
  const plinth = card.storeys.plinthHeight.value;
  for (const w of res._debug.windows) {
    // Check that window sill is above at least the minimum ground height
    assert.ok(w.y0 >= plinth - 0.05, `window sill ${w.y0} below ground`);
  }
  // Fewer windows on storey 0 (partially buried) than on top storey 4 (fully above ground)
  const s0 = res._debug.windows.filter((w) => w.storey === 0).length;
  const s4 = res._debug.windows.filter((w) => w.storey === 4).length;
  assert.ok(s0 < s4, `expected fewer windows on buried storey 0 (${s0}) than top storey 4 (${s4})`);
});

test('handles non-rectangular L-shaped footprint with courtyard hole', () => {
  const card = loadCard('eti2');
  // Test without volumes so it uses the L-shaped LoD2 footprint directly
  const noVolCard = structuredClone(card);
  delete noVolCard.volumes;
  const lod2 = {
    id: 'SYNTH_L_HOLE',
    baseY: 0,
    topY: 14.5,
    worldPosition: [0, 0, 0],
    outerRing: [[0, 0], [0, 30], [30, 30], [30, 15], [18, 15], [18, 0]],
    holes: [[[4, 18], [12, 18], [12, 26], [4, 26]]],
    groundAt: () => 0,
  };
  const res = generateBuilding(noVolCard, lod2);
  assert.equal(res.stats.withinBudget, true);
  assert.equal(res._debug.outerRing.length, 6);
  assert.equal(res._debug.holes.length, 1);
  assert.ok(res.stats.edges === 10, `expected 6 outer + 4 hole edges, got ${res.stats.edges}`);
});

/** Single-sided Möller-Trumbore ray-triangle intersection (matches WebGL front-face culling!). */
function intersectFrontTri(orig, dir, v0, v1, v2) {
  const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det <= 1e-8) return -1; // back-facing or parallel -> culled!
  const invDet = 1 / det;
  const tx = orig[0] - v0[0], ty = orig[1] - v0[1], tz = orig[2] - v0[2];
  const u = (tx * px + ty * py + tz * pz) * invDet;
  if (u < -1e-5 || u > 1 + 1e-5) return -1;
  const qx = ty * e1z - tz * e1y;
  const qy = tz * e1x - tx * e1z;
  const qz = tx * e1y - ty * e1x;
  const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * invDet;
  if (v < -1e-5 || u + v > 1 + 1e-5) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * invDet;
  return t > 1e-4 ? t : -1;
}

test('every triangle winding matches its stored normal (no inside-out reveals or soffits)', () => {
  for (const id of ['informatik', 'eti2', 'allmandring-26e', 'overhang-test']) {
    const res = generateBuilding(loadCard(id), lod2Inputs[id]);
    let inverted = 0;
    for (const part of [...res.near.parts, ...res.far.parts]) {
      const p = part.position, n = part.normal, idx = part.index;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2];
        const bx = p[i2] - p[i0], by = p[i2 + 1] - p[i0 + 1], bz = p[i2 + 2] - p[i0 + 2];
        const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
        const dot = cx * n[i0] + cy * n[i0 + 1] + cz * n[i0 + 2];
        if (dot <= 0) inverted++;
      }
    }
    assert.equal(inverted, 0, `${id} has ${inverted} inside-out triangles (winding opposite to stored normal)`);
  }
});

test('3D front-face raycast from outside angles finds zero holes through any facade or window reveal', () => {
  for (const id of ['informatik', 'allmandring-26e', 'overhang-test']) {
    const res = generateBuilding(loadCard(id), lod2Inputs[id]);
    // Collect all near triangles
    const tris = [];
    for (const part of res.near.parts) {
      const p = part.position, idx = part.index;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
        tris.push([
          [p[i0], p[i0 + 1], p[i0 + 2]],
          [p[i1], p[i1 + 1], p[i1 + 2]],
          [p[i2], p[i2 + 1], p[i2 + 2]],
        ]);
      }
    }
    const ring = res._debug.outerRing;
    const st = res._debug.storeys;
    const minY = st[0].y0 + 0.8;
    const maxY = st[st.length - 1].y1 - 0.5;
    let totalRays = 0, misses = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
      if (len < 3) continue;
      const tx = dx / len, tz = dz / len, nx = -tz, nz = tx;
      // Shoot rays at 12 horizontal positions x 4 heights x 3 angles (straight, +30 deg, -30 deg)
      for (let hi = 0; hi < 12; hi++) {
        const u = ((hi + 0.5) / 12) * (len - 0.4) + 0.2;
        const px = a[0] + tx * u, pz = a[1] + tz * u;
        for (let vi = 0; vi < 4; vi++) {
          const py = minY + ((vi + 0.5) / 4) * (maxY - minY);
          for (const yaw of [0, 0.45, -0.45]) {
            const c = Math.cos(yaw), s = Math.sin(yaw);
            const rx = -nx * c + tx * s, rz = -nz * c + tz * s;
            const orig = [px - rx * 8, py, pz - rz * 8];
            const dir = [rx, 0, rz];
            totalRays++;
            let hitDist = Infinity;
            for (const [v0, v1, v2] of tris) {
              const t = intersectFrontTri(orig, dir, v0, v1, v2);
              if (t > 0 && t < hitDist) hitDist = t;
            }
            // Ray must hit a front-facing surface near the wall plane (within 8 + 3.0 m), not pass through!
            if (hitDist > 11.5) misses++;
          }
        }
      }
    }
    assert.ok(totalRays > 100, `${id} should cast >100 rays`);
    assert.equal(misses, 0, `${id} had ${misses}/${totalRays} rays leak through the facade!`);
  }
});

test('multi-volume overhang on columns has closed underside, far silhouette, and car-height colliders only', () => {
  const res = generateBuilding(loadCard('overhang-test'), lod2Inputs['overhang-test']);
  assert.equal(res.stats.withinBudget, true);
  assert.equal(res.stats.volumes, 3);
  // Check closed downward-facing underside triangles in both near and far models
  const countUnderside = (meshSet) => {
    let n = 0;
    for (const part of meshSet.parts) {
      for (let i = 1; i < part.normal.length; i += 3) {
        if (part.normal[i] < -0.9) n++;
      }
    }
    return n;
  };
  assert.ok(countUnderside(res.near) > 0, 'near overhang must have closed underside (-Y)');
  assert.ok(countUnderside(res.far) > 0, 'far overhang must keep closed underside (-Y)');
  // Car-height colliders: must include ground_core prism + columns, and MUST NOT include overhang_box or roof_step!
  const prisms = res.colliders.parts.filter((p) => p.kind === 'prism');
  const cols = res.colliders.parts.filter((p) => p.kind === 'column');
  assert.equal(prisms.length, 1, 'only ground_core should be a car-height prism collider');
  assert.equal(prisms[0].volumeId, 'ground_core');
  assert.ok(cols.length >= 8, `expected >= 8 column colliders under overhang, got ${cols.length}`);
});

test('entrance preserves neighbouring ground-floor windows instead of leaving a wide blank wall', () => {
  const res = generateBuilding(loadCard('informatik'), lod2Inputs.informatik);
  // On the north/south face (~67.9 m), entrance sits near u=34.0 (31.6..36.4).
  // Verify there is a ground-floor window immediately adjacent on BOTH sides (within 2.6 m of entrance edge)!
  const st0Wins = res._debug.windows.filter((w) => w.storey === 0 && Math.abs(w.edgeLen - 67.95) < 1.0);
  const leftNear = st0Wins.some((w) => w.u1 > 29.0 && w.u1 <= 32.0);
  const rightNear = st0Wins.some((w) => w.u0 >= 36.0 && w.u0 < 38.8);
  assert.ok(leftNear, 'expected ground-floor neighbour window directly left of Informatik entrance');
  assert.ok(rightNear, 'expected ground-floor neighbour window directly right of Informatik entrance');
});

test('terrain-following ramp sits cleanly above sloping ground without burying or floating', () => {
  const baseCard = loadCard('allmandring-26e');
  const card = structuredClone(baseCard);
  card.entrances[0].ramp = { value: { length: 6.0, width: 4.0 }, status: 'confirmed' };
  // Ground rises 1.2 m in front of the south door (+Z)
  const groundAt = (_lx, lz) => (lz > 6 ? (lz - 6) * 0.2 : 0);
  const lod2 = {
    id: 'SYNTH_RAMP_SLOPE',
    baseY: 0,
    topY: 13.5,
    worldPosition: [0, 0, 0],
    outerRing: [[-10, -6], [-10, 6], [10, 6], [10, -6]],
    holes: [],
    groundAt,
  };
  const res = generateBuilding(card, lod2);
  const concretePart = res.near.parts.find((p) => p.material === 'concrete');
  assert.ok(concretePart, 'expected concrete ramp geometry');
  // Outer ramp tip at z = 12 has groundAt(0, 12) = 1.2 m -> ramp deck vertices near z=12 must be >= 1.25 m
  let maxOuterY = -Infinity, minOuterY = Infinity;
  for (let i = 0; i < concretePart.position.length; i += 3) {
    const y = concretePart.position[i + 1], z = concretePart.position[i + 2];
    if (z > 11.5) {
      if (y > maxOuterY) maxOuterY = y;
      if (y < minOuterY) minOuterY = y;
    }
  }
  assert.ok(maxOuterY >= 1.25, `ramp outer deck (${maxOuterY}) should sit above rising terrain (1.2 m)`);
  assert.ok(minOuterY <= 0.6, `ramp skirt (${minOuterY}) should extend below terrain so it never floats`);
});

test('strict card validator rejects windows crossing floor bands, leaving walls, or overlapping doors', () => {
  const base = loadCard('allmandring-26e');
  const mutate = (fn) => {
    const c = structuredClone(base);
    fn(c);
    return validateCard(c);
  };
  // Window head crossing floor band (storey 2.64 m, band 0.1 m -> max head ~2.59 m)
  let r = mutate((c) => { c.faces.north.pattern.head.value = 2.95; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('crosses floor band')));

  // Entrance leaving the wall
  r = mutate((c) => { c.entrances[0].position.value = 0.94; c.entrances[0].width.value = 6.0; });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('leaves the south wall')));

  // Window exception explicitly overlapping an entrance on storey 0
  r = mutate((c) => {
    c.faces.south.exceptions = [{ bays: [3, 3], storeys: [0], windowType: 'punched', status: 'estimated' }];
  });
  assert.equal(r.valid, false);
  assert.ok(r.errors.some((e) => e.includes('overlaps entrances[0]')));
});

test('presets and series inheritance resolve and validate cleanly', () => {
  assert.deepEqual(PRESET_NAMES, ['dormitory_plaster', 'institute_ribbon', 'punched_concrete', 'metal_panel']);
  // Card using preset 'punched_concrete' (hdm-wuerfel) validates and builds
  const hdm = loadCard('hdm-wuerfel');
  const v = validateCard(hdm);
  assert.equal(v.valid, true, `hdm-wuerfel errors: ${v.errors.join('; ')}`);
  // Unknown preset fails clearly
  const badPreset = { ...structuredClone(hdm), preset: 'nonexistent_style' };
  assert.equal(validateCard(badPreset).valid, false);
  // Series sibling overriding Allmandring 26E with only 4 fields!
  const parent = loadCard('allmandring-26e');
  const sibling = {
    schema: 'building-card/0.1',
    id: 'allmandring-26f',
    name: { value: 'Allmandring IV — Haus 26F', status: 'confirmed' },
    address: { value: 'Allmandring 26F, 70569 Stuttgart', status: 'confirmed' },
    lod2Ids: { value: ['DEBW_522oh00001v'], status: 'confirmed' },
  };
  const resolved = resolveCard(sibling, { baseCard: parent });
  assert.equal(validateCard(resolved).valid, true);
  assert.equal(resolved.wall.colour.value, '#d9c8ae');
  assert.equal(resolved.faces.north.bays.value, 7);
});

test('draft-card.mjs produces a valid starter card without inventing confirmed values', () => {
  const out = execFileSync(process.execPath, [path.join(here, 'scripts/draft-card.mjs'), 'DEBW_522oh00001v'], {
    encoding: 'utf8',
  });
  const drafted = JSON.parse(out);
  const v = validateCard(drafted);
  assert.equal(v.valid, true, `draft card errors: ${v.errors.join('; ')}`);
  assert.equal(drafted.storeys.count.status, 'estimated');
  assert.equal(drafted.faces.north.pattern.shading.status, 'not_found');
  assert.equal(drafted.lod2Ids.value[0], 'DEBW_522oh00001v');
});

test('punched facade suppresses narrow slit window beside entrance (Allmandring 26E)', () => {
  const res = generateBuilding(loadCard('allmandring-26e'), lod2Inputs['allmandring-26e']);
  // Every punched window on the 25 m long south face must be full-width (>= 1.8 m), never a narrow slit!
  const longFaceWins = res._debug.windows.filter((w) => w.edgeLen > 20);
  assert.ok(longFaceWins.length >= 20, 'expected >= 20 windows on long faces of 26E');
  for (const w of longFaceWins) {
    assert.ok(w.u1 - w.u0 >= 1.8, `unexpected narrow slit window (${(w.u1 - w.u0).toFixed(2)} m) on Allmandring 26E`);
  }
});

test('mergeAdjacent merges contiguous punched windows into wide groups (HdM Wuerfel)', () => {
  const res = generateBuilding(loadCard('hdm-wuerfel'), lod2Inputs['hdm-wuerfel']);
  assert.equal(res.stats.withinBudget, true);
  // Wide grouped windows on the upper storeys should span > 6 m continuously
  const wideGroups = res._debug.windows.filter((w) => w.u1 - w.u0 > 6.5);
  assert.ok(wideGroups.length >= 4, `expected >= 4 merged wide window groups on HdM Wuerfel, got ${wideGroups.length}`);
});

test('painted entrance numbers use near wall geometry and support either side and colour', () => {
  const card = loadCard('allmandring-26e');
  const lod2 = lod2Inputs[card.id];
  const bareCard = structuredClone(card);
  delete bareCard.entrances[0].paintedNumber;
  const bare = generateBuilding(bareCard, lod2);
  const yellow = generateBuilding(card, lod2);
  const mark = card.entrances[0].paintedNumber;
  mark.text.value = '26H';
  mark.colour.value = '#b75980';
  mark.side.value = 'right';
  mark.letterHeight.value = 0.2;
  mark.jambGap.value = 0.04;
  const pink = generateBuilding(card, lod2);

  const paintCenters = [yellow, pink].map((building, i) => {
    assert.ok(building.stats.withinBudget);
    assert.ok(building.near.triangles > bare.near.triangles);
    assert.equal(building.near.drawCalls, bare.near.drawCalls);
    assert.deepEqual(packToGlb('far', building.far), packToGlb('far', bare.far));
    const material = card.wall.material.value;
    const wall = building.near.parts.find((part) => part.material === material);
    const colour = computeMaterialTint(material, i === 0 ? '#d8af1e' : mark.colour.value);
    const paint = [];
    for (let vertex = 0; vertex < wall.color.length / 4; vertex++) {
      if (colour.every((channel, c) => Math.abs(wall.color[vertex * 4 + c] - channel) < 1e-6)) {
        paint.push(wall.position[vertex * 3]);
      }
    }
    assert.ok(paint.length > 10, 'expected explicit paint-coloured glyph vertices');
    return paint.reduce((sum, x) => sum + x, 0) / paint.length;
  });
  assert.ok(paintCenters[1] > paintCenters[0] + 5, 'viewer-right moves paint across the entrance');
  mark.text.value = '26h';
  assert.ok(validateCard(card).errors.some((error) => error.includes('paintedNumber.text')));
});

test('camera-fit solver recovers exact pose to < 1 px and flags poor fits clearly', () => {
  const trueCam = { eye: [-30, 8, 25], yaw: -0.8, pitch: -0.1, roll: 0.05, fov: 55, k1: 0 };
  const pts3d = [
    [-10, 0, -10], [10, 0, -10], [10, 15, -10], [-10, 15, -10],
    [-10, 0, 10], [10, 0, 10], [10, 15, 10], [-10, 15, 10],
  ];
  const correspondences = pts3d.map((w) => {
    const [u, v] = projectPoint(trueCam, w, 1024, 768);
    return { world: w, image: [u, v] };
  });
  const fit = fitCameraFromCorrespondences({
    width: 1024,
    height: 768,
    correspondences,
    initial: { eye: [-24, 11, 20], yaw: -0.65, pitch: 0.0, roll: 0.0, fov: 62 },
  });
  assert.equal(fit.ok, true, `expected good fit, got warning: ${fit.warning}`);
  assert.ok(fit.rmsPx < 0.5, `expected < 0.5 px RMS, got ${fit.rmsPx}`);

  // Corrupt one point by 200 px -> must flag ok=false with clear warning!
  const badCorr = structuredClone(correspondences);
  badCorr[0].image[0] += 200;
  const badFit = fitCameraFromCorrespondences({
    width: 1024,
    height: 768,
    correspondences: badCorr,
    initial: trueCam,
    maxRmsPx: 12,
  });
  assert.equal(badFit.ok, false);
  assert.ok(badFit.warning && badFit.warning.includes('Poor camera fit'));
});

test('likeness checks separate exposure from chroma mismatch and evaluate window alignment', () => {
  // Same hue/chroma at 1.25x brighter exposure -> exposure-adjusted delta should be ~0 and pass!
  const colGood = evaluateWallColourLikeness(
    [[225, 220, 212], [230, 224, 216]],
    [[180, 176, 170], [184, 179, 173]],
  );
  assert.equal(colGood.ok, true);
  assert.ok(colGood.exposureAdjustedDeltaRgb < 2);

  // Warm beige vs cold blue -> fails even after exposure compensation!
  const colBad = evaluateWallColourLikeness(
    [[220, 200, 175]],
    [[120, 160, 210]],
  );
  assert.equal(colBad.ok, false);

  // Window likeness on Informatik fitted camera
  const infoCard = loadCard('informatik');
  const infoBuilt = generateBuilding(infoCard, lod2Inputs.informatik);
  const wLike = evaluateWindowLikeness(infoBuilt, infoCard.photoFit, infoCard.photoFit.width, infoCard.photoFit.height, infoCard.photoFit.windowBoxes);
  assert.ok(wLike.projectedVisible > 10, 'expected > 10 visible projected windows');
  assert.ok(wLike.meanIoU > 0.75, 'expected marked Informatik windows to align');

  // At depth 10 and FOV 90, this ribbon projects to [25, 45, 75, 55].
  const camera = { eye: [0, 0, 10], yaw: 0, pitch: 0, roll: 0, fov: 90 };
  const ribbon = { _debug: { windows: [{
    corners: [[-5, 1, 0], [5, 1, 0], [5, -1, 0], [-5, -1, 0]],
    normal: [0, 0, 1],
    type: 'band',
  }] } };
  const bands = evaluateWindowLikeness(ribbon, camera, 100, 100, [
    { box: [35, 45, 55, 55], bandSegment: true },
  ]);
  assert.equal(bands.meanIoU, 1);
  assert.equal(bands.matchedCount, 1);
});
