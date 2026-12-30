// The game's own DGM1 heights, read in Node. Same interpolation as the game (its function is imported).
import fs from 'node:fs';
import { decodeHeightsPack } from '../../../src/world3d/loader.ts';
import { sampleTerrainHeight } from '../../../src/world3d/terrain.ts';

/** heightAt(x, z) in the world frame, or null outside the campus. base = URL of assets/world/campus/. */
export function createHeights(base) {
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', base))), size = manifest.chunkSize;
  const pack = fs.readFileSync(new URL(manifest.chunks[0].terrain.file, base));
  const decoded = decodeHeightsPack(
    pack.buffer.slice(pack.byteOffset, pack.byteOffset + pack.byteLength),
    manifest.heightsPack,
    manifest.chunks,
  );
  const tiles = manifest.chunks.map(({ id, terrain: t, worldPosition: [x, , z] }) => ({ id, x, z, t, h: decoded.get(id) }));
  return (x, z) => { const c = tiles.find(k => x >= k.x && x < k.x + size && z >= k.z && z < k.z + size); return c ? sampleTerrainHeight(c.h, c.t.width, c.t.height, c.t.spacing, x - c.x, z - c.z) : null; };
}
