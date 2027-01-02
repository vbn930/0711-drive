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
import {simplifyRing} from '../src/mesh-builder.js';
import { PRESET_NAMES, resolveCard } from '../src/presets.js';
import { execFileSync } from 'node:child_process';

const here = fileURLToPath(new URL('..', import.meta.url));
import {trialIds,allIds,loadCard,lodFor,syntheticFixture,syntheticRect} from './fixtures.mjs';
const lod2Inputs=Object.fromEntries(allIds.map(id=>[id,lodFor(id)]));

test('validator accepts all three real campus building cards', () => {
  for (const id of trialIds) {
    const res = validateCard(loadCard(id));
    assert.equal(res.valid, true, `${id} errors: ${res.errors.join('; ')}`);
    assert.ok(res.stats.confirmed > 0, `${id} should have confirmed fields`);
  }
});

test('validator rejects bad cards with clear error messages', () => {
  const base = syntheticFixture();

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

for (const id of allIds) test(id+' generator near and far are deterministic byte-for-byte', () => {
  const a=generateBuilding(loadCard(id),lodFor(id));
  const b=generateBuilding(loadCard(id),lodFor(id));
  for (const level of ['near','far']) {
    assert.equal(a[level].triangles,b[level].triangles);
    assert.deepEqual(packToGlb(id+'-'+level,a[level]),packToGlb(id+'-'+level,b[level]));
  }
});
test('all three campus buildings stay within triangle/draw-call budgets and use only shared materials', () => {
  for (const id of trialIds) {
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
  for (const id of trialIds) {
    const res = generateBuilding(loadCard(id), lod2Inputs[id]);
    assert.ok(res._debug.windows.length > 0, `${id} should have windows`);
    for (const w of res._debug.windows) {
      assert.ok(w.u0 >= 0 && w.u1 <= w.edgeLen + 1e-4 && w.u1 > w.u0, `${id} window u out of wall: ${JSON.stringify(w)}`);
      assert.ok(w.y0 >= w.wallY0 && w.y1 <= w.wallY1 + 1e-4 && w.y1 > w.y0, `${id} window y out of wall: ${JSON.stringify(w)}`);
    }
  }
});

test('walls are closed vertically with no uncovered gaps and no degenerate triangles', () => {
  for (const id of trialIds) {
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
  const card = syntheticFixture();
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
  const card = syntheticFixture();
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
  for (const id of allIds) {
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
  for (const id of allIds) {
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
  const card=syntheticFixture();
  card.entrances[0].width.value=3.0;
  const res=generateBuilding(card,syntheticRect);
  const win=res._debug.windows.filter(w=>w.face==='south'&&w.storey===0);
  assert.ok(win.some(w=>w.u1>8&&w.u1<=11.0+1e-4),'left window directly next to entrance');
  assert.ok(win.some(w=>w.u0>=14.0-1e-4&&w.u0<17),'right window directly next to entrance');
});
test('terrain-following ramp sits cleanly above sloping ground without burying or floating', () => {
  const baseCard = syntheticFixture();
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
  const base = syntheticFixture();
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
  const hdm=JSON.parse(execFileSync(process.execPath,[path.join(here,'scripts/draft-card.mjs'),'DEBW_5221000Qz2r','--preset','punched_concrete'],{encoding:'utf8'}));
  const v = validateCard(hdm);
  assert.equal(v.valid, true, `hdm-wuerfel errors: ${v.errors.join('; ')}`);
  // Unknown preset fails clearly
  const badPreset = { ...structuredClone(hdm), preset: 'nonexistent_style' };
  assert.equal(validateCard(badPreset).valid, false);
  // Series sibling overriding Allmandring 26E with only 4 fields!
  const parent = syntheticFixture();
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

test('punched facade suppresses narrow slit window beside entrance (synthetic box)', () => {
  const res=generateBuilding(syntheticFixture(),syntheticRect);
  const longFaceWins=res._debug.windows.filter(w=>w.edgeLen>20);
  assert.ok(longFaceWins.length>=20);
  for(const w of longFaceWins) assert.ok(w.u1-w.u0>=1.8,`unexpected narrow slit ${w.u1-w.u0}m`);
});
test('mergeAdjacent merges contiguous punched windows into wide groups (synthetic box)', () => {
  const c=syntheticFixture();
  c.entrances=[];
  for(const f of Object.values(c.faces)){f.pattern.widthShare.value=.95;f.pattern.mergeAdjacent={value:true,status:'estimated'};}
  const res=generateBuilding(c,syntheticRect);
  assert.equal(res.stats.withinBudget,true);
  const wide=res._debug.windows.filter(w=>w.u1-w.u0>6.5);
  assert.ok(wide.length>=4,`expected >=4 wide groups, got ${wide.length}`);
});
test('painted entrance numbers use near wall geometry and support either side and colour', () => {
  const card = syntheticFixture();
  const lod2 = syntheticRect;
  const f=value=>({value,status:'estimated'});
  card.entrances[0].paintedNumber={text:f('26E'),colour:f('#d8af1e'),side:f('left'),heightAboveGround:f(1.95),letterHeight:f(.32),jambGap:f(.25)};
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

// Camera solver/viewer, photo frame and likeness modules from the old experimental
// branch are deliberately outside this integration import. Their old fixture
// comparisons do not run against new buildings. Active geometry checks below
// exercise current evidence and the actual generated window bounds instead.
test('derived count uses actual edge length and estimated pitch, not visible minimum',()=>{
  for(const id of trialIds){
    const c=loadCard(id),lod=lodFor(id),r=generateBuilding(c,lod);
    assert.ok(r._debug.bays.length>=4);
    // Independent edge lengths from the LoD2-derived rings, or exact
    // explicit source polygons in the multipart card.
    const rings=(c.volumes??[{outline:lod.outerRing}]).map(v=>simplifyRing(v.outline));
    const expected=rings.flatMap(ring=>ring.map((a,i)=>Math.hypot(a[0]-ring[(i+1)%ring.length][0],a[1]-ring[(i+1)%ring.length][1]))).sort((a,b)=>a-b);
    const actual=r._debug.bays.map(e=>e.lengthM).sort((a,b)=>a-b);
    assert.equal(actual.length,expected.length);
    for(let i=0;i<actual.length;i++)assert.ok(Math.abs(actual[i]-expected[i])<1e-8);

    for(const edge of r._debug.bays){
      assert.ok(edge.lengthM>0 && edge.bayWidthM>=.8);
      assert.equal(edge.count,Math.max(1,Math.round(edge.lengthM/edge.bayWidthM)),id);
      assert.ok(Math.abs(edge.count*edge.adaptedWidthM-edge.lengthM)<1e-8);
      assert.equal(edge.bayWidthM,(c.faces[edge.face]??c.faces.default).bayWidth?.value??c.faces.default?.bayWidth?.value);
    }
    const west=r._debug.bays.filter(e=>e.face==='west').sort((a,b)=>b.lengthM-a.lengthM)[0];
    const changed=structuredClone(c);
    // IFSW face inherits pattern and may inherit its estimated pitch.
    if(!changed.faces.west.bayWidth)changed.faces.west.bayWidth=structuredClone(changed.faces.default.bayWidth);
    changed.faces.west.bayWidth.value=west.bayWidthM*1.5;
    const v=generateBuilding(changed,lodFor(id))._debug.bays.find(e=>e.volume===west.volume&&e.edge===west.edge);
    assert.equal(v.count,Math.round(v.lengthM/v.bayWidthM));
    assert.notEqual(v.count,west.count,id+' pitch mutation must affect geometry');
  }
});
test('visible minimum explicitly used as total is rejected on every evidence card',()=>{
 for(const id of trialIds){
   const c=loadCard(id), minimum=c.evidence.facades.west?.visibleMinimum??3;
   c.faces.west.bays={value:Number.isInteger(minimum)?minimum:3,status:'estimated'};
   const v=validateCard(c);assert.equal(v.valid,false,id);
   assert.ok(v.errors.some(e=>/bays|visible minimum/i.test(e)),v.errors.join('; '));
 }
});
test('PWR27 upper lights lie above matching lower row, with no upper row in basement',()=>{
 const b=generateBuilding(loadCard('luftfahrt-2'),lodFor('luftfahrt-2'));const windows=b._debug.windows;
 const upper=windows.filter(w=>w.type==='upper');
 assert.ok(upper.length>=40);
 for(const u of upper){
   assert.ok(u.storey>0);const lower=windows.find(w=>w.type!=='upper'&&w.face===u.face&&w.edgeIdx===u.edgeIdx&&w.storey===u.storey&&w.bay===u.bay);
   assert.ok(lower);assert.ok(u.y0>lower.y1);assert.ok(Math.abs(u.u0-lower.u0)<1e-5&&Math.abs(u.u1-lower.u1)<1e-5);
 }
 const flat=structuredClone(loadCard('luftfahrt-2')); for(const k of ['west','east']){delete flat.faces[k].pattern.upperWindow;delete flat.faces[k].pattern.sunshadeBox;}
 const changed=generateBuilding(flat,lodFor('luftfahrt-2'));assert.equal(changed._debug.windows.filter(w=>w.type==='upper').length,0);
 assert.ok(changed.stats.nearTriangles<b.stats.nearTriangles);
});
test('10A multipart footprint has all six volumes, source ground polygons, multiple roof levels and car-height colliders',()=>{
 const c=loadCard('allmandring-10a'),l=lodFor(c.id),b=generateBuilding(c,l);
 assert.equal(c.volumes.length,6);assert.equal(b.stats.volumes,6);
 assert.equal(new Set(c.volumes.map(v=>v.topY)).size,5);
 const prisms=b.colliders.parts.filter(p=>p.kind==='prism');assert.equal(prisms.length,6);
 assert.deepEqual(prisms.map(p=>p.volumeId).sort(),c.volumes.map(v=>v.id).sort());
 assert.ok(c.volumes.every(v=>v.outline.length>=4));
});
test('IFSW window and louvre/solid modules control actual window positions and geometry',()=>{
 const card=loadCard('ifsw-43'),lod=lodFor(card.id),resolved=resolveCard(card),a=generateBuilding(card,lod);
 const sequence=resolved.faces.west.pattern.moduleSequence.value;
 assert.ok(sequence.includes('window')&&sequence.includes('solid')&&sequence.includes('louvre'));
 // Ignore the deliberately distinct portal/end glazing. On regular
 // west bays west facade uses the exact repeated module sequence.
 const regular=a._debug.windows.filter(w=>w.face==='west'&&w.bay>=8);
 assert.ok(regular.length>0);
 for(const w of regular)assert.equal(sequence[w.bay%sequence.length],'window');
 const modified=structuredClone(card);
 modified.faces.west.pattern={...structuredClone(resolved.faces.west.pattern),moduleSequence:{value:['window'],status:'estimated'}};
 const b=generateBuilding(modified,lod);
 assert.ok(b._debug.windows.filter(w=>w.face==='west').length>a._debug.windows.filter(w=>w.face==='west').length);
 assert.notDeepEqual(packToGlb('same',a.near),packToGlb('same',b.near));
});
test('10A card volume outlines exactly match decoded source ground component polygons',()=>{
 const c=loadCard('allmandring-10a'),lod=lodFor(c.id);
 assert.deepEqual(lod.worldPosition,[-569.67,0,-146.24]);
 const norm=ring=>JSON.stringify(ring.map(p=>p.map(x=>+x.toFixed(4))).sort((a,b)=>a[0]-b[0]||a[1]-b[1]));
 assert.deepEqual(c.volumes.map(v=>norm(v.outline)).sort(),lod.groundComponents.map(norm).sort());
});

test('actual production indexer preserves every expanded Float32 attribute and triangle, both LODs, all trial cards', async()=>{
 const {indexExactMesh}=await import('../src/mesh-builder.js');
 for(const id of ['ifsw-43','allmandring-10a','luftfahrt-2']){
  const c=loadCard(id),b=generateBuilding(c,lodFor(id));
  for(const name of ['near','far']){
   const got=indexExactMesh(b[name]);assert.equal(got.triangles,b[name].triangles);
   for(let p=0;p<got.parts.length;p++){
    let a=b[name].parts[p],z=got.parts[p];assert.equal(a.index.length,z.index.length);
    for(const [k,w] of [['position',3],['normal',3],['uv',2],['color',4]]){
     const x=new Uint32Array(a[k].buffer,a[k].byteOffset,a[k].length),y=new Uint32Array(z[k].buffer,z[k].byteOffset,z[k].length);
     for(let i=0;i<a.index.length;i++)for(let j=0;j<w;j++)assert.equal(x[a.index[i]*w+j],y[z.index[i]*w+j]);
    }
   }
   assert.deepEqual(packToGlb(id,got),packToGlb(id,indexExactMesh(b[name])));
  }
 }
});

test('planar estimated continuations preserve all photographed-facing edge tuples and window layout exactly',()=>{
 const faces={'ifsw-43':['west','south'],'allmandring-10a':['north','east'],'luftfahrt-2':['west','north']};
 for(const [id,visible] of Object.entries(faces)){
  const a=loadCard(id),b=structuredClone(a),lod=lodFor(id);
  for(const f of Object.values(b.faces))if(f.pattern?.plainContinuation)f.pattern.plainContinuation.value=false;
  const full=generateBuilding(b,lod,{captureEdges:true}),reduced=generateBuilding(a,lod,{captureEdges:true});
  assert.deepEqual(reduced._debug.edgeEvidence.filter(e=>visible.includes(e.face)),full._debug.edgeEvidence.filter(e=>visible.includes(e.face)),id);
  assert.deepEqual(reduced._debug.windows.filter(e=>visible.includes(e.face)),full._debug.windows.filter(e=>visible.includes(e.face)),id);
  assert.equal(reduced.stats.windows,full.stats.windows,id);
  assert.ok(reduced.stats.nearTriangles<full.stats.nearTriangles,id);
 }
});

test('photo-backed 10A plinth extends only the supported face walls, leaving openings and unseen edges unchanged',()=>{
 const card=loadCard('allmandring-10a'),baseline=structuredClone(card),lod=lodFor('allmandring-10a');
 for(const f of ['north','east'])delete baseline.faces[f].pattern.plinthHeight;
 const a=generateBuilding(card,lod,{captureEdges:true}),b=generateBuilding(baseline,lod,{captureEdges:true});
 assert.deepEqual(a._debug.windows,b._debug.windows);
 const supported=e=>['north','east'].includes(e.face);
 assert.deepEqual(a._debug.edgeEvidence.filter(e=>!supported(e)),b._debug.edgeEvidence.filter(e=>!supported(e)));
 assert.ok(a._debug.edgeEvidence.filter(supported).some((e,i)=>{
  const old=b._debug.edgeEvidence.filter(supported)[i];
  return (e.parts.find(p=>p.k==='concrete_precast')?.pos.length??0)>(old.parts.find(p=>p.k==='concrete_precast')?.pos.length??0);
 }), 'pale geometry must actually extend, not just metadata');
});
test('PWR27 photographed vertical ribs use the requested lighter color and span both tiers',()=>{
 const raw=loadCard('luftfahrt-2'),lod=lodFor('luftfahrt-2');
 const a=generateBuilding(raw,lod,{captureEdges:true}),tint=computeMaterialTint('concrete_precast',raw.faces.west.pattern.ribColour.value);
 const part=a._debug.edgeEvidence.filter(e=>e.face==='west').flatMap(e=>e.parts.filter(p=>p.k==='concrete_precast'));
 const ys=[];
 for(const p of part)for(let i=0;i<p.pos.length/3;i++)if(tint.every((v,k)=>Math.abs(p.col[i*4+k]-v)<1e-8))ys.push(p.pos[i*3+1]);
 assert.ok(ys.length>24,'multiple ribs must have actual light-colored vertices');
 assert.ok(Math.max(...ys)-Math.min(...ys)>7,'ribs must span the tier walls');
 assert.ok(tint.every((v,i)=>v>computeMaterialTint('concrete_precast',raw.wall.colour.value)[i]),'rib target must be lighter than wall');
});
