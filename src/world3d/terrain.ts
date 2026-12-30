import * as THREE from 'three';
import { WORLD_CHUNK_SIZE } from '../world/worldBounds.ts';
import type { TerrainMeta } from './types.ts';

export function decodeTerrainI16(
  buffer: ArrayBuffer,
  meta: Pick<TerrainMeta, 'width' | 'height' | 'scale' | 'offset'>,
): Float32Array {
  const count = meta.width * meta.height;
  const expectedBytes = count * 2;
  if (buffer.byteLength < expectedBytes) {
    throw new Error(
      `Terrain buffer too small: expected at least ${expectedBytes} bytes, got ${buffer.byteLength}`,
    );
  }
  const view = new DataView(buffer);
  const out = new Float32Array(count);
  const scale = meta.scale;
  const offset = meta.offset;
  for (let i = 0; i < count; i++) {
    out[i] = view.getInt16(i * 2, true) * scale + offset;
  }
  return out;
}

/**
 * Sample terrain height in chunk-local coordinates (lx east, lz south).
 * Uses SW-NE cell diagonal triangulation matching CONTRACT.md section 5.1.
 * Allocation-free hot path.
 */
export function sampleTerrainHeight(
  heights: Float32Array,
  width: number,
  height: number,
  spacing: number,
  lx: number,
  lz: number,
): number {
  const maxX = (width - 1) * spacing;
  const maxZ = (height - 1) * spacing;
  const cx = lx < 0 ? 0 : lx > maxX ? maxX : lx;
  const cz = lz < 0 ? 0 : lz > maxZ ? maxZ : lz;

  const gx = cx / spacing;
  const gz = cz / spacing;
  const col = Math.min(Math.floor(gx), width - 2);
  const row = Math.min(Math.floor(gz), height - 2);
  const fx = gx - col;
  const fz = gz - row;

  const idxNW = row * width + col;
  const nw = heights[idxNW];
  const ne = heights[idxNW + 1];
  const sw = heights[idxNW + width];
  const se = heights[idxNW + width + 1];

  if (fx + fz <= 1) {
    return nw + fx * (ne - nw) + fz * (sw - nw);
  }
  return se + (1 - fx) * (sw - se) + (1 - fz) * (ne - se);
}

export interface TerrainTriangleSample {
  terrainY: number;
  normal: [number, number, number];
  grade: number;
}

/**
 * Sample bare DGM1 height, exact triangle unit normal (+Y), and rise/run grade
 * for the SW-NE triangulated cell containing chunk-local (lx, lz).
 */
export function sampleTerrainTriangle(
  heights: Float32Array,
  width: number,
  height: number,
  spacing: number,
  lx: number,
  lz: number,
): TerrainTriangleSample {
  const maxX = (width - 1) * spacing;
  const maxZ = (height - 1) * spacing;
  const cx = lx < 0 ? 0 : lx > maxX ? maxX : lx;
  const cz = lz < 0 ? 0 : lz > maxZ ? maxZ : lz;

  const gx = cx / spacing;
  const gz = cz / spacing;
  const col = Math.min(Math.floor(gx), width - 2);
  const row = Math.min(Math.floor(gz), height - 2);
  const fx = gx - col;
  const fz = gz - row;

  const idxNW = row * width + col;
  const nw = heights[idxNW];
  const ne = heights[idxNW + 1];
  const sw = heights[idxNW + width];
  const se = heights[idxNW + width + 1];

  let terrainY: number;
  let dhdx: number;
  let dhdz: number;

  if (fx + fz <= 1) {
    terrainY = nw + fx * (ne - nw) + fz * (sw - nw);
    dhdx = (ne - nw) / spacing;
    dhdz = (sw - nw) / spacing;
  } else {
    terrainY = se + (1 - fx) * (sw - se) + (1 - fz) * (ne - se);
    dhdx = (se - sw) / spacing;
    dhdz = (se - ne) / spacing;
  }

  const invLen = 1 / Math.hypot(dhdx, 1, dhdz);
  const normal: [number, number, number] = [
    -dhdx * invLen,
    invLen,
    -dhdz * invLen,
  ];
  const grade = Math.hypot(dhdx, dhdz);

  return { terrainY, normal, grade };
}

function computeHeightfieldNormal(
  heights: Float32Array,
  width: number,
  height: number,
  spacing: number,
  col: number,
  row: number,
): [number, number, number] {
  const cL = Math.max(0, col - 1);
  const cR = Math.min(width - 1, col + 1);
  const rU = Math.max(0, row - 1);
  const rD = Math.min(height - 1, row + 1);

  const dx = (cR - cL) * spacing;
  const dz = (rD - rU) * spacing;
  const dhdx = (heights[row * width + cR] - heights[row * width + cL]) / dx;
  const dhdz = (heights[rD * width + col] - heights[rU * width + col]) / dz;

  const nx = -dhdx;
  const ny = 1;
  const nz = -dhdz;
  const len = Math.hypot(nx, ny, nz) || 1;
  return [nx / len, ny / len, nz / len];
}

/**
 * Build terrain BufferGeometry with SW-NE cell diagonals, exact ortho UVs
 * (u = x/chunkSize, v = 1 - z/chunkSize), and 3 m edge skirts to prevent LOD cracks.
 */
export function buildTerrainGeometry(
  heights: Float32Array,
  width: number,
  height: number,
  spacing: number,
  stride = 1,
  chunkSize = WORLD_CHUNK_SIZE,
  skirtDepth = 3,
): THREE.BufferGeometry {
  const safeStride = Math.max(1, stride);
  const cols: number[] = [];
  for (let c = 0; c < width; c += safeStride) cols.push(c);
  if (cols[cols.length - 1] !== width - 1) cols.push(width - 1);

  const rows: number[] = [];
  for (let r = 0; r < height; r += safeStride) rows.push(r);
  if (rows[rows.length - 1] !== height - 1) rows.push(height - 1);

  const gw = cols.length;
  const gh = rows.length;
  const gridVertCount = gw * gh;

  const skirtVertCount = skirtDepth > 0 ? 2 * gw + 2 * gh : 0;
  const totalVerts = gridVertCount + skirtVertCount;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  for (let gr = 0; gr < gh; gr++) {
    const r = rows[gr];
    const z = r * spacing;
    const v = 1 - z / chunkSize;
    for (let gc = 0; gc < gw; gc++) {
      const c = cols[gc];
      const x = c * spacing;
      const y = heights[r * width + c];
      const u = x / chunkSize;
      const vi = gr * gw + gc;

      positions[vi * 3] = x;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = z;

      const [nx, ny, nz] = computeHeightfieldNormal(heights, width, height, spacing, c, r);
      normals[vi * 3] = nx;
      normals[vi * 3 + 1] = ny;
      normals[vi * 3 + 2] = nz;

      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  const gridTriCount = (gw - 1) * (gh - 1) * 2;
  const skirtTriCount = skirtDepth > 0 ? ((gw - 1) * 2 + (gh - 1) * 2) * 2 : 0;
  const indices = new Uint32Array((gridTriCount + skirtTriCount) * 3);
  let ptr = 0;

  for (let gr = 0; gr < gh - 1; gr++) {
    for (let gc = 0; gc < gw - 1; gc++) {
      const nw = gr * gw + gc;
      const ne = nw + 1;
      const sw = nw + gw;
      const se = sw + 1;

      indices[ptr++] = nw;
      indices[ptr++] = sw;
      indices[ptr++] = ne;

      indices[ptr++] = sw;
      indices[ptr++] = se;
      indices[ptr++] = ne;
    }
  }

  if (skirtDepth > 0) {
    let sv = gridVertCount;

    const pushSkirtEdge = (
      edgeVerts: number[],
      normalOut: [number, number, number],
    ): void => {
      const startSv = sv;
      for (let i = 0; i < edgeVerts.length; i++) {
        const src = edgeVerts[i];
        positions[sv * 3] = positions[src * 3];
        positions[sv * 3 + 1] = positions[src * 3 + 1] - skirtDepth;
        positions[sv * 3 + 2] = positions[src * 3 + 2];
        normals[sv * 3] = normalOut[0];
        normals[sv * 3 + 1] = normalOut[1];
        normals[sv * 3 + 2] = normalOut[2];
        uvs[sv * 2] = uvs[src * 2];
        uvs[sv * 2 + 1] = uvs[src * 2 + 1];
        sv++;
      }
      for (let i = 0; i < edgeVerts.length - 1; i++) {
        const t0 = edgeVerts[i];
        const t1 = edgeVerts[i + 1];
        const b0 = startSv + i;
        const b1 = startSv + i + 1;
        indices[ptr++] = t0;
        indices[ptr++] = t1;
        indices[ptr++] = b0;

        indices[ptr++] = t1;
        indices[ptr++] = b1;
        indices[ptr++] = b0;
      }
    };

    const north: number[] = [];
    for (let gc = 0; gc < gw; gc++) north.push(gc);
    pushSkirtEdge(north, [0, 0, -1]);

    const south: number[] = [];
    for (let gc = gw - 1; gc >= 0; gc--) south.push((gh - 1) * gw + gc);
    pushSkirtEdge(south, [0, 0, 1]);

    const west: number[] = [];
    for (let gr = gh - 1; gr >= 0; gr--) west.push(gr * gw);
    pushSkirtEdge(west, [-1, 0, 0]);

    const east: number[] = [];
    for (let gr = 0; gr < gh; gr++) east.push(gr * gw + (gw - 1));
    pushSkirtEdge(east, [1, 0, 0]);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
