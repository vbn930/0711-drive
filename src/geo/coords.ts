import type { CampusMapData, Vec2 } from '../types/map.ts';

/**
 * Affine transform from v0.1 game coordinates (campus-map.json) to campus-tile/0.1 world coordinates:
 *   worldX = worldX[0] * gameX + worldX[1] * gameZ + worldX[2]
 *   worldZ = worldZ[0] * gameX + worldZ[1] * gameZ + worldZ[2]
 */
export interface GameToWorldAffine {
  readonly worldX: readonly [number, number, number];
  readonly worldZ: readonly [number, number, number];
}

/**
 * Fitted affine from experiments/campus/fixtures/pilot/route.json (maxResidualM: 0.0438).
 */
export const DEFAULT_GAME_TO_WORLD: GameToWorldAffine = {
  worldX: [1.00259226, 0.00138627, -281.33552157],
  worldZ: [-0.0013903, 0.9996882, -425.84400193],
};

/** Transform a 2D point from v0.1 game coordinates into campus-tile/0.1 world coordinates. */
export function gameToWorld(
  x: number,
  z: number,
  affine: GameToWorldAffine = DEFAULT_GAME_TO_WORLD,
): Vec2 {
  const [ax, bx, cx] = affine.worldX;
  const [az, bz, cz] = affine.worldZ;
  return [ax * x + bx * z + cx, az * x + bz * z + cz];
}

/** Transform a 2D direction vector using the linear part of the affine transform. */
export function gameVecToWorld(
  dx: number,
  dz: number,
  affine: GameToWorldAffine = DEFAULT_GAME_TO_WORLD,
): Vec2 {
  const [ax, bx] = affine.worldX;
  const [az, bz] = affine.worldZ;
  return [ax * dx + bx * dz, az * dx + bz * dz];
}

/** Transform a 2D unit normal vector and re-normalize to unit length. */
export function gameNormalToWorld(
  nx: number,
  nz: number,
  affine: GameToWorldAffine = DEFAULT_GAME_TO_WORLD,
): Vec2 {
  const [wx, wz] = gameVecToWorld(nx, nz, affine);
  const len = Math.hypot(wx, wz);
  if (len < 1e-12) return [0, 1];
  return [wx / len, wz / len];
}

/**
 * Transform a heading or facing angle (radians; forward = (sin a, cos a))
 * by transforming its direction vector through the linear part of the affine.
 */
export function gameHeadingToWorld(
  heading: number,
  affine: GameToWorldAffine = DEFAULT_GAME_TO_WORLD,
): number {
  const [wx, wz] = gameVecToWorld(Math.sin(heading), Math.cos(heading), affine);
  return Math.atan2(wx, wz);
}

/**
 * Convert an entire CampusMapData from v0.1 game coordinates to campus-tile/0.1 world coordinates.
 * Returns a fresh copy without mutating the input map.
 */
export function toWorldMap(
  map: CampusMapData,
  affine: GameToWorldAffine = DEFAULT_GAME_TO_WORLD,
): CampusMapData {
  const pt = (p: Vec2): Vec2 => gameToWorld(p[0], p[1], affine);
  const norm = (n: Vec2): Vec2 => gameNormalToWorld(n[0], n[1], affine);
  const ang = (a: number): number => gameHeadingToWorld(a, affine);

  const anchors: CampusMapData['anchors'] = {};
  for (const [key, anchor] of Object.entries(map.anchors)) {
    anchors[key] = {
      ...anchor,
      position: pt(anchor.position),
    };
  }

  return {
    meta: {
      ...map.meta,
      origin: { ...map.meta.origin },
    },
    spawn: {
      ...map.spawn,
      position: pt(map.spawn.position),
      roadAnchor: pt(map.spawn.roadAnchor),
      heading: ang(map.spawn.heading),
    },
    anchors,
    loop: {
      points: map.loop.points.map(pt),
      segments: map.loop.segments.map((s) => ({ ...s })),
    },
    spur: {
      ...map.spur,
      points: map.spur.points.map(pt),
      nodeIds: [...map.spur.nodeIds],
      gate: {
        ...map.spur.gate,
        position: pt(map.spur.gate.position),
        normal: norm(map.spur.gate.normal),
      },
      turningApron: {
        ...map.spur.turningApron,
        center: pt(map.spur.turningApron.center),
      },
    },
    buildings: map.buildings.map((b) => ({
      ...b,
      center: pt(b.center),
      polygon: b.polygon.map(pt),
    })),
    woods: map.woods.map((w) => ({
      ...w,
      polygon: w.polygon.map(pt),
    })),
    trees: map.trees.map(([x, z, scale, coniferFlag]) => {
      const [wx, wz] = gameToWorld(x, z, affine);
      return [wx, wz, scale, coniferFlag];
    }),
    busStops: map.busStops.map((s) => ({
      ...s,
      position: pt(s.position),
    })),
    subwayEntrances: map.subwayEntrances.map((s) => ({
      ...s,
      position: pt(s.position),
    })),
    signs: map.signs.map((s) => ({
      ...s,
      position: pt(s.position),
      facing: ang(s.facing),
    })),
    branchClosures: map.branchClosures.map((c) => ({
      ...c,
      position: pt(c.position),
      normal: norm(c.normal),
    })),
  };
}
