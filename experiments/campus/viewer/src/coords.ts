import type { GameToWorldAffine, Vec2, Vec3 } from './types';

export function utmToWorld(
  e: number,
  n: number,
  h: number,
  regionOriginUtm: Vec2,
  heightOrigin: number,
): Vec3 {
  return [e - regionOriginUtm[0], h - heightOrigin, regionOriginUtm[1] - n];
}

export function worldToUtm(
  x: number,
  y: number,
  z: number,
  regionOriginUtm: Vec2,
  heightOrigin: number,
): Vec3 {
  return [regionOriginUtm[0] + x, regionOriginUtm[1] - z, heightOrigin + y];
}

export function localToWorld(
  lx: number,
  ly: number,
  lz: number,
  chunkWorldPos: Vec3,
): Vec3 {
  return [
    chunkWorldPos[0] + lx,
    chunkWorldPos[1] + ly,
    chunkWorldPos[2] + lz,
  ];
}

export function worldToLocal(
  wx: number,
  wy: number,
  wz: number,
  chunkWorldPos: Vec3,
): Vec3 {
  return [
    wx - chunkWorldPos[0],
    wy - chunkWorldPos[1],
    wz - chunkWorldPos[2],
  ];
}

export function localToUtm(
  lx: number,
  ly: number,
  lz: number,
  chunkOriginUtm: Vec2,
  heightOrigin: number,
): Vec3 {
  return [chunkOriginUtm[0] + lx, chunkOriginUtm[1] - lz, heightOrigin + ly];
}

export function utmToLocal(
  e: number,
  n: number,
  h: number,
  chunkOriginUtm: Vec2,
  heightOrigin: number,
): Vec3 {
  return [e - chunkOriginUtm[0], h - heightOrigin, chunkOriginUtm[1] - n];
}

export function gameToWorldXZ(
  gameX: number,
  gameZ: number,
  affine: GameToWorldAffine,
): Vec2 {
  const [ax, bx, cx] = affine.worldX;
  const [az, bz, cz] = affine.worldZ;
  return [ax * gameX + bx * gameZ + cx, az * gameX + bz * gameZ + cz];
}

export function chunkIndexFromUtm(
  e: number,
  n: number,
  chunkSize: number,
): Vec2 {
  return [Math.floor(e / chunkSize), Math.floor(n / chunkSize)];
}

export function distanceToChunkXZ(
  wx: number,
  wz: number,
  chunkWorldPos: Vec3,
  chunkSize: number,
): number {
  const minX = chunkWorldPos[0];
  const maxX = minX + chunkSize;
  const minZ = chunkWorldPos[2];
  const maxZ = minZ + chunkSize;
  const dx = wx < minX ? minX - wx : wx > maxX ? wx - maxX : 0;
  const dz = wz < minZ ? minZ - wz : wz > maxZ ? wz - maxZ : 0;
  return Math.hypot(dx, dz);
}
