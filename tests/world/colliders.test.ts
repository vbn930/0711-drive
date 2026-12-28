import { describe, expect, it } from 'vitest';
import type { SegmentCollider } from '../../src/contracts/world.ts';
import {
  parseCollidersFile,
  validateCollidersFile,
} from '../../src/world3d/index.ts';
// @ts-expect-error build script is plain ESM .mjs without .d.ts
import { buildCollidersData } from '../../scripts/build-colliders.mjs';
import {
  COLLIDERS_PATH,
  joinPilotPath,
  manifest,
  PILOT_DIR,
  readTextFile,
  route,
} from './fixtures.ts';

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

function minDistToLoopXZ(px: number, pz: number): number {
  let best = Infinity;
  for (let i = 0; i < route.loop.length - 1; i++) {
    const a = route.loop[i];
    const b = route.loop[i + 1];
    const d = distPointToSegXZ(px, pz, a[0], a[2], b[0], b[2]);
    if (d < best) best = d;
  }
  return best;
}

describe('W3: Static collider build determinism, completeness, and PWR 45 pass-through', () => {
  it('builds deterministically and matches committed assets/world/colliders.json byte-for-byte', () => {
    const run1 = JSON.stringify(buildCollidersData(PILOT_DIR).data) + '\n';
    const run2 = JSON.stringify(buildCollidersData(PILOT_DIR).data) + '\n';
    expect(run1).toBe(run2);

    const onDisk = readTextFile(COLLIDERS_PATH);
    expect(onDisk).toBe(run1);
    expect(new TextEncoder().encode(onDisk).byteLength).toBeLessThanOrEqual(
      300 * 1024,
    );
  });

  it('includes every LoD2 building footprint across all 19 pilot chunks and 6 outer perimeter edges', () => {
    const raw = JSON.parse(readTextFile(COLLIDERS_PATH)) as unknown;
    const parsed = parseCollidersFile(raw);

    // Count expected buildings and ground surfaces across all 19 chunks
    const expectedBuildingIds = new Set<string>();
    let expectedGroundSurfaces = 0;
    for (const chunk of manifest.chunks) {
      const bFile = JSON.parse(
        readTextFile(joinPilotPath(chunk.buildings.file)),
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
    expect(parsed.colliders.length).toBeGreaterThan(5000);
    expect(parsed.perimeter.tiles.length).toBe(19);
    expect(parsed.perimeter.edges.length).toBe(6);

    // Verify 3 footprints have interior holes
    const withHoles = parsed.footprints.filter((f) => f.rings.length > 1);
    expect(withHoles.length).toBe(3);
  });

  it('removes all PWR 45 (DEBW_5221000Qycz) wall segments within 5 m of the loop while keeping normal buildings solid', () => {
    const raw = JSON.parse(readTextFile(COLLIDERS_PATH)) as unknown;
    const parsed = parseCollidersFile(raw);

    const pwr45Segs = parsed.colliders.filter(
      (c): c is SegmentCollider =>
        c.shape === 'segment' && c.sourceId === 'DEBW_5221000Qycz',
    );
    expect(pwr45Segs.length).toBeGreaterThan(10);

    // Sample every 0.25 m along every PWR 45 collider segment: none may lie within 5 m of loop
    for (const seg of pwr45Segs) {
      const len = Math.hypot(seg.bx - seg.ax, seg.bz - seg.az);
      const steps = Math.max(2, Math.ceil(len / 0.25));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const x = seg.ax + (seg.bx - seg.ax) * t;
        const z = seg.az + (seg.bz - seg.az) * t;
        const d = minDistToLoopXZ(x, z);
        expect(d).toBeGreaterThanOrEqual(5.0);
      }
    }

    // PWR 45 footprints must carry corridor metadata
    const pwr45Footprints = parsed.footprints.filter(
      (f) => f.id === 'DEBW_5221000Qycz',
    );
    expect(pwr45Footprints.length).toBeGreaterThan(0);
    for (const fp of pwr45Footprints) {
      expect(fp.corridor).toBeDefined();
      expect(fp.corridor!.halfWidthM).toBe(5);
      expect(fp.corridor!.centerline.length).toBeGreaterThanOrEqual(4);
    }

    // Normal building (NWZ I: DEBW_5221000QfQm) has intact wall segments and no corridor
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

  it('rejects unsupported collider schema versions', () => {
    expect(() => validateCollidersFile({ schema: 'campus-colliders/9.9' })).toThrow(
      /Unsupported colliders schema/,
    );
  });
});
