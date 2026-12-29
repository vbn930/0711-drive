// Reusable building presets and series inheritance resolver.
// Pure ESM (zero Node or DOM dependencies) so it works in both Node scripts and Web Workers.

export const PRESET_NAMES = [
  'dormitory_plaster',
  'institute_ribbon',
  'punched_concrete',
  'metal_panel',
];

export const PRESETS = {
  dormitory_plaster: {
    storeys: {
      plinthHeight: { value: 0.2, status: 'estimated' },
    },
    wall: {
      material: { value: 'render', status: 'estimated' },
      colour: { value: '#d9c8ae', status: 'estimated' },
      panelJoint: { value: 0.0, status: 'estimated' },
      bandHeight: { value: 0.12, status: 'estimated' },
      bandColour: { value: '#d9c8ae', status: 'estimated' },
    },
    faces: {
      default: {
        bayWidth: { value: 3.4, status: 'estimated' },
        pattern: {
          windowType: { value: 'punched', status: 'estimated' },
          widthShare: { value: 0.64, status: 'estimated' },
          sill: { value: 0.85, status: 'estimated' },
          head: { value: 2.05, status: 'estimated' },
          recess: { value: 0.18, status: 'estimated' },
          divisions: { value: 2, status: 'estimated' },
          frameColour: { value: '#f0f0ec', status: 'estimated' },
          shading: { value: 'none', status: 'estimated' },
        },
      },
    },
    entrances: [],
    balconies: [],
    outsideStairs: [],
    roof: {
      type: { value: 'flat', status: 'estimated' },
      material: { value: 'roof_green', status: 'estimated' },
      colour: { value: '#67654e', status: 'estimated' },
      coverHoles: { value: false, status: 'estimated' },
      edge: {
        parapetHeight: { value: 0.25, status: 'estimated' },
        parapetWidth: { value: 0.28, status: 'estimated' },
        colour: { value: '#4a4c4e', status: 'estimated' },
      },
      objects: [],
    },
  },

  institute_ribbon: {
    storeys: {
      plinthHeight: { value: 0.2, status: 'estimated' },
    },
    wall: {
      material: { value: 'metal_corrugated', status: 'estimated' },
      colour: { value: '#a8acb0', status: 'estimated' },
      panelJoint: { value: 0.0, status: 'estimated' },
      bandHeight: { value: 0.5, status: 'estimated' },
      bandColour: { value: '#b2b6ba', status: 'estimated' },
      textureOrientation: { value: 'horizontal', status: 'estimated' },
    },
    faces: {
      default: {
        bayWidth: { value: 2.6, status: 'estimated' },
        pattern: {
          windowType: { value: 'band', status: 'estimated' },
          widthShare: { value: 0.96, status: 'estimated' },
          sill: { value: 0.8, status: 'estimated' },
          head: { value: 2.75, status: 'estimated' },
          recess: { value: 0.16, status: 'estimated' },
          divisions: { value: 2, status: 'estimated' },
          frameColour: { value: '#c8cacd', status: 'estimated' },
          shading: { value: 'panel_white', status: 'estimated' },
        },
      },
    },
    entrances: [],
    balconies: [],
    outsideStairs: [],
    roof: {
      type: { value: 'flat', status: 'estimated' },
      material: { value: 'roof_green', status: 'estimated' },
      colour: { value: '#67654e', status: 'estimated' },
      coverHoles: { value: false, status: 'estimated' },
      edge: {
        parapetHeight: { value: 0.6, status: 'estimated' },
        parapetWidth: { value: 0.35, status: 'estimated' },
        colour: { value: '#b2b6ba', status: 'estimated' },
      },
      objects: [],
    },
  },

  punched_concrete: {
    storeys: {
      plinthHeight: { value: 0.2, status: 'estimated' },
    },
    wall: {
      material: { value: 'concrete_precast', status: 'estimated' },
      colour: { value: '#d8d6d0', status: 'estimated' },
      panelJoint: { value: 0.0, status: 'estimated' },
      bandHeight: { value: 0.2, status: 'estimated' },
      bandColour: { value: '#d8d6d0', status: 'estimated' },
    },
    faces: {
      default: {
        bayWidth: { value: 3.0, status: 'estimated' },
        pattern: {
          windowType: { value: 'punched', status: 'estimated' },
          widthShare: { value: 0.58, status: 'estimated' },
          sill: { value: 0.85, status: 'estimated' },
          head: { value: 2.55, status: 'estimated' },
          recess: { value: 0.18, status: 'estimated' },
          divisions: { value: 1, status: 'estimated' },
          frameColour: { value: '#6c7278', status: 'estimated' },
          shading: { value: 'none', status: 'estimated' },
        },
      },
    },
    entrances: [],
    balconies: [],
    outsideStairs: [],
    roof: {
      type: { value: 'flat', status: 'estimated' },
      material: { value: 'roof_gravel', status: 'estimated' },
      colour: { value: '#8e867e', status: 'estimated' },
      coverHoles: { value: false, status: 'estimated' },
      edge: {
        parapetHeight: { value: 0.4, status: 'estimated' },
        parapetWidth: { value: 0.35, status: 'estimated' },
        colour: { value: '#d8d6d0', status: 'estimated' },
      },
      objects: [],
    },
  },

  metal_panel: {
    storeys: {
      plinthHeight: { value: 0.12, status: 'estimated' },
    },
    wall: {
      material: { value: 'metal_panel', status: 'estimated' },
      colour: { value: '#cccdcf', status: 'estimated' },
      panelJoint: { value: 0.014, status: 'estimated' },
      bandHeight: { value: 0.45, status: 'estimated' },
      bandColour: { value: '#cfd1d3', status: 'estimated' },
    },
    faces: {
      default: {
        bayWidth: { value: 2.4, status: 'estimated' },
        pattern: {
          windowType: { value: 'full_height', status: 'estimated' },
          widthShare: { value: 0.64, status: 'estimated' },
          sill: { value: 0.0, status: 'estimated' },
          head: { value: 3.05, status: 'estimated' },
          recess: { value: 0.12, status: 'estimated' },
          divisions: { value: 1, status: 'estimated' },
          frameColour: { value: '#6b7375', status: 'estimated' },
          shading: { value: 'vent_flaps', status: 'estimated' },
        },
      },
    },
    entrances: [],
    balconies: [],
    outsideStairs: [],
    roof: {
      type: { value: 'flat', status: 'estimated' },
      material: { value: 'roof_green', status: 'estimated' },
      colour: { value: '#67654e', status: 'estimated' },
      coverHoles: { value: false, status: 'estimated' },
      edge: {
        parapetHeight: { value: 0.5, status: 'estimated' },
        parapetWidth: { value: 0.4, status: 'estimated' },
        colour: { value: '#cccdcf', status: 'estimated' },
      },
      objects: [],
    },
  },
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Deep-merge base + override, treating provenance leaf wrappers { value, status } as atomic replacements.
 */
export function mergeCardData(base, override) {
  if (override === undefined) return structuredClone(base);
  if (base === undefined || !isPlainObject(base) || !isPlainObject(override)) {
    return structuredClone(override);
  }
  if ('value' in override && 'status' in override && Object.keys(override).length === 2) {
    return structuredClone(override);
  }
  const out = structuredClone(base);
  for (const [k, v] of Object.entries(override)) {
    if (v === undefined) continue;
    out[k] = mergeCardData(out[k], v);
  }
  return out;
}

/**
 * Resolve a card's optional `preset` and/or series `baseCard` into a complete card object.
 * Also inherits `faces.default` pattern fields into any cardinal face that only partially overrides them.
 */
export function resolveCard(rawCard, { baseCard = null } = {}) {
  if (!isPlainObject(rawCard)) return rawCard;
  let merged = {};
  if (rawCard.preset !== undefined) {
    const presetObj = PRESETS[rawCard.preset];
    if (!presetObj) {
      throw new Error(`preset: unknown preset "${rawCard.preset}" (allowed: ${PRESET_NAMES.join(', ')})`);
    }
    merged = mergeCardData(merged, presetObj);
  }
  if (baseCard) {
    const resolvedBase = resolveCard(baseCard);
    merged = mergeCardData(merged, resolvedBase);
  }
  merged = mergeCardData(merged, rawCard);

  // If faces.default exists, fill missing pattern/bayWidth fields on named cardinal faces
  if (isPlainObject(merged.faces) && isPlainObject(merged.faces.default)) {
    const defFace = merged.faces.default;
    for (const [k, f] of Object.entries(merged.faces)) {
      if (k === 'default' || !isPlainObject(f)) continue;
      merged.faces[k] = mergeCardData(defFace, f);
    }
  }
  return merged;
}
