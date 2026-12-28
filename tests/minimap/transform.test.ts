import { describe, expect, it } from 'vitest';
import campusMapRaw from '../../src/data/campus-map.json';
import type { CampusMapData, Vec2 } from '../../src/types/map.ts';
import {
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
