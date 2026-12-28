import { describe, expect, it } from 'vitest';
import { ROAD_SURFACE_LIFT } from '../../src/contracts/world.ts';
import {
  buildTerrainGeometry,
  createTerrainHeightSampler,
  sampleTerrainHeight,
  sampleTerrainTriangle,
  TerrainHeightSampler,
} from '../../src/world3d/index.ts';
import { loadAllRealTerrains, manifest } from './fixtures.ts';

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
