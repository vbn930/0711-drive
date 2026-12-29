// Shared Node utilities for draft-card.mjs, make-building.mjs, make-all.mjs, and build-glbs.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractLod2Building } from '../src/lod2-extract.js';
import { resolveCard } from '../src/presets.js';

export const GEN_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const REPO_ROOT = path.resolve(GEN_ROOT, '../..');

let _campusCache = null;
export function loadCampusData() {
  if (_campusCache) return _campusCache;
  const manifestPath = path.join(REPO_ROOT, 'assets/world/campus/manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const heightsBin = fs.readFileSync(path.join(REPO_ROOT, 'assets/world/campus/heights.bin'));
  let landmarks = [];
  const lmPath = path.join(REPO_ROOT, 'assets/world/campus/landmarks.json');
  if (fs.existsSync(lmPath)) landmarks = JSON.parse(fs.readFileSync(lmPath, 'utf8')).landmarks || [];

  function worldHeightAt(wx, wz) {
    for (const c of manifest.chunks) {
      const lx = wx - c.worldPosition[0];
      const lz = wz - c.worldPosition[2];
      if (lx >= 0 && lx <= 250 && lz >= 0 && lz <= 250) {
        const t = c.terrain;
        const fx = lx / t.spacing;
        const fz = lz / t.spacing;
        const ix = Math.min(t.width - 2, Math.max(0, Math.floor(fx)));
        const iz = Math.min(t.height - 2, Math.max(0, Math.floor(fz)));
        const tx = fx - ix;
        const tz = fz - iz;
        const get = (x, z) => heightsBin.readInt16LE(t.byteOffset + (z * t.width + x) * 2) * t.scale + t.offset;
        const h00 = get(ix, iz), h10 = get(ix + 1, iz), h01 = get(ix, iz + 1), h11 = get(ix + 1, iz + 1);
        return (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
      }
    }
    return NaN;
  }

  function findLod2(lod2Id) {
    for (const c of manifest.chunks) {
      if (!c.buildings.count) continue;
      const bData = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'assets/world/campus', c.buildings.file), 'utf8'));
      const found = bData.buildings.find((b) => b.id === lod2Id);
      if (found) return { building: found, chunk: c };
    }
    throw new Error(`LoD2 building ${lod2Id} not found in assets/world/campus/`);
  }

  _campusCache = { manifest, heightsBin, landmarks, worldHeightAt, findLod2 };
  return _campusCache;
}

/** Load a card JSON file and resolve any `extends` series parent + `preset`. */
export function loadAndResolveCard(cardPath) {
  const abs = path.resolve(cardPath);
  const rawText = fs.readFileSync(abs, 'utf8');
  const raw = JSON.parse(rawText);
  let baseCard = null;
  if (typeof raw.extends === 'string' && raw.extends.trim()) {
    const parentPath = path.resolve(path.dirname(abs), raw.extends);
    if (!fs.existsSync(parentPath)) throw new Error(`extends: parent card not found at ${parentPath}`);
    baseCard = loadAndResolveCard(parentPath).card;
  }
  const card = resolveCard(raw, { baseCard });
  return { raw, rawText, card, baseCard, absPath: abs };
}

/** Extract LoD2 input for either a real campus LoD2 ID or a SYNTH_* test ID. */
export function getLod2ForCard(card) {
  if (card.lod2Ids.value.length !== 1) throw new Error(`Card ${card.id}: multiple LoD2 IDs are unsupported; refusing partial generation`);
  const lod2Id = card.lod2Ids.value[0];
  if (lod2Id.startsWith('SYNTH_')) {
    return {
      lod2: {
        id: lod2Id,
        addresses: [card.address.value],
        baseY: 0,
        topY: 14.6,
        worldPosition: [0, 0, 0],
        outerRing: [[-13, -9], [-13, 12], [13, 12], [13, -9]],
        holes: [],
        groundSamples: null,
      },
      chunkId: 'synthetic',
    };
  }
  const { findLod2, worldHeightAt } = loadCampusData();
  const { building, chunk } = findLod2(lod2Id);
  const lod2 = extractLod2Building(building, chunk.worldPosition, worldHeightAt);
  return { lod2, chunkId: chunk.id, building, chunk };
}

/** Single-sided Möller-Trumbore ray-triangle intersection (front faces only). */
function intersectFrontTri(orig, dir, v0, v1, v2) {
  const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
  const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
  const px = dir[1] * e2z - dir[2] * e2y;
  const py = dir[2] * e2x - dir[0] * e2z;
  const pz = dir[0] * e2y - dir[1] * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (det <= 1e-8) return -1;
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

/** Check geometric winding + 3D front-face raycast watertightness on a generated building. */
export function checkWatertight(built) {
  let inverted = 0;
  const tris = [];
  for (const part of [...built.near.parts, ...built.far.parts]) {
    const p = part.position, n = part.normal, idx = part.index;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t] * 3, i1 = idx[t + 1] * 3, i2 = idx[t + 2] * 3;
      const ax = p[i1] - p[i0], ay = p[i1 + 1] - p[i0 + 1], az = p[i1 + 2] - p[i0 + 2];
      const bx = p[i2] - p[i0], by = p[i2 + 1] - p[i0 + 1], bz = p[i2 + 2] - p[i0 + 2];
      const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
      if (cx * n[i0] + cy * n[i0 + 1] + cz * n[i0 + 2] <= 0) inverted++;
    }
  }
  for (const part of built.near.parts) {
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
  const ring = built._debug.outerRing;
  const st = built._debug.storeys;
  const minY = st[0].y0 + 0.8;
  const maxY = st[st.length - 1].y1 - 0.5;
  let totalRays = 0, misses = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const tx = dx / len, tz = dz / len, nx = -tz, nz = tx;
    const samples = len >= 3 ? 10 : Math.max(1, Math.ceil(len / 0.75));
    const inset = Math.min(0.2, len * 0.25);
    for (let hi = 0; hi < samples; hi++) {
      const u = ((hi + 0.5) / samples) * (len - 2 * inset) + inset;
      const px = a[0] + tx * u, pz = a[1] + tz * u;
      for (let vi = 0; vi < 3; vi++) {
        const py = minY + ((vi + 0.5) / 3) * (maxY - minY);
        for (const yaw of [0, 0.42, -0.42]) {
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
          if (hitDist > 12.0) misses++;
        }
      }
    }
  }
  return { ok: inverted === 0 && misses === 0 && totalRays > 0, inverted, misses, totalRays };
}

export const KOREAN_NAMES = {
  informatik: '정보학과 (Informatik, U38)',
  eti2: '전자정보공학관 ETI II (PWR 47)',
  'allmandring-26e': '알만트링 IV 기숙사 26E',
  'hdm-wuerfel': '미디어대학 별관 HdM Würfel (Nobelstr. 10a)',
  'overhang-test': '필로티 돌출 시험 건물',
};
