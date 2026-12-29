import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ChunkContext } from '../../../src/contracts/app.ts';
import type { HeightSampler } from '../../../src/contracts/world.ts';
import {
  buildStreetFurnitureColliders,
  createStreetFurnitureLayerFromAsset,
  parseStreetFurnitureAsset,
  STREET_FURNITURE_COLLIDER_RADIUS,
  STREET_FURNITURE_RANGE,
} from '../../../src/streetFurniture/layer.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const flatHeights: HeightSampler = {
  sample: () => null,
  heightAt: () => 1.5,
  contains: () => true,
};

function chunkOf(id: string, ox: number, oz: number): ChunkContext {
  return { id, originX: ox, originZ: oz, size: 250, stride: 1 };
}

describe('street furniture runtime layer', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(ROOT, 'assets/world/street-furniture.json'), 'utf8'));
  const asset = parseStreetFurnitureAsset(raw);

  it('creates lightweight circle colliders only for street lamps and bollards', () => {
    const colliders = buildStreetFurnitureColliders(asset);
    const expected = Object.values(asset.zones)
      .flat()
      .filter((r) => Boolean(STREET_FURNITURE_COLLIDER_RADIUS[r.kind])).length;
    expect(colliders).toHaveLength(expected);
    for (const c of colliders) {
      expect(c.shape).toBe('circle');
      expect(c.kind).toBe('prop');
      expect(c.radius).toBeGreaterThanOrEqual(0.10);
      expect(c.radius).toBeLessThanOrEqual(0.22);
    }
  });

  it('culls zones beyond mobile (120 m) and desktop (220 m) view distances and switches LOD cleanly', () => {
    const bundle = createStreetFurnitureLayerFromAsset(asset, flatHeights, 'mobile');
    try {
      const c = chunkOf('c_2030_21596', -500, -250);
      const group = bundle.layer.mount(c)!;
      expect(group).not.toBeNull();
      // Initially hidden until update() sets camera position.
      expect(group.visible).toBe(false);

      // Stand inside the zone: near LOD, 1 draw call.
      bundle.update(-350, -125, 1);
      expect(group.visible).toBe(true);
      expect(bundle.stats().nearZones).toBe(1);
      expect(bundle.stats().visibleDrawCalls).toBe(1);

      // Move 85 m outside the zone box: switches to far LOD (> 55 * 1.15 = 63.25 m), still <= 120 m.
      bundle.update(-590, -125, 1);
      expect(group.visible).toBe(true);
      expect(bundle.stats().farZones).toBe(1);
      expect(bundle.stats().visibleDrawCalls).toBe(1);

      // Move 150 m outside the zone box (> 120 m mobile view distance): culled!
      bundle.update(-700, -125, 1);
      expect(group.visible).toBe(false);
      expect(bundle.stats().visibleZones).toBe(0);
      expect(bundle.stats().visibleDrawCalls).toBe(0);
    } finally {
      bundle.dispose();
    }
    expect(STREET_FURNITURE_RANGE.mobile.viewM).toBe(120);
    expect(STREET_FURNITURE_RANGE.desktop.viewM).toBe(220);
  });
});
