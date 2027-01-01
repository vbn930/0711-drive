import { describe, expect, it } from 'vitest';
import {
  buildChunkBuildingGeometries,
  clipWallSurfaceForPassThrough,
  collectHiddenBuildingIds,
  computeRoofUV,
  sampleTerrainHeight,
  selectWallTextureKey,
  triangulatePolygon3D,
  type BuildingData,
  type BuildingReplacementRef,
  type PassThroughSpec,
  type Vec2,
  type Vec3,
} from '../../src/world3d/index.ts';
import {
  manifest,
  readBuildings,
  readTerrain,
  route,
  texturesManifest,
} from './fixtures.ts';
import { boxBuilding } from './campusFixture.ts';

describe('Building geometry builder, roof UVs, facade rules, and M3 underpass clipping', () => {
  it('triangulates polygons with interior holes and skips degenerate surfaces', () => {
    const outer = [0, 10, 0, 0, 10, 10, 10, 10, 10, 10, 10, 0];
    const hole = [3, 10, 3, 7, 10, 3, 7, 10, 7, 3, 10, 7];
    const tri = triangulatePolygon3D([outer, hole]);
    expect(tri).not.toBeNull();
    expect(tri!.normal.y).toBeCloseTo(1, 5);

    const tiny = [0, 0, 0, 0.1, 0, 0, 0, 0, 0.1];
    expect(triangulatePolygon3D([tiny])).toBeNull();
  });

  it('keeps all roof UVs inside [0, 1] across all 19 chunks', () => {
    for (const chunk of manifest.chunks) {
      if (chunk.buildings.count === 0) continue;
      const { data } = readBuildings(chunk.id);
      for (const b of data.buildings) {
        for (const s of b.surfaces) {
          if (s.kind !== 'roof') continue;
          for (const ring of s.rings) {
            for (let i = 0; i + 2 < ring.length; i += 3) {
              const [u, v] = computeRoofUV(
                ring[i],
                ring[i + 2],
                chunk.roofTexture.boundsLocal,
              );
              expect(u).toBeGreaterThanOrEqual(-1e-4);
              expect(u).toBeLessThanOrEqual(1 + 1e-4);
              expect(v).toBeGreaterThanOrEqual(-1e-4);
              expect(v).toBeLessThanOrEqual(1 + 1e-4);
            }
          }
        }
      }
    }
  });

  it('selects expected facade texture keys for landmarks and functions', () => {
    expect(
      selectWallTextureKey(
        { id: 'DEBW_5221000QfQm', function: '31001_3023', measuredHeight: 56.45 },
        texturesManifest,
      ),
    ).toBe('glass_ribbon');
    expect(
      selectWallTextureKey(
        { id: 'DEBW_residential_01', function: '31001_1010', measuredHeight: 9.2 },
        texturesManifest,
      ),
    ).toBe('punched_brick');
    expect(
      selectWallTextureKey(
        { id: 'DEBW_unknown_01', function: null, measuredHeight: null },
        texturesManifest,
      ),
    ).toBe('facade_tiles');
  });

  it('M3: preserves PWR 45 upper fascia walls above 4.5 m envelope while opening roadway underpass', () => {
    const { chunk, heights } = readTerrain('c_2030_21597');
    const { data } = readBuildings('c_2030_21597');
    const pwr45 = data.buildings.find((b) => b.id === 'DEBW_5221000Qycz')!;
    const passSpec = route.passThrough.find(
      (p) => p.buildingId === 'DEBW_5221000Qycz',
    )!;
    const [wx, , wz] = chunk.worldPosition;
    const loopLocal: Vec3[] = route.loop.map((p) => [p[0] - wx, p[1], p[2] - wz]);
    const sampleY = (lx: number, lz: number) =>
      sampleTerrainHeight(heights, 101, 101, 2.5, lx, lz);

    for (const idx of [58, 62, 72, 109]) {
      const surface = pwr45.surfaces[idx];
      expect(surface.kind).toBe('wall');
      const clipped = clipWallSurfaceForPassThrough(
        surface.rings,
        passSpec,
        loopLocal,
        sampleY,
      );
      expect(clipped).toHaveLength(1);
      expect(clipped[0]).toBe(surface.rings);
    }

    const built = buildChunkBuildingGeometries({
      buildings: [pwr45],
      roofBoundsLocal: chunk.roofTexture.boundsLocal,
      texturesManifest,
      passThroughSpecs: route.passThrough,
      loopLocal,
      sampleTerrainLocalY: sampleY,
    });

    const wallGeo = built.wallGeometries.get('glass_curtain')!;
    expect(wallGeo).toBeDefined();
    const pos = wallGeo.getAttribute('position');
    const normals = wallGeo.getAttribute('normal');
    let ceilingVertices = 0;
    let verticesInCorridorLow = 0;
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const ly = pos.getY(i);
      const lz = pos.getZ(i);
      if (lx > 40 && lx < 56 && lz > 205 && lz < 249 && normals.getY(i) < -0.99 &&
          Math.abs(ly - sampleY(lx, lz) - passSpec.assumedClearanceM) < 0.01) ceilingVertices++;
      if (lx > 45.5 && lx < 51.5 && lz > 206 && lz < 246) {
        const terrY = sampleY(lx, lz);
        if (ly < terrY + 4.3) verticesInCorridorLow++;
      }
    }
    expect(verticesInCorridorLow).toBe(0);
    expect(ceilingVertices).toBeGreaterThanOrEqual(4);
    built.roofGeometry?.dispose();
    wallGeo.dispose();
  });
});

describe('W10: pass-through openings on their own centerlines and the replacement hook', () => {
  const ORIGIN: Vec2 = [-750, -500];
  const flat = () => 0;
  // The route loop runs nowhere near the test buildings.
  const loopLocal: Vec3[] = [
    [0, 0, 240],
    [250, 0, 240],
  ];
  /** A passage along x (chunk-local z) or along z (chunk-local x), in world coordinates. */
  const passage = (
    buildingId: string,
    axis: 'x' | 'z',
    at: number,
    halfWidth = 4,
    clearance = 4,
  ): PassThroughSpec => ({
    buildingId,
    assumedClearanceM: clearance,
    corridorHalfWidthM: halfWidth,
    centerline:
      axis === 'x'
        ? [
            [ORIGIN[0], ORIGIN[1] + at],
            [ORIGIN[0] + 250, ORIGIN[1] + at],
          ]
        : [
            [ORIGIN[0] + at, ORIGIN[1]],
            [ORIGIN[0] + at, ORIGIN[1] + 250],
          ],
  });

  function build(
    buildings: BuildingData[],
    passThroughSpecs: PassThroughSpec[],
    hiddenBuildingIds?: ReadonlySet<string>,
  ) {
    return buildChunkBuildingGeometries({
      buildings,
      roofBoundsLocal: [0, 0, 250, 250],
      texturesManifest,
      passThroughSpecs,
      loopLocal,
      originXZ: ORIGIN,
      hiddenBuildingIds,
      sampleTerrainLocalY: flat,
    });
  }

  /** Triangles of all wall batches as [x, y, z] corner triples. */
  function wallTriangles(built: ReturnType<typeof build>): number[][][] {
    const out: number[][][] = [];
    for (const geo of built.wallGeometries.values()) {
      const pos = geo.getAttribute('position');
      const index = geo.getIndex()!.array;
      for (let i = 0; i < index.length; i += 3) {
        out.push(
          [index[i], index[i + 1], index[i + 2]].map((v) => [pos.getX(v), pos.getY(v), pos.getZ(v)]),
        );
      }
    }
    return out;
  }

  /** Vertical wall triangles reaching below `y` that overlap the box in plan. */
  const lowWalls = (built: ReturnType<typeof build>, x0: number, z0: number, x1: number, z1: number, y = 3.9) =>
    wallTriangles(built).filter((tri) => {
      const xs = tri.map((p) => p[0]);
      const ys = tri.map((p) => p[1]);
      const zs = tri.map((p) => p[2]);
      return (
        Math.max(...xs) > x0 && Math.min(...xs) < x1 &&
        Math.max(...zs) > z0 && Math.min(...zs) < z1 &&
        Math.min(...ys) < y && Math.max(...ys) - Math.min(...ys) > 0.01
      );
    }).length;

  /** Horizontal ceiling triangles at height `y` around chunk-local (x, z). */
  const ceilings = (built: ReturnType<typeof build>, x: number, z: number, y = 4) =>
    wallTriangles(built).filter(
      (tri) =>
        tri.every((p) => Math.abs(p[1] - y) < 0.01) &&
        Math.min(...tri.map((p) => p[0])) <= x && Math.max(...tri.map((p) => p[0])) >= x &&
        Math.min(...tri.map((p) => p[2])) <= z && Math.max(...tri.map((p) => p[2])) >= z,
    ).length;

  const west = boxBuilding('WEST', 40, 40, 70, 80);
  const east = boxBuilding('EAST', 150, 100, 190, 120);

  it('opens two buildings along their own centerlines, away from the route loop', () => {
    const closed = build([west, east], []);
    // Both passages cross two walls: at z=60 through WEST, at x=170 through EAST.
    expect(lowWalls(closed, 39, 56, 71, 64)).toBeGreaterThan(0);
    expect(lowWalls(closed, 166, 99, 174, 121)).toBeGreaterThan(0);

    const open = build([west, east], [passage('WEST', 'x', 60), passage('EAST', 'z', 170)]);
    expect(lowWalls(open, 39, 56.5, 71, 63.5)).toBe(0);
    expect(lowWalls(open, 166.5, 99, 173.5, 121)).toBe(0);
    // Abutments beside each opening still reach the ground.
    expect(lowWalls(open, 39, 40, 71, 55)).toBeGreaterThan(0);
    expect(lowWalls(open, 150, 99, 165, 121)).toBeGreaterThan(0);
    // The road lies under the middle of each footprint, far from every vertex.
    expect(ceilings(open, 55, 60)).toBeGreaterThan(0);
    expect(ceilings(open, 170, 110)).toBeGreaterThan(0);
    expect(ceilings(closed, 55, 60)).toBe(0);
  });

  it('opens two passages through one building at their own clearances', () => {
    const long = boxBuilding('LONG', 40, 40, 140, 60);
    const open = build([long], [passage('LONG', 'z', 60, 4, 4), passage('LONG', 'z', 120, 3, 5)]);
    expect(lowWalls(open, 56.5, 39, 63.5, 61)).toBe(0);
    expect(lowWalls(open, 117.5, 39, 122.5, 61, 4.9)).toBe(0);
    expect(lowWalls(open, 75, 39, 105, 61)).toBeGreaterThan(0);
  });

  it('a centerline equal to the route loop gives the same walls as omitting it', () => {
    const { chunk, heights } = readTerrain('c_2030_21597');
    const pwr45 = readBuildings('c_2030_21597').data.buildings.find(
      (b) => b.id === 'DEBW_5221000Qycz',
    )!;
    const [wx, , wz] = chunk.worldPosition;
    const options = {
      buildings: [pwr45],
      roofBoundsLocal: chunk.roofTexture.boundsLocal,
      texturesManifest,
      loopLocal: route.loop.map((p): Vec3 => [p[0] - wx, p[1], p[2] - wz]),
      originXZ: [wx, wz] as Vec2,
      sampleTerrainLocalY: (lx: number, lz: number) =>
        sampleTerrainHeight(heights, 101, 101, 2.5, lx, lz),
    };
    const fromLoop = buildChunkBuildingGeometries({ ...options, passThroughSpecs: route.passThrough });
    const fromLine = buildChunkBuildingGeometries({
      ...options,
      loopLocal: [],
      passThroughSpecs: route.passThrough.map((spec) => ({
        ...spec,
        centerline: route.loop.map((p): Vec2 => [p[0], p[2]]),
      })),
    });
    expect([...fromLine.wallGeometries.keys()]).toEqual([...fromLoop.wallGeometries.keys()]);
    for (const [key, geo] of fromLine.wallGeometries) {
      const a = Array.from(geo.getAttribute('position').array);
      const b = Array.from(fromLoop.wallGeometries.get(key)!.getAttribute('position').array);
      expect(a).toHaveLength(b.length);
      a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 3));
    }
  });

  it('skips the LoD2 ids of replacements and changes nothing without them', () => {
    const ref = (hideLod2Ids: string[]): BuildingReplacementRef => ({
      id: 'glb',
      hideLod2Ids,
      worldPosition: [0, 0, 0],
      rotationYRad: 0,
      detailedGlb: 'a.glb',
      distantGlb: 'b.glb',
      switchDistanceM: 80,
    });
    expect(collectHiddenBuildingIds(undefined, []).size).toBe(0);
    const hidden = collectHiddenBuildingIds([ref(['WEST'])], undefined, [ref(['OTHER'])]);
    expect([...hidden].sort()).toEqual(['OTHER', 'WEST']);

    const all = build([west, east], []);
    const without = build([west, east], [], new Set());
    const replaced = build([west, east], [], hidden);
    const eastOnly = build([east], []);
    const vertices = (b: ReturnType<typeof build>) =>
      [b.roofGeometry, ...b.wallGeometries.values()].reduce(
        (n, geo) => n + geo!.getAttribute('position').count,
        0,
      );
    expect(vertices(without)).toBe(vertices(all));
    expect(without.buildingCount).toBe(2);
    expect(vertices(replaced)).toBe(vertices(eastOnly));
    expect(vertices(replaced)).toBeLessThan(vertices(all));
    expect(replaced.buildingCount).toBe(1);
  });
});
