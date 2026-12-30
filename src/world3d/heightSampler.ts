import {
  ROAD_SURFACE_LIFT,
  type HeightSampler,
  type WorldSurfaceSample,
} from '../contracts/world.ts';
import { sampleTerrainHeight, sampleTerrainTriangle, terrainDetailGrid, type TerrainDetailGrid } from './terrain.ts';
import type { ChunkManifest } from './types.ts';

export interface TerrainTileRecord {
  id: string;
  originX: number;
  originZ: number;
  width: number;
  height: number;
  spacing: number;
  heights: Float32Array;
  detail?:TerrainDetailGrid;
}

export interface TerrainHeightSamplerOptions {
  chunkSize: number;
  tiles: readonly TerrainTileRecord[];
  isRoad?: (x: number, z: number) => boolean;
}

/**
 * Synchronous boot-loaded DGM1 height & normal sampler covering the exact
 * union of manifest tiles (including the missing SE cell (0..250, 0..250)).
 */
export class TerrainHeightSampler implements HeightSampler {
  private readonly chunkSize: number;
  private readonly tilesByCell = new Map<string, TerrainTileRecord>();
  private readonly isRoad: (x: number, z: number) => boolean;

  constructor(options: TerrainHeightSamplerOptions) {
    this.chunkSize = options.chunkSize;
    this.isRoad = options.isRoad ?? (() => false);
    for (const tile of options.tiles) {
      const ix = Math.round(tile.originX / this.chunkSize);
      const iz = Math.round(tile.originZ / this.chunkSize);
      this.tilesByCell.set(`${ix},${iz}`, tile);
    }
  }

  private getCell(ix: number, iz: number): TerrainTileRecord | undefined {
    return this.tilesByCell.get(`${ix},${iz}`);
  }

  /**
   * Locate the tile containing world point (x, z), handling exact east/south
   * outer tile borders cleanly while returning undefined in missing cells.
   */
  private findTile(x: number, z: number): TerrainTileRecord | undefined {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return undefined;
    const size = this.chunkSize;
    const ix = Math.floor(x / size);
    const iz = Math.floor(z / size);

    const direct = this.getCell(ix, iz);
    if (direct) return direct;

    const onXEdge = x === ix * size;
    const onZEdge = z === iz * size;

    if (onXEdge) {
      const west = this.getCell(ix - 1, iz);
      if (west) return west;
    }
    if (onZEdge) {
      const north = this.getCell(ix, iz - 1);
      if (north) return north;
    }
    if (onXEdge && onZEdge) {
      const nw = this.getCell(ix - 1, iz - 1);
      if (nw) return nw;
    }
    return undefined;
  }

  heightAt(x: number, z: number): number | null {
    const tile = this.findTile(x, z);
    if (!tile) return null;
    return sampleTerrainHeight(
      tile.heights,
      tile.width,
      tile.height,
      tile.spacing,
      x - tile.originX,
      z - tile.originZ,
      tile.detail,
    );
  }

  sample(x: number, z: number): WorldSurfaceSample | null {
    const tile = this.findTile(x, z);
    if (!tile) return null;
    const tri = sampleTerrainTriangle(
      tile.heights,
      tile.width,
      tile.height,
      tile.spacing,
      x - tile.originX,
      z - tile.originZ,
      tile.detail,
    );
    const road = this.isRoad(x, z);
    return {
      terrainY: tri.terrainY,
      driveY: road ? tri.terrainY + ROAD_SURFACE_LIFT : tri.terrainY,
      normal: tri.normal,
      grade: tri.grade,
      kind: road ? 'road' : 'terrain',
      chunkId: tile.id,
    };
  }

  /**
   * True iff the entire closed disc of `radius` around `(x, z)` lies inside
   * the union of manifest tiles (exact even at the concave SE notch).
   */
  contains(x: number, z: number, radius: number): boolean {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || radius < 0) {
      return false;
    }
    if (radius === 0) {
      return this.findTile(x, z) !== undefined;
    }

    const size = this.chunkSize;
    const minIx = Math.floor((x - radius) / size);
    const maxIx = Math.floor((x + radius) / size);
    const minIz = Math.floor((z - radius) / size);
    const maxIz = Math.floor((z + radius) / size);
    const rSq = radius * radius;

    for (let ix = minIx; ix <= maxIx; ix++) {
      const cellMinX = ix * size;
      const cellMaxX = cellMinX + size;
      const dx = x < cellMinX ? cellMinX - x : x > cellMaxX ? x - cellMaxX : 0;

      for (let iz = minIz; iz <= maxIz; iz++) {
        const cellMinZ = iz * size;
        const cellMaxZ = cellMinZ + size;
        const dz = z < cellMinZ ? cellMinZ - z : z > cellMaxZ ? z - cellMaxZ : 0;

        // If the open disc intersects this grid cell, the cell must exist in the manifest
        if (dx * dx + dz * dz < rSq) {
          if (!this.tilesByCell.has(`${ix},${iz}`)) {
            return false;
          }
        }
      }
    }

    return true;
  }
}

export function createTerrainHeightSampler(
  chunks: readonly ChunkManifest[],
  heightsByChunkId: ReadonlyMap<string, Float32Array>,
  chunkSize: number,
  isRoad?: (x: number, z: number) => boolean,
): TerrainHeightSampler {
  const tiles: TerrainTileRecord[] = [];
  for (const chunk of chunks) {
    const heights = heightsByChunkId.get(chunk.id);
    if (!heights) continue;
    tiles.push({
      id: chunk.id,
      originX: chunk.worldPosition[0],
      originZ: chunk.worldPosition[2],
      width: chunk.terrain.width,
      height: chunk.terrain.height,
      spacing: chunk.terrain.spacing,
      heights,
      detail:terrainDetailGrid(chunk.terrain.detail),
    });
  }
  return new TerrainHeightSampler({ chunkSize, tiles, isRoad });
}
