// The game's own DGM1 heights, read in Node. Same interpolation as the game (its function is imported).
import fs from 'node:fs';
import {readSourceTerrain} from '../../../scripts/world/source-terrain.mjs';
import { decodeTerrainI16, sampleTerrainHeight } from '../../../src/world3d/terrain.ts';

/** heightAt(x, z) in the world frame, or null outside the campus. base = URL of assets/world/campus/. */
export function createHeights(base) {
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', base))), size = manifest.chunkSize;
  const pack = readSourceTerrain(manifest);
  const tiles = manifest.chunks.map(({ terrain: t, worldPosition: [x, , z] }) => ({ x, z, t, h: decodeTerrainI16(pack.buffer.slice(pack.byteOffset + t.byteOffset, pack.byteOffset + t.byteOffset + t.bytes), t) }));
  return (x, z) => { const c = tiles.find(k => x >= k.x && x < k.x + size && z >= k.z && z < k.z + size); return c ? sampleTerrainHeight(c.h, c.t.width, c.t.height, c.t.spacing, x - c.x, z - c.z) : null; };
}
