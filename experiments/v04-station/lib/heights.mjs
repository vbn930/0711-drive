// The game's own gameplay terrain heights, read in Node via the shared offline sampler.
import {fileURLToPath} from 'node:url';
import {loadGameTerrain} from '../../../scripts/world/game-terrain.mjs';

/** heightAt(x, z) in the world frame, or null outside the campus. base = URL of assets/world/campus/. */
export function createHeights(base) {
  const {heightAt} = loadGameTerrain(fileURLToPath(new URL('../../../', base)));
  return heightAt;
}
