// Shared material metadata matching experiments/v04-buildings/materials/library.json.
// Plain ESM with no Node or DOM dependencies so validator.js and generator.js run in both Node and Web Workers.

export const SHARED_MATERIALS = {
  concrete: { meanColour: '#a8a39a', metresPerTile: 4, roughness: 0.9, metalness: 0 },
  concrete_precast: { meanColour: '#d9d5ce', metresPerTile: 4, roughness: 0.8, metalness: 0 },
  metal_panel: { meanColour: '#cccdcf', metresPerTile: 4, roughness: 0.42, metalness: 0.35 },
  metal_corrugated: { meanColour: '#b3b7bb', metresPerTile: 2, roughness: 0.5, metalness: 0.35 },
  metal_corrugated_sharp: { meanColour: '#a6a8aa', metresPerTile: 2, roughness: 0.40, metalness: 0.34 },
  metal_polished: { meanColour: '#e0e2e2', metresPerTile: 2, roughness: 0.13, metalness: 0.82 },
  stone: { meanColour: '#c5baa4', metresPerTile: 4, roughness: 0.8, metalness: 0 },
  brick: { meanColour: '#965b4c', metresPerTile: 4, roughness: 0.92, metalness: 0 },
  wood: { meanColour: '#946b44', metresPerTile: 2, roughness: 0.78, metalness: 0 },
  render: { meanColour: '#e2ded4', metresPerTile: 4, roughness: 0.92, metalness: 0 },
  glass: { meanColour: '#808d89', metresPerTile: 2, roughness: 0.07, metalness: 0.62 },
  glass_roof: { meanColour: '#808d89', metresPerTile: 2, roughness: 0.12, metalness: 0, opacity: 0.5 },
  window_frame: { meanColour: '#e0e2e2', metresPerTile: 2, roughness: 0.5, metalness: 0.1 },
  roof_green: { meanColour: '#67654e', metresPerTile: 4, roughness: 0.98, metalness: 0 },
  roof_gravel: { meanColour: '#8e867e', metresPerTile: 4, roughness: 0.97, metalness: 0 },
  far_windows: { meanColour: '#818a88', metresPerTile: 4, roughness: 0.4, metalness: 0.3 },
};

export const WALL_MATERIALS = [
  'concrete',
  'concrete_precast',
  'metal_panel',
  'metal_corrugated',
  'stone',
  'brick',
  'wood',
  'render',
];

export const ROOF_MATERIALS = [
  'roof_green',
  'roof_gravel',
  'concrete',
  'metal_panel',
  'metal_corrugated',
  'brick',
];

export const OBJECT_MATERIALS = Object.keys(SHARED_MATERIALS).filter((k) => k !== 'far_windows');

/** Parse #rrggbb to linear RGB [0..1] (sRGB -> linear). */
export function hexToLinearRgb(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Invalid hex colour: ${hex}`);
  const n = parseInt(m[1], 16);
  const srgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => v / 255);
  return srgb.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
}

/**
 * Compute vertex colour tint so that texture(meanColour) * tint ≈ targetHex.
 * Clamped to [0.15, 1.0] per channel so we never blow out textures (vertex colours in glTF are unsigned bytes 0..1).
 */
export function computeMaterialTint(materialName, targetHex) {
  const spec = SHARED_MATERIALS[materialName];
  if (!spec) throw new Error(`Unknown shared material: ${materialName}`);
  if (!targetHex) return [1, 1, 1];
  const base = hexToLinearRgb(spec.meanColour);
  const target = hexToLinearRgb(targetHex);
  return [0, 1, 2].map((i) => {
    const ratio = base[i] > 0.001 ? target[i] / base[i] : target[i];
    return Math.max(0.12, Math.min(1.0, ratio));
  });
}
