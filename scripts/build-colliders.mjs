#!/usr/bin/env node
/**
 * Deterministically builds static building wall/footprint colliders and outer
 * loaded-world perimeter data from the campus chunks in
 * `assets/world/campus/`.
 *
 * Output: `assets/world/colliders.json` (<= 650 KiB, deterministic).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseChunkBuildings } from '../src/world3d/chunkBuildingsCodec.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const CAMPUS_DIR = path.join(REPO_ROOT, 'assets', 'world', 'campus');
const OUTPUT_PATH = path.join(REPO_ROOT, 'assets', 'world', 'colliders.json');

export const MAX_COLLIDERS_BYTES = 650 * 1024;
const COLLIDERS_SCHEMA = 'campus-colliders/0.1';
const COLLINEAR_EPS_M = 0.015;
const MIN_SEG_LEN_M = 0.05;
const CLIP_EPS_M = 0.02;

function round2(v) {
  const r = Math.round(v * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function pointKey(x, z) {
  return `${x},${z}`;
}

function undirectedEdgeKey(ax, az, bx, bz) {
  const k1 = `${ax},${az}|${bx},${bz}`;
  const k2 = `${bx},${bz}|${ax},${az}`;
  return k1 < k2 ? k1 : k2;
}

function distPointToSegXZ(px, pz, ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-10) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function minDistToPolylineXZ(px, pz, polyline) {
  let best = Infinity;
  for (let i = 0; i < polyline.length - 1; i++) {
    const [ax, az] = polyline[i];
    const [bx, bz] = polyline[i + 1];
    const d = distPointToSegXZ(px, pz, ax, az, bx, bz);
    if (d < best) best = d;
  }
  return best;
}

function extractWorldRingXZ(flatRing, wx, wz) {
  const pts = [];
  for (let i = 0; i + 2 < flatRing.length; i += 3) {
    const x = round2(wx + flatRing[i]);
    const z = round2(wz + flatRing[i + 2]);
    if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
    const prev = pts[pts.length - 1];
    if (!prev || prev[0] !== x || prev[1] !== z) {
      pts.push([x, z]);
    }
  }
  while (
    pts.length > 1 &&
    pts[0][0] === pts[pts.length - 1][0] &&
    pts[0][1] === pts[pts.length - 1][1]
  ) {
    pts.pop();
  }
  return pts;
}

function rdpOpenPolyline(pts, eps = COLLINEAR_EPS_M) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop();
    if (end - start <= 1) continue;
    const [ax, az] = pts[start];
    const [bx, bz] = pts[end];
    let maxDist = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const d = distPointToSegXZ(pts[i][0], pts[i][1], ax, az, bx, bz);
      if (d > maxDist) {
        maxDist = d;
        maxIdx = i;
      }
    }
    if (maxDist > eps && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function simplifyClosedRing(pts, eps = COLLINEAR_EPS_M) {
  const n = pts.length;
  if (n <= 3) return pts;

  // Split along an approximate diameter pair (idxA, idxB) so endpoints sit on
  // extreme vertices and Ramer-Douglas-Peucker bounds error on both halves.
  let idxA = 0;
  let bestDistSq = -1;
  for (let i = 1; i < n; i++) {
    const dx = pts[i][0] - pts[0][0];
    const dz = pts[i][1] - pts[0][1];
    const d2 = dx * dx + dz * dz;
    if (d2 > bestDistSq) {
      bestDistSq = d2;
      idxA = i;
    }
  }

  let idxB = idxA;
  bestDistSq = -1;
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - pts[idxA][0];
    const dz = pts[i][1] - pts[idxA][1];
    const d2 = dx * dx + dz * dz;
    if (d2 > bestDistSq) {
      bestDistSq = d2;
      idxB = i;
    }
  }

  if (idxA === idxB) return pts.slice(0, 3);

  const chain1 = [];
  for (let i = idxA; ; i = (i + 1) % n) {
    chain1.push(pts[i]);
    if (i === idxB) break;
  }
  const chain2 = [];
  for (let i = idxB; ; i = (i + 1) % n) {
    chain2.push(pts[i]);
    if (i === idxA) break;
  }

  const s1 = rdpOpenPolyline(chain1, eps);
  const s2 = rdpOpenPolyline(chain2, eps);
  const merged = [...s1.slice(0, -1), ...s2.slice(0, -1)];
  return merged.length >= 3 ? merged : pts;
}

function simplifyOpenPolyline(pts, eps = COLLINEAR_EPS_M) {
  return rdpOpenPolyline(pts, eps);
}

function clipSegmentOutsideCorridor(ax, az, bx, bz, polyline, halfWidth) {
  const segLen = Math.hypot(bx - ax, bz - az);
  if (segLen < MIN_SEG_LEN_M) return [];

  const steps = Math.max(8, Math.ceil(segLen / 0.1));
  const isOutside = (t) => {
    const x = ax + (bx - ax) * t;
    const z = az + (bz - az) * t;
    return minDistToPolylineXZ(x, z, polyline) > halfWidth;
  };

  const refineBoundary = (tA, outA, tB) => {
    let lo = tA;
    let hi = tB;
    for (let k = 0; k < 14; k++) {
      const mid = (lo + hi) * 0.5;
      if (isOutside(mid) === outA) lo = mid;
      else hi = mid;
    }
    return outA ? lo : hi;
  };

  const intervals = [];
  let prevT = 0;
  let prevOut = isOutside(0);
  let curStart = prevOut ? 0 : null;

  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const out = isOutside(t);
    if (out !== prevOut) {
      const edgeT = refineBoundary(prevT, prevOut, t);
      if (prevOut && !out) {
        if (curStart !== null) {
          intervals.push([curStart, edgeT]);
          curStart = null;
        }
      } else if (!prevOut && out) {
        curStart = edgeT;
      }
    }
    prevT = t;
    prevOut = out;
  }
  if (curStart !== null) {
    intervals.push([curStart, 1]);
  }

  const kept = [];
  for (const [t0, t1] of intervals) {
    const x0 = round2(ax + (bx - ax) * t0);
    const z0 = round2(az + (bz - az) * t0);
    const x1 = round2(ax + (bx - ax) * t1);
    const z1 = round2(az + (bz - az) * t1);
    if (Math.hypot(x1 - x0, z1 - z0) >= MIN_SEG_LEN_M) {
      kept.push([x0, z0, x1, z1]);
    }
  }
  return kept;
}

function chainSegmentsToPolylines(segments) {
  if (segments.length === 0) return [];

  const adj = new Map();
  const addAdj = (k, idx) => {
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push(idx);
  };

  for (let i = 0; i < segments.length; i++) {
    const [ax, az, bx, bz] = segments[i];
    addAdj(pointKey(ax, az), i);
    addAdj(pointKey(bx, bz), i);
  }

  const used = new Uint8Array(segments.length);
  const polylines = [];

  const traceChain = (startEdge, reverseStart) => {
    used[startEdge] = 1;
    const [ax, az, bx, bz] = segments[startEdge];
    const pts = reverseStart ? [[bx, bz], [ax, az]] : [[ax, az], [bx, bz]];

    while (true) {
      const tip = pts[pts.length - 1];
      const inc = adj.get(pointKey(tip[0], tip[1]));
      if (!inc) break;
      let nextEdge = -1;
      for (const idx of inc) {
        if (!used[idx]) {
          nextEdge = idx;
          break;
        }
      }
      if (nextEdge === -1) break;
      used[nextEdge] = 1;
      const [eAx, eAz, eBx, eBz] = segments[nextEdge];
      if (eAx === tip[0] && eAz === tip[1]) {
        pts.push([eBx, eBz]);
      } else {
        pts.push([eAx, eAz]);
      }
    }

    const first = pts[0];
    const last = pts[pts.length - 1];
    const isClosed = first[0] === last[0] && first[1] === last[1];
    if (!isClosed) {
      pts.reverse();
      while (true) {
        const tip = pts[pts.length - 1];
        const inc = adj.get(pointKey(tip[0], tip[1]));
        if (!inc) break;
        let nextEdge = -1;
        for (const idx of inc) {
          if (!used[idx]) {
            nextEdge = idx;
            break;
          }
        }
        if (nextEdge === -1) break;
        used[nextEdge] = 1;
        const [eAx, eAz, eBx, eBz] = segments[nextEdge];
        if (eAx === tip[0] && eAz === tip[1]) {
          pts.push([eBx, eBz]);
        } else {
          pts.push([eAx, eAz]);
        }
      }
      pts.reverse();
    }

    const closed =
      pts.length >= 4 &&
      pts[0][0] === pts[pts.length - 1][0] &&
      pts[0][1] === pts[pts.length - 1][1];

    if (closed) {
      const ring = simplifyClosedRing(pts.slice(0, -1));
      if (ring.length >= 3) {
        const flat = [1];
        for (const [x, z] of ring) flat.push(x, z);
        polylines.push(flat);
      }
    } else {
      const open = simplifyOpenPolyline(pts);
      if (open.length >= 2) {
        const flat = [0];
        for (const [x, z] of open) flat.push(x, z);
        polylines.push(flat);
      }
    }
  };

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    const [ax, az, bx, bz] = segments[i];
    const degA = adj.get(pointKey(ax, az))?.length ?? 0;
    const degB = adj.get(pointKey(bx, bz))?.length ?? 0;
    if (degA !== 2) {
      traceChain(i, false);
    } else if (degB !== 2) {
      traceChain(i, true);
    }
  }

  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    traceChain(i, false);
  }

  return polylines;
}

function buildTilePerimeter(chunks, chunkSize) {
  const tiles = chunks
    .map((c) => [c.worldPosition[0], c.worldPosition[2]])
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));

  const tileSet = new Set(tiles.map(([x, z]) => `${x},${z}`));
  const rawEdges = [];

  for (const [x, z] of tiles) {
    if (!tileSet.has(`${x},${z - chunkSize}`)) {
      rawEdges.push([x, z, x + chunkSize, z]);
    }
    if (!tileSet.has(`${x},${z + chunkSize}`)) {
      rawEdges.push([x + chunkSize, z + chunkSize, x, z + chunkSize]);
    }
    if (!tileSet.has(`${x - chunkSize},${z}`)) {
      rawEdges.push([x, z + chunkSize, x, z]);
    }
    if (!tileSet.has(`${x + chunkSize},${z}`)) {
      rawEdges.push([x + chunkSize, z, x + chunkSize, z + chunkSize]);
    }
  }

  const merged = [];
  const used = new Uint8Array(rawEdges.length);
  const byStart = new Map();
  for (let i = 0; i < rawEdges.length; i++) {
    byStart.set(`${rawEdges[i][0]},${rawEdges[i][1]}`, i);
  }

  for (let i = 0; i < rawEdges.length; i++) {
    if (used[i]) continue;
    const loopPts = [];
    let cur = i;
    while (cur !== undefined && !used[cur]) {
      used[cur] = 1;
      const [ax, az, bx, bz] = rawEdges[cur];
      loopPts.push([ax, az]);
      cur = byStart.get(`${bx},${bz}`);
    }
    const simplified = simplifyClosedRing(loopPts, 0.01);
    for (let k = 0; k < simplified.length; k++) {
      const a = simplified[k];
      const b = simplified[(k + 1) % simplified.length];
      merged.push([a[0], a[1], b[0], b[1]]);
    }
  }

  merged.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3]);
  return { chunkSize, tiles, edges: merged };
}

function extractLocalCorridorCenterline(loopXZ, bbox, marginM = 40) {
  const minX = bbox.minX - marginM;
  const maxX = bbox.maxX + marginM;
  const minZ = bbox.minZ - marginM;
  const maxZ = bbox.maxZ + marginM;

  const inside = loopXZ.map(
    ([x, z]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ,
  );

  const kept = [];
  for (let i = 0; i < loopXZ.length; i++) {
    const prevIn = i > 0 && inside[i - 1];
    const nextIn = i + 1 < loopXZ.length && inside[i + 1];
    if (inside[i] || prevIn || nextIn) {
      kept.push([round2(loopXZ[i][0]), round2(loopXZ[i][1])]);
    }
  }
  return kept;
}

function ringMinDistToCorridor(flatRing, corridor) {
  let best = Infinity;
  const cl = corridor.centerline;
  for (let i = 0; i + 1 < flatRing.length; i += 2) {
    const d = minDistToPolylineXZ(flatRing[i], flatRing[i + 1], cl);
    if (d < best) best = d;
  }
  // Also check corridor vertices against ring bounding box / segments
  for (const [cx, cz] of cl) {
    const n = flatRing.length / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const d = distPointToSegXZ(
        cx,
        cz,
        flatRing[i * 2],
        flatRing[i * 2 + 1],
        flatRing[j * 2],
        flatRing[j * 2 + 1],
      );
      if (d < best) best = d;
    }
  }
  return best;
}

export function buildCollidersData(campusDir = CAMPUS_DIR) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(campusDir, 'manifest.json'), 'utf8'),
  );
  const route = JSON.parse(
    fs.readFileSync(path.join(campusDir, 'route.json'), 'utf8'),
  );

  const loopXZ = route.loop.map((p) => [p[0], p[2]]);
  const passThroughById = new Map();
  for (const spec of route.passThrough ?? []) {
    let list = passThroughById.get(spec.buildingId);
    if (!list) {
      list = [];
      passThroughById.set(spec.buildingId, list);
    }
    list.push(spec);
  }

  const sortedChunks = [...manifest.chunks].sort((a, b) =>
    a.id.localeCompare(b.id),
  );

  const buildingRecords = [];
  for (const chunk of sortedChunks) {
    const bFile = parseChunkBuildings(
      fs.readFileSync(path.join(campusDir, chunk.buildings.file), 'utf8'),
    );
    const [wx, , wz] = chunk.worldPosition;
    const sortedBuildings = [...bFile.buildings].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    for (const b of sortedBuildings) {
      buildingRecords.push({ b, wx, wz });
    }
  }

  const idList = [...new Set(buildingRecords.map((r) => r.b.id))].sort((a, b) =>
    a.localeCompare(b),
  );
  const idToIdx = new Map(idList.map((id, i) => [id, i]));

  const corridors = [];
  const corridorIndicesByBuildingId = new Map();

  const footprints = [];
  const segments = [];
  let totalSegmentCount = 0;
  let clippedPassThroughSegments = 0;

  for (const { b, wx, wz } of buildingRecords) {
    const idIdx = idToIdx.get(b.id);
    const passSpecs = passThroughById.get(b.id) ?? [];

    const edgeCounts = new Map();
    const rawBuildingEdges = [];
    const bbox = {
      minX: Infinity,
      maxX: -Infinity,
      minZ: Infinity,
      maxZ: -Infinity,
    };

    const buildingFootprintRings = [];

    for (const s of b.surfaces) {
      if (s.kind !== 'ground') continue;
      const fpRings = [];
      for (const ring of s.rings) {
        const pts = extractWorldRingXZ(ring, wx, wz);
        if (pts.length < 3) continue;

        for (const [x, z] of pts) {
          if (x < bbox.minX) bbox.minX = x;
          if (x > bbox.maxX) bbox.maxX = x;
          if (z < bbox.minZ) bbox.minZ = z;
          if (z > bbox.maxZ) bbox.maxZ = z;
        }

        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const d = pts[(i + 1) % pts.length];
          if (Math.hypot(d[0] - a[0], d[1] - a[1]) < MIN_SEG_LEN_M) continue;
          const k = undirectedEdgeKey(a[0], a[1], d[0], d[1]);
          edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
          rawBuildingEdges.push([k, a[0], a[1], d[0], d[1]]);
        }

        const simplified = simplifyClosedRing(pts);
        const flat = [];
        for (const [x, z] of simplified) flat.push(x, z);
        fpRings.push(flat);
      }

      if (fpRings.length > 0) {
        buildingFootprintRings.push(fpRings);
      }
    }

    let bCorridorIndices = [];
    if (passSpecs.length > 0) {
      if (!corridorIndicesByBuildingId.has(b.id)) {
        const indices = [];
        for (const spec of passSpecs) {
          const cl =
            Array.isArray(spec.centerline) && spec.centerline.length >= 2
              ? spec.centerline.map(([x, z]) => [round2(x), round2(z)])
              : extractLocalCorridorCenterline(loopXZ, bbox, 40);
          const idx = corridors.length;
          corridors.push({
            buildingId: b.id,
            halfWidthM: spec.corridorHalfWidthM,
            assumedClearanceM: spec.assumedClearanceM,
            centerline: cl,
          });
          indices.push(idx);
        }
        corridorIndicesByBuildingId.set(b.id, indices);
      }
      bCorridorIndices = corridorIndicesByBuildingId.get(b.id);
    }

    for (const fpRings of buildingFootprintRings) {
      if (bCorridorIndices.length === 1) {
        footprints.push([idIdx, fpRings, bCorridorIndices[0]]);
      } else if (bCorridorIndices.length > 1) {
        // Assign the nearest corridor to this specific building-part footprint ring
        let bestIdx = bCorridorIndices[0];
        let bestDist = Infinity;
        for (const cIdx of bCorridorIndices) {
          const d = ringMinDistToCorridor(fpRings[0], corridors[cIdx]);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = cIdx;
          }
        }
        footprints.push([idIdx, fpRings, bestIdx]);
      } else {
        footprints.push([idIdx, fpRings]);
      }
    }

    const seenKeys = new Set();
    let keptEdges = [];
    for (const [k, ax, az, bx, bz] of rawBuildingEdges) {
      if ((edgeCounts.get(k) ?? 0) > 1) continue;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      keptEdges.push([ax, az, bx, bz]);
    }

    // Clip pass-through building edges against every corridor belonging to this building
    for (const cIdx of bCorridorIndices) {
      const cor = corridors[cIdx];
      const clipRadius = cor.halfWidthM + CLIP_EPS_M;
      const clipped = [];
      for (const [ax, az, bx, bz] of keptEdges) {
        const pieces = clipSegmentOutsideCorridor(
          ax,
          az,
          bx,
          bz,
          cor.centerline,
          clipRadius,
        );
        if (
          pieces.length !== 1 ||
          pieces[0][0] !== ax ||
          pieces[0][1] !== az ||
          pieces[0][2] !== bx ||
          pieces[0][3] !== bz
        ) {
          clippedPassThroughSegments++;
        }
        for (const p of pieces) clipped.push(p);
      }
      keptEdges = clipped;
    }

    const chains = chainSegmentsToPolylines(keptEdges);
    for (const chain of chains) {
      const closed = chain[0] === 1;
      const vertCount = (chain.length - 1) / 2;
      totalSegmentCount += closed ? vertCount : vertCount - 1;
      segments.push([idIdx, ...chain]);
    }
  }

  const perimeter = buildTilePerimeter(sortedChunks, manifest.chunkSize);

  return {
    data: {
      schema: COLLIDERS_SCHEMA,
      ids: idList,
      corridors,
      perimeter,
      segments,
      footprints,
    },
    stats: {
      buildingCount: idList.length,
      footprintCount: footprints.length,
      polylineCount: segments.length,
      segmentCount: totalSegmentCount,
      perimeterEdgeCount: perimeter.edges.length,
      corridorCount: corridors.length,
      clippedPassThroughSegments,
    },
  };
}

function main() {
  let campusDir = CAMPUS_DIR;
  let outputPath = OUTPUT_PATH;
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--campus' && process.argv[i + 1]) {
      campusDir = path.resolve(process.argv[++i]);
    } else if (process.argv[i] === '--out' && process.argv[i + 1]) {
      outputPath = path.resolve(process.argv[++i]);
    }
  }
  const { data, stats } = buildCollidersData(campusDir);
  const json = JSON.stringify(data) + '\n';
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, json, 'utf8');
  const bytes = Buffer.byteLength(json, 'utf8');
  console.log(
    `Built ${path.relative(REPO_ROOT, outputPath)} (${bytes} bytes / ${(bytes / 1024).toFixed(1)} KiB)`,
  );
  console.log('Stats:', JSON.stringify(stats));
  if (bytes > MAX_COLLIDERS_BYTES) {
    console.error(
      `ERROR: colliders.json exceeds ${MAX_COLLIDERS_BYTES / 1024} KiB budget (${bytes} bytes)`,
    );
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
