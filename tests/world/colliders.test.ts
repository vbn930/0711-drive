import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Node-only input discovery helper is plain ESM
import { rawOsmAvailable } from '../helpers/rawOsm.mjs';
import type { SegmentCollider } from '../../src/contracts/world.ts';
import { WORLD_CHUNK_COUNT, WORLD_SEAM_COUNT } from '../../src/world/worldBounds.ts';
import {
  decodeHeightsPackI16,
  int16GridToRawBytes,
  parseChunkBuildings,
  parseCollidersFile,
  validateCollidersFile,
} from '../../src/world3d/index.ts';
// @ts-expect-error build scripts are plain ESM .mjs without .d.ts
import { buildCollidersData, MAX_COLLIDERS_BYTES } from '../../scripts/build-colliders.mjs';
// @ts-expect-error build scripts are plain ESM .mjs without .d.ts
import { buildRoads, MAX_ROADS_BYTES, ROADS_SCHEMA } from '../../scripts/build-roads.mjs';

const REPO_ROOT = path.resolve('.');
const CAMPUS_DIR = path.join(REPO_ROOT, 'assets', 'world', 'campus');
const COLLIDERS_PATH = path.join(REPO_ROOT, 'assets', 'world', 'colliders.json');
const ROADS_PATH = path.join(REPO_ROOT, 'assets', 'world', 'roads.json');
const OSM_SOURCE_PATH = path.join(REPO_ROOT, 'data', 'osm', 'SOURCE.json');

interface CampusManifest {
  schema: string;
  chunkSize: number;
  license: string;
  attribution: string[];
  sources: Record<string, { url: string; sha256: string }>;
  heightsPack: {
    file: string;
    encoding: string;
    chunkCount: number;
    gridWidth: number;
    gridHeight: number;
    spacing: number;
    scale: number;
    offset: number;
    chunkOrder: string[];
    bytes: number;
    sha256: string;
  };
  chunks: Array<{
    id: string;
    ix: number;
    iy: number;
    worldPosition: [number, number, number];
    terrain: { file: string; byteOffset: number; bytes: number; sha256: string; minY: number; maxY: number };
    buildings: { file: string; count: number; surfaces: number; bytes: number; sha256: string };
    ortho: Array<{ file: string; size: number; bytes: number; sha256: string }>;
    roofTexture: { file: string; bytes: number; sha256: string };
  }>;
}

interface CampusRoute {
  schema: string;
  passThrough: Array<{
    buildingId: string;
    address?: string;
    assumedClearanceM: number;
    corridorHalfWidthM: number;
    centerline: [number, number][];
  }>;
  loop: [number, number, number][];
}

async function sha256Buf(buf: Uint8Array): Promise<string> {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function utf8Bytes(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function distPointToSegXZ(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  if (lenSq < 1e-10) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

function minDistToPolylineXZ(px: number, pz: number, line: [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const d = distPointToSegXZ(px, pz, line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]);
    if (d < best) best = d;
  }
  return best;
}

type PointXZ = [number, number];

// Include both endpoints (the previous check) and sample edge interiors at a
// bounded interval. Short edges still get interior samples, so a shortcut
// between vertices on another edge cannot slip through an endpoint-only check.
function* sampleSegmentXZ(a: PointXZ, b: PointXZ): Iterable<PointXZ> {
  const steps = Math.max(8, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 0.25));
  for (let i = 0; i <= steps; i++) {
    if (i === 0) yield a;
    else if (i === steps) yield b;
    else yield [a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps];
  }
}

function* sampleRingXZ(ring: PointXZ[]): Iterable<PointXZ> {
  for (let i = 0; i < ring.length; i++) {
    yield* sampleSegmentXZ(ring[i], ring[(i + 1) % ring.length]);
  }
}

function minDistToRing(px: number, pz: number, ring: PointXZ[]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const d = distPointToSegXZ(px, pz, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  }
  return best;
}

describe('W1-W3: v0.3 campus geodata, seams, roads, and static colliders', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(CAMPUS_DIR, 'manifest.json'), 'utf8'),
  ) as CampusManifest;
  const route = JSON.parse(
    fs.readFileSync(path.join(CAMPUS_DIR, 'route.json'), 'utf8'),
  ) as CampusRoute;

  it('W1/W2: ships every shared-grid chunk, verified heights.bin checksums, LGL attribution, and <= 0.011 m continuity across all internal seams', async () => {
    expect(manifest.schema).toBe('campus-tile/0.2');
    expect(manifest.chunks.length).toBe(WORLD_CHUNK_COUNT);
    expect(manifest.license).toBe('https://www.govdata.de/dl-de/by-2-0');
    expect(manifest.attribution.some((a) => a.includes('dl-de/by-2-0'))).toBe(true);
    expect(Object.keys(manifest.sources).length).toBe(12);

    const hp = manifest.heightsPack;
    expect(hp.chunkCount).toBe(WORLD_CHUNK_COUNT);
    expect(hp.chunkOrder.length).toBe(WORLD_CHUNK_COUNT);
    expect(hp.gridWidth).toBe(101);
    expect(hp.gridHeight).toBe(101);

    const heightsRaw = fs.readFileSync(path.join(CAMPUS_DIR, hp.file)) as Uint8Array;
    const heightsBuf = new Uint8Array(heightsRaw.buffer, heightsRaw.byteOffset, heightsRaw.byteLength);
    expect(heightsBuf.byteLength).toBe(hp.bytes);
    expect(await sha256Buf(heightsBuf)).toBe(hp.sha256);

    const grids = new Map<string, Float32Array>();
    const decoded = decodeHeightsPackI16(
      heightsBuf.buffer.slice(heightsBuf.byteOffset, heightsBuf.byteOffset + heightsBuf.byteLength),
      hp as never,
      manifest.chunks as never,
    );

    for (let i = 0; i < manifest.chunks.length; i++) {
      const ch = manifest.chunks[i];
      expect(hp.chunkOrder[i]).toBe(ch.id);
      const i16 = decoded.get(ch.id)!;
      const raw = int16GridToRawBytes(i16);
      expect(raw.byteLength).toBe(ch.terrain.bytes);
      expect(await sha256Buf(raw)).toBe(ch.terrain.sha256);

      const f32 = new Float32Array(i16.length);
      for (let k = 0; k < i16.length; k++) {
        f32[k] = i16[k] * hp.scale + hp.offset;
      }
      grids.set(`${ch.ix},${ch.iy}`, f32);

      // Verify buildings.json checksum
      const bRaw = fs.readFileSync(path.join(CAMPUS_DIR, ch.buildings.file)) as Uint8Array;
      const bBuf = new Uint8Array(bRaw.buffer, bRaw.byteOffset, bRaw.byteLength);
      expect(bBuf.byteLength).toBe(ch.buildings.bytes);
      expect(await sha256Buf(bBuf)).toBe(ch.buildings.sha256);
    }

    // Check all internal seams, including all 4 LGL cell boundaries
    const w = hp.gridWidth;
    const h = hp.gridHeight;
    let seamsChecked = 0;
    let maxSeamDiff = 0;

    for (const ch of manifest.chunks) {
      const cur = grids.get(`${ch.ix},${ch.iy}`)!;
      const east = grids.get(`${ch.ix + 1},${ch.iy}`);
      if (east) {
        seamsChecked++;
        for (let r = 0; r < h; r++) {
          const diff = Math.abs(cur[r * w + (w - 1)] - east[r * w]);
          if (diff > maxSeamDiff) maxSeamDiff = diff;
        }
      }
      const north = grids.get(`${ch.ix},${ch.iy + 1}`);
      if (north) {
        seamsChecked++;
        for (let c = 0; c < w; c++) {
          const diff = Math.abs(cur[c] - north[(h - 1) * w + c]);
          if (diff > maxSeamDiff) maxSeamDiff = diff;
        }
      }
    }

    expect(seamsChecked).toBe(WORLD_SEAM_COUNT);
    expect(maxSeamDiff).toBeLessThanOrEqual(0.011);
  });

  it('W3: builds colliders.json deterministically within 650 KiB and matches committed bytes', () => {
    const run1 = JSON.stringify(buildCollidersData(CAMPUS_DIR).data) + '\n';
    const run2 = JSON.stringify(buildCollidersData(CAMPUS_DIR).data) + '\n';
    expect(run1).toBe(run2);

    const onDisk = fs.readFileSync(COLLIDERS_PATH, 'utf8') as string;
    expect(onDisk).toBe(run1);
    expect(utf8Bytes(onDisk)).toBeLessThanOrEqual(MAX_COLLIDERS_BYTES);
  });

  it('W3: includes every LoD2 building across all chunks and a clean 4-edge rectangular perimeter', () => {
    const raw = JSON.parse(fs.readFileSync(COLLIDERS_PATH, 'utf8')) as unknown;
    const parsed = parseCollidersFile(raw);

    const expectedBuildingIds = new Set<string>();
    let expectedGroundSurfaces = 0;
    for (const chunk of manifest.chunks) {
      const bFile = parseChunkBuildings(
        fs.readFileSync(path.join(CAMPUS_DIR, chunk.buildings.file), 'utf8'),
      ) as { buildings: Array<{ id: string; surfaces: Array<{ kind: string }> }> };
      for (const b of bFile.buildings) {
        expectedBuildingIds.add(b.id);
        expectedGroundSurfaces += b.surfaces.filter((s) => s.kind === 'ground').length;
      }
    }

    const parsedIds = new Set(parsed.footprints.map((f) => f.id));
    expect(parsedIds.size).toBe(expectedBuildingIds.size);
    for (const id of expectedBuildingIds) {
      expect(parsedIds.has(id)).toBe(true);
    }
    expect(parsed.footprints.length).toBe(expectedGroundSurfaces);
    expect(parsed.colliders.length).toBeGreaterThan(10_000);
    expect(parsed.perimeter.tiles.length).toBe(WORLD_CHUNK_COUNT);
    expect(parsed.perimeter.edges.length).toBe(4);
  });

  it('W3: opens all 5 audited pass-through corridors while keeping normal buildings solid', () => {
    const raw = JSON.parse(fs.readFileSync(COLLIDERS_PATH, 'utf8')) as unknown;
    const parsed = parseCollidersFile(raw);

    expect(route.passThrough.length).toBe(5);
    for (const spec of route.passThrough) {
      const segs = parsed.colliders.filter(
        (c): c is SegmentCollider =>
          c.shape === 'segment' && c.sourceId === spec.buildingId,
      );
      expect(segs.length).toBeGreaterThan(4);

      for (const seg of segs) {
        const len = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
        const steps = Math.max(2, Math.ceil(len / 0.25));
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const x = seg.ax + (seg.bx - seg.ax) * t;
          const z = seg.az + (seg.bz - seg.az) * t;
          const d = minDistToPolylineXZ(x, z, spec.centerline);
          expect(d).toBeGreaterThanOrEqual(spec.corridorHalfWidthM - 0.02);
        }
      }

      const fps = parsed.footprints.filter((f) => f.id === spec.buildingId);
      expect(fps.length).toBeGreaterThan(0);
      expect(fps.some((fp) => fp.corridor !== undefined)).toBe(true);
    }

    // Normal building (NWZ I: DEBW_5221000QfQm) remains solid with no corridor
    const nwzSegs = parsed.colliders.filter(
      (c) => c.shape === 'segment' && c.sourceId === 'DEBW_5221000QfQm',
    );
    expect(nwzSegs.length).toBeGreaterThanOrEqual(4);
    const nwzFootprints = parsed.footprints.filter(
      (f) => f.id === 'DEBW_5221000QfQm',
    );
    expect(nwzFootprints.length).toBeGreaterThan(0);
    expect(nwzFootprints[0].corridor).toBeUndefined();
  });

  it('G2: samples edge interiors to detect a wrong connection between otherwise identical vertices', () => {
    const square: PointXZ[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const crossed: PointXZ[] = [square[0], square[2], square[1], square[3]];
    // Every vertex occurs in both rings, so the former vertex-only test passes.
    for (const [from, to] of [[square, crossed], [crossed, square]]) {
      expect(Math.max(...from.map(([x, z]) => minDistToRing(x, z, to)))).toBe(0);
      let worst = 0;
      for (const [x, z] of sampleRingXZ(from)) {
        worst = Math.max(worst, minDistToRing(x, z, to));
      }
      expect(worst).toBeGreaterThan(0.05);
    }
  });

  it('W3/G2: keeps simplified wall segments and footprints within 0.05 m (bidirectional) and 1% area of LoD2 ground rings across all buildings', () => {
    const raw = JSON.parse(fs.readFileSync(COLLIDERS_PATH, 'utf8')) as unknown;
    const parsed = parseCollidersFile(raw);

    const round2 = (v: number) => {
      const r = Math.round(v * 100) / 100;
      return Object.is(r, -0) ? 0 : r;
    };
    const extractRingXZ = (flat: number[], wx: number, wz: number): [number, number][] => {
      const pts: [number, number][] = [];
      for (let i = 0; i + 2 < flat.length; i += 3) {
        const x = round2(wx + flat[i]);
        const z = round2(wz + flat[i + 2]);
        const prev = pts[pts.length - 1];
        if (!prev || prev[0] !== x || prev[1] !== z) pts.push([x, z]);
      }
      while (
        pts.length > 1 &&
        pts[0][0] === pts[pts.length - 1][0] &&
        pts[0][1] === pts[pts.length - 1][1]
      ) {
        pts.pop();
      }
      return pts;
    };
    const polyArea = (ring: [number, number][]) => {
      let s = 0;
      for (let i = 0; i < ring.length; i++) {
        const [x0, z0] = ring[i];
        const [x1, z1] = ring[(i + 1) % ring.length];
        s += x0 * z1 - x1 * z0;
      }
      return Math.abs(s) * 0.5;
    };

    const corridorsByBldg = new Map<string, CampusRoute['passThrough']>();
    for (const pt of route.passThrough) {
      const list = corridorsByBldg.get(pt.buildingId) ?? [];
      list.push(pt);
      corridorsByBldg.set(pt.buildingId, list);
    }
    const fpsByBldg = new Map<string, typeof parsed.footprints>();
    for (const fp of parsed.footprints) {
      const list = fpsByBldg.get(fp.id) ?? [];
      list.push(fp);
      fpsByBldg.set(fp.id, list);
    }
    const segsByBldg = new Map<string, SegmentCollider[]>();
    for (const c of parsed.colliders) {
      if (c.shape !== 'segment') continue;
      const list = segsByBldg.get(c.sourceId) ?? [];
      list.push(c);
      segsByBldg.set(c.sourceId, list);
    }

    let checkedBuildings = 0;
    let worstFpOrigToSimp = 0;
    let worstFpSimpToOrig = 0;
    let worstSegOrigToSimp = 0;
    let worstSegSimpToOrig = 0;
    let worstAreaRel = 0;

    for (const chunk of manifest.chunks) {
      const bFile = parseChunkBuildings(
        fs.readFileSync(path.join(CAMPUS_DIR, chunk.buildings.file), 'utf8'),
      ) as {
        buildings: Array<{
          id: string;
          surfaces: Array<{ kind: string; rings: number[][] }>;
        }>;
      };
      const [wx, , wz] = chunk.worldPosition;

      for (const b of bFile.buildings) {
        checkedBuildings++;
        const fps = fpsByBldg.get(b.id) ?? [];
        const segs = segsByBldg.get(b.id) ?? [];
        const cors = corridorsByBldg.get(b.id) ?? [];

        const origRings: [number, number][][] = [];
        let origArea = 0;
        for (const s of b.surfaces) {
          if (s.kind !== 'ground') continue;
          for (let ri = 0; ri < s.rings.length; ri++) {
            const ring = extractRingXZ(s.rings[ri], wx, wz);
            if (ring.length >= 3) {
              origRings.push(ring);
              origArea += (ri === 0 ? 1 : -1) * polyArea(ring);
            }
          }
        }

        const simpRings: [number, number][][] = [];
        let simpArea = 0;
        for (const fp of fps) {
          for (let ri = 0; ri < fp.rings.length; ri++) {
            const flat = fp.rings[ri];
            const ring: [number, number][] = [];
            for (let i = 0; i + 1 < flat.length; i += 2) {
              ring.push([flat[i], flat[i + 1]]);
            }
            simpRings.push(ring);
            simpArea += (ri === 0 ? 1 : -1) * polyArea(ring);
          }
        }

        expect(simpRings.length, `${b.id} footprint ring count`).toBe(origRings.length);
        for (let k = 0; k < origRings.length; k++) {
          for (const [px, pz] of sampleRingXZ(origRings[k])) {
            const d = minDistToRing(px, pz, simpRings[k]);
            if (d > worstFpOrigToSimp) worstFpOrigToSimp = d;
            if (!(d <= 0.05)) expect(d, `${b.id} fp orig->simp`).toBeLessThanOrEqual(0.05);
          }
          for (const [px, pz] of sampleRingXZ(simpRings[k])) {
            const d = minDistToRing(px, pz, origRings[k]);
            if (d > worstFpSimpToOrig) worstFpSimpToOrig = d;
            if (!(d <= 0.05)) expect(d, `${b.id} fp simp->orig`).toBeLessThanOrEqual(0.05);
          }
        }

        if (origArea > 1e-6) {
          const areaRel = Math.abs(origArea - simpArea) / origArea;
          if (areaRel > worstAreaRel) worstAreaRel = areaRel;
          expect(areaRel, `${b.id} area error`).toBeLessThanOrEqual(0.01);
        }

        // Exterior wall boundary edges (excluding shared interior party edges)
        const edgeCounts = new Map<string, number>();
        const rawEdges: Array<[string, [number, number], [number, number]]> = [];
        for (const ring of origRings) {
          for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const c = ring[(i + 1) % ring.length];
            if (Math.hypot(c[0] - a[0], c[1] - a[1]) < 0.05) continue;
            const k1 = `${a[0]},${a[1]}|${c[0]},${c[1]}`;
            const k2 = `${c[0]},${c[1]}|${a[0]},${a[1]}`;
            const k = k1 < k2 ? k1 : k2;
            edgeCounts.set(k, (edgeCounts.get(k) ?? 0) + 1);
            rawEdges.push([k, a, c]);
          }
        }
        const boundaryEdges: Array<[[number, number], [number, number]]> = [];
        const seen = new Set<string>();
        for (const [k, a, c] of rawEdges) {
          if ((edgeCounts.get(k) ?? 0) > 1 || seen.has(k)) continue;
          seen.add(k);
          boundaryEdges.push([a, c]);
        }

        const inReviewedCorridor = (px: number, pz: number) =>
          cors.some(
            (cor) =>
              minDistToPolylineXZ(px, pz, cor.centerline) <= cor.corridorHalfWidthM + 0.05,
          );

        for (const [a, c] of boundaryEdges) {
          for (const [px, pz] of sampleSegmentXZ(a, c)) {
            if (inReviewedCorridor(px, pz)) continue;
            let best = Infinity;
            for (const sg of segs) {
              const d = distPointToSegXZ(px, pz, sg.ax, sg.az, sg.bx, sg.bz);
              if (d < best) best = d;
            }
            if (best > worstSegOrigToSimp) worstSegOrigToSimp = best;
            if (!(best <= 0.05)) expect(best, `${b.id} wall orig->simp`).toBeLessThanOrEqual(0.05);
          }
        }

        for (const sg of segs) {
          for (const [px, pz] of sampleSegmentXZ([sg.ax, sg.az], [sg.bx, sg.bz])) {
            let best = Infinity;
            for (const [a, c] of boundaryEdges) {
              const d = distPointToSegXZ(px, pz, a[0], a[1], c[0], c[1]);
              if (d < best) best = d;
            }
            if (best > worstSegSimpToOrig) worstSegSimpToOrig = best;
            if (!(best <= 0.05)) expect(best, `${b.id} wall simp->orig`).toBeLessThanOrEqual(0.05);
          }
        }
      }
    }

    expect(checkedBuildings).toBe(manifest.chunks.reduce((n, c) => n + c.buildings.count, 0));
    expect(worstFpOrigToSimp).toBeLessThanOrEqual(0.05);
    expect(worstFpSimpToOrig).toBeLessThanOrEqual(0.05);
    expect(worstSegOrigToSimp).toBeLessThanOrEqual(0.05);
    expect(worstSegSimpToOrig).toBeLessThanOrEqual(0.05);
    expect(worstAreaRel).toBeLessThanOrEqual(0.01);
  }, 30_000); // Compares every wall and footprint across 1,447 buildings; can exceed 5 s on a busy PC.

  it.skipIf(!rawOsmAvailable())('builds roads.json deterministically within 260 KiB with ODbL provenance and paved + gravel roads', () => {
    const run1 = buildRoads({ write: false });
    const run2 = buildRoads({ write: false });
    expect(run1.json).toBe(run2.json);

    const onDisk = fs.readFileSync(ROADS_PATH, 'utf8') as string;
    expect(onDisk).toBe(run1.json);
  });

  it('committed roads.json stays within 260 KiB with ODbL provenance and paved + gravel roads', () => {
    const onDisk = fs.readFileSync(ROADS_PATH, 'utf8');
    expect(utf8Bytes(onDisk)).toBeLessThanOrEqual(MAX_ROADS_BYTES);
    const roadsJson = JSON.parse(onDisk);
    expect(roadsJson.guardRails?.length ?? 0).toBeGreaterThan(0);
    // The old east edge at x=250 is interior now: no leftover road-end barrier there.
    expect(
      roadsJson.edgeBarriers.some(
        (b: { x: number; z: number; nx: number }) => b.x > 240 && b.x < 250 && b.nx > 0.5,
      ),
    ).toBe(false);

    const osmSource = JSON.parse(fs.readFileSync(OSM_SOURCE_PATH, 'utf8')) as { rawXmlSha256: string };
    const data = JSON.parse(onDisk);
    expect(data.schema).toBe(ROADS_SCHEMA);
    expect(data.license).toBe('ODbL 1.0');
    expect(data.attribution).toContain('OpenStreetMap');
    expect(data.sourceSha256.toUpperCase()).toBe(osmSource.rawXmlSha256.toUpperCase());
    expect(data.roads.filter((r: { surface?: string }) => r.surface === 'road').length).toBeGreaterThan(200);
    expect(data.roads.filter((r: { surface?: string }) => r.surface === 'gravel').length).toBeGreaterThan(40);
    expect(data.parkingAreas.length).toBeGreaterThan(50);
    expect(data.edgeBarriers.length).toBeGreaterThan(10);
  });

  it('rejects unsupported collider schema versions', () => {
    expect(() => validateCollidersFile({ schema: 'campus-colliders/9.9' })).toThrow(
      /Unsupported colliders schema/,
    );
  });
});
