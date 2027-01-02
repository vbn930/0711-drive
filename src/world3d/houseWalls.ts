import * as THREE from 'three';
import type { BuildingData, TexturesManifest } from './types.ts';

/** Stored as a single byte per original wall vertex; 0 preserves punched_brick. */
export const HOUSE_WALL_LOOK = { brick: 0, offwhite: 1, beige: 2 } as const;
export type HouseWallLook = typeof HOUSE_WALL_LOOK[keyof typeof HOUSE_WALL_LOOK];

/** FNV-1a followed by an avalanche to decorrelate neighbouring LoD2 IDs.
 * Fixed unsigned arithmetic, no traversal order, position, random state or LOD. */
export function houseWallLookForId(id: string): HouseWallLook {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  const fraction = ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  return fraction < 0.6 ? HOUSE_WALL_LOOK.offwhite
    : fraction < 0.85 ? HOUSE_WALL_LOOK.beige : HOUSE_WALL_LOOK.brick;
}

/** Only the existing generic residential class. Explicit landmark overrides
 * and every part of a building managed by a replacement keep their old look. */
export function selectHouseWallLook(
  building: Pick<BuildingData, 'id' | 'function'>,
  textureKey: string,
  manifest: TexturesManifest,
  protectedIds?: ReadonlySet<string>,
): HouseWallLook {
  if (textureKey !== 'punched_brick' || !building.function?.startsWith('31001_1')
      || Object.hasOwn(manifest.rules.landmarkOverrides, building.id)
      || protectedIds?.has(building.id)) return HOUSE_WALL_LOOK.brick;
  return houseWallLookForId(building.id);
}

export const HOUSE_RENDER_TILE_SIZE = 128;
export const HOUSE_RENDER_PANE_HALF = [0.22, 0.25] as const;

/** Original seamless render-and-window cell in sRGB. No raster source or photos.
 * The alpha channel is a plaster tint mask, NOT opacity: both looks are opaque.
 * The six-cell per repeat grid matches punched_brick's established metre scale.
 * Broad dark panes, deep reveals, frame, sill and fine low-contrast plaster grain
 * remain readable when mipmapped. Dedicated mask keeps beige tint off the glass.
 * This generated texture is released under CC0 1.0; see docs/HOUSE-WALLS.md. */
export function makeHouseRenderPixels(): Uint8Array {
  const size = HOUSE_RENDER_TILE_SIZE;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + .5) / size - .5, v = (y + .5) / size - .5;
    const ax = Math.abs(u), ay = Math.abs(v);
    // Fine, deterministic grain bounded to ±3 sRGB levels, avoiding noisy pixels at distance.
    const grain = ((Math.imul(x + 1, 0x45d9f3b) ^ Math.imul(y + 1, 0x119de1f3)) >>> 24) % 7 - 3;
    let r = 237 + grain, g = 234 + grain, b = 224 + grain, mask = 255;
    // A broad shadowed reveal and lighter frame around the glass. Sill projects visually below.
    if (ax < .278 && ay < .307) { r = 133; g = 131; b = 124; mask = 0; }
    if (ax < .255 && ay < .284) { r = 204; g = 205; b = 201; mask = 0; }
    if (ax < HOUSE_RENDER_PANE_HALF[0] && ay < HOUSE_RENDER_PANE_HALF[1]) {
      // The glass is recessed and dark, with its own subtle blue-grey reflection gradient.
      const reflected = Math.round(9 * (v + .25) / .5);
      r = 48 + reflected; g = 60 + reflected; b = 69 + reflected;
    }
    if (ax < .255 && v > -.303 && v < -.271) { r = 183; g = 181; b = 172; mask = 0; }
    if (ax < .013 && ay < HOUSE_RENDER_PANE_HALF[1]) { r = 162; g = 173; b = 177; mask = 0; }
    const i = (y * size + x) * 4;
    pixels[i] = r; pixels[i + 1] = g; pixels[i + 2] = b; pixels[i + 3] = mask;
  }
  return pixels;
}

export function createHouseRenderTexture(maxAnisotropy: number): THREE.DataTexture {
  const size = HOUSE_RENDER_TILE_SIZE;
  const texture = new THREE.DataTexture(makeHouseRenderPixels(), size, size, THREE.RGBAFormat);
  texture.name = 'house-render-generated-cell';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  return texture;
}
