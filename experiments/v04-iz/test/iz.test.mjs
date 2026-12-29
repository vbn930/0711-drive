import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { makeFrame, paint, toXZ } from '../../v04-mensa/src/frame.js';
import { dot, firstHit, flicker, make, openEdges, triangles, volume } from '../../v04-mensa/test/helpers.mjs';
import { decodeHeightsPack } from '../../../src/world3d/loader.ts';
import { TerrainHeightSampler } from '../../../src/world3d/heightSampler.ts';
import { buildIz, LIMITS, sampleFold } from '../src/iz.js';
import { foldedVolume, solidPaint } from '../src/folded-volume.js';

const card = JSON.parse(fs.readFileSync(new URL('../data/iz.json', import.meta.url)));
const frame = makeFrame(0, 0, card.values.angleDeg.value * Math.PI / 180);
const built = buildIz(card);
const shell = buildIz(card, { grey: true });
const inFrame = (u, y, d) => {
  const [x, z] = toXZ(frame, u, d);
  return [x, y, z];
};

describe('folded concrete volume', () => {
  it('closes a skewed three-section fold and points every exterior outward', () => {
    const sections = [
      [[0,0,1], [-1,3,1], [-1,3,4], [0,0,4]],
      [[3,0,1.15], [2,3.8,1.15], [2,3.8,3.5], [3,0,3.5]],
      [[8,0,1.3], [7,3,1.3], [7,3,3.2], [8,0,3.2]],
    ];
    const tris = triangles(make((mesh) =>
      foldedVolume(mesh, frame, sections, solidPaint(paint('concrete_precast')))));
    expect(tris).toHaveLength(20);
    expect(openEdges(tris)).toBe(0);
    expect(volume(tris)).toBeGreaterThan(45);
    for (const { n, stored } of tris) expect(dot(n, stored)).toBeGreaterThan(0.999);
    expect(firstHit(tris, inFrame(2, 8, 1), [0, -1, 0])?.front).toBe(true);
    expect(firstHit(tris, inFrame(2, -1, 1), [0, 1, 0])?.front).toBe(true);
    expect(firstHit(tris, inFrame(-4, 2, 1), [frame.tx, 0, frame.tz])?.front).toBe(true);
    expect(firstHit(tris, inFrame(12, 2, 1), [-frame.tx, 0, -frame.tz])?.front).toBe(true);
  });

  it('interpolates and extrapolates end stations consistently', () => {
    const profile = [[0, 10], [10, 7], [12, 6]];
    expect([-1, 0, 5, 10, 12, 14].map((u) => sampleFold(profile, u, 1)))
      .toEqual([10.3, 10, 8.5, 7, 6, 5]);
  });
});

describe('Internationales Zentrum', () => {
  it('meets both mesh limits and bounds the closed structural walls', () => {
    for (const key of Object.keys(LIMITS)) expect(built.stats[key]).toBeLessThanOrEqual(LIMITS[key]);
    const tris = triangles(shell.near);
    expect(openEdges(tris)).toBe(0);
    expect(volume(tris)).toBeGreaterThan(2000);
    const roofTop = Math.max(...tris.flatMap((t) => t.v.map((p) => p[1])));
    expect(roofTop - card.values.datum.value[0]).toBeCloseTo(card.values.envelope.value[2], 4);
    const collision = built.colliders.parts.find((part) => part.volumeId === 'cantilever');
    const along = collision.footprint.map(([x, z]) => frame.tx * x + frame.tz * z);
    const depth = collision.footprint.map(([x, z]) => frame.nx * x + frame.nz * z);
    expect(Math.max(...along) - Math.min(...along)).toBeCloseTo(card.values.envelope.value[0], 1);
    expect(Math.max(...depth) - Math.min(...depth)).toBeCloseTo(card.values.envelope.value[1], 1);
  });

  it('keeps both roofs level and turns the upper storey in plan, as the laser heights show', () => {
    const tris = triangles(built.near);
    const height = (u, d) => 20 - firstHit(tris, inFrame(u, 20, d), [0, -1, 0]).distance;
    for (const [u, d] of [[8, 0.7], [20, 2], [34, 4], [46, 6], [52, 5], [54, 18]]) expect(height(u, d)).toBeCloseTo(11.21, 3);
    for (const [u, d] of [[2, 2], [10, 6], [20, 8], [34, 9], [46, 12], [20, 24]]) expect(height(u, d)).toBeCloseTo(14.29, 3);
  });

  it('faces out at the east band, north cap, western wall, southern end and roof', () => {
    const tris = triangles(built.near);
    const checks = [
      [inFrame(24, 8.8, -8), [frame.nx, 0, frame.nz]],
      [inFrame(-8, 12, 10), [frame.tx, 0, frame.tz]],
      [inFrame(35, 8.8, 32), [-frame.nx, 0, -frame.nz]],
      [inFrame(61, 8.8, 8), [-frame.tx, 0, -frame.tz]],
      [inFrame(30, 20, 7), [0, -1, 0]],
    ];
    for (const [origin, direction] of checks) expect(firstHit(tris, origin, direction)?.front).toBe(true);
    for (const { area, n, stored } of tris) {
      expect(area).toBeGreaterThan(1e-8);
      expect(dot(n, stored)).toBeGreaterThan(0.998);
    }
  });

  it('keys the foundation into actual game terrain along all four sides', () => {
    const campus = new URL('../../../assets/world/campus/', import.meta.url);
    const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', campus)));
    const bytes = fs.readFileSync(new URL(manifest.heightsPack.file, campus));
    const heights = decodeHeightsPack(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      manifest.heightsPack, manifest.chunks,
    );
    const terrain = new TerrainHeightSampler({
      chunkSize: manifest.chunkSize,
      tiles: manifest.chunks.map((chunk) => ({
        id: chunk.id, originX: chunk.worldPosition[0], originZ: chunk.worldPosition[2],
        width: chunk.terrain.width, height: chunk.terrain.height, spacing: chunk.terrain.spacing,
        heights: heights.get(chunk.id),
      })),
    });
    const terrainAt = (u, d) => {
      const [x, z] = toXZ(frame, u, d);
      return terrain.heightAt(x + card.worldPosition[0], z + card.worldPosition[2]);
    };
    const { u, d, bottom } = card.values.base.value;
    for (let t = 0; t <= 1; t += 0.025) {
      const along = u[0] + (u[1] - u[0]) * t, depth = d[0] + (d[1] - d[0]) * t;
      for (const [x, z] of [[along, d[0]], [along, d[1]], [u[0], depth], [u[1], depth]]) {
        expect(terrainAt(x, z)).toBeGreaterThan(bottom + 0.12);
      }
    }
    const s = card.values.stair.value;
    const steps = Math.round((s.high - s.low) / s.riser);
    for (let i = 1; i <= steps; i++) {
      const depth = s.start[1] + (s.endD - s.start[1]) * i / steps;
      const tread = s.low + (s.high - s.low) * i / steps;
      for (const offset of [-s.width * 0.44, 0, s.width * 0.44]) {
        expect(terrainAt(s.start[0] + offset, depth)).toBeLessThan(tread);
      }
    }
  });

  it('keeps differently shaded surfaces apart and avoids texture-bearing GLB primitives', () => {
    for (const lod of [built.near, built.far]) expect(flicker(triangles(lod))).toEqual([]);
    const bytes = fs.readFileSync(new URL('../glb/iz.glb', import.meta.url));
    const document = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    expect(document.images).toBeUndefined();
    expect(document.textures).toBeUndefined();
  });
});
