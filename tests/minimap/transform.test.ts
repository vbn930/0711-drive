import { describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import { CAMPUS_WORLD_BOUNDS } from '../../src/world/worldBounds.ts';
import type { CampusMapData, Vec2 } from '../../src/types/map.ts';
import {
  CAMPUS_V03_BOUNDS,
  chooseScaleBarMeters,
  computeBoundsTransform,
  computeMinimapTransform,
  headingToMinimapRotation,
  worldToMinimap,
} from '../../src/ui/campusMinimap.ts';

const map = campusMapRaw as unknown as CampusMapData;
const SIZE = 252;
const PAD = 26;
const t = computeMinimapTransform(map, SIZE, SIZE, PAD);

describe('campus minimap transform', () => {
  it('keeps the whole route and every closure inside the padded box', () => {
    const points: Vec2[] = [
      ...map.loop.points,
      ...map.spur.points,
      ...map.branchClosures.map((c) => c.position),
    ];
    for (const [x, z] of points) {
      for (const v of worldToMinimap(t, x, z)) {
        expect(v).toBeGreaterThanOrEqual(PAD - 1e-6);
        expect(v).toBeLessThanOrEqual(SIZE - PAD + 1e-6);
      }
    }
  });

  it('fits the full campus boundary inside the padded box with north-up uniform scale', () => {
    expect(CAMPUS_WORLD_BOUNDS).toEqual({ minX: -1500, maxX: 500, minZ: -1250, maxZ: 750 });
    expect(CAMPUS_V03_BOUNDS).toEqual(CAMPUS_WORLD_BOUNDS);
    const v03 = computeBoundsTransform(CAMPUS_V03_BOUNDS, SIZE, SIZE, PAD);
    // Independent fixed corners of the 8x8 map; an old 56-tile map would fail here.
    const minX = -1500, maxX = 500, minZ = -1250, maxZ = 750;
    const corners: Vec2[] = [
      [minX, minZ],
      [maxX, minZ],
      [maxX, maxZ],
      [minX, maxZ],
    ];
    for (const [x, z] of corners) {
      const [cx, cy] = worldToMinimap(v03, x, z);
      expect(cx).toBeGreaterThanOrEqual(PAD - 1e-6);
      expect(cx).toBeLessThanOrEqual(SIZE - PAD + 1e-6);
      expect(cy).toBeGreaterThanOrEqual(PAD - 1e-6);
      expect(cy).toBeLessThanOrEqual(SIZE - PAD + 1e-6);
    }
    const [nwX, nwY] = worldToMinimap(v03, minX, minZ);
    const [seX, seY] = worldToMinimap(v03, maxX, maxZ);
    expect(nwX).toBeLessThan(seX);
    expect(nwY).toBeLessThan(seY);
    expect((seX - nwX) / (maxX - minX)).toBeCloseTo(v03.scale);
    expect((seY - nwY) / (maxZ - minZ)).toBeCloseTo(v03.scale);
    expect(v03.scale).toBeCloseTo((SIZE - PAD * 2) / 2000, 6);
  });

  it('picks readable scale bars for both v0.2 and campus phone sizes', () => {
    // 128 CSS px phone minimap at DPR 3 = 384 px backing store
    const v03Phone = computeBoundsTransform(CAMPUS_V03_BOUNDS, 384, 384, 33);
    expect(chooseScaleBarMeters(v03Phone.scale, 384 * 0.34)).toBe(500);
    // v0.2 loop at 252 px
    expect(chooseScaleBarMeters(t.scale, 252 * 0.34)).toBe(200);
  });

  it('is north-up, east-right, with one scale on both axes', () => {
    const [x0, y0] = worldToMinimap(t, 0, 0);
    const [ex, ey] = worldToMinimap(t, 100, 0);
    const [sx, sy] = worldToMinimap(t, 0, 100);
    expect(ex - x0).toBeCloseTo(100 * t.scale);
    expect(ey).toBeCloseTo(y0);
    expect(sy - y0).toBeCloseTo(100 * t.scale);
    expect(sx).toBeCloseTo(x0);
    const [, northY] = worldToMinimap(t, ...map.anchors.northwestBend.position);
    const [, southY] = worldToMinimap(t, ...map.anchors.southwestJunction.position);
    expect(northY).toBeLessThan(southY);
  });

  it('points the arrow along the vehicle forward vector', () => {
    for (let heading = -Math.PI; heading <= Math.PI; heading += Math.PI / 12) {
      const r = headingToMinimapRotation(heading);
      // Canvas rotate(r) applied to the up vector (0, -1).
      expect(Math.sin(r)).toBeCloseTo(Math.sin(heading));
      expect(-Math.cos(r)).toBeCloseTo(Math.cos(heading));
    }
  });
});
