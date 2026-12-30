import { describe, expect, it } from 'vitest';
import { CAMPUS_WORLD_BOUNDS as B } from '../../src/world/worldBounds.ts';
import { campusRoads, createGame } from './realWorld.ts';

describe('eastern map column: FKFS, Greenteam hall and the B14 border', () => {
  it('keeps the lane in front of Pfaffenwaldring 10/2, the car park and the FKFS road drivable and level', () => {
    const { world, roads } = createGame();
    for (const [x, z, kind] of [
      [291, -651, 'road'],
      [250, -653, 'road'],
      [300, -710, 'parking'],
      [333, -640, 'road'],
      [360, -634, 'road'],
    ] as const) {
      const sample = world.heights.sample(x, z);
      expect(sample, `${x},${z}`).not.toBeNull();
      expect(sample!.kind, `${x},${z}`).toBe(kind);
      expect(roads.surfaceAt(x, z), `${x},${z}`).toBe(kind);
      expect(sample!.grade, `${x},${z}`).toBeLessThan(0.15);
      expect(world.isClear(x, z, 1.0, 0.2), `${x},${z}`).toBe(true);
    }
  });

  it('has no seam, gap or leftover edge barrier at the old x=250 boundary', () => {
    expect(
      campusRoads.edgeBarriers.some((b) => b.x > 240 && b.x < 250 && b.nx > 0.5),
    ).toBe(false);
    const crossing = campusRoads.roads.find((r) => {
      const xs = r.points.map((p) => p[0]);
      const zs = r.points.map((p) => p[1]);
      return r.name === 'Pfaffenwaldring' && Math.min(...xs) < 250 && Math.max(...xs) > 250 && Math.min(...zs) > -760 && Math.max(...zs) < -700;
    });
    expect(crossing).toBeDefined();
  });

  it('borders the B14 with a guard rail and keeps the motorway carriageway off the road network', () => {
    expect(campusRoads.guardRails?.length).toBeGreaterThan(0);
    for (const rail of campusRoads.guardRails!) {
      for (const [x] of rail.points) expect(x).toBeCloseTo(B.maxX - 1.5, 2);
    }
    const { world, roads } = createGame();
    expect(roads.surfaceAt(479, -1016)).toBe('terrain');
    const contact = world.resolveCircle(B.maxX - 4, 390, B.maxX + 2, 390, 1.02);
    expect(contact?.blocker).toBe('perimeter');
  });
});
