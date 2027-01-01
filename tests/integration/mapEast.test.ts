import { describe, expect, it } from 'vitest';
import { CAMPUS_WORLD_BOUNDS as B } from '../../src/world/worldBounds.ts';
import { buildings, campusManifest, campusRoads, createGame } from './realWorld.ts';
import { EXPECTED_EAST_EDGE, EXPECTED_MAP_EAST_TILE_IDS } from '../helpers/expectedMapEast.ts';

function probeEast(
  world: ReturnType<typeof createGame>['world'],
  z: number,
  radius: number,
  startX = EXPECTED_EAST_EDGE.mapMaxX - 4,
): ReturnType<typeof world.resolveCircle> {
  let x = startX;
  if (world.resolveCircle(x, z, x, z, radius)) return world.resolveCircle(x, z, x, z, radius);
  for (let i = 0; i < 200; i++) {
    const next = Math.min(EXPECTED_EAST_EDGE.mapMaxX + 1, x + 0.05);
    const hit = world.resolveCircle(x, z, next, z, radius);
    if (hit) return hit;
    x = next;
    if (x >= EXPECTED_EAST_EDGE.mapMaxX + 1) break;
  }
  return null;
}

describe('eastern map column: FKFS, Greenteam hall and the B14 border', () => {
  it('publishes the fixed 64 tile ids across the independent 4x4 x 4x2 map grid', () => {
    expect(campusManifest.chunks).toHaveLength(64);
    expect(campusManifest.chunks.map((c) => c.id).sort()).toEqual([...EXPECTED_MAP_EAST_TILE_IDS]);
    expect([B.minX, B.maxX, B.minZ, B.maxZ]).toEqual([-1500, 500, -1250, 750]);
  });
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

  it('activates the workshop exact replacement and keeps its access lane clear with both collider groups', () => {
    const b=buildings.buildings.find(b=>b.id==='rennteam')!;
    expect(b.hideLod2Ids).toEqual(['DEBW_522JR00002E']);
    expect(b.fetchAfterStart).toBe(true);
    for(const enabled of [false,true]) {
      const {world}=createGame(undefined,enabled);
      for(let x=250;x<=270;x+=.5) expect(world.isClear(x,-653,1,.2),String(x)).toBe(true);
      expect(world.isClear(290,-639,1,.2)).toBe(false);
      if(enabled) {
        expect(world.isClear(303.5,-647.7,.3,.2)).toBe(false); // pale container
        expect(world.isClear(300.7,-651.5,.3,.2)).toBe(false); // parked van
      }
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

  it('borders the B14 with a visible rail on the real stop plane and keeps the carriageway off the road network', () => {
    expect(campusRoads.guardRails?.length).toBeGreaterThan(0);
    for (const rail of campusRoads.guardRails!) {
      for (const [x, z] of rail.points) {
        expect(x).toBeCloseTo(EXPECTED_EAST_EDGE.railCenterX, 2);
        expect(z).toBeGreaterThanOrEqual(B.minZ + 0.99);
        expect(z).toBeLessThanOrEqual(B.maxZ - 0.99);
      }
    }
    const { world, roads } = createGame();
    expect(roads.surfaceAt(479, -1016)).toBe('terrain');
    const railInnerFaceX = EXPECTED_EAST_EDGE.railCenterX - 0.05; // W-beam and post depth 0.10 m
    const bodyRadius = 1.02;
    const contact = probeEast(world, 390, bodyRadius);
    expect(contact?.blocker).toBe('perimeter');
    expect(Math.abs((contact!.x + bodyRadius) - railInnerFaceX)).toBeLessThanOrEqual(0.15);
    // Approach then reverse clear of the edge.
    expect(world.resolveCircle(contact!.x, 390, contact!.x - 2, 390, bodyRadius)).toBeNull();

    // Every east road-end barrier stops the car body within 0.15 m of the rail.
    const eastBarriers = campusRoads.edgeBarriers.filter((b) => b.nx > 0.99);
    expect(eastBarriers.length).toBeGreaterThan(10);
    for (const barrier of eastBarriers) {
      const hit = probeEast(world, barrier.z, bodyRadius);
      expect(hit?.blocker, `barrier z=${barrier.z}`).toMatch(/^prop:edge-barrier:/);
      expect(Math.abs((hit!.x + bodyRadius) - railInnerFaceX), `barrier z=${barrier.z}`).toBeLessThanOrEqual(0.15);
      expect(world.resolveCircle(hit!.x, barrier.z, hit!.x - 2, barrier.z, bodyRadius), `backoff z=${barrier.z}`).toBeNull();
    }
  });

  it('keeps the whole sampled east edge car body within 0.15 m of the rail', () => {
    const { world } = createGame();
    const railInnerFaceX = EXPECTED_EAST_EDGE.railCenterX - 0.05;
    const bodyRadius = 1.02;
    let checked = 0;
    const failures: string[] = [];
    for (let z = B.minZ + 6; z <= B.maxZ - 6; z += 9) {
      const startX = EXPECTED_EAST_EDGE.mapMaxX - 4;
      if (!world.isClear(startX, z, bodyRadius, 10)) continue; // building/tree occupies the probe start
      const hit = probeEast(world, z, bodyRadius, startX);
      if (!hit) { failures.push(`z=${z}: no east stop`); continue; }
      if (hit.blocker === 'perimeter' || hit.blocker.startsWith('prop:edge-barrier:')) {
        checked++;
        const bodyEdgeX = hit.x + bodyRadius;
        const gap = Math.abs(railInnerFaceX - bodyEdgeX);
        if (gap > 0.15) failures.push(`z=${z}: gap=${gap.toFixed(3)} blocker=${hit.blocker}`);
      } else if (hit.blocker !== 'cliff' && !hit.blocker.startsWith('building:')) {
        failures.push(`z=${z}: unexpected blocker ${hit.blocker} at x=${hit.x.toFixed(2)}`);
      }
    }
    expect(failures.slice(0, 10)).toEqual([]);
    expect(checked).toBeGreaterThan(100);
  });
});
