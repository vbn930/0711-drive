import { describe, expect, it } from 'vitest';
import {
  buildChunkBuildingGeometries,
  clipWallSurfaceForPassThrough,
  computeRoofUV,
  sampleTerrainHeight,
  selectWallTextureKey,
  triangulatePolygon3D,
  type Vec3,
} from '../../src/world3d/index.ts';
import {
  manifest,
  readBuildings,
  readTerrain,
  route,
  texturesManifest,
} from './fixtures.ts';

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
