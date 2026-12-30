// Shared offline gameplay terrain sampler: the same packed heights, detail
// patch and SW-NE triangle interpolation as the game (src/world3d/terrain.ts
// and heightSampler.ts), without needing a browser or GPU. Offline checks,
// collision pruning and placement/contact tools must use this, not source DGM.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const cache = new Map();

function decodeInt16(buffer, byteOffset, count, scale, offset) {
  const out = new Float32Array(count);
  const view = new DataView(buffer.buffer, buffer.byteOffset + byteOffset, count * 2);
  for (let i = 0; i < count; i++) out[i] = view.getInt16(i * 2, true) * scale + offset;
  return out;
}

function sampleGrid(heights, width, height, spacing, lx, lz) {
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
  const idx = row * width + col;
  const nw = heights[idx];
  const ne = heights[idx + 1];
  const sw = heights[idx + width];
  const se = heights[idx + width + 1];
  return fx + fz <= 1
    ? nw + fx * (ne - nw) + fz * (sw - nw)
    : se + (1 - fx) * (sw - se) + (1 - fz) * (ne - se);
}

function insideDetail(detail, lx, lz) {
  return lx >= detail.x && lz >= detail.z &&
    lx <= detail.x + (detail.width - 1) * detail.spacing &&
    lz <= detail.z + (detail.height - 1) * detail.spacing;
}

export function loadGameTerrain(root = ROOT) {
  const key = path.resolve(root);
  if (cache.has(key)) return cache.get(key);
  const manifest = JSON.parse(fs.readFileSync(path.join(key, 'assets/world/campus/manifest.json'), 'utf8'));
  if (!Array.isArray(manifest.chunks) || manifest.chunks.length === 0) {
    const terrain = { manifest, chunkSize: manifest.chunkSize, tiles: [], findTile: () => undefined, heightAt: () => null, findChunk: () => null };
    cache.set(key, terrain);
    return terrain;
  }
  const pack = manifest.heightsPack;
  if (pack?.file !== 'heights.bin' || pack.encoding !== 'int16-le' || !Array.isArray(pack.chunkOrder)) {
    throw Error('Unexpected gameplay height pack metadata');
  }
  const bytes = fs.readFileSync(path.join(key, 'assets/world/campus', pack.file));
  if (bytes.length !== pack.bytes) throw Error('Gameplay height pack byte length mismatch');
  const chunkById = new Map(manifest.chunks.map((c) => [c.id, c]));
  const chunkSize = manifest.chunkSize;
  const tiles = [], byCell = new Map();
  for (let i = 0; i < pack.chunkOrder.length; i++) {
    const chunk = chunkById.get(pack.chunkOrder[i]);
    if (!chunk) throw Error(`Gameplay height pack references unknown chunk ${pack.chunkOrder[i]}`);
    const t = chunk.terrain;
    if (t.width !== pack.gridWidth || t.height !== pack.gridHeight || t.spacing !== pack.spacing ||
        t.scale !== pack.scale || t.offset !== pack.offset) throw Error(`Chunk ${chunk.id} height grid mismatch`);
    const recordBytes = pack.gridWidth * pack.gridHeight * 2;
    const byteOffset = i * recordBytes;
    if (t.byteOffset !== undefined && t.byteOffset !== byteOffset) throw Error(`Chunk ${chunk.id} byte offset mismatch`);
    const heights = decodeInt16(bytes, byteOffset, t.width * t.height, t.scale, t.offset);
    const detail = t.detail ? {
      x: t.detail.x, z: t.detail.z, spacing: t.detail.spacing,
      width: t.detail.width, height: t.detail.height,
      heights: Float32Array.from(t.detail.heightsMm, (v) => v * 0.001),
    } : undefined;
    const tile = {
      id: chunk.id,
      originX: chunk.worldPosition[0],
      originZ: chunk.worldPosition[2],
      width: t.width, height: t.height, spacing: t.spacing,
      heights, detail,
    };
    tiles.push(tile);
    byCell.set(`${Math.round(tile.originX / chunkSize)},${Math.round(tile.originZ / chunkSize)}`, tile);
  }
  const findTile = (x, z) => {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return undefined;
    const ix = Math.floor(x / chunkSize), iz = Math.floor(z / chunkSize);
    const direct = byCell.get(`${ix},${iz}`);
    if (direct) return direct;
    const onXEdge = x === ix * chunkSize, onZEdge = z === iz * chunkSize;
    if (onXEdge) { const west = byCell.get(`${ix - 1},${iz}`); if (west) return west; }
    if (onZEdge) { const north = byCell.get(`${ix},${iz - 1}`); if (north) return north; }
    if (onXEdge && onZEdge) { const nw = byCell.get(`${ix - 1},${iz - 1}`); if (nw) return nw; }
    return undefined;
  };
  const heightAt = (x, z) => {
    const tile = findTile(x, z);
    if (!tile) return null;
    const lx = x - tile.originX, lz = z - tile.originZ;
    if (tile.detail && insideDetail(tile.detail, lx, lz)) {
      return sampleGrid(tile.detail.heights, tile.detail.width, tile.detail.height, tile.detail.spacing,
        lx - tile.detail.x, lz - tile.detail.z);
    }
    return sampleGrid(tile.heights, tile.width, tile.height, tile.spacing, lx, lz);
  };
  const terrain = {
    manifest, chunkSize, tiles,
    findTile, heightAt,
    findChunk: (x, z) => findTile(x, z) ?? null,
  };
  cache.set(key, terrain);
  return terrain;
}

export function clearGameTerrainCache() {
  cache.clear();
}
