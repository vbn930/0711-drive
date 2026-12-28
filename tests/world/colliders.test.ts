import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SegmentCollider } from '../../src/contracts/world.ts';
import {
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

describe('W1-W3: v0.3 56-chunk campus geodata, seams, roads, and static colliders', () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(CAMPUS_DIR, 'manifest.json'), 'utf8'),
  ) as CampusManifest;
  const route = JSON.parse(
    fs.readFileSync(path.join(CAMPUS_DIR, 'route.json'), 'utf8'),
  ) as CampusRoute;

  it('W1/W2: ships 56 chunks, verified heights.bin checksums, LGL attribution, and <= 0.011 m continuity across all 97 internal seams', async () => {
    expect(manifest.schema).toBe('campus-tile/0.2');
    expect(manifest.chunks.length).toBe(56);
    expect(manifest.license).toBe('https://www.govdata.de/dl-de/by-2-0');
    expect(manifest.attribution.some((a) => a.includes('dl-de/by-2-0'))).toBe(true);
    expect(Object.keys(manifest.sources).length).toBe(12);

    const hp = manifest.heightsPack;
    expect(hp.chunkCount).toBe(56);
    expect(hp.chunkOrder.length).toBe(56);
    expect(hp.gridWidth).toBe(101);
    expect(hp.gridHeight).toBe(101);

    const heightsRaw = fs.readFileSync(path.join(CAMPUS_DIR, hp.file)) as Uint8Array;
    const heightsBuf = new Uint8Array(heightsRaw.buffer, heightsRaw.byteOffset, heightsRaw.byteLength);
    expect(heightsBuf.byteLength).toBe(hp.bytes);
    expect(await sha256Buf(heightsBuf)).toBe(hp.sha256);

    const stride = hp.gridWidth * hp.gridHeight * 2;
    const grids = new Map<string, Float32Array>();

    for (let i = 0; i < manifest.chunks.length; i++) {
      const ch = manifest.chunks[i];
      expect(hp.chunkOrder[i]).toBe(ch.id);
      const slice = heightsBuf.subarray(ch.terrain.byteOffset, ch.terrain.byteOffset + stride);
      expect(slice.byteLength).toBe(ch.terrain.bytes);
      expect(await sha256Buf(slice)).toBe(ch.terrain.sha256);

      const i16 = new Int16Array(slice.buffer, slice.byteOffset, hp.gridWidth * hp.gridHeight);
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

    // Check all 97 internal seams (48 east + 49 north), including all 4 LGL cell boundaries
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

    expect(seamsChecked).toBe(97);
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

  it('W3: includes every LoD2 building across all 56 chunks and a clean 4-edge rectangular perimeter', () => {
    const raw = JSON.parse(fs.readFileSync(COLLIDERS_PATH, 'utf8')) as unknown;
    const parsed = parseCollidersFile(raw);

    const expectedBuildingIds = new Set<string>();
    let expectedGroundSurfaces = 0;
    for (const chunk of manifest.chunks) {
      const bFile = JSON.parse(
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
    expect(parsed.perimeter.tiles.length).toBe(56);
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

  it('builds roads.json deterministically within 260 KiB with ODbL provenance and paved + gravel roads', () => {
    const run1 = buildRoads({ write: false });
    const run2 = buildRoads({ write: false });
    expect(run1.json).toBe(run2.json);

    const onDisk = fs.readFileSync(ROADS_PATH, 'utf8') as string;
    expect(onDisk).toBe(run1.json);
    expect(utf8Bytes(onDisk)).toBeLessThanOrEqual(MAX_ROADS_BYTES);

    const osmSource = JSON.parse(fs.readFileSync(OSM_SOURCE_PATH, 'utf8')) as { rawXmlSha256: string };
    const data = run1.output;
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
