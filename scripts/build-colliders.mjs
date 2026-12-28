#!/usr/bin/env node
/**
 * Deterministically builds static building wall/footprint colliders and outer
 * loaded-world perimeter data from the 19 pilot chunks in
 * `experiments/campus/fixtures/pilot/`.
 *
 * Output: `assets/world/colliders.json` (<= 300 kB, deterministic).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const PILOT_DIR = path.join(REPO_ROOT, 'experiments', 'campus', 'fixtures', 'pilot');
const OUTPUT_PATH = path.join(REPO_ROOT, 'assets', 'world', 'colliders.json');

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

/**
 * Clean a 3D flat ring [x,y,z,...] into 2D world [x,z] vertices rounded to 1 cm,
 * removing consecutive duplicates and closing duplicate vertex.
 */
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

/**
 * Remove nearly collinear intermediate vertices from a closed ring.
 */
function simplifyClosedRing(pts, eps = COLLINEAR_EPS_M) {
  if (pts.length <= 3) return pts;
  let current = pts;
  let changed = true;
  while (changed && current.length > 3) {
    changed = false;
    const nextPts = [];
    const n = current.length;
    for (let i = 0; i < n; i++) {
      const prev = current[(i - 1 + n) % n];
      const curr = current[i];
      const next = current[(i + 1) % n];
      const dx = next[0] - prev[0];
      const dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz);
      if (len < 1e-6) {
        changed = true;
        continue;
      }
      const dist = Math.abs((curr[0] - prev[0]) * dz - (curr[1] - prev[1]) * dx) / len;
      if (dist <= eps) {
        changed = true;
        continue;
      }
      nextPts.push(curr);
    }
    if (nextPts.length < 3) break;
    current = nextPts;
  }
  return current;
}

/**
 * Remove nearly collinear intermediate vertices from an open polyline.
 */
function simplifyOpenPolyline(pts, eps = COLLINEAR_EPS_M) {
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = pts[i];
    const next = pts[i + 1];
    const dx = next[0] - prev[0];
    const dz = next[1] - prev[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const dist = Math.abs((curr[0] - prev[0]) * dz - (curr[1] - prev[1]) * dx) / len;
    if (dist > eps) {
      out.push(curr);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

/**
 * Clip a 2D segment (A -> B) to exclude all portions within `halfWidth` of `polyline`.
 * Uses fine sampling (0.1 m) + binary search refinement at transitions.
 */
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

/**
 * Chain undirected segments belonging to one building into compact closed/open
 * polylines and simplify collinear interior vertices.
 * Returns array of `[closedFlag, x0, z0, x1, z1, ...]`.
 */
function chainSegmentsToPolylines(segments) {
  if (segments.length === 0) return [];

  // Build adjacency list from endpoint key -> incident edge indices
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

  // Walk from a starting edge forward along degree-2 chains
  const traceChain = (startEdge, reverseStart) => {
    used[startEdge] = 1;
    const [ax, az, bx, bz] = segments[startEdge];
    const pts = reverseStart ? [[bx, bz], [ax, az]] : [[ax, az], [bx, bz]];

    // Extend forward
    while (true) {
      const tip = pts[pts.length - 1];
      const tipKey = pointKey(tip[0], tip[1]);
      const inc = adj.get(tipKey);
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

    // Extend backward from pts[0] if not closed
    const first = pts[0];
    const last = pts[pts.length - 1];
    const isClosed = first[0] === last[0] && first[1] === last[1];
    if (!isClosed) {
      pts.reverse();
      while (true) {
        const tip = pts[pts.length - 1];
        const tipKey = pointKey(tip[0], tip[1]);
        const inc = adj.get(tipKey);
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

  // First trace open chains starting from degree != 2 vertices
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

  // Then trace remaining closed loops
  for (let i = 0; i < segments.length; i++) {
    if (used[i]) continue;
    traceChain(i, false);
  }

  return polylines;
}

/**
 * Compute outer perimeter edges of the union of manifest tiles.
 */
function buildTilePerimeter(chunks, chunkSize) {
  const tiles = chunks
    .map((c) => [c.worldPosition[0], c.worldPosition[2]])
    .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));

  const tileSet = new Set(tiles.map(([x, z]) => `${x},${z}`));
  const rawEdges = [];

  for (const [x, z] of tiles) {
    // North edge (z)
    if (!tileSet.has(`${x},${z - chunkSize}`)) {
      rawEdges.push([x, z, x + chunkSize, z]);
    }
    // South edge (z + chunkSize)
    if (!tileSet.has(`${x},${z + chunkSize}`)) {
      rawEdges.push([x + chunkSize, z + chunkSize, x, z + chunkSize]);
    }
    // West edge (x)
    if (!tileSet.has(`${x - chunkSize},${z}`)) {
      rawEdges.push([x, z + chunkSize, x, z]);
    }
    // East edge (x + chunkSize)
    if (!tileSet.has(`${x + chunkSize},${z}`)) {
      rawEdges.push([x + chunkSize, z, x + chunkSize, z + chunkSize]);
    }
  }

  // Merge collinear contiguous horizontal/vertical perimeter edges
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

/**
 * Extract the contiguous portion of `loopXZ` within `marginM` of a building's bbox.
 */
function extractLocalCorridorCenterline(loopXZ, bbox, marginM = 40) {
  const minX = bbox.minX - marginM;
  const maxX = bbox.maxX + marginM;
  const minZ = bbox.minZ - marginM;
  const maxZ = bbox.maxZ + marginM;

  const inside = loopXZ.map(
    ([x, z]) => x >= minX && x <= maxX && z >= minZ && z <= maxZ,
  );

  // Include 1 vertex of context on each side of the contiguous run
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

export function buildCollidersData(pilotDir = PILOT_DIR) {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(pilotDir, 'manifest.json'), 'utf8'),
  );
  const route = JSON.parse(
    fs.readFileSync(path.join(pilotDir, 'route.json'), 'utf8'),
  );

  const loopXZ = route.loop.map((p) => [p[0], p[2]]);
  const passThroughById = new Map();
  for (const spec of route.passThrough ?? []) {
    passThroughById.set(spec.buildingId, spec);
  }

  const sortedChunks = [...manifest.chunks].sort((a, b) =>
    a.id.localeCompare(b.id),
  );

  // Collect all buildings deterministically across chunks
  const buildingRecords = [];
  for (const chunk of sortedChunks) {
    const bFile = JSON.parse(
      fs.readFileSync(path.join(pilotDir, chunk.buildings.file), 'utf8'),
    );
    const [wx, , wz] = chunk.worldPosition;
    const sortedBuildings = [...bFile.buildings].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    for (const b of sortedBuildings) {
      buildingRecords.push({ b, wx, wz });
    }
  }

  // Deduplicate/sort building IDs for compact index table
  const idList = [...new Set(buildingRecords.map((r) => r.b.id))].sort((a, b) =>
    a.localeCompare(b),
  );
  const idToIdx = new Map(idList.map((id, i) => [id, i]));

  const corridors = [];
  const corridorIndexByBuildingId = new Map();

  const footprints = [];
  const segments = [];
  let totalSegmentCount = 0;
  let clippedPassThroughSegments = 0;

  for (const { b, wx, wz } of buildingRecords) {
    const idIdx = idToIdx.get(b.id);
    const passSpec = passThroughById.get(b.id) ?? null;

    // Collect ground surfaces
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

        // Record edges before simplification so shared interior edges match exactly
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const d = pts[(i + 1) % pts.length];
          if (Math.hypot(d[0] - a[0], d[1] - a[1]) < MIN_SEG_LEN_M) continue;
          const k = undirectedEdgeKey(a[0], a[1], d[0], d[1]);
          edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
          rawBuildingEdges.push([k, a[0], a[1], d[0], d[1]]);
        }

        // Simplify ring for footprint storage
        const simplified = simplifyClosedRing(pts);
        const flat = [];
        for (const [x, z] of simplified) flat.push(x, z);
        fpRings.push(flat);
      }

      if (fpRings.length > 0) {
        buildingFootprintRings.push(fpRings);
      }
    }

    let corridorIdx = -1;
    if (passSpec) {
      if (!corridorIndexByBuildingId.has(b.id)) {
        const localCenterline = extractLocalCorridorCenterline(loopXZ, bbox, 40);
        corridorIdx = corridors.length;
        corridorIndexByBuildingId.set(b.id, corridorIdx);
        corridors.push({
          buildingId: b.id,
          halfWidthM: passSpec.corridorHalfWidthM,
          assumedClearanceM: passSpec.assumedClearanceM,
          centerline: localCenterline,
        });
      } else {
        corridorIdx = corridorIndexByBuildingId.get(b.id);
      }
    }

    for (const fpRings of buildingFootprintRings) {
      if (corridorIdx >= 0) {
        footprints.push([idIdx, fpRings, corridorIdx]);
      } else {
        footprints.push([idIdx, fpRings]);
      }
    }

    // Keep exterior (non-shared) edges only
    const seenKeys = new Set();
    let keptEdges = [];
    for (const [k, ax, az, bx, bz] of rawBuildingEdges) {
      if ((edgeCounts.get(k) ?? 0) > 1) continue;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      keptEdges.push([ax, az, bx, bz]);
    }

    // Clip pass-through building edges against the road corridor
    if (passSpec) {
      const clipRadius = passSpec.corridorHalfWidthM + CLIP_EPS_M;
      const clipped = [];
      for (const [ax, az, bx, bz] of keptEdges) {
        const pieces = clipSegmentOutsideCorridor(
          ax,
          az,
          bx,
          bz,
          loopXZ,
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

    // Chain into compact polylines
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
  const { data, stats } = buildCollidersData();
  const json = JSON.stringify(data) + '\n';
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, json, 'utf8');
  const bytes = Buffer.byteLength(json, 'utf8');
  console.log(
    `Built ${path.relative(REPO_ROOT, OUTPUT_PATH)} (${bytes} bytes / ${(bytes / 1024).toFixed(1)} KiB)`,
  );
  console.log('Stats:', JSON.stringify(stats));
  if (bytes > 300 * 1024) {
    console.error(`ERROR: colliders.json exceeds 300 KiB budget (${bytes} bytes)`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
