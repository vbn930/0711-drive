import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROAD_SURFACE_LIFT } from '../../src/contracts/world.ts';
import {
  CAMPUS_WORLD_BOUNDS as B,
  WORLD_CHUNK_COUNT,
  WORLD_SEAM_COUNT,
} from '../../src/world/worldBounds.ts';
import {
  buildTerrainGeometry,
  createTerrainHeightSampler,
  decodeHeightsPack,
  loadBootTerrains,
  loadChunkData,
  sha256Hex,
  type HeightsPackMeta,
  type PilotManifest,
  sampleTerrainHeight,
  sampleTerrainTriangle,
  TerrainHeightSampler,
} from '../../src/world3d/index.ts';
import { loadAllRealTerrains, manifest } from './fixtures.ts';
import { campusFixture, campusHeight, pilotTerrainBytes, SPACING } from './campusFixture.ts';

const allTerrains = loadAllRealTerrains();
const realSampler = createTerrainHeightSampler(
  manifest.chunks,
  allTerrains,
  manifest.chunkSize,
);

describe('W1: DGM1 height & normal sampler, triangle interpolation, and seam continuity', () => {
  it('matches SW-NE diagonal mesh triangle plane and exact triangle normals on both halves', () => {
    // NW=0, NE=10, SW=10, SE=0 on a 2.5 m cell
    const heights = new Float32Array([0, 10, 10, 0]);
    const geo = buildTerrainGeometry(heights, 2, 2, 2.5, 1, 2.5, 0);
    const idx = geo.getIndex()!;
    expect(Array.from(idx.array.slice(0, 6))).toEqual([0, 2, 1, 2, 3, 1]);
    geo.dispose();

    // NW-SW-NE half: fx=0.2, fz=0.2 (fx+fz=0.4 <= 1), dhdx=+4, dhdz=+4
    const s1 = sampleTerrainTriangle(heights, 2, 2, 2.5, 0.5, 0.5);
    expect(s1.terrainY).toBeCloseTo(4, 5);
    expect(s1.grade).toBeCloseTo(Math.hypot(4, 4), 5);
    const len1 = Math.hypot(s1.normal[0], s1.normal[1], s1.normal[2]);
    expect(len1).toBeCloseTo(1, 6);
    expect(s1.normal[0]).toBeLessThan(0);
    expect(s1.normal[1]).toBeGreaterThan(0);
    expect(s1.normal[2]).toBeLessThan(0);

    // SW-SE-NE half: fx=0.8, fz=0.8 (fx+fz=1.6 > 1), dhdx=-4, dhdz=-4
    const s2 = sampleTerrainTriangle(heights, 2, 2, 2.5, 2.0, 2.0);
    expect(s2.terrainY).toBeCloseTo(4, 5);
    expect(s2.grade).toBeCloseTo(Math.hypot(4, 4), 5);
    expect(s2.normal[0]).toBeGreaterThan(0);
    expect(s2.normal[1]).toBeGreaterThan(0);
    expect(s2.normal[2]).toBeGreaterThan(0);
  });

  it('equals fixture samples at grid points and both triangle halves across real tiles', () => {
    for (const chunk of manifest.chunks) {
      const heights = allTerrains.get(chunk.id)!;
      const [ox, , oz] = chunk.worldPosition;
      const { width, height, spacing } = chunk.terrain;

      // Grid points
      for (const r of [0, 25, 50, 75, 100]) {
        for (const c of [0, 25, 50, 75, 100]) {
          const wx = ox + c * spacing;
          const wz = oz + r * spacing;
          const expected = heights[r * width + c];
          const got = realSampler.heightAt(wx, wz);
          expect(got).not.toBeNull();
          expect(Math.abs(got! - expected)).toBeLessThan(1e-5);
        }
      }

      // Both triangle halves inside a mid-chunk cell
      const lx1 = 50 * spacing + 0.5;
      const lz1 = 50 * spacing + 0.5;
      const expected1 = sampleTerrainHeight(heights, width, height, spacing, lx1, lz1);
      expect(realSampler.heightAt(ox + lx1, oz + lz1)).toBeCloseTo(expected1, 5);

      const lx2 = 50 * spacing + 2.0;
      const lz2 = 50 * spacing + 2.0;
      const expected2 = sampleTerrainHeight(heights, width, height, spacing, lx2, lz2);
      expect(realSampler.heightAt(ox + lx2, oz + lz2)).toBeCloseTo(expected2, 5);
    }
  });

  it('is continuous across all 29 chunk seams within 0.011 m', () => {
    const byOrigin = new Map(
      manifest.chunks.map((c) => [`${c.worldPosition[0]},${c.worldPosition[2]}`, c]),
    );
    const eps = 1e-4;
    let seamsChecked = 0;

    for (const chunk of manifest.chunks) {
      const [ox, , oz] = chunk.worldPosition;

      // East seam
      if (byOrigin.has(`${ox + 250},${oz}`)) {
        seamsChecked++;
        const seamX = ox + 250;
        for (let z = oz + 1.25; z < oz + 250; z += 5) {
          const hWest = realSampler.heightAt(seamX - eps, z);
          const hEast = realSampler.heightAt(seamX + eps, z);
          expect(hWest).not.toBeNull();
          expect(hEast).not.toBeNull();
          expect(Math.abs(hWest! - hEast!)).toBeLessThan(0.011);
        }
      }

      // South seam
      if (byOrigin.has(`${ox},${oz + 250}`)) {
        seamsChecked++;
        const seamZ = oz + 250;
        for (let x = ox + 1.25; x < ox + 250; x += 5) {
          const hNorth = realSampler.heightAt(x, seamZ - eps);
          const hSouth = realSampler.heightAt(x, seamZ + eps);
          expect(hNorth).not.toBeNull();
          expect(hSouth).not.toBeNull();
          expect(Math.abs(hNorth! - hSouth!)).toBeLessThan(0.011);
        }
      }
    }

    expect(seamsChecked).toBe(29);
  });

  it('applies ROAD_SURFACE_LIFT when isRoad returns true', () => {
    const roadSampler = createTerrainHeightSampler(
      manifest.chunks,
      allTerrains,
      manifest.chunkSize,
      (x, z) => x < -100 && z < 0,
    );

    const onRoad = roadSampler.sample(-145, -66)!;
    expect(onRoad).not.toBeNull();
    expect(onRoad.kind).toBe('road');
    expect(onRoad.driveY).toBeCloseTo(onRoad.terrainY + ROAD_SURFACE_LIFT, 6);
    expect(onRoad.chunkId).toBe('c_2031_21596');

    const offRoad = roadSampler.sample(-50, 50)!;
    expect(offRoad).not.toBeNull();
    expect(offRoad.kind).toBe('terrain');
    expect(offRoad.driveY).toBeCloseTo(offRoad.terrainY, 6);
  });
});

describe('W2: Tile union contains() and missing SE cell (0..250, 0..250)', () => {
  it('returns null and contains()=false inside the missing SE cell (0..250, 0..250)', () => {
    expect(realSampler.heightAt(125, 125)).toBeNull();
    expect(realSampler.sample(125, 125)).toBeNull();
    expect(realSampler.contains(125, 125, 0)).toBe(false);
    expect(realSampler.contains(125, 125, 5)).toBe(false);

    // Just inside the missing cell
    expect(realSampler.heightAt(0.5, 0.5)).toBeNull();
    expect(realSampler.contains(0.5, 0.5, 0)).toBe(false);
  });

  it('returns false outside the outer perimeter of the 19 tiles', () => {
    expect(realSampler.contains(-751, -500, 0)).toBe(false);
    expect(realSampler.contains(251, -500, 0)).toBe(false);
    expect(realSampler.contains(-500, -1001, 0)).toBe(false);
    expect(realSampler.contains(-500, 251, 0)).toBe(false);
    expect(realSampler.heightAt(-800, 0)).toBeNull();
  });

  it('handles disc radius accurately near the concave notch corner (0, 0)', () => {
    // (-2, -2) is distance sqrt(8) ~= 2.83 m from the missing cell (0..250, 0..250)
    expect(realSampler.contains(-2, -2, 2)).toBe(true);
    expect(realSampler.contains(-2, -2, 3)).toBe(false);

    // (-4, -4) is distance sqrt(32) ~= 5.66 m from the missing cell
    expect(realSampler.contains(-4, -4, 5)).toBe(true);
    expect(realSampler.contains(-4, -4, 6)).toBe(false);

    // Well inside tile near spawn
    expect(realSampler.contains(-145, -66, 20)).toBe(true);
  });

  it('rejects non-finite coordinates and negative radii', () => {
    const empty = new TerrainHeightSampler({ chunkSize: 250, tiles: [] });
    expect(empty.heightAt(0, 0)).toBeNull();
    expect(realSampler.contains(Number.NaN, 0, 1)).toBe(false);
    expect(realSampler.contains(-145, -66, -1)).toBe(false);
  });
});

describe('W8: heights.bin decodes every chunk from one request', () => {
  /** The committed v0.2 terrain files concatenated, last chunk first. */
  function realPack() {
    const order = [...manifest.chunks].reverse();
    const records = order.map(pilotTerrainBytes);
    const bytes = new Uint8Array(records.reduce((n, r) => n + r.byteLength, 0));
    let at = 0;
    for (const record of records) {
      bytes.set(record, at);
      at += record.byteLength;
    }
    const terrain = order[0].terrain;
    const pack: HeightsPackMeta = {
      file: 'heights.bin',
      encoding: 'int16-le',
      chunkCount: order.length,
      gridWidth: terrain.width,
      gridHeight: terrain.height,
      spacing: terrain.spacing,
      scale: terrain.scale,
      offset: terrain.offset,
      chunkOrder: order.map((c) => c.id),
      bytes: bytes.byteLength,
      sha256: sha256Hex(bytes),
    };
    return { buffer: bytes.buffer as ArrayBuffer, pack };
  }

  it('matches the terrain.i16 samples of every v0.2 chunk exactly', () => {
    const { buffer, pack } = realPack();
    const decoded = decodeHeightsPack(buffer, pack, manifest.chunks);
    expect(decoded.size).toBe(19);
    for (const chunk of manifest.chunks) {
      expect(decoded.get(chunk.id)).toEqual(allTerrains.get(chunk.id));
    }
  });

  it('loads every chunk with a single fetch and keeps all seams continuous', async () => {
    const campus = campusFixture();
    const terrains = await loadBootTerrains(
      '/world/campus/manifest.json',
      campus.manifest,
      campus.fetchImpl,
    );
    expect(campus.requests).toEqual(['/world/campus/heights.bin']);
    expect(terrains.size).toBe(WORLD_CHUNK_COUNT);

    for (const chunk of campus.manifest.chunks) {
      const [ox, , oz] = chunk.worldPosition;
      const heights = terrains.get(chunk.id)!;
      for (const [c, r] of [[0, 0], [37, 61], [100, 100]]) {
        expect(heights[r * 101 + c]).toBeCloseTo(campusHeight(ox + c * SPACING, oz + r * SPACING), 4);
      }
    }

    const sampler = createTerrainHeightSampler(campus.manifest.chunks, terrains, 250);
    const origins = new Set(
      campus.manifest.chunks.map((c) => `${c.worldPosition[0]},${c.worldPosition[2]}`),
    );
    let seams = 0;
    for (const chunk of campus.manifest.chunks) {
      const [ox, , oz] = chunk.worldPosition;
      for (const axis of ['x', 'z'] as const) {
        if (!origins.has(axis === 'x' ? `${ox + 250},${oz}` : `${ox},${oz + 250}`)) continue;
        seams++;
        for (let t = 1.25; t < 250; t += 5) {
          const before = axis === 'x'
            ? sampler.heightAt(ox + 250 - 1e-4, oz + t)
            : sampler.heightAt(ox + t, oz + 250 - 1e-4);
          const after = axis === 'x'
            ? sampler.heightAt(ox + 250 + 1e-4, oz + t)
            : sampler.heightAt(ox + t, oz + 250 + 1e-4);
          expect(Math.abs(before! - after!)).toBeLessThan(0.011);
        }
      }
    }
    expect(seams).toBe(WORLD_SEAM_COUNT);
    expect(sampler.contains(B.minX + 2, B.minZ + 2, 2)).toBe(true);
    expect(sampler.contains(B.maxX - 1, B.maxZ - 1, 2)).toBe(false);
    // The v0.2 notch is ground in v0.3.
    expect(sampler.heightAt(125, 125)).not.toBeNull();
  });

  it('keeps one request per chunk for a manifest without a pack', async () => {
    const requested: string[] = [];
    const chunks = manifest.chunks.slice(0, 2);
    const terrains = await loadBootTerrains(
      '/world/pilot/manifest.json',
      { ...manifest, chunks },
      async (url) => {
        requested.push(url);
        const chunk = chunks.find((c) => url.endsWith(c.terrain.file))!;
        return new Response(pilotTerrainBytes(chunk).slice() as BodyInit);
      },
    );
    expect(requested).toHaveLength(2);
    expect(terrains.get(chunks[1].id)).toEqual(allTerrains.get(chunks[1].id));
  });

  it('reads a chunk\'s own record when its terrain entry points into the pack', async () => {
    const campus = campusFixture();
    const chunk = campus.manifest.chunks[10];
    const [ox, , oz] = chunk.worldPosition;
    const { terrainHeights } = await loadChunkData(
      '/world/campus/manifest.json',
      chunk,
      campus.fetchImpl,
    );
    expect(terrainHeights).toHaveLength(101 * 101);
    expect(terrainHeights[61 * 101 + 37]).toBeCloseTo(
      campusHeight(ox + 37 * SPACING, oz + 61 * SPACING),
      4,
    );

    // A stated offset that disagrees with chunkOrder would misplace the ground.
    const pack = campus.manifest.heightsPack!;
    const swapped = [...pack.chunkOrder];
    [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
    expect(() =>
      decodeHeightsPack(campus.heights, { ...pack, chunkOrder: swapped }, campus.manifest.chunks),
    ).toThrow(/states byteOffset/);
  });

  it('refuses a pack that does not match the manifest', () => {
    const { buffer, pack } = realPack();
    const decode = (p: Partial<HeightsPackMeta>, b = buffer) => () =>
      decodeHeightsPack(b, { ...pack, ...p }, manifest.chunks);
    expect(decode({}, buffer.slice(0, -2))).toThrow(/expected 387638 bytes/);
    expect(decode({ bytes: pack.bytes - 2 })).toThrow(/manifest says/);
    const [first, ...rest] = pack.chunkOrder;
    expect(decode({ chunkOrder: [rest[0], ...rest] })).toThrow(/exactly once/);
    expect(decode({ chunkOrder: ['c_0_0', ...rest] })).toThrow(/unknown chunk "c_0_0"/);
    expect(decode({ chunkOrder: rest })).toThrow(/chunkCount/);
    expect(decode({ spacing: 10 })).toThrow(new RegExp(`${first} has a different terrain grid`));
  });

  it('W2/W8 (real campus): fills the SE cell, spans the shared bounds, and keeps every seam <= 0.011 m', () => {
    const campusDir = path.resolve('assets/world/campus');
    const campusManifest = JSON.parse(
      fs.readFileSync(path.join(campusDir, 'manifest.json'), 'utf8'),
    ) as PilotManifest;
    expect(campusManifest.chunks).toHaveLength(WORLD_CHUNK_COUNT);
    const raw = fs.readFileSync(path.join(campusDir, campusManifest.heightsPack!.file));
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
    const terrains = decodeHeightsPack(buf, campusManifest.heightsPack!, campusManifest.chunks);
    const sampler = createTerrainHeightSampler(campusManifest.chunks, terrains, campusManifest.chunkSize);

    // Previously missing SE cell c_2032_21595 is now valid ground.
    expect(sampler.heightAt(125, 125)).not.toBeNull();
    expect(sampler.contains(125, 125, 5)).toBe(true);

    // Rectangular shared bounds: inside 2 m from corners, outside beyond all 4 edges.
    expect(sampler.contains(B.minX + 2, B.minZ + 2, 2)).toBe(true);
    expect(sampler.contains(B.maxX - 2, B.maxZ - 2, 2)).toBe(true);
    expect(sampler.contains(B.minX - 1, 0, 0)).toBe(false);
    expect(sampler.contains(B.maxX + 1, 0, 0)).toBe(false);
    expect(sampler.contains(-500, B.minZ - 1, 0)).toBe(false);
    expect(sampler.contains(-500, B.maxZ + 1, 0)).toBe(false);

    // All internal seams continuous within 0.011 m.
    const origins = new Set(campusManifest.chunks.map((c) => `${c.worldPosition[0]},${c.worldPosition[2]}`));
    let seams = 0;
    for (const chunk of campusManifest.chunks) {
      const [ox, , oz] = chunk.worldPosition;
      if (origins.has(`${ox + 250},${oz}`)) {
        seams++;
        for (let z = oz + 1.25; z < oz + 250; z += 5) {
          expect(Math.abs(sampler.heightAt(ox + 250 - 1e-4, z)! - sampler.heightAt(ox + 250 + 1e-4, z)!)).toBeLessThan(0.011);
        }
      }
      if (origins.has(`${ox},${oz + 250}`)) {
        seams++;
        for (let x = ox + 1.25; x < ox + 250; x += 5) {
          expect(Math.abs(sampler.heightAt(x, oz + 250 - 1e-4)! - sampler.heightAt(x, oz + 250 + 1e-4)!)).toBeLessThan(0.011);
        }
      }
    }
    expect(seams).toBe(WORLD_SEAM_COUNT);
  });
});
