import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error Shared offline terrain sampler is plain Node ESM.
import { loadGameTerrain } from '../../scripts/world/game-terrain.mjs';
import { decodeHeightsPack } from '../../src/world3d/loader.ts';
import { createTerrainHeightSampler } from '../../src/world3d/heightSampler.ts';

function rawTerrainRead(source: string): boolean {
  return /readSourceTerrain\s*\(|source-terrain\.mjs|decodeTerrainI16\s*\(|sampleTerrainHeight\s*\(|readInt16LE\s*\(|readFileSync\s*\([^)]*heights\.bin/.test(source);
}

describe('One offline gameplay height source', () => {
  it('matches the game sampler at seams, detail patches and the reviewer point', () => {
    const manifest = JSON.parse(fs.readFileSync('assets/world/campus/manifest.json', 'utf8'));
    const pack = fs.readFileSync('assets/world/campus/heights.bin');
    const data = decodeHeightsPack(
      pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength),
      manifest.heightsPack,
      manifest.chunks,
    );
    const game = createTerrainHeightSampler(manifest.chunks, data, manifest.chunkSize);
    const offline = loadGameTerrain();
    const points: [number, number][] = [];
    // Tile boundaries and outer edges.
    for (const x of [-1500, -1250, -1000, -750, -500, -250, 0, 250]) {
      for (const z of [-1250, -1000, -750, -500, -250, 0, 250, 500, 750]) {
        points.push([x, z], [x + 1e-5, z + 1e-5], [x - 1e-5, z - 1e-5]);
      }
    }
    // The refined road-bed patch in c_2027_21593, including its exact border,
    // interior nodes and both SW-NE triangle sides.
    for (let i = 0; i <= 48; i += 3) {
      for (let j = 0; j <= 44; j += 3) points.push([-1225 + i * 0.625, 575 + j * 0.625]);
    }
    for (const [dx, dz] of [[0.1, 0.1], [0.5, 0.2], [0.2, 0.5], [0.39, 0.39], [0.4, 0.4]]) {
      points.push([-1204.375 + dx, 591.875 + dz]);
    }
    points.push([-1204.375, 591.875]);
    let seed = 1234567;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
    for (let i = 0; i < 400; i++) points.push([-1500 + rand() * 1750, -1250 + rand() * 2000]);
    let compared = 0;
    for (const [x, z] of points) {
      const expected = game.heightAt(x, z);
      const actual = offline.heightAt(x, z);
      if (expected === null) {
        expect(actual, `${x},${z}`).toBeNull();
        continue;
      }
      expect(actual, `${x},${z}`).not.toBeNull();
      expect(Math.abs(actual - expected), `${x},${z}`).toBeLessThanOrEqual(1e-9);
      compared++;
    }
    expect(compared).toBeGreaterThan(400);
    expect(offline.heightAt(-1204.375, 591.875)).toBe(game.heightAt(-1204.375, 591.875));
  });

  it('is used by contact, placement, scene, station, IZ, ZVE and furniture generation', () => {
    const targets = [
      'tools/building-kit/lib/lod2.mjs',
      'tools/building-kit/lib/scene.mjs',
      'experiments/v04-iz/scripts/build-colliders.mjs',
      'experiments/v04-zve/scripts/build-colliders.mjs',
      'experiments/v04-zve/scripts/model.mjs',
      'experiments/v04-iwz1/scripts/colliders.mjs',
      'scripts/build-signs.mjs',
      'scripts/build-street-furniture.mjs',
      'scripts/world-placement/check.mjs',
      'experiments/v04-station/lib/heights.mjs',
    ];
    expect(rawTerrainRead("fs.readFileSync('assets/world/campus/heights.bin')")).toBe(true);
    expect(rawTerrainRead('readSourceTerrain(manifest)')).toBe(true);
    expect(rawTerrainRead('const v = bytes.readInt16LE(offset)')).toBe(true);
    for (const file of targets) {
      const source = fs.readFileSync(file, 'utf8');
      expect(rawTerrainRead(source), file).toBe(false);
    }
    const lod2 = fs.readFileSync('tools/building-kit/lib/lod2.mjs', 'utf8');
    expect(lod2).toContain("loadGameTerrain");
    for (const file of [
      'experiments/v04-iz/scripts/build-colliders.mjs',
      'experiments/v04-zve/scripts/build-colliders.mjs',
      'scripts/build-signs.mjs',
      'scripts/build-street-furniture.mjs',
      'scripts/world-placement/check.mjs',
      'experiments/v04-station/lib/heights.mjs',
    ]) {
      const source = fs.readFileSync(file, 'utf8');
      expect(source.includes('loadGameTerrain') || /terrainAt|heightAt/.test(source), file).toBe(true);
    }
  });
});
