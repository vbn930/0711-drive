import * as THREE from 'three';
import { sampleTerrainHeight } from './terrain.ts';
import type { ChunkManifest } from './types.ts';

/** How far the apron reaches beyond the outer tile edge. */
export const HORIZON_EXTENT_M = 1_200;
/** Its outer rim lies this far below the edge elevation. */
export const HORIZON_DROP_M = 6;
/** Edge sample spacing: the vertex spacing of a stride-4 terrain chunk. */
export const HORIZON_EDGE_STEP_M = 10;
/** Depth of the lip under the inner edge. */
export const HORIZON_LIP_M = 4;
export const HORIZON_NEAR_COLOR = 0x5f7a52;
/** `scene.fog` colour, so the rim disappears into the haze. */
export const HORIZON_FOG_COLOR = 0xcce0ef;

export interface HorizonApron {
  mesh: THREE.Mesh;
  dispose(): void;
}

/**
 * One static mesh (one draw call) that continues the ground past the edge of the
 * tiles, so looking outward shows misty land instead of sky. Cells missing
 * inside the bounding rectangle of the tiles are filled too. It is scenery only:
 * it has no colliders and no height samples.
 */
export function createHorizonApron(
  chunks: readonly ChunkManifest[],
  heightsByChunkId: ReadonlyMap<string, Float32Array>,
  chunkSize: number,
): HorizonApron {
  const tiles = chunks.flatMap((chunk) => {
    const heights = heightsByChunkId.get(chunk.id);
    if (!heights) return [];
    const [x, , z] = chunk.worldPosition;
    return [{ x, z, heights, terrain: chunk.terrain }];
  });
  if (tiles.length === 0) throw new Error('Horizon apron needs at least one terrain tile');

  const minX = Math.min(...tiles.map((t) => t.x));
  const minZ = Math.min(...tiles.map((t) => t.z));
  const maxX = Math.max(...tiles.map((t) => t.x)) + chunkSize;
  const maxZ = Math.max(...tiles.map((t) => t.z)) + chunkSize;

  /** Terrain height on the tiles; elsewhere the inverse-distance blend of their edges. */
  const heightAt = (x: number, z: number): number => {
    let sum = 0;
    let weights = 0;
    for (const t of tiles) {
      const dx = Math.max(t.x - x, 0, x - t.x - chunkSize);
      const dz = Math.max(t.z - z, 0, z - t.z - chunkSize);
      const distSq = dx * dx + dz * dz;
      const sample = () =>
        sampleTerrainHeight(
          t.heights,
          t.terrain.width,
          t.terrain.height,
          t.terrain.spacing,
          x - t.x,
          z - t.z,
        );
      if (distSq === 0) return sample();
      const weight = 1 / (distSq * distSq);
      sum += sample() * weight;
      weights += weight;
    }
    return sum / weights;
  };

  const near = new THREE.Color(HORIZON_NEAR_COLOR);
  const far = new THREE.Color(HORIZON_FOG_COLOR);
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const vertex = (x: number, y: number, z: number, color: THREE.Color): number => {
    positions.push(x, y, z);
    colors.push(color.r, color.g, color.b);
    return positions.length / 3 - 1;
  };
  /** Add a triangle wound so that it faces up. */
  const triangle = (a: number, b: number, c: number): void => {
    const ux = positions[b * 3] - positions[a * 3];
    const uz = positions[b * 3 + 2] - positions[a * 3 + 2];
    const vx = positions[c * 3] - positions[a * 3];
    const vz = positions[c * 3 + 2] - positions[a * 3 + 2];
    if (uz * vx - ux * vz >= 0) indices.push(a, b, c);
    else indices.push(a, c, b);
  };

  const lipVertices: number[] = [];
  /**
   * A short wall under an apron edge, seen from the tile side (faceX, faceZ).
   * Without it the sky shows through where the 2.5 m terrain edge dips below
   * the apron's straight 10 m run.
   */
  const lip = (a: number, b: number, faceX: number, faceZ: number): void => {
    const [ax, ay, az] = positions.slice(a * 3, a * 3 + 3);
    const [bx, by, bz] = positions.slice(b * 3, b * 3 + 3);
    const top = [vertex(ax, ay, az, near), vertex(bx, by, bz, near)];
    const low = [vertex(ax, ay - HORIZON_LIP_M, az, near), vertex(bx, by - HORIZON_LIP_M, bz, near)];
    lipVertices.push(...top, ...low);
    // (top0, top1, low1) faces (bz - az, 0, ax - bx).
    if ((bz - az) * faceX + (ax - bx) * faceZ > 0) {
      indices.push(top[0], top[1], low[1], top[0], low[1], low[0]);
    } else {
      indices.push(top[0], low[1], top[1], top[0], low[0], low[1]);
    }
  };

  // The rim of the bounding rectangle, one side at a time: from, to, outward normal.
  const sides = [
    { from: [minX, minZ], to: [maxX, minZ], n: [0, -1] },
    { from: [maxX, minZ], to: [maxX, maxZ], n: [1, 0] },
    { from: [maxX, maxZ], to: [minX, maxZ], n: [0, 1] },
    { from: [minX, maxZ], to: [minX, minZ], n: [-1, 0] },
  ] as const;

  sides.forEach((side, s) => {
    const length = Math.hypot(side.to[0] - side.from[0], side.to[1] - side.from[1]);
    const steps = Math.ceil(length / HORIZON_EDGE_STEP_M);
    let previous: [number, number] | null = null;
    for (let i = 0; i <= steps; i++) {
      const x = side.from[0] + ((side.to[0] - side.from[0]) * i) / steps;
      const z = side.from[1] + ((side.to[1] - side.from[1]) * i) / steps;
      const y = heightAt(x, z);
      const inner = vertex(x, y, z, near);
      const outer = vertex(
        x + side.n[0] * HORIZON_EXTENT_M,
        y - HORIZON_DROP_M,
        z + side.n[1] * HORIZON_EXTENT_M,
        far,
      );
      if (previous) {
        triangle(previous[0], inner, outer);
        triangle(previous[0], outer, previous[1]);
        lip(previous[0], inner, -side.n[0], -side.n[1]);
      }
      previous = [inner, outer];
    }

    // Close the square gap between this side's rim and the next one's.
    const next = sides[(s + 1) % sides.length];
    const [cx, cz] = side.to;
    const y = heightAt(cx, cz);
    const corner = vertex(cx, y, cz, near);
    const rim = (nx: number, nz: number) =>
      vertex(cx + nx * HORIZON_EXTENT_M, y - HORIZON_DROP_M, cz + nz * HORIZON_EXTENT_M, far);
    const a = rim(side.n[0], side.n[1]);
    const b = rim(side.n[0] + next.n[0], side.n[1] + next.n[1]);
    const c = rim(next.n[0], next.n[1]);
    triangle(corner, a, b);
    triangle(corner, b, c);
  });

  // Cells missing inside the rectangle (the v0.2 notch): a patch at edge spacing.
  const occupied = new Set(tiles.map((t) => `${t.x},${t.z}`));
  const cells = Math.ceil(chunkSize / HORIZON_EDGE_STEP_M);
  for (let x0 = minX; x0 < maxX; x0 += chunkSize) {
    for (let z0 = minZ; z0 < maxZ; z0 += chunkSize) {
      if (occupied.has(`${x0},${z0}`)) continue;
      const base = positions.length / 3;
      for (let r = 0; r <= cells; r++) {
        for (let c = 0; c <= cells; c++) {
          const x = x0 + (chunkSize * c) / cells;
          const z = z0 + (chunkSize * r) / cells;
          vertex(x, heightAt(x, z), z, near);
        }
      }
      for (let r = 0; r < cells; r++) {
        for (let c = 0; c < cells; c++) {
          const nw = base + r * (cells + 1) + c;
          const sw = nw + cells + 1;
          triangle(nw, sw, nw + 1);
          triangle(sw, sw + 1, nw + 1);
        }
      }
      const at = (c: number, r: number) => base + r * (cells + 1) + c;
      for (let i = 0; i < cells; i++) {
        if (occupied.has(`${x0},${z0 - chunkSize}`)) lip(at(i, 0), at(i + 1, 0), 0, -1);
        if (occupied.has(`${x0},${z0 + chunkSize}`)) lip(at(i, cells), at(i + 1, cells), 0, 1);
        if (occupied.has(`${x0 - chunkSize},${z0}`)) lip(at(0, i), at(0, i + 1), -1, 0);
        if (occupied.has(`${x0 + chunkSize},${z0}`)) lip(at(cells, i), at(cells, i + 1), 1, 0);
      }
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  // Lit like the ground it continues, not like a wall.
  const normals = geometry.getAttribute('normal');
  for (const v of lipVertices) normals.setXYZ(v, 0, 1, 0);
  geometry.computeBoundingSphere();

  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.97,
    metalness: 0,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'world-horizon';

  return {
    mesh,
    dispose() {
      mesh.removeFromParent();
      geometry.dispose();
      material.dispose();
    },
  };
}
