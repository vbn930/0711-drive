import * as THREE from 'three';
import { WORLD_CHUNK_SIZE } from '../world/worldBounds.ts';
import type { TerrainMeta, TerrainDetailMeta } from './types.ts';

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

export interface TerrainDetailGrid {
  x:number; z:number; spacing:number; width:number; height:number;
  heights:Float32Array;
}
const detailCache = new WeakMap<TerrainDetailMeta,TerrainDetailGrid>();
export function terrainDetailGrid(meta:TerrainDetailMeta|undefined):TerrainDetailGrid|undefined {
  if(!meta)return undefined;
  const cached=detailCache.get(meta);if(cached)return cached;
  const detail={x:meta.x,z:meta.z,spacing:meta.spacing,width:meta.width,height:meta.height,heights:Float32Array.from(meta.heightsMm,v=>v*.001)};
  detailCache.set(meta,detail);return detail;
}
function insideDetail(d:TerrainDetailGrid,x:number,z:number):boolean {
  return x>=d.x&&z>=d.z&&x<=d.x+(d.width-1)*d.spacing&&z<=d.z+(d.height-1)*d.spacing;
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
  detail?:TerrainDetailGrid,
): number {
  if(detail&&insideDetail(detail,lx,lz))return sampleTerrainHeight(detail.heights,detail.width,detail.height,detail.spacing,lx-detail.x,lz-detail.z);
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
  detail?:TerrainDetailGrid,
): TerrainTriangleSample {
  if(detail&&insideDetail(detail,lx,lz))return sampleTerrainTriangle(detail.heights,detail.width,detail.height,detail.spacing,lx-detail.x,lz-detail.z);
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

export function computeHeightfieldNormal(
  heights: Float32Array,
  width: number,
  height: number,
  spacing: number,
  col: number,
  row: number,
  sampleHeight?: (col: number, row: number) => number | undefined,
): [number, number, number] {
  const sample = (c: number, r: number): number | undefined => {
    if (c >= 0 && c < width && r >= 0 && r < height) return heights[r * width + c];
    return sampleHeight?.(c, r);
  };
  let cL = col - 1;
  let hL = sample(cL, row);
  if (hL === undefined) { cL = Math.max(0, col - 1); hL = heights[row * width + cL]; }
  let cR = col + 1;
  let hR = sample(cR, row);
  if (hR === undefined) { cR = Math.min(width - 1, col + 1); hR = heights[row * width + cR]; }
  let rU = row - 1;
  let hU = sample(col, rU);
  if (hU === undefined) { rU = Math.max(0, row - 1); hU = heights[rU * width + col]; }
  let rD = row + 1;
  let hD = sample(col, rD);
  if (hD === undefined) { rD = Math.min(height - 1, row + 1); hD = heights[rD * width + col]; }

  const dx = (cR - cL) * spacing;
  const dz = (rD - rU) * spacing;
  const dhdx = (hR - hL) / dx;
  const dhdz = (hD - hU) / dz;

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
  detail?:TerrainDetailGrid,
  sampleHeight?: (col: number, row: number) => number | undefined,
): THREE.BufferGeometry {
  const refined = stride===1 ? detail : undefined;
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
  const detailOffset=gridVertCount+skirtVertCount;
  const totalVerts = detailOffset+(refined?refined.width*refined.height:0);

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

      const [nx, ny, nz] = computeHeightfieldNormal(heights, width, height, spacing, c, r, sampleHeight);
      normals[vi * 3] = nx;
      normals[vi * 3 + 1] = ny;
      normals[vi * 3 + 2] = nz;

      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = v;
    }
  }

  const removed=refined? Math.round((refined.width-1)*refined.spacing/spacing)*Math.round((refined.height-1)*refined.spacing/spacing)*2:0;
  const added=refined?(refined.width-1)*(refined.height-1)*2:0;
  const gridTriCount = (gw - 1) * (gh - 1) * 2-removed+added;
  const skirtTriCount = skirtDepth > 0 ? ((gw - 1) * 2 + (gh - 1) * 2) * 2 : 0;
  const indices = new Uint32Array((gridTriCount + skirtTriCount) * 3);
  let ptr = 0;

  for (let gr = 0; gr < gh - 1; gr++) {
    for (let gc = 0; gc < gw - 1; gc++) {
      if(refined&&insideDetail(refined,cols[gc]*spacing,rows[gr]*spacing)&&insideDetail(refined,cols[gc+1]*spacing,rows[gr+1]*spacing))continue;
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

  if(refined){
    for(let j=0;j<refined.height;j++)for(let i=0;i<refined.width;i++){
      const vi=detailOffset+j*refined.width+i,x=refined.x+i*refined.spacing,z=refined.z+j*refined.spacing;
      positions.set([x,refined.heights[j*refined.width+i],z],vi*3);
      normals.set(computeHeightfieldNormal(refined.heights,refined.width,refined.height,refined.spacing,i,j),vi*3);
      uvs.set([x/chunkSize,1-z/chunkSize],vi*2);
      if(i+1<refined.width&&j+1<refined.height){
        const ne=vi+1,sw=vi+refined.width,se=sw+1;
        indices.set([vi,sw,ne,sw,se,ne],ptr);ptr+=6;
      }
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

  if(ptr!==indices.length)throw Error("terrain detail cell accounting mismatch");
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
