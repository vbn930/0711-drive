import bounds from '../../data/world-bounds.json' with { type: 'json' };

/** Single source for the campus tile grid limits, shared with scripts/world/common.py. */
export const WORLD_CHUNK_SIZE = bounds.chunkSize;
export const WORLD_CHUNK_IX_MIN = bounds.chunkIxMin;
export const WORLD_CHUNK_IX_MAX = bounds.chunkIxMax;
export const WORLD_CHUNK_IY_MIN = bounds.chunkIyMin;
export const WORLD_CHUNK_IY_MAX = bounds.chunkIyMax;
export const WORLD_ORIGIN_UTM: readonly [number, number] = [
  bounds.regionOriginUtm[0],
  bounds.regionOriginUtm[1],
];

export const WORLD_GRID_COLS = WORLD_CHUNK_IX_MAX - WORLD_CHUNK_IX_MIN + 1;
export const WORLD_GRID_ROWS = WORLD_CHUNK_IY_MAX - WORLD_CHUNK_IY_MIN + 1;
export const WORLD_CHUNK_COUNT = WORLD_GRID_COLS * WORLD_GRID_ROWS;
export const WORLD_SEAM_COUNT =
  (WORLD_GRID_COLS - 1) * WORLD_GRID_ROWS + WORLD_GRID_COLS * (WORLD_GRID_ROWS - 1);

export interface WorldBounds2D {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

const [E0, N0] = WORLD_ORIGIN_UTM;

/** World rectangle in metres, derived from the shared chunk grid. */
export const CAMPUS_WORLD_BOUNDS: WorldBounds2D = {
  minX: WORLD_CHUNK_IX_MIN * WORLD_CHUNK_SIZE - E0,
  maxX: (WORLD_CHUNK_IX_MAX + 1) * WORLD_CHUNK_SIZE - E0,
  minZ: N0 - (WORLD_CHUNK_IY_MAX + 1) * WORLD_CHUNK_SIZE,
  maxZ: N0 - WORLD_CHUNK_IY_MIN * WORLD_CHUNK_SIZE,
};

/** Stable name used by the minimap and its tests. */
export const CAMPUS_V03_BOUNDS: WorldBounds2D = CAMPUS_WORLD_BOUNDS;
