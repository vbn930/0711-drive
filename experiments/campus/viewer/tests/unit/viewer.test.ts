import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildChunkBuildingGeometries,
  computeRoofUV,
  selectWallTextureKey,
  triangulatePolygon3D,
} from '../../src/buildings';
import {
  chunkIndexFromUtm,
  gameToWorldXZ,
  localToUtm,
  localToWorld,
  utmToLocal,
  utmToWorld,
  worldToLocal,
  worldToUtm,
} from '../../src/coords';
import {
  loadChunksResilient,
  validateManifest,
  validateTexturesManifest,
  type FetchLike,
} from '../../src/loader';
import {
  buildTerrainGeometry,
  decodeTerrainI16,
  sampleTerrainHeight,
} from '../../src/terrain';
import type {
  BuildingsFile,
  GameMapData,
  PilotManifest,
  RouteFile,
  TexturesManifest,
  Vec3,
} from '../../src/types';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CAMPUS_ROOT = path.resolve(__dirname, '..', '..', '..');
const REPO_ROOT = path.resolve(CAMPUS_ROOT, '..', '..');
const PILOT_DIR = path.join(CAMPUS_ROOT, 'fixtures', 'pilot');
const TEXTURES_DIR = path.join(CAMPUS_ROOT, 'fixtures', 'textures');

const manifest = JSON.parse(
  fs.readFileSync(path.join(PILOT_DIR, 'manifest.json'), 'utf8'),
) as PilotManifest;
const route = JSON.parse(
  fs.readFileSync(path.join(PILOT_DIR, 'route.json'), 'utf8'),
) as RouteFile;
const texturesManifest = JSON.parse(
  fs.readFileSync(path.join(TEXTURES_DIR, 'textures.json'), 'utf8'),
) as TexturesManifest;
const gameMap = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, 'src', 'data', 'campus-map.json'), 'utf8'),
) as GameMapData;

function readTerrain(chunkId: string) {
  const chunk = manifest.chunks.find((c) => c.id === chunkId)!;
  const raw = fs.readFileSync(path.join(PILOT_DIR, chunk.terrain.file));
  const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  return { chunk, heights: decodeTerrainI16(buf, chunk.terrain) };
}

function readBuildings(chunkId: string) {
  const chunk = manifest.chunks.find((c) => c.id === chunkId)!;
  const data = JSON.parse(
    fs.readFileSync(path.join(PILOT_DIR, chunk.buildings.file), 'utf8'),
  ) as BuildingsFile;
  return { chunk, data };
}

describe('U1: Coordinate round-trips (chunk local <-> world <-> UTM)', () => {
  it('round-trips every chunk origin and interior sample with < 1 mm error', () => {
    for (const chunk of manifest.chunks) {
      const sampleLocal: Vec3 = [123.456, 17.89, 201.234];

      // local -> world -> UTM -> world -> local
      const world = localToWorld(...sampleLocal, chunk.worldPosition);
      const utm = worldToUtm(
        ...world,
        manifest.regionOriginUtm,
        manifest.heightOrigin,
      );
      const utmDirect = localToUtm(
        ...sampleLocal,
        chunk.originUtm,
        manifest.heightOrigin,
      );

      for (let i = 0; i < 3; i++) {
        expect(Math.abs(utm[i] - utmDirect[i])).toBeLessThan(1e-3);
      }

      const backWorld = utmToWorld(
        ...utm,
        manifest.regionOriginUtm,
        manifest.heightOrigin,
      );
      const backLocal = worldToLocal(...backWorld, chunk.worldPosition);
      const backLocalDirect = utmToLocal(
        ...utm,
        chunk.originUtm,
        manifest.heightOrigin,
      );

      for (let i = 0; i < 3; i++) {
        expect(Math.abs(backLocal[i] - sampleLocal[i])).toBeLessThan(1e-3);
        expect(Math.abs(backLocalDirect[i] - sampleLocal[i])).toBeLessThan(1e-3);
      }

      const [ix, iy] = chunkIndexFromUtm(utm[0], utm[1], manifest.chunkSize);
      expect(ix).toBe(chunk.ix);
      expect(iy).toBe(chunk.iy);
    }
  });
});

describe('U2: Terrain int16 decode, seam continuity, and triangle interpolation', () => {
  it('matches adjacent chunk borders exactly on E-W and N-S seams', () => {
    const west = readTerrain('c_2030_21596');
    const east = readTerrain('c_2031_21596');
    const north = readTerrain('c_2030_21597');

    // East edge of c_2030_21596 (x=250) == West edge of c_2031_21596 (x=0)
    for (let z = 0; z <= 250; z += 2.5) {
      const hW = sampleTerrainHeight(west.heights, 101, 101, 2.5, 250, z);
      const hE = sampleTerrainHeight(east.heights, 101, 101, 2.5, 0, z);
      expect(Math.abs(hW - hE)).toBeLessThan(1e-5);
    }

    // North edge of c_2030_21596 (z=0) == South edge of c_2030_21597 (z=250)
    for (let x = 0; x <= 250; x += 2.5) {
      const hS = sampleTerrainHeight(west.heights, 101, 101, 2.5, x, 0);
      const hN = sampleTerrainHeight(north.heights, 101, 101, 2.5, x, 250);
      expect(Math.abs(hS - hN)).toBeLessThan(1e-5);
    }
  });

  it('matches SW-NE diagonal mesh triangle plane exactly', () => {
    // Asymmetric 2x2 cell heights so NW-SE and SW-NE diagonals differ sharply
    const heights = new Float32Array([0, 10, 10, 0]); // NW=0, NE=10, SW=10, SE=0
    const geo = buildTerrainGeometry(heights, 2, 2, 2.5, 1, 2.5, 0);
    const pos = geo.getAttribute('position');
    const idx = geo.getIndex()!;

    // First two triangles must split along SW-NE diagonal: (0,2,1) and (2,3,1)
    expect(Array.from(idx.array.slice(0, 6))).toEqual([0, 2, 1, 2, 3, 1]);

    // Sample point inside NW-SW-NE triangle (fx=0.2, fz=0.2 -> fx+fz=0.4 <= 1)
    const h1 = sampleTerrainHeight(heights, 2, 2, 2.5, 0.5, 0.5);
    expect(h1).toBeCloseTo(0 + 0.2 * 10 + 0.2 * 10, 5);

    // Sample point inside SW-SE-NE triangle (fx=0.8, fz=0.8 -> fx+fz=1.6 > 1)
    const h2 = sampleTerrainHeight(heights, 2, 2, 2.5, 2.0, 2.0);
    expect(h2).toBeCloseTo(0 + 0.2 * 10 + 0.2 * 10, 5);

    // Verify vertex 0 position
    expect(pos.getX(0)).toBe(0);
    expect(pos.getY(0)).toBe(0);
    expect(pos.getZ(0)).toBe(0);
    geo.dispose();
  });
});

describe('U3: Game -> world affine transform', () => {
  it('maps game spawn within 0.1 m of route.json spawn', () => {
    const [wx, wz] = gameToWorldXZ(
      gameMap.spawn.position[0],
      gameMap.spawn.position[1],
      route.gameToWorld,
    );
    const err = Math.hypot(wx - route.spawn[0], wz - route.spawn[2]);
    expect(err).toBeLessThan(0.1);
  });
});

describe('U4: Polygon triangulation, holes, degenerate skipping, and underpass opening', () => {
  it('triangulates a polygon with an interior hole preserving outward +Y normal', () => {
    // 10x10 horizontal roof with a 4x4 courtyard hole
    const outer = [0, 10, 0, 0, 10, 10, 10, 10, 10, 10, 10, 0];
    const hole = [3, 10, 3, 7, 10, 3, 7, 10, 7, 3, 10, 7];
    const tri = triangulatePolygon3D([outer, hole]);
    expect(tri).not.toBeNull();
    expect(tri!.normal.y).toBeCloseTo(1, 5);

    // Total triangulated area must equal 100 - 16 = 84 m^2
    let totalArea = 0;
    for (let i = 0; i < tri!.indices.length; i += 3) {
      const a = tri!.indices[i] * 3;
      const b = tri!.indices[i + 1] * 3;
      const c = tri!.indices[i + 2] * 3;
      const abx = tri!.positions[b] - tri!.positions[a];
      const aby = tri!.positions[b + 1] - tri!.positions[a + 1];
      const abz = tri!.positions[b + 2] - tri!.positions[a + 2];
      const acx = tri!.positions[c] - tri!.positions[a];
      const acy = tri!.positions[c + 1] - tri!.positions[a + 1];
      const acz = tri!.positions[c + 2] - tri!.positions[a + 2];
      const cx = aby * acz - abz * acy;
      const cy = abz * acx - abx * acz;
      const cz = abx * acy - aby * acx;
      // Normal must point +Y
      expect(cy).toBeGreaterThan(0);
      totalArea += Math.hypot(cx, cy, cz) * 0.5;
    }
    expect(totalArea).toBeCloseTo(84, 3);
  });

  it('skips degenerate surfaces smaller than 0.05 m^2', () => {
    // Tiny 0.1 m x 0.1 m triangle (area = 0.005 m^2 < 0.05 m^2)
    const tiny = [0, 0, 0, 0.1, 0, 0, 0, 0, 0.1];
    expect(triangulatePolygon3D([tiny])).toBeNull();
  });

  it('builds real NWZ & PWR45 chunks with zero NaNs and opens PWR45 underpass', () => {
    for (const cid of ['c_2030_21596', 'c_2030_21597']) {
      const { chunk, heights } = readTerrain(cid);
      const { data } = readBuildings(cid);
      const [wx, , wz] = chunk.worldPosition;
      const loopLocal: Vec3[] = route.loop.map((p) => [p[0] - wx, p[1], p[2] - wz]);

      const built = buildChunkBuildingGeometries({
        buildings: data.buildings,
        roofBoundsLocal: chunk.roofTexture.boundsLocal,
        texturesManifest,
        passThroughSpecs: route.passThrough,
        loopLocal,
        sampleTerrainLocalY: (lx, lz) =>
          sampleTerrainHeight(heights, 101, 101, 2.5, lx, lz),
      });

      expect(built.roofGeometry).not.toBeNull();
      expect(built.wallGeometries.size).toBeGreaterThan(0);

      const geos = [built.roofGeometry!, ...built.wallGeometries.values()];
      for (const geo of geos) {
        const pos = geo.getAttribute('position');
        const uv = geo.getAttribute('uv');
        for (let i = 0; i < pos.array.length; i++) {
          expect(Number.isFinite(pos.array[i])).toBe(true);
        }
        for (let i = 0; i < uv.array.length; i++) {
          expect(Number.isFinite(uv.array[i])).toBe(true);
        }
        geo.dispose();
      }
    }

    // Specifically verify DEBW_5221000Qycz has no wall vertex blocking the road below clearance
    const { chunk, heights } = readTerrain('c_2030_21597');
    const { data } = readBuildings('c_2030_21597');
    const pwr45 = data.buildings.find((b) => b.id === 'DEBW_5221000Qycz')!;
    const [wx, , wz] = chunk.worldPosition;
    const loopLocal: Vec3[] = route.loop.map((p) => [p[0] - wx, p[1], p[2] - wz]);

    const builtPwr45 = buildChunkBuildingGeometries({
      buildings: [pwr45],
      roofBoundsLocal: chunk.roofTexture.boundsLocal,
      texturesManifest,
      passThroughSpecs: route.passThrough,
      loopLocal,
      sampleTerrainLocalY: (lx, lz) =>
        sampleTerrainHeight(heights, 101, 101, 2.5, lx, lz),
    });

    const wallGeo = builtPwr45.wallGeometries.get('glass_curtain')!;
    expect(wallGeo).toBeDefined();
    const pos = wallGeo.getAttribute('position');
    let verticesInCorridorLow = 0;
    for (let i = 0; i < pos.count; i++) {
      const lx = pos.getX(i);
      const ly = pos.getY(i);
      const lz = pos.getZ(i);
      // Center of the roadway under PWR45 is around x in [45.5, 51.5], z in [206, 246]
      if (lx > 45.5 && lx < 51.5 && lz > 206 && lz < 246) {
        const terrY = sampleTerrainHeight(heights, 101, 101, 2.5, lx, lz);
        if (ly < terrY + 4.3) {
          verticesInCorridorLow++;
        }
      }
    }
    expect(verticesInCorridorLow).toBe(0);
    builtPwr45.roofGeometry?.dispose();
    wallGeo.dispose();
  });
});

describe('U5: Roof UV bounds and Terrain UV north/south orientation', () => {
  it('keeps all roof UVs inside [0, 1] across all 19 real chunks', () => {
    for (const chunk of manifest.chunks) {
      if (chunk.buildings.count === 0) continue;
      const data = JSON.parse(
        fs.readFileSync(path.join(PILOT_DIR, chunk.buildings.file), 'utf8'),
      ) as BuildingsFile;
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

  it('maps terrain north edge (z=0) to v=1 and south edge (z=250) to v=0', () => {
    const { heights } = readTerrain('c_2030_21596');
    const geo = buildTerrainGeometry(heights, 101, 101, 2.5, 4, 250, 0);
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');

    // Row 0, Col 0 -> NW corner (x=0, z=0) -> u=0, v=1
    expect(pos.getX(0)).toBe(0);
    expect(pos.getZ(0)).toBe(0);
    expect(uv.getX(0)).toBeCloseTo(0, 6);
    expect(uv.getY(0)).toBeCloseTo(1, 6);

    // Last grid vertex -> SE corner (x=250, z=250) -> u=1, v=0
    const last = pos.count - 1;
    expect(pos.getX(last)).toBe(250);
    expect(pos.getZ(last)).toBe(250);
    expect(uv.getX(last)).toBeCloseTo(1, 6);
    expect(uv.getY(last)).toBeCloseTo(0, 6);
    geo.dispose();
  });
});

describe('U6: Facade texture selection rules', () => {
  it('selects glass_ribbon for NWZ, punched_brick for residential, facade_tiles for unknown', () => {
    expect(
      selectWallTextureKey(
        { id: 'DEBW_5221000QfQm', function: '31001_3023', measuredHeight: 56.45 },
        texturesManifest,
      ),
    ).toBe('glass_ribbon');
    expect(
      selectWallTextureKey(
        { id: 'DEBW_5221000Qfvo', function: '31001_3023', measuredHeight: 56.87 },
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
        { id: 'DEBW_industrial_01', function: '31001_2112', measuredHeight: 15.0 },
        texturesManifest,
      ),
    ).toBe('metal_cladding');
    expect(
      selectWallTextureKey(
        { id: 'DEBW_unknown_01', function: '99999_0000', measuredHeight: 8.0 },
        texturesManifest,
      ),
    ).toBe('facade_tiles');
    expect(
      selectWallTextureKey(
        { id: 'DEBW_null_01', function: null, measuredHeight: null },
        texturesManifest,
      ),
    ).toBe('facade_tiles');
  });
});

describe('U7: Schema validation and resilient 404 chunk loading', () => {
  it('rejects unknown schema versions', () => {
    expect(() =>
      validateManifest({ ...manifest, schema: 'campus-tile/0.2' }),
    ).toThrow(/Unsupported campus-tile schema/);
    expect(() =>
      validateTexturesManifest({
        ...texturesManifest,
        schema: 'campus-textures/0.9',
      }),
    ).toThrow(/Unsupported campus-textures schema/);
  });

  it('continues loading remaining chunks when one chunk returns 404', async () => {
    const sampleChunks = manifest.chunks.slice(0, 3);
    const brokenId = sampleChunks[1].id;

    const mockFetch: FetchLike = async (url: string) => {
      if (url.includes(brokenId)) {
        return new Response('Not Found', { status: 404 });
      }
      const rel = url.replace(/^\/data\/pilot\//, '');
      const fullPath = path.join(PILOT_DIR, rel);
      const bytes = fs.readFileSync(fullPath);
      return new Response(bytes, { status: 200 });
    };

    const result = await loadChunksResilient(
      '/data/pilot/manifest.json',
      sampleChunks,
      mockFetch,
    );

    expect(result.loaded.size).toBe(2);
    expect(result.loaded.has(sampleChunks[0].id)).toBe(true);
    expect(result.loaded.has(sampleChunks[2].id)).toBe(true);
    expect(result.failed.size).toBe(1);
    expect(result.failed.has(brokenId)).toBe(true);
  });
});
